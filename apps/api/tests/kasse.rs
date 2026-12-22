//! Mitgliedsbeiträge und Kasse: Rechte, Sichtbarkeit (serverseitig),
//! Melden/Bestätigen, Teil- und Vorauszahlung, Erinnerung genau einmal,
//! Belege im Kassenbuch und „aus der Kasse bezahlt“.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
use initiative_api::services::kasse;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

struct Probe {
    router: Router,
    state: AppState,
    push: Mitschnitt,
}

impl Drop for Probe {
    fn drop(&mut self) {
        let vorrat = self.state.pool.clone();
        tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(vorrat.close()));
    }
}

#[derive(Clone)]
struct Konto {
    token: String,
    id: Uuid,
}

impl Probe {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        token: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {token}"));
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
                &a.token,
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

    fn pushes_an(&self, wer: Uuid) -> Vec<String> {
        self.push
            .lock()
            .unwrap()
            .iter()
            .filter(|(id, _)| *id == wer)
            .map(|(_, p)| p.body.clone())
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
        format!("./.data/kasse-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    let push = state.push.mitschneiden();
    Some(Probe {
        router: app::build(state.clone()),
        state,
        push,
    })
}

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
}

/// Der Erste des Monats `n` Monate vor heute (deutsche Zeit) als Text.
async fn monatsanfang_vor(p: &Probe, n: i32) -> String {
    let tag: chrono::NaiveDate = sqlx::query_scalar(
        "select (date_trunc('month', now() at time zone 'Europe/Berlin')
                 - make_interval(months => $1))::date",
    )
    .bind(n)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    tag.to_string()
}

async fn heute(p: &Probe) -> chrono::NaiveDate {
    let mut conn = p.state.pool.acquire().await.unwrap();
    kasse::heute(&mut conn).await.unwrap()
}

/// Eine Monatsregel über 10 € ab dem Monat vor zwei Monaten.
async fn monatsregel(p: &Probe, chat: &str, a: &Konto) -> (String, String) {
    let beginn = monatsanfang_vor(p, 2).await;
    let (status, regel) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/regeln"),
            &a.token,
            Some(
                json!({ "name": "Mitgliedsbeitrag", "betragCents": 1000, "currency": "EUR",
                         "periode": "monat", "beginn": beginn, "faelligTag": 1 }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{regel}");
    (regel["id"].as_str().unwrap().to_string(), beginn)
}

fn konto_von<'a>(uebersicht: &'a Value, wer: &Konto) -> Option<&'a Value> {
    uebersicht["konten"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["userId"] == json!(wer.id))
}

