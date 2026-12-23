//! Ämter in Gruppen: Jedes Bündel gewährt genau seine Rechte (und nur sie),
//! Ämter geben keinen Rang, wer geht, verliert sie, jede Vergabe steht im
//! Chat – und die Kassenwarte von früher sind nach Migration 0108 Inhaber des
//! Amts „Kassenwart“.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use chrono::{Duration, Utc};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

struct Probe {
    router: Router,
    state: AppState,
}

impl Drop for Probe {
    fn drop(&mut self) {
        let vorrat = self.state.pool.clone();
        tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(vorrat.close()));
    }
}

struct Konto {
    token: String,
    id: Uuid,
}

impl Probe {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        wer: &Konto,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {}", wer.token));
        let request = match body {
            Some(body) => builder
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn status(
        &self,
        method: &str,
        uri: &str,
        wer: &Konto,
        body: Option<Value>,
    ) -> StatusCode {
        self.call(method, uri, wer, body).await.0
    }

    async fn konto(&self, name: &str) -> Konto {
        let request = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/register")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "username": name,
                    "displayName": name,
                    "password": "richtigespasswort",
                }))
                .unwrap(),
            ))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        }
    }

    async fn gruppe(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                a,
                Some(json!({
                    "type": "group",
                    "title": "Verein",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    /// Legt ein Amt an und gibt seine Kennung zurück.
    async fn amt(&self, chat: &str, admin: &Konto, eingabe: Value) -> String {
        let (status, liste) = self
            .call(
                "POST",
                &format!("/conversations/{chat}/aemter"),
                admin,
                Some(eingabe.clone()),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{liste}");
        let name = eingabe["name"].as_str();
        let vorlage = eingabe["vorlage"].as_str();
        liste["aemter"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| match vorlage {
                Some(v) => a["vorlage"] == v,
                None => a["name"].as_str() == name,
            })
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    }

    async fn vergeben(&self, chat: &str, amt: &str, admin: &Konto, an: &Konto) {
        let status = self
            .status(
                "PUT",
                &format!("/conversations/{chat}/aemter/{amt}/inhaber/{}", an.id),
                admin,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    /// Die Systemzeilen eines Chats: (Art, Rumpf, Ziele).
    async fn systemzeilen(&self, chat: &str) -> Vec<(String, String, Vec<String>)> {
        let zeilen: Vec<(Value, Option<String>)> = sqlx::query_as(
            "select metadata, body from messages
              where conversation_id = $1 and type = 'system' order by created_at, id",
        )
        .bind(Uuid::parse_str(chat).unwrap())
        .fetch_all(&self.state.pool)
        .await
        .unwrap();
        zeilen
            .into_iter()
            .filter_map(|(m, body)| {
                let art = m["system"]["kind"].as_str()?.to_string();
                art.starts_with("amt.").then(|| {
                    let ziele = m["system"]["targetIds"]
                        .as_array()
                        .map(|z| {
                            z.iter()
                                .filter_map(|v| v.as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default();
                    (art, body.unwrap_or_default(), ziele)
                })
            })
            .collect()
    }
}

async fn aufbauen() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "12");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/aemter-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

fn kurz() -> String {
    Uuid::now_v7().simple().to_string()[20..].to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn jedes_buendel_gewaehrt_genau_seine_rechte_und_keinen_rang() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let anna = p.konto(&format!("aa{n}")).await; // Besitzerin
    let bodo = p.konto(&format!("ab{n}")).await;
    let cleo = p.konto(&format!("ac{n}")).await;
    let dora = p.konto(&format!("ad{n}")).await;
    let fremd = p.konto(&format!("af{n}")).await;
    let chat = p.gruppe(&anna, &[&bodo, &cleo, &dora]).await;
    let basis = format!("/conversations/{chat}/aemter");

    // ---- Lesen: Mitglieder ja, Fremde nein; verwalten nur Admins ----------
    let (status, liste) = p.call("GET", &basis, &bodo, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(liste["darfVerwalten"], false);
    assert_eq!(liste["vorlagen"].as_array().unwrap().len(), 5);
    assert_eq!(
        p.status("GET", &basis, &fremd, None).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status(
            "POST",
            &basis,
            &bodo,
            Some(json!({ "vorlage": "kassenwart" }))
        )
        .await,
        StatusCode::FORBIDDEN
    );

    // ---- Anlegen: Vorlagen, eigene, Prüfungen ------------------------------
    let kasse = p
        .amt(&chat, &anna, json!({ "vorlage": "kassenwart" }))
        .await;
    let schrift = p
        .amt(&chat, &anna, json!({ "vorlage": "schriftfuehrer" }))
        .await;
    let dienst = p
        .amt(&chat, &anna, json!({ "vorlage": "dienstplan" }))
        .await;
    let inventar = p
        .amt(&chat, &anna, json!({ "vorlage": "inventarwart" }))
        .await;
    let termine = p.amt(&chat, &anna, json!({ "vorlage": "termine" })).await;
    let vorsitz = p
        .amt(
            &chat,
            &anna,
            json!({ "name": "Vorsitz", "emoji": "🎩", "rechte": [] }),
        )
        .await;
    for (eingabe, erwartet) in [
        (json!({ "vorlage": "kassenwart" }), StatusCode::CONFLICT),
        (
            json!({ "name": "vorsitz", "emoji": "🎩" }),
            StatusCode::CONFLICT,
        ),
        (
            json!({ "name": "Chef", "emoji": "👑", "rechte": ["admin"] }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "name": "Chef", "emoji": "ab" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "name": "", "emoji": "👑" }),
            StatusCode::BAD_REQUEST,
        ),
        (json!({ "vorlage": "papst" }), StatusCode::BAD_REQUEST),
    ] {
        assert_eq!(
            p.status("POST", &basis, &anna, Some(eingabe.clone())).await,
            erwartet,
            "{eingabe}"
        );
    }
    // Die Rechte einer Vorlage stehen fest.
    assert_eq!(
        p.status(
            "PATCH",
            &format!("{basis}/{kasse}"),
            &anna,
            Some(json!({ "rechte": ["kasse", "termine"] }))
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    // Nur Mitglieder bekommen ein Amt, und nur Admins vergeben.
    assert_eq!(
        p.status(
            "PUT",
            &format!("{basis}/{kasse}/inhaber/{}", fremd.id),
            &anna,
            None
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        p.status(
            "PUT",
            &format!("{basis}/{kasse}/inhaber/{}", bodo.id),
            &cleo,
            None
        )
        .await,
        StatusCode::FORBIDDEN
    );

    // ---- Kasse ---------------------------------------------------------------
    let (_, sicht) = p.call("GET", &format!("/kasse/{chat}"), &bodo, None).await;
    assert_eq!(sicht["rechte"]["verwalten"], false);
    p.vergeben(&chat, &kasse, &anna, &bodo).await;
    let (_, sicht) = p.call("GET", &format!("/kasse/{chat}"), &bodo, None).await;
    assert_eq!(sicht["rechte"]["verwalten"], true);
    assert_eq!(sicht["rechte"]["admin"], false);
    assert_eq!(sicht["kassenwarte"], json!([bodo.id]));
    let einst = json!({ "mitgliederSehenStatus": true, "kassenbuchFuerMitglieder": false });
    assert_eq!(
        p.status(
            "PUT",
            &format!("/kasse/{chat}/einstellungen"),
            &bodo,
            Some(einst.clone())
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        p.status(
            "PUT",
            &format!("/kasse/{chat}/einstellungen"),
            &cleo,
            Some(einst)
        )
        .await,
        StatusCode::FORBIDDEN
    );
    // Der Kassenwart ernennt niemanden.
    assert_eq!(
        p.status(
            "PUT",
            &format!("/kasse/{chat}/kassenwarte/{}", cleo.id),
            &bodo,
            None
        )
        .await,
        StatusCode::FORBIDDEN
    );

    // ---- Protokoll -------------------------------------------------------------
    let (status, m) = p
        .call(
            "POST",
            "/meetings",
            &anna,
            Some(json!({ "conversationId": chat, "titel": "Versammlung", "beginn": "2027-03-01T18:00:00Z" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{m}");
    let sitzung = m["id"].as_str().unwrap().to_string();
    let protokoll = format!("/meetings/{sitzung}/protokoll");
    let beschluss = json!({ "text": "Grillfest", "ja": 3, "nein": 0, "enthaltung": 0 });
    // Der Kassenwart protokolliert nicht.
    assert_eq!(
        p.status("PUT", &protokoll, &bodo, Some(json!({ "text": "x" })))
            .await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status("PUT", &protokoll, &cleo, Some(json!({ "text": "x" })))
            .await,
        StatusCode::FORBIDDEN
    );
    p.vergeben(&chat, &schrift, &anna, &cleo).await;
    assert_eq!(
        p.status(
            "PUT",
            &protokoll,
            &cleo,
            Some(json!({ "text": "# Protokoll" }))
        )
        .await,
        StatusCode::OK
    );
    let (status, m) = p
        .call(
            "POST",
            &format!("/meetings/{sitzung}/beschluesse"),
            &cleo,
            Some(beschluss.clone()),
        )
        .await;
    assert!(status.is_success(), "{status} {m}");
    assert_eq!(m["rechte"]["protokollieren"], true);
    // Leiten bleibt der Leitung: TOP-Reihenfolge, Status.
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/meetings/{sitzung}"),
            &cleo,
            Some(json!({ "status": "laufend" }))
        )
        .await,
        StatusCode::FORBIDDEN
    );
    // Protokollführung an ein Amt: wer „Vorsitz“ hat, protokolliert diese Sitzung.
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/meetings/{sitzung}"),
            &anna,
            Some(json!({ "protokollAmtId": vorsitz }))
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        p.status("PUT", &protokoll, &dora, Some(json!({ "text": "y" })))
            .await,
        StatusCode::FORBIDDEN
    );
    p.vergeben(&chat, &vorsitz, &anna, &dora).await;
    assert_eq!(
        p.status(
            "PUT",
            &protokoll,
            &dora,
            Some(json!({ "text": "# Protokoll\nDora" }))
        )
        .await,
        StatusCode::OK
    );
    // Ein Amt aus einem fremden Chat geht nicht.
    let anderer = p.gruppe(&anna, &[&bodo]).await;
    let fremdes_amt = p
        .amt(&anderer, &anna, json!({ "vorlage": "schriftfuehrer" }))
        .await;
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/meetings/{sitzung}"),
            &anna,
            Some(json!({ "protokollAmtId": fremdes_amt }))
        )
        .await,
        StatusCode::BAD_REQUEST
    );

    // ---- Dienstplan --------------------------------------------------------------
    let morgen = (Utc::now() + Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();
    let (status, plan) = p
        .call(
            "POST",
            "/dienstplaene",
            &anna,
            Some(json!({ "conversationId": chat, "name": "Fahrdienst", "personen": [anna.id, cleo.id],
                         "rhythmus": { "art": "woechentlich" }, "startDatum": morgen, "uhrzeit": "09:00",
                         "zeitzone": "Europe/Berlin" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{plan}");
    let plan = plan["id"].as_str().unwrap().to_string();
    let umbenennen = json!({ "name": "Fahrdienst neu" });
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/dienstplaene/{plan}"),
            &bodo,
            Some(umbenennen.clone())
        )
        .await,
        StatusCode::FORBIDDEN
    );
    p.vergeben(&chat, &dienst, &anna, &bodo).await;
    let (status, antwort) = p
        .call(
            "PATCH",
            &format!("/dienstplaene/{plan}"),
            &bodo,
            Some(umbenennen.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(antwort["darfBearbeiten"], true);
    // Verwaltung an ein Amt: wer „Vorsitz“ hat (Dora), darf diesen Plan.
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/dienstplaene/{plan}"),
            &anna,
            Some(json!({ "verwaltungAmtId": vorsitz }))
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/dienstplaene/{plan}"),
            &dora,
            Some(json!({ "plaetze": 2 }))
        )
        .await,
        StatusCode::OK
    );

    // ---- Inventar ------------------------------------------------------------------
    let (status, zelt) = p
        .call(
            "POST",
            "/inventar",
            &anna,
            Some(json!({ "conversationId": chat, "name": "Zelt", "gruppe": true })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{zelt}");
    let zelt = zelt["id"].as_str().unwrap().to_string();
    let (_, beamer) = p
        .call(
            "POST",
            "/inventar",
            &anna,
            Some(json!({ "conversationId": chat, "name": "Beamer" })),
        )
        .await;
    let beamer = beamer["id"].as_str().unwrap().to_string();
    let lagerort = json!({ "lagerort": "Keller" });
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/inventar/{zelt}"),
            &cleo,
            Some(lagerort.clone())
        )
        .await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status(
            "POST",
            "/inventar",
            &cleo,
            Some(json!({ "conversationId": chat, "name": "Grill", "gruppe": true }))
        )
        .await,
        StatusCode::FORBIDDEN
    );
    p.vergeben(&chat, &inventar, &anna, &cleo).await;
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/inventar/{zelt}"),
            &cleo,
            Some(lagerort.clone())
        )
        .await,
        StatusCode::OK
    );
    assert_eq!(
        p.status(
            "POST",
            "/inventar",
            &cleo,
            Some(json!({ "conversationId": chat, "name": "Grill", "gruppe": true }))
        )
        .await,
        StatusCode::CREATED
    );
    // Fremdes Eigentum nicht, und Gruppeneigentum verschenkt sie nicht.
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/inventar/{beamer}"),
            &cleo,
            Some(lagerort)
        )
        .await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/inventar/{zelt}"),
            &cleo,
            Some(json!({ "besitzerId": cleo.id }))
        )
        .await,
        StatusCode::FORBIDDEN
    );

    // ---- Termine ---------------------------------------------------------------------
    let beginn = Utc::now() + Duration::days(10);
    let (status, t) = p
        .call(
            "POST",
            "/calendar/events",
            &anna,
            Some(
                json!({ "conversationId": chat, "title": "Sommerfest", "startsAt": beginn,
                         "endsAt": beginn + Duration::hours(3) }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{t}");
    let termin = t["id"]
        .as_str()
        .or(t["termin"]["id"].as_str())
        .unwrap()
        .to_string();
    let titel = json!({ "title": "Sommerfest 2027" });
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/calendar/events/{termin}"),
            &dora,
            Some(titel.clone())
        )
        .await,
        StatusCode::FORBIDDEN
    );
    p.vergeben(&chat, &termine, &anna, &dora).await;
    assert_eq!(
        p.status(
            "PATCH",
            &format!("/calendar/events/{termin}"),
            &dora,
            Some(titel)
        )
        .await,
        StatusCode::OK
    );
    // Löschen bleibt bei Ersteller und Admins.
    assert_eq!(
        p.status("DELETE", &format!("/calendar/events/{termin}"), &dora, None)
            .await,
        StatusCode::FORBIDDEN
    );
    // Abstimmung bestätigen: erst mit dem Amt.
    let (status, geplant) = p
        .call(
            "POST",
            "/calendar/planning",
            &bodo,
            Some(json!({ "conversationId": chat, "title": "Wann grillen?",
                         "slots": [{ "startsAt": beginn }, { "startsAt": beginn + Duration::days(1) }] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{geplant}");
    let geplant_id = geplant["id"]
        .as_str()
        .or(geplant["termin"]["id"].as_str())
        .unwrap()
        .to_string();
    let umfrage = geplant["pollId"]
        .as_str()
        .or(geplant["termin"]["pollId"].as_str())
        .unwrap();
    let option: Uuid = sqlx::query_scalar(
        "select id from poll_options where poll_id = $1 order by position limit 1",
    )
    .bind(Uuid::parse_str(umfrage).unwrap())
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    let bestaetigen = format!("/calendar/events/{geplant_id}/confirm");
    assert_eq!(
        p.status(
            "POST",
            &bestaetigen,
            &cleo,
            Some(json!({ "optionId": option }))
        )
        .await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status(
            "POST",
            &bestaetigen,
            &dora,
            Some(json!({ "optionId": option }))
        )
        .await,
        StatusCode::OK
    );

    // ---- Kein Rang: Bodo hat jetzt Kasse und Dienstplan, dazu alles Übrige --------
    for amt in [&schrift, &inventar, &termine, &vorsitz] {
        p.vergeben(&chat, amt, &anna, &bodo).await;
    }
    let (status, n) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &cleo,
            Some(json!({ "type": "text", "body": "Hallo" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let nachricht = n["id"].as_str().unwrap();
    let (status, n) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &anna,
            Some(json!({ "type": "text", "body": "Von der Besitzerin" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let von_anna = n["id"].as_str().unwrap();
    for (method, uri, body) in [
        (
            "DELETE",
            format!("/conversations/{chat}/members/{}", cleo.id),
            None,
        ),
        (
            "PATCH",
            format!("/conversations/{chat}/members/{}", cleo.id),
            Some(json!({ "role": "admin" })),
        ),
        ("DELETE", format!("/messages/{nachricht}?scope=all"), None),
        ("DELETE", format!("/messages/{von_anna}?scope=all"), None),
        (
            "PATCH",
            format!("/conversations/{chat}"),
            Some(json!({ "title": "Gekapert" })),
        ),
        ("PUT", format!("{basis}/{kasse}/inhaber/{}", cleo.id), None),
        (
            "POST",
            basis.clone(),
            Some(json!({ "name": "Kaiser", "emoji": "👑", "rechte": ["kasse"] })),
        ),
        (
            "DELETE",
            format!("{basis}/{kasse}/inhaber/{}", anna.id),
            None,
        ),
    ] {
        let status = p.status(method, &uri, &bodo, body).await;
        assert!(
            status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
            "{method} {uri}: {status}"
        );
    }
    let rolle: String = sqlx::query_scalar(
        "select role from conversation_members where conversation_id = $1 and user_id = $2",
    )
    .bind(Uuid::parse_str(&chat).unwrap())
    .bind(bodo.id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(rolle, "member");

    // ---- Eigene Ämter: Bündel per Häkchen, Änderung steht im Chat ----------------
    let theke = p
        .amt(
            &chat,
            &anna,
            json!({ "name": "Thekenwart", "emoji": "🍺", "rechte": ["termine", "inventar"] }),
        )
        .await;
    let (status, liste) = p
        .call(
            "PATCH",
            &format!("{basis}/{theke}"),
            &anna,
            Some(json!({ "rechte": ["inventar"] })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let theke_neu = liste["aemter"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == theke.as_str())
        .unwrap()
        .clone();
    assert_eq!(theke_neu["rechte"], json!(["inventar"]));

    // ---- Abgeben, entziehen, verlassen ------------------------------------------------
    assert_eq!(
        p.status(
            "DELETE",
            &format!("{basis}/{schrift}/inhaber/{}", cleo.id),
            &cleo,
            None
        )
        .await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        p.status("PUT", &protokoll, &cleo, Some(json!({ "text": "z" })))
            .await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status(
            "DELETE",
            &format!("{basis}/{termine}/inhaber/{}", dora.id),
            &anna,
            None
        )
        .await,
        StatusCode::NO_CONTENT
    );
    // Bodo verlässt den Chat: alle Ämter weg, die Kasse führt wieder Anna.
    assert_eq!(
        p.status(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", bodo.id),
            &bodo,
            None
        )
        .await,
        StatusCode::NO_CONTENT
    );
    let (_, liste) = p.call("GET", &basis, &anna, None).await;
    assert!(liste["aemter"]
        .as_array()
        .unwrap()
        .iter()
        .all(|a| !a["inhaber"].as_array().unwrap().contains(&json!(bodo.id))));
    let warte: i64 =
        sqlx::query_scalar("select count(*) from kasse_kassenwarte where conversation_id = $1")
            .bind(Uuid::parse_str(&chat).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(warte, 0);
    // Wer zurückkommt, hat kein Amt mehr.
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/members"),
            &anna,
            Some(json!({ "memberIds": [bodo.id] })),
        )
        .await;
    assert!(status.is_success());
    let (_, sicht) = p.call("GET", &format!("/kasse/{chat}"), &bodo, None).await;
    assert_eq!(sicht["rechte"]["verwalten"], false);

    // Auflösen eines Amts mit Inhabern steht im Chat.
    assert_eq!(
        p.status("DELETE", &format!("{basis}/{vorsitz}"), &anna, None)
            .await,
        StatusCode::NO_CONTENT
    );

    // ---- Jede Änderung steht als Systemzeile im Chat ------------------------------------
    let zeilen = p.systemzeilen(&chat).await;
    let hat = |art: &str, rumpf: &str, ziel: Option<Uuid>| {
        zeilen.iter().any(|(a, b, z)| {
            a == art && b == rumpf && ziel.is_none_or(|ziel| z.contains(&ziel.to_string()))
        })
    };
    assert!(
        hat("amt.vergeben", "💰 Kassenwart", Some(bodo.id)),
        "{zeilen:?}"
    );
    assert!(hat("amt.vergeben", "✍️ Schriftführer", Some(cleo.id)));
    assert!(hat("amt.abgegeben", "✍️ Schriftführer", None));
    assert!(hat("amt.entzogen", "📅 Terminverwaltung", Some(dora.id)));
    assert!(hat("amt.rechte", "🍺 Thekenwart", None));
    assert!(hat("amt.aufgeloest", "🎩 Vorsitz", Some(dora.id)));
    // Verlassen erzeugt keine eigene Amtszeile (die Austrittszeile genügt).
    assert!(!zeilen
        .iter()
        .any(|(a, _, z)| a == "amt.entzogen" && z.contains(&bodo.id.to_string())));
}

/* ---------- Migration 0108: Kassenwarte werden Amtsinhaber ---------------------- */

async fn schema_pool() -> Option<PgPool> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    let admin = PgPool::connect(&url).await.ok()?;
    sqlx::query("drop schema if exists aemtertest cascade")
        .execute(&admin)
        .await
        .ok()?;
    let _ = sqlx::query("create extension if not exists pg_trgm with schema public")
        .execute(&admin)
        .await;
    sqlx::query("create schema aemtertest")
        .execute(&admin)
        .await
        .ok()?;
    admin.close().await;
    let optionen: PgConnectOptions = url.parse().ok()?;
    PgPoolOptions::new()
        .max_connections(2)
        .connect_with(optionen.options([("search_path", "aemtertest,public")]))
        .await
        .ok()
}

#[tokio::test]
async fn kassenwarte_werden_inhaber_des_amts_und_die_migration_ist_wiederholbar() {
    let Some(pool) = schema_pool().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – Migrationstest übersprungen");
        return;
    };
    for migration in MIGRATOR.iter().filter(|m| m.version < 108) {
        sqlx::raw_sql(&migration.sql)
            .execute(&pool)
            .await
            .unwrap_or_else(|fehler| panic!("Migration {}: {fehler}", migration.version));
    }
    let mut leute = Vec::new();
    for name in ["anna", "bodo", "cleo"] {
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into users (id, username, display_name, password_hash, calendar_token)
             values ($1, $2, $2, 'x', $3)",
        )
        .bind(id)
        .bind(name)
        .bind(Uuid::now_v7().to_string())
        .execute(&pool)
        .await
        .unwrap();
        leute.push(id);
    }
    let (anna, bodo, cleo) = (leute[0], leute[1], leute[2]);
    let mut chats = Vec::new();
    for _ in 0..2 {
        let chat = Uuid::now_v7();
        sqlx::query("insert into conversations (id, type, created_by) values ($1, 'group', $2)")
            .bind(chat)
            .bind(anna)
            .execute(&pool)
            .await
            .unwrap();
        for (person, rolle) in [(anna, "owner"), (bodo, "member"), (cleo, "member")] {
            sqlx::query("insert into conversation_members (conversation_id, user_id, role) values ($1, $2, $3)")
                .bind(chat)
                .bind(person)
                .bind(rolle)
                .execute(&pool)
                .await
                .unwrap();
        }
        chats.push(chat);
    }
    // Altbestand: im ersten Chat zwei Kassenwarte, im zweiten keiner.
    for person in [bodo, cleo] {
        sqlx::query("insert into kasse_kassenwarte (conversation_id, user_id) values ($1, $2)")
            .bind(chats[0])
            .bind(person)
            .execute(&pool)
            .await
            .unwrap();
    }

    let m108 = MIGRATOR
        .iter()
        .find(|m| m.version == 108)
        .expect("Migration 0108 fehlt");
    sqlx::raw_sql(&m108.sql)
        .execute(&pool)
        .await
        .expect("erster Lauf");
    sqlx::raw_sql(&m108.sql)
        .execute(&pool)
        .await
        .expect("zweiter Lauf");

    let aemter: Vec<(Uuid, String, String, Vec<String>)> = sqlx::query_as(
        "select conversation_id, vorlage, name, rechte from aemter order by conversation_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        aemter,
        vec![(
            chats[0],
            "kassenwart".into(),
            "Kassenwart".into(),
            vec!["kasse".to_string()]
        )]
    );
    let inhaber: Vec<Uuid> = sqlx::query_scalar("select user_id from amt_inhaber order by user_id")
        .fetch_all(&pool)
        .await
        .unwrap();
    let mut erwartet = vec![bodo, cleo];
    erwartet.sort();
    assert_eq!(inhaber, erwartet);
    // Die Sicht gleichen Namens liefert dasselbe wie früher die Tabelle.
    let sicht: Vec<Uuid> = sqlx::query_scalar(
        "select user_id from kasse_kassenwarte where conversation_id = $1 order by user_id",
    )
    .bind(chats[0])
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(sicht, erwartet);
    let recht: bool = sqlx::query_scalar("select hat_amtsrecht($1, $2, 'kasse')")
        .bind(chats[0])
        .bind(bodo)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(recht);
    // Wer geht, ist kein Kassenwart mehr.
    sqlx::query("delete from conversation_members where conversation_id = $1 and user_id = $2")
        .bind(chats[0])
        .bind(bodo)
        .execute(&pool)
        .await
        .unwrap();
    let sicht: Vec<Uuid> =
        sqlx::query_scalar("select user_id from kasse_kassenwarte where conversation_id = $1")
            .bind(chats[0])
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(sicht, vec![cleo]);
    // Belege sieht ein Kassenwart weiter (anhang_gruende liest die Sicht).
    let _: Vec<(String,)> = sqlx::query_as("select art from anhang_gruende($1, $2)")
        .bind(Uuid::now_v7())
        .bind(cleo)
        .fetch_all(&pool)
        .await
        .unwrap();

    pool.close().await;
}
