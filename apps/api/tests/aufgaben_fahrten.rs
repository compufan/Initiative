//! Aufgaben (Rechte, Übernehmen, Abhaken, Erinnern, Überfällig) und
//! Mitfahrgelegenheiten (Rechte, Plätze unter Gleichzeitigkeit, Aufräumen).

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
use initiative_api::services::aufgaben;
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
        format!("./.data/aufgaben-{}", Uuid::now_v7().simple()),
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

#[tokio::test(flavor = "multi_thread")]
async fn aufgaben_rechte_uebernehmen_abhaken() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ta{n}")).await;
    let b = p.konto(&format!("tb{n}")).await;
    let c = p.konto(&format!("tc{n}")).await;
    let d = p.konto(&format!("td{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;

    // Zuständig nur Mitglieder.
    let (status, _) = p
        .call(
            "POST",
            "/aufgaben",
            &a.token,
            Some(json!({ "conversationId": chat, "titel": "Nope", "zustaendig": [d.id] })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Wer nicht im Chat ist, legt nichts an.
    let (status, _) = p
        .call(
            "POST",
            "/aufgaben",
            &d.token,
            Some(json!({ "conversationId": chat, "titel": "Fremd" })),
        )
        .await;
    assert!(
        status == StatusCode::NOT_FOUND || status == StatusCode::FORBIDDEN,
        "{status}"
    );

    let frist = chrono::Utc::now() + chrono::Duration::days(2);
    let (status, aufgabe) = p
        .call(
            "POST",
            "/aufgaben",
            &a.token,
            Some(json!({ "conversationId": chat, "titel": "Getränke kaufen",
                          "zustaendig": [b.id], "frist": frist, "prioritaet": 3 })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{aufgabe}");
    let id = aufgabe["id"].as_str().unwrap().to_string();
    assert_eq!(aufgabe["zustaendig"], json!([b.id]));
    assert!(aufgabe["messageId"].is_string());
    // Die Karte steht im Chat.
    let (_, verlauf) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/messages"),
            &c.token,
            None,
        )
        .await;
    assert!(verlauf["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["type"] == "aufgabe" && m["metadata"]["aufgabeId"] == json!(id)));
    // Zuständige bekommen eine Mitteilung, sonst niemand.
    assert!(p
        .pushes_an(b.id)
        .iter()
        .any(|t| t.contains("Getränke kaufen")));
    assert!(p.pushes_an(c.id).is_empty());

    // Nicht-Mitglieder sehen nichts.
    for (m, uri, body) in [
        ("GET", format!("/aufgaben/{id}"), None),
        ("GET", format!("/conversations/{chat}/aufgaben"), None),
        (
            "PATCH",
            format!("/aufgaben/{id}"),
            Some(json!({ "titel": "x" })),
        ),
        ("POST", format!("/aufgaben/{id}/erledigt"), None),
        ("POST", format!("/aufgaben/{id}/uebernehmen"), None),
        ("DELETE", format!("/aufgaben/{id}"), None),
    ] {
        let (status, _) = p.call(m, &uri, &d.token, body).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{m} {uri}");
    }
    let (_, meine) = p.call("GET", "/aufgaben/meine", &d.token, None).await;
    assert_eq!(meine["items"], json!([]));

    // Ein Mitglied, das nicht zuständig ist: weder abhaken noch übernehmen.
    let (status, _) = p
        .call("POST", &format!("/aufgaben/{id}/erledigt"), &c.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/aufgaben/{id}/uebernehmen"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Die Zuständige hakt ab – wer und wann steht dran; der Ersteller erfährt es.
    let (status, erledigt) = p
        .call("POST", &format!("/aufgaben/{id}/erledigt"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(erledigt["erledigtVon"], json!(b.id));
    assert!(erledigt["erledigtAt"].is_string());
    assert!(p.pushes_an(a.id).iter().any(|t| t.contains("erledigt")));
    let (_, offen) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/aufgaben?status=offen"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(offen["items"], json!([]));
    let (_, wieder) = p
        .call("POST", &format!("/aufgaben/{id}/oeffnen"), &b.token, None)
        .await;
    assert!(wieder["erledigtAt"].is_null());

    // Löschen: nicht die Zuständige, nur Ersteller/Admins.
    let (status, _) = p
        .call("DELETE", &format!("/aufgaben/{id}"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // „Wer will“: der Erste übernimmt, der Zweite nicht mehr.
    let (_, frei) = p
        .call(
            "POST",
            "/aufgaben",
            &a.token,
            Some(json!({ "conversationId": chat, "titel": "Kuchen backen", "werWill": true })),
        )
        .await;
    let frei_id = frei["id"].as_str().unwrap().to_string();
    let (status, uebernommen) = p
        .call(
            "POST",
            &format!("/aufgaben/{frei_id}/uebernehmen"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(uebernommen["zustaendig"], json!([c.id]));
    assert_eq!(uebernommen["werWill"], json!(false));
    let (status, _) = p
        .call(
            "POST",
            &format!("/aufgaben/{frei_id}/uebernehmen"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, meine) = p.call("GET", "/aufgaben/meine", &c.token, None).await;
    assert_eq!(meine["items"].as_array().unwrap().len(), 1);
    let (_, gefiltert) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/aufgaben?meine=true"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(gefiltert["items"].as_array().unwrap().len(), 1);
    assert_eq!(gefiltert["items"][0]["id"], json!(id));

    let (status, _) = p
        .call("DELETE", &format!("/aufgaben/{id}"), &a.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = p
        .call("GET", &format!("/aufgaben/{id}"), &a.token, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread")]
async fn aufgaben_erinnern_und_ueberfaellig() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ea{n}")).await;
    let b = p.konto(&format!("eb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let jetzt = chrono::Utc::now();
    let frist = jetzt + chrono::Duration::hours(2);
    let (status, aufgabe) = p
        .call(
            "POST",
            "/aufgaben",
            &a.token,
            Some(json!({ "conversationId": chat, "titel": "Hallenschlüssel",
                          "zustaendig": [b.id], "frist": frist, "erinnernMin": 60 })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{aufgabe}");
    let id: Uuid = aufgabe["id"].as_str().unwrap().parse().unwrap();
    let erinnert = |p: &Probe| {
        p.pushes_an(b.id)
            .iter()
            .filter(|t| t.starts_with("Erinnerung: „Hallenschlüssel“"))
            .count()
    };

    // Vor dem Zeitpunkt: nichts.
    aufgaben::durchgang(&p.state, jetzt + chrono::Duration::minutes(30))
        .await
        .unwrap();
    assert_eq!(erinnert(&p), 0);
    // Zeitpunkt erreicht: genau einmal, auch beim zweiten Takt.
    aufgaben::durchgang(&p.state, jetzt + chrono::Duration::minutes(61))
        .await
        .unwrap();
    aufgaben::durchgang(&p.state, jetzt + chrono::Duration::minutes(62))
        .await
        .unwrap();
    assert_eq!(erinnert(&p), 1);
    let gemerkt: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("select erinnert_fuer from aufgaben where id = $1")
            .bind(id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(gemerkt.is_some());

    // Überfällig: einmal, an Zuständige und Ersteller.
    let ueberfaellig = |p: &Probe, wer: Uuid| {
        p.pushes_an(wer)
            .iter()
            .filter(|t| t.contains("Überfällig: „Hallenschlüssel“"))
            .count()
    };
    aufgaben::durchgang(&p.state, jetzt + chrono::Duration::minutes(121))
        .await
        .unwrap();
    aufgaben::durchgang(&p.state, jetzt + chrono::Duration::minutes(125))
        .await
        .unwrap();
    assert_eq!(ueberfaellig(&p, b.id), 1);
    assert_eq!(ueberfaellig(&p, a.id), 1);

    // Frist verschoben: erneut erinnert und erneut überfällig.
    let neu = jetzt + chrono::Duration::hours(5);
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/aufgaben/{id}"),
            &b.token,
            Some(json!({ "frist": neu })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    aufgaben::durchgang(&p.state, jetzt + chrono::Duration::minutes(245))
        .await
        .unwrap();
    assert_eq!(erinnert(&p), 2);

    // Erledigt: kein Überfällig mehr.
    p.call("POST", &format!("/aufgaben/{id}/erledigt"), &b.token, None)
        .await;
    aufgaben::durchgang(&p.state, jetzt + chrono::Duration::minutes(305))
        .await
        .unwrap();
    assert_eq!(ueberfaellig(&p, b.id), 1);
}

async fn termin(p: &Probe, von: &Konto, chat: &str, gaeste: &[&Konto]) -> String {
    let beginn = chrono::Utc::now() + chrono::Duration::days(3);
    let (status, t) = p
        .call(
            "POST",
            "/calendar/events",
            &von.token,
            Some(json!({
                "conversationId": chat,
                "title": "Ausflug",
                "startsAt": beginn,
                "endsAt": beginn + chrono::Duration::hours(2),
                "attendeeIds": gaeste.iter().map(|k| k.id).collect::<Vec<_>>(),
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{t}");
    t["id"].as_str().unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn aufgabe_am_termin_und_frist_vom_termin() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("aa{n}")).await;
    let b = p.konto(&format!("ab{n}")).await;
    let c = p.konto(&format!("ac{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let t = termin(&p, &a, &chat, &[&b]).await;
    // Die Gruppe lädt alle ein – c wird ausgeladen.
    p.call(
        "DELETE",
        &format!("/calendar/events/{t}/attendees/{}", c.id),
        &a.token,
        None,
    )
    .await;
    // c ist nicht eingeladen: kann nicht an den Termin binden.
    let (status, _) = p
        .call(
            "POST",
            "/aufgaben",
            &c.token,
            Some(json!({ "conversationId": chat, "titel": "x", "eventId": t })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, aufgabe) = p
        .call(
            "POST",
            "/aufgaben",
            &b.token,
            Some(json!({ "conversationId": chat, "titel": "Grill mitbringen", "eventId": t })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{aufgabe}");
    assert!(aufgabe["frist"].is_string(), "Frist = Beginn des Termins");
    assert_eq!(aufgabe["eventTitel"], "Ausflug");
    let (_, am) = p
        .call(
            "GET",
            &format!("/calendar/events/{t}/aufgaben"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(am["items"].as_array().unwrap().len(), 1);
    let (status, _) = p
        .call(
            "GET",
            &format!("/calendar/events/{t}/aufgaben"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // c sieht die Aufgabe im Chat, den Titel des Termins aber nicht.
    let id = aufgabe["id"].as_str().unwrap();
    let (_, fuer_c) = p
        .call("GET", &format!("/aufgaben/{id}"), &c.token, None)
        .await;
    assert_eq!(fuer_c["eventTitel"], "Termin");
    let (_, liste_c) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/aufgaben"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(liste_c["items"][0]["eventTitel"], "Termin");
    let (_, fuer_a) = p
        .call("GET", &format!("/aufgaben/{id}"), &a.token, None)
        .await;
    assert_eq!(fuer_a["eventTitel"], "Ausflug");
    // Termin gelöscht: Aufgabe bleibt, Bindung weg.
    let (status, _) = p
        .call("DELETE", &format!("/calendar/events/{t}"), &a.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, danach) = p
        .call(
            "GET",
            &format!("/aufgaben/{}", aufgabe["id"].as_str().unwrap()),
            &b.token,
            None,
        )
        .await;
    assert!(danach["eventId"].is_null());
}

#[tokio::test(flavor = "multi_thread")]
async fn aendern_verliert_kein_uebernehmen() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("la{n}")).await;
    let b = p.konto(&format!("lb{n}")).await;
    let c = p.konto(&format!("lc{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let neu = |titel: &str| json!({ "conversationId": chat, "titel": titel, "werWill": true });

    // Gleichzeitig: a ändert nur den Titel, b übernimmt. Beides bleibt.
    for runde in 0..8 {
        let (_, x) = p
            .call("POST", "/aufgaben", &a.token, Some(neu("Kuchen")))
            .await;
        let id = x["id"].as_str().unwrap().to_string();
        let titel = format!("Kuchen {runde}");
        let (pfad, uebernehmen) = (
            format!("/aufgaben/{id}"),
            format!("/aufgaben/{id}/uebernehmen"),
        );
        let ((s1, _), (s2, _)) = tokio::join!(
            p.call("PATCH", &pfad, &a.token, Some(json!({ "titel": titel }))),
            p.call("POST", &uebernehmen, &b.token, None),
        );
        assert_eq!((s1, s2), (StatusCode::OK, StatusCode::OK));
        let (_, jetzt) = p
            .call("GET", &format!("/aufgaben/{id}"), &a.token, None)
            .await;
        assert_eq!(jetzt["titel"], titel.as_str());
        assert_eq!(jetzt["zustaendig"], json!([b.id]), "{jetzt}");
        assert_eq!(jetzt["werWill"], false, "{jetzt}");
    }

    // Wer eine veraltete Fassung speichert, überschreibt nichts: 409.
    let (_, x) = p
        .call("POST", "/aufgaben", &a.token, Some(neu("Saal")))
        .await;
    let id = x["id"].as_str().unwrap().to_string();
    let stand = x["updatedAt"].clone();
    let (status, _) = p
        .call(
            "POST",
            &format!("/aufgaben/{id}/uebernehmen"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/aufgaben/{id}"),
            &a.token,
            Some(json!({ "zustaendig": [c.id], "stand": stand })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, jetzt) = p
        .call("GET", &format!("/aufgaben/{id}"), &a.token, None)
        .await;
    assert_eq!(jetzt["zustaendig"], json!([b.id]));
    // Mit dem aktuellen Stand geht es.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/aufgaben/{id}"),
            &a.token,
            Some(json!({ "zustaendig": [c.id], "stand": jetzt["updatedAt"] })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread")]
async fn fahrten_plaetze_rechte_und_aufraeumen() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("fa{n}")).await;
    let fahrer = p.konto(&format!("fb{n}")).await;
    let mut gaeste = Vec::new();
    for i in 0..5 {
        gaeste.push(p.konto(&format!("f{i}{n}")).await);
    }
    let fremd = p.konto(&format!("fx{n}")).await;
    let mut alle: Vec<&Konto> = vec![&fahrer];
    alle.extend(gaeste.iter());
    let chat = p.gruppe(&a, &alle).await;
    let t = termin(&p, &a, &chat, &alle).await;

    // Nicht eingeladen: nichts zu sehen, nichts einzutragen.
    let (status, _) = p
        .call(
            "GET",
            &format!("/calendar/events/{t}/fahrten"),
            &fremd.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = p
        .call(
            "POST",
            &format!("/calendar/events/{t}/fahrten"),
            &fremd.token,
            Some(json!({ "art": "angebot", "plaetze": 3 })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Angebot mit zwei Plätzen, automatisch bestätigt.
    let (status, liste) = p
        .call(
            "POST",
            &format!("/calendar/events/{t}/fahrten"),
            &fahrer.token,
            Some(json!({ "art": "angebot", "plaetze": 2, "ort": "Bahnhof", "autoBestaetigen": true })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{liste}");
    let fahrt = liste["angebote"][0]["id"].as_str().unwrap().to_string();
    let (status, _) = p
        .call(
            "POST",
            &format!("/calendar/events/{t}/fahrten"),
            &fahrer.token,
            Some(json!({ "art": "angebot", "plaetze": 2 })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "ein Angebot je Person");
    let (status, _) = p
        .call(
            "POST",
            &format!("/fahrten/{fahrt}/anfragen"),
            &fremd.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Fünf fragen gleichzeitig: genau zwei bekommen einen Platz.
    let mut laeufe = Vec::new();
    for g in &gaeste {
        let router = p.router.clone();
        let token = g.token.clone();
        let uri = format!("/api/v1/fahrten/{fahrt}/anfragen");
        laeufe.push(tokio::spawn(async move {
            let r = Request::builder()
                .method("POST")
                .uri(uri)
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap();
            router.oneshot(r).await.unwrap().status()
        }));
    }
    let mut ok = 0;
    for l in laeufe {
        let s = l.await.unwrap();
        if s == StatusCode::CREATED {
            ok += 1;
        } else {
            assert_eq!(s, StatusCode::CONFLICT);
        }
    }
    assert_eq!(ok, 2);
    let (_, liste) = p
        .call(
            "GET",
            &format!("/calendar/events/{t}/fahrten"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(liste["angebote"][0]["belegt"], json!(2));
    assert_eq!(liste["angebote"][0]["frei"], json!(0));
    let mitfahrer: Vec<Value> = liste["angebote"][0]["anfragen"].as_array().unwrap().clone();
    assert_eq!(mitfahrer.len(), 2);
    assert!(mitfahrer.iter().all(|m| m["status"] == "bestaetigt"));

    // Plätze nicht unter die Belegung senken.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/fahrten/{fahrt}"),
            &fahrer.token,
            Some(json!({ "plaetze": 1 })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Einer zieht zurück: ein Platz wird frei, nie negativ.
    let anfrage = mitfahrer[0]["id"].as_str().unwrap();
    let zurueck = gaeste
        .iter()
        .find(|g| json!(g.id) == mitfahrer[0]["userId"])
        .unwrap();
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/fahrten/anfragen/{anfrage}"),
            &zurueck.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/fahrten/anfragen/{anfrage}"),
            &zurueck.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let belegt: i16 = sqlx::query_scalar("select belegt from fahrten where id = $1::uuid")
        .bind(&fahrt)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(belegt, 1);
    assert!(p
        .pushes_an(fahrer.id)
        .iter()
        .any(|t| t.contains("fährt doch nicht mit")));

    // Ohne Automatik: anfragen, Fahrer bestätigt; das Gesuch verschwindet.
    let suchend = gaeste
        .iter()
        .find(|g| !mitfahrer.iter().any(|m| m["userId"] == json!(g.id)))
        .unwrap();
    p.call(
        "PATCH",
        &format!("/fahrten/{fahrt}"),
        &fahrer.token,
        Some(json!({ "autoBestaetigen": false })),
    )
    .await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/calendar/events/{t}/fahrten"),
            &suchend.token,
            Some(json!({ "art": "gesuch", "ort": "Nordstadt" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, liste) = p
        .call(
            "POST",
            &format!("/fahrten/{fahrt}/anfragen"),
            &suchend.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let offen = liste["angebote"][0]["anfragen"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["userId"] == json!(suchend.id))
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    // Nur der Fahrer entscheidet.
    let (status, _) = p
        .call(
            "POST",
            &format!("/fahrten/anfragen/{offen}/bestaetigen"),
            &suchend.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, liste) = p
        .call(
            "POST",
            &format!("/fahrten/anfragen/{offen}/bestaetigen"),
            &fahrer.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{liste}");
    assert_eq!(liste["angebote"][0]["belegt"], json!(2));
    assert_eq!(liste["gesuche"], json!([]));
    assert!(p
        .pushes_an(suchend.id)
        .iter()
        .any(|t| t.contains("nimmt dich mit")));

    // Ausgeladen: Platz wird frei.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/calendar/events/{t}/attendees/{}", suchend.id),
            &a.token,
            None,
        )
        .await;
    assert!(status.is_success(), "{status}");
    let belegt: i16 = sqlx::query_scalar("select belegt from fahrten where id = $1::uuid")
        .bind(&fahrt)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(belegt, 1);

    // Termin gelöscht: alle Fahrten weg.
    let (status, _) = p
        .call("DELETE", &format!("/calendar/events/{t}"), &a.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let rest: i64 = sqlx::query_scalar("select count(*) from fahrten where event_id = $1::uuid")
        .bind(&t)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(rest, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn fahrten_bei_absage_weg() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("sa{n}")).await;
    let b = p.konto(&format!("sb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let t = termin(&p, &a, &chat, &[&b]).await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/calendar/events/{t}/fahrten"),
            &b.token,
            Some(json!({ "art": "angebot", "plaetze": 3 })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let (status, body) = p
        .call(
            "PATCH",
            &format!("/calendar/events/{t}"),
            &a.token,
            Some(json!({ "status": "cancelled" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (_, liste) = p
        .call(
            "GET",
            &format!("/calendar/events/{t}/fahrten"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(liste["angebote"], json!([]));
    let (status, _) = p
        .call(
            "POST",
            &format!("/calendar/events/{t}/fahrten"),
            &b.token,
            Some(json!({ "art": "gesuch" })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
}

/// Eine Aktion darf nur EINE Verbindung brauchen. Hielt sie eine und wartete auf
/// eine zweite, blockierten wenige gleichzeitige Aktionen den ganzen Vorrat –
/// weitere Instanzen haben höchstens fünf Verbindungen.
#[tokio::test(flavor = "multi_thread")]
async fn aufgaben_kommen_mit_einer_verbindung_aus() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let a = p.konto(&format!("ea{}", kurz())).await;
    let b = p.konto(&format!("eb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let (status, neu) = p
        .call(
            "POST",
            "/aufgaben",
            &a.token,
            Some(json!({ "conversationId": chat, "titel": "Zelt holen", "werWill": true })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{neu}");
    let id = neu["id"].as_str().unwrap().to_string();

    let mut belegt = Vec::new();
    for _ in 0..11 {
        belegt.push(p.state.pool.acquire().await.unwrap());
    }
    let beginn = std::time::Instant::now();
    let (status, r) = p
        .call(
            "PATCH",
            &format!("/aufgaben/{id}"),
            &a.token,
            Some(json!({ "titel": "Zelt bringen", "zustaendig": [b.id] })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{r}");
    assert_eq!(r["titel"], "Zelt bringen");
    let (status, r) = p
        .call(
            "POST",
            &format!("/aufgaben/{id}/uebernehmen"),
            &a.token,
            None,
        )
        .await;
    // Schon vergeben – die Prüfung lief also, ohne auf den Vorrat zu warten.
    assert_eq!(status, StatusCode::CONFLICT, "{r}");
    assert!(beginn.elapsed() < std::time::Duration::from_secs(10));
}