#[tokio::test(flavor = "multi_thread")]
async fn rechte_und_sichtbarkeit() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ka{n}")).await;
    let b = p.konto(&format!("kb{n}")).await;
    let c = p.konto(&format!("kc{n}")).await;
    let d = p.konto(&format!("kd{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;

    // Wer nicht im Chat ist, sieht nichts.
    let (status, _) = p
        .call("GET", &format!("/kasse/{chat}"), &d.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Mitglieder legen keine Regel an.
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/regeln"),
            &b.token,
            Some(json!({ "betragCents": 500 })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Im Direktchat gibt es keine Kasse.
    let (_, direkt) = p
        .call(
            "POST",
            "/conversations",
            &a.token,
            Some(json!({ "type": "direct", "memberIds": [b.id] })),
        )
        .await;
    let (status, _) = p
        .call(
            "GET",
            &format!("/kasse/{}", direkt["id"].as_str().unwrap()),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (regel, beginn) = monatsregel(&p, &chat, &a).await;
    let bis = monatsanfang_vor(&p, 0).await;
    // Der Kassenwart (hier: Admin) erfasst „B hat für drei Monate bezahlt“.
    let (status, zahlung) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/zahlungen"),
            &a.token,
            Some(
                json!({ "regelId": regel, "userId": b.id, "betragCents": 3000,
                         "methode": "ueberweisung", "vonPeriode": beginn, "bisPeriode": bis }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{zahlung}");
    assert_eq!(zahlung["status"], "bestaetigt");

    // B sieht nur sein eigenes Konto – bezahlt bis Ende dieses Monats.
    let (status, sicht) = p
        .call("GET", &format!("/kasse/{chat}"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sicht["rechte"]["siehtAlle"], false);
    assert_eq!(sicht["konten"].as_array().unwrap().len(), 1);
    assert!(sicht["summen"].as_array().unwrap().is_empty());
    let eigen = konto_von(&sicht, &b).unwrap();
    let ende_monat: chrono::NaiveDate = sqlx::query_scalar(
        "select (date_trunc('month', now() at time zone 'Europe/Berlin')
                 + interval '1 month' - interval '1 day')::date",
    )
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(
        eigen["regeln"][0]["bezahltBis"],
        json!(ende_monat.to_string())
    );
    assert_eq!(eigen["regeln"][0]["offenCents"], 0);
    // Fremde Zahlungen und die fremde CSV: nein.
    let (status, _) = p
        .call(
            "GET",
            &format!("/kasse/{chat}/zahlungen?userId={}", c.id),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call("GET", &format!("/kasse/{chat}/zahlungen"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);

    // C sieht im Kassenbuch die Einnahme, aber nicht, von wem.
    let (status, buch) = p
        .call("GET", &format!("/kasse/{chat}/buchungen"), &c.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(buch["items"][0]["kategorie"], "beitrag");
    assert_eq!(buch["items"][0]["personId"], Value::Null);
    assert_eq!(buch["salden"][0]["saldoCents"], 3000);
    // A (Admin) sieht alle drei Konten und C mit 30 € offen.
    let (_, alle) = p
        .call("GET", &format!("/kasse/{chat}"), &a.token, None)
        .await;
    assert_eq!(alle["konten"].as_array().unwrap().len(), 3);
    assert_eq!(konto_von(&alle, &c).unwrap()["offen"][0]["cents"], 3000);
    assert!(!alle["summen"].as_array().unwrap().is_empty());

    // Einstellung „Mitglieder sehen, wer bezahlt hat“ – nur Verwaltende.
    let einst = json!({ "mitgliederSehenStatus": true, "kassenbuchFuerMitglieder": false,
                        "erinnernTage": null });
    let (status, _) = p
        .call(
            "PUT",
            &format!("/kasse/{chat}/einstellungen"),
            &b.token,
            Some(einst.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "PUT",
            &format!("/kasse/{chat}/einstellungen"),
            &a.token,
            Some(einst),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, sicht) = p
        .call("GET", &format!("/kasse/{chat}"), &b.token, None)
        .await;
    assert_eq!(sicht["konten"].as_array().unwrap().len(), 3);
    let (status, _) = p
        .call("GET", &format!("/kasse/{chat}/buchungen"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Kassenwart ernennen: nur Admins. Danach verwaltet C.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/kasse/{chat}/kassenwarte/{}", c.id),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "PUT",
            &format!("/kasse/{chat}/kassenwarte/{}", c.id),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, sicht) = p
        .call("GET", &format!("/kasse/{chat}"), &c.token, None)
        .await;
    assert_eq!(sicht["rechte"]["verwalten"], true);
    assert_eq!(sicht["rechte"]["admin"], false);
    let (status, _) = p
        .call(
            "PUT",
            &format!("/kasse/{chat}/regeln/{regel}/mitglieder/{}", b.id),
            &c.token,
            Some(json!({ "art": "ermaessigt", "betragCents": 500 })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // Ermäßigt: B hat jetzt Guthaben bzw. ist weit voraus bezahlt.
    let (_, sicht) = p
        .call("GET", &format!("/kasse/{chat}"), &b.token, None)
        .await;
    let eigen = konto_von(&sicht, &b).unwrap();
    assert_eq!(eigen["regeln"][0]["betragCents"], 500);
    assert_eq!(eigen["regeln"][0]["offenCents"], 0);

    // CSV: Mitglied ohne Sicht auf alle bekommt nur sich selbst.
    let einst = json!({ "mitgliederSehenStatus": false, "kassenbuchFuerMitglieder": true,
                        "erinnernTage": null });
    p.call(
        "PUT",
        &format!("/kasse/{chat}/einstellungen"),
        &a.token,
        Some(einst),
    )
    .await;
    let request = Request::builder()
        .uri(format!("/api/v1/kasse/{chat}/export?was=konten"))
        .header("authorization", format!("Bearer {}", b.token))
        .body(Body::empty())
        .unwrap();
    let antwort = p.router.clone().oneshot(request).await.unwrap();
    assert_eq!(antwort.status(), StatusCode::OK);
    let text = String::from_utf8(
        antwort
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec(),
    )
    .unwrap();
    assert_eq!(text.lines().count(), 2, "{text}");
    assert!(text.contains(&format!("kb{n}")));

    // Ein unbekanntes `was` landet nicht im Dateinamen des Kopfes.
    let request = Request::builder()
        .uri(format!(
            "/api/v1/kasse/{chat}/export?was=x%22%3B%20filename%3Dboese.html"
        ))
        .header("authorization", format!("Bearer {}", b.token))
        .body(Body::empty())
        .unwrap();
    let antwort = p.router.clone().oneshot(request).await.unwrap();
    assert_eq!(antwort.status(), StatusCode::OK);
    let kopf = antwort
        .headers()
        .get("content-disposition")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(
        kopf.starts_with("attachment; filename=\"kasse-konten-"),
        "{kopf}"
    );
    assert!(!kopf.contains("boese"), "{kopf}");
}

#[tokio::test(flavor = "multi_thread")]
async fn melden_bestaetigen_teilzahlung() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ma{n}")).await;
    let b = p.konto(&format!("mb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let (regel, _) = monatsregel(&p, &chat, &a).await;

    // B meldet 15 € – zählt noch nicht.
    let (status, meldung) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/zahlungen"),
            &b.token,
            Some(json!({ "regelId": regel, "betragCents": 1500, "methode": "paypal" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{meldung}");
    assert_eq!(meldung["status"], "gemeldet");
    // Für andere melden geht nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/zahlungen"),
            &b.token,
            Some(json!({ "regelId": regel, "userId": a.id, "betragCents": 100 })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (_, sicht) = p
        .call("GET", &format!("/kasse/{chat}"), &b.token, None)
        .await;
    assert_eq!(
        konto_von(&sicht, &b).unwrap()["regeln"][0]["offenCents"],
        3000
    );
    assert_eq!(sicht["meldungen"].as_array().unwrap().len(), 1);
    assert!(p
        .pushes_an(a.id)
        .iter()
        .any(|t| t.contains("meldet") && t.contains("15,00")));
    // B bestätigt nicht selbst.
    let id = meldung["id"].as_str().unwrap();
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/zahlungen/{id}/bestaetigen"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/zahlungen/{id}/bestaetigen"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    // Zweimal bestätigt bucht einmal.
    p.call(
        "POST",
        &format!("/kasse/{chat}/zahlungen/{id}/bestaetigen"),
        &a.token,
        None,
    )
    .await;
    let (_, buch) = p
        .call("GET", &format!("/kasse/{chat}/buchungen"), &a.token, None)
        .await;
    assert_eq!(buch["items"].as_array().unwrap().len(), 1);
    assert_eq!(buch["items"][0]["personId"], json!(b.id));

    let (_, sicht) = p
        .call("GET", &format!("/kasse/{chat}"), &b.token, None)
        .await;
    let k = &konto_von(&sicht, &b).unwrap()["regeln"][0];
    assert_eq!(k["offenCents"], 1500);
    assert_eq!(k["zeitraeume"][1]["status"], "teilweise");
    // Eine bestätigte Zahlung löscht B nicht mehr.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/kasse/{chat}/zahlungen/{id}"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Die Beitragsbuchung löscht man an der Zahlung, nicht im Kassenbuch.
    let buchung = buch["items"][0]["id"].as_str().unwrap();
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/kasse/{chat}/buchungen/{buchung}"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/kasse/{chat}/zahlungen/{id}"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, buch) = p
        .call("GET", &format!("/kasse/{chat}/buchungen"), &a.token, None)
        .await;
    assert!(buch["items"].as_array().unwrap().is_empty());

    // Vorauszahlung: 12 Monate auf einmal, bezahlt bis weit in die Zukunft.
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/zahlungen"),
            &a.token,
            Some(json!({ "regelId": regel, "userId": b.id, "betragCents": 12000 })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let (_, sicht) = p
        .call("GET", &format!("/kasse/{chat}"), &b.token, None)
        .await;
    let k = &konto_von(&sicht, &b).unwrap()["regeln"][0];
    assert_eq!(k["offenCents"], 0);
    let bis: chrono::NaiveDate = k["bezahltBis"].as_str().unwrap().parse().unwrap();
    assert!(bis > heute(&p).await + chrono::Duration::days(200), "{bis}");
}

#[tokio::test(flavor = "multi_thread")]
async fn erinnerung_genau_einmal() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ea{n}")).await;
    let b = p.konto(&format!("eb{n}")).await;
    let c = p.konto(&format!("ec{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let (regel, _) = monatsregel(&p, &chat, &a).await;
    // C ist befreit, A zahlt alles: Erinnert wird nur B.
    p.call(
        "PUT",
        &format!("/kasse/{chat}/regeln/{regel}/mitglieder/{}", c.id),
        &a.token,
        Some(json!({ "art": "befreit" })),
    )
    .await;
    p.call(
        "POST",
        &format!("/kasse/{chat}/zahlungen"),
        &a.token,
        Some(json!({ "regelId": regel, "betragCents": 5000 })),
    )
    .await;
    // Erst ohne Erinnerung: nichts.
    let tag = heute(&p).await + chrono::Duration::days(20);
    kasse::durchgang(&p.state, tag).await.unwrap();
    assert!(p.pushes_an(b.id).iter().all(|t| !t.contains("offen")));

    let (status, _) = p
        .call(
            "PUT",
            &format!("/kasse/{chat}/einstellungen"),
            &a.token,
            Some(
                json!({ "mitgliederSehenStatus": false, "kassenbuchFuerMitglieder": true,
                         "erinnernTage": 3, "erinnernMail": true }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    kasse::durchgang(&p.state, tag).await.unwrap();
    let anzahl = |wer: Uuid| {
        p.pushes_an(wer)
            .iter()
            .filter(|t| t.contains("Beitrag ist offen"))
            .count()
    };
    assert_eq!(anzahl(b.id), 1);
    assert_eq!(anzahl(a.id), 0);
    assert_eq!(anzahl(c.id), 0);
    // Derselbe Tag noch einmal (zweite Instanz, nächster Takt): nichts Neues.
    kasse::durchgang(&p.state, tag).await.unwrap();
    assert_eq!(anzahl(b.id), 1);
    let stufen: i64 = sqlx::query_scalar(
        "select count(*) from beitrag_erinnert where regel_id = $1::uuid and user_id = $2",
    )
    .bind(&regel)
    .bind(b.id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert!(stufen >= 1);

    // {offene_beitraege} verrät ohne Freigabe keine Namen.
    let mut conn = p.state.pool.acquire().await.unwrap();
    let text = kasse::offene_beitraege_text(&mut conn, chat.parse().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert!(text.starts_with("1 Mitglied hat offene Beiträge"), "{text}");
    assert!(!text.contains(&format!("eb{n}")));
}

#[tokio::test(flavor = "multi_thread")]
async fn kassenbuch_belege_und_ausgaben() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ba{n}")).await;
    let b = p.konto(&format!("bb{n}")).await;
    let d = p.konto(&format!("bd{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;

    let anhang = |wem: Uuid| {
        let pool = p.state.pool.clone();
        async move {
            let id = Uuid::now_v7();
            sqlx::query(
                "insert into attachments (id, uploader_id, kind, mime, size, storage_key, status)
                 values ($1, $2, 'file', 'application/pdf', 10, $3, 'ready')",
            )
            .bind(id)
            .bind(wem)
            .bind(format!("probe/kasse/{id}.pdf"))
            .execute(&pool)
            .await
            .unwrap();
            id
        }
    };
    let beleg = anhang(a.id).await;
    let fremd = anhang(b.id).await;
    let darf = |id: Uuid, wer: Uuid| {
        let pool = p.state.pool.clone();
        async move {
            sqlx::query_scalar::<_, bool>("select darf_anhang_sehen($1, $2)")
                .bind(id)
                .bind(wer)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    assert!(!darf(beleg, b.id).await);

    // Fremder Beleg: nein.
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/buchungen"),
            &a.token,
            Some(
                json!({ "kategorie": "ausgabe", "betragCents": 1999, "titel": "Kaffee",
                         "belegId": fremd }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/buchungen"),
            &a.token,
            Some(
                json!({ "kategorie": "spende", "betragCents": 5000, "titel": "Spende Sommerfest" }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/buchungen"),
            &a.token,
            Some(
                json!({ "kategorie": "ausgabe", "betragCents": 1999, "titel": "Kaffee",
                         "belegId": beleg }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    // Mitglieder buchen nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/buchungen"),
            &b.token,
            Some(json!({ "kategorie": "spende", "betragCents": 100, "titel": "x" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Der Beleg ist für Mitglieder sichtbar, für Fremde nicht – und wieder
    // nicht, wenn das Kassenbuch nur für Verwaltende ist.
    assert!(darf(beleg, b.id).await);
    assert!(!darf(beleg, d.id).await);
    p.call(
        "PUT",
        &format!("/kasse/{chat}/einstellungen"),
        &a.token,
        Some(
            json!({ "mitgliederSehenStatus": false, "kassenbuchFuerMitglieder": false,
                     "erinnernTage": null }),
        ),
    )
    .await;
    assert!(!darf(beleg, b.id).await);
    let grund = initiative_api::services::zugriff::anhang(&p.state.pool, beleg, a.id)
        .await
        .unwrap();
    assert!(grund.grund.erlaubt());

    // „Aus der Kasse bezahlt“: eine Ausgabe des Chats, nur einmal.
    let (status, ausgabe) = p
        .call(
            "POST",
            "/expenses",
            &a.token,
            Some(
                json!({ "conversationId": chat, "title": "Grillkohle", "amountCents": 2500,
                         "currency": "CHF", "shares": [{ "userId": a.id }, { "userId": b.id }],
                         "visibility": "conversation" }),
            ),
        )
        .await;
    assert!(status.is_success(), "{status} {ausgabe}");
    let body = json!({ "expenseId": ausgabe["id"] });
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/buchungen"),
            &a.token,
            Some(body.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, _) = p
        .call(
            "POST",
            &format!("/kasse/{chat}/buchungen"),
            &a.token,
            Some(body),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    let (_, buch) = p
        .call("GET", &format!("/kasse/{chat}/buchungen"), &a.token, None)
        .await;
    let salden = buch["salden"].as_array().unwrap();
    let saldo = |code: &str| {
        salden
            .iter()
            .find(|s| s["currency"] == code)
            .map(|s| s["saldoCents"].as_i64().unwrap())
    };
    assert_eq!(saldo("EUR"), Some(5000 - 1999));
    assert_eq!(saldo("CHF"), Some(-2500));
    assert_eq!(buch["items"][0]["kategorie"], "ausgabe");
}
