//! Ausleihe und Inventar: Rechte, Teilmengen, Reservierungen mit
//! Konfliktprüfung (auch gleichzeitig), Zurückfordern, Erinnerung und
//! „überfällig“ genau einmal, Austritte, Bild über das Inventar.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
use initiative_api::services::ausleihe;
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
        format!("./.data/ausleihe-{}", Uuid::now_v7().simple()),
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

fn tage(n: i64) -> chrono::DateTime<chrono::Utc> {
    chrono::Utc::now() + chrono::Duration::days(n)
}

/// Die eine Ausleihe in diesem Zustand (für wen).
fn ausleihe_von<'a>(g: &'a Value, wer: Uuid, status: &str) -> &'a Value {
    g["ausleihen"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["entleiherId"] == json!(wer) && a["status"] == status)
        .unwrap_or_else(|| panic!("keine Ausleihe {status} für {wer}: {g}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn rechte_teilmengen_rueckgabe() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ia{n}")).await;
    let b = p.konto(&format!("ib{n}")).await;
    let c = p.konto(&format!("ic{n}")).await;
    let d = p.konto(&format!("id{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;

    // Mitglieder tragen nur sich selbst als Besitzer ein.
    let (status, _) = p
        .call(
            "POST",
            "/inventar",
            &b.token,
            Some(json!({ "conversationId": chat, "name": "Zelt", "gruppe": true })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            "/inventar",
            &d.token,
            Some(json!({ "conversationId": chat, "name": "Fremd" })),
        )
        .await;
    assert!(
        matches!(status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN),
        "{status}"
    );
    let (status, bank) = p
        .call(
            "POST",
            "/inventar",
            &b.token,
            Some(
                json!({ "conversationId": chat, "name": "Bierbank", "menge": 10,
                          "kategorie": "Feste", "lagerort": "Keller" }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{bank}");
    let id = bank["id"].as_str().unwrap().to_string();
    assert_eq!(bank["besitzerId"], json!(b.id));
    assert_eq!(bank["verfuegbar"], json!(10));

    // Wer nicht im Chat ist, sieht nichts und kann nichts.
    for (m, uri, body) in [
        ("GET", format!("/inventar/{id}"), None),
        ("GET", format!("/conversations/{chat}/inventar"), None),
        (
            "PATCH",
            format!("/inventar/{id}"),
            Some(json!({ "name": "x" })),
        ),
        (
            "POST",
            format!("/inventar/{id}/ausleihen"),
            Some(json!({ "menge": 1 })),
        ),
        ("DELETE", format!("/inventar/{id}"), None),
    ] {
        let (status, _) = p.call(m, &uri, &d.token, body).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{m} {uri}");
    }

    // c fragt 4 an – der Besitzer bekommt Bescheid, c darf nicht selbst bestätigen.
    let (status, g) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &c.token,
            Some(json!({ "menge": 4, "bis": tage(3), "notiz": "Für das Sommerfest" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{g}");
    let anfrage = ausleihe_von(&g, c.id, "angefragt")["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(p
        .pushes_an(b.id)
        .iter()
        .any(|t| t.contains("möchte 4× „Bierbank“")));
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{anfrage}/bestaetigen"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{anfrage}/bestaetigen"),
            &d.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, g) = p
        .call(
            "POST",
            &format!("/ausleihen/{anfrage}/bestaetigen"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{g}");
    assert_eq!(g["verfuegbar"], json!(6));
    assert!(p.pushes_an(c.id).iter().any(|t| t.contains("verliehen")));
    // Zweimal bestätigen geht nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{anfrage}/bestaetigen"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Mehr als frei: nein. Der Besitzer verleiht den Rest direkt an a.
    let (status, fehler) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &c.token,
            Some(json!({ "menge": 7 })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{fehler}");
    let (status, g) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &b.token,
            Some(json!({ "menge": 6, "entleiherId": a.id })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{g}");
    assert_eq!(g["verfuegbar"], json!(0));
    // An Nicht-Mitglieder verleiht niemand; Mitglieder verleihen nicht an andere.
    let (status, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &b.token,
            Some(json!({ "menge": 1, "entleiherId": d.id, "von": tage(20), "bis": tage(21) })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &c.token,
            Some(json!({ "menge": 1, "entleiherId": a.id, "von": tage(20), "bis": tage(21) })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Zurückfordern: nur der Besitzer – nicht der Admin, nicht c selbst.
    let leihe_c = ausleihe_von(&g, c.id, "ausgeliehen")["id"]
        .as_str()
        .unwrap()
        .to_string();
    for wer in [&a, &c] {
        let (status, _) = p
            .call(
                "POST",
                &format!("/ausleihen/{leihe_c}/zurueckfordern"),
                &wer.token,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    let (status, g) = p
        .call(
            "POST",
            &format!("/ausleihen/{leihe_c}/zurueckfordern"),
            &b.token,
            Some(json!({ "notiz": "Brauche sie am Freitag" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{g}");
    assert!(ausleihe_von(&g, c.id, "ausgeliehen")["zurueckgefordertAt"].is_string());
    assert!(p
        .pushes_an(c.id)
        .iter()
        .any(|t| t.contains("braucht 4× „Bierbank“ zurück: Brauche sie am Freitag")));

    // c gibt 2 der 4 zurück: Rückgabe gemeldet, 2 bleiben ausgeliehen.
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{leihe_c}/zurueckgeben"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, g) = p
        .call(
            "POST",
            &format!("/ausleihen/{leihe_c}/zurueckgeben"),
            &c.token,
            Some(json!({ "menge": 2, "notiz": "Eine wackelt" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{g}");
    let gemeldet = ausleihe_von(&g, c.id, "rueckgabe");
    assert_eq!(gemeldet["menge"], json!(2));
    assert_eq!(ausleihe_von(&g, c.id, "ausgeliehen")["menge"], json!(2));
    assert_eq!(g["verfuegbar"], json!(0), "gemeldet ist noch nicht zurück");
    assert!(p
        .pushes_an(b.id)
        .iter()
        .any(|t| t.contains("2× „Bierbank“ zurückgegeben – bitte bestätigen")));
    let gemeldet = gemeldet["id"].as_str().unwrap().to_string();
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{gemeldet}/empfangen"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, g) = p
        .call(
            "POST",
            &format!("/ausleihen/{gemeldet}/empfangen"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{g}");
    assert_eq!(g["verfuegbar"], json!(2));

    // Weniger Stück als unterwegs: nein. Fremde ändern nicht, löschen nicht.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/inventar/{id}"),
            &c.token,
            Some(json!({ "menge": 9 })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/inventar/{id}"),
            &b.token,
            Some(json!({ "menge": 7 })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, g) = p
        .call(
            "PATCH",
            &format!("/inventar/{id}"),
            &b.token,
            Some(json!({ "menge": 8, "zustand": "eine wackelt" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{g}");
    assert_eq!(g["verfuegbar"], json!(0));
    let (status, _) = p
        .call("DELETE", &format!("/inventar/{id}"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Der Verlauf hält die Rückgabe fest; „Was habe ich“ kennt die Ausleihe.
    let (_, voll) = p
        .call("GET", &format!("/inventar/{id}"), &c.token, None)
        .await;
    let verlauf = voll["verlauf"].as_array().unwrap();
    assert_eq!(verlauf.len(), 1);
    assert_eq!(verlauf[0]["status"], "zurueck");
    assert_eq!(verlauf[0]["rueckgabeNotiz"], "Eine wackelt");
    let (_, meine) = p.call("GET", "/inventar/meine", &c.token, None).await;
    assert_eq!(meine["items"].as_array().unwrap().len(), 1);
    let (_, meine) = p.call("GET", "/inventar/meine", &d.token, None).await;
    assert_eq!(meine["items"], json!([]));

    // Alles zurück (der Besitzer bestätigt ohne Meldung), dann löschen.
    for a_id in g["ausleihen"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["id"].as_str().unwrap().to_string())
    {
        let (status, _) = p
            .call(
                "POST",
                &format!("/ausleihen/{a_id}/empfangen"),
                &b.token,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, _) = p
        .call("DELETE", &format!("/inventar/{id}"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[tokio::test(flavor = "multi_thread")]
async fn reservierungen_und_konflikte() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ra{n}")).await;
    let b = p.konto(&format!("rb{n}")).await;
    let c = p.konto(&format!("rc{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let (_, g) = p
        .call(
            "POST",
            "/inventar",
            &a.token,
            Some(json!({ "conversationId": chat, "name": "Pavillon", "menge": 3 })),
        )
        .await;
    let id = g["id"].as_str().unwrap().to_string();

    // Eine Reservierung braucht ein Ende.
    let (status, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &b.token,
            Some(json!({ "menge": 2, "von": tage(5) })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, g) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &b.token,
            Some(json!({ "menge": 2, "von": tage(5), "bis": tage(7) })),
        )
        .await;
    let res_b = ausleihe_von(&g, b.id, "angefragt")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (_, g) = p
        .call(
            "POST",
            &format!("/ausleihen/{res_b}/bestaetigen"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(ausleihe_von(&g, b.id, "reserviert")["menge"], json!(2));
    assert_eq!(g["verfuegbar"], json!(3), "jetzt ist noch alles da");

    // Überschneidend: nur noch 1 frei.
    let (status, fehler) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &c.token,
            Some(json!({ "menge": 2, "von": tage(6), "bis": tage(8) })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        fehler["error"].to_string().contains("nur 1 von 3")
            || fehler.to_string().contains("nur 1 von 3"),
        "{fehler}"
    );
    // Daneben (aneinander grenzend) geht alles.
    let (status, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &c.token,
            Some(json!({ "menge": 3, "von": tage(7), "bis": tage(9) })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    // Offen ab jetzt stösst an die Reservierung, bis vorher nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &a.token,
            Some(json!({ "menge": 2, "entleiherId": c.id })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &a.token,
            Some(json!({ "menge": 2, "entleiherId": c.id, "bis": tage(4) })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    // Verlängern in die Reservierung hinein: nein.
    let (_, g) = p
        .call("GET", &format!("/inventar/{id}"), &a.token, None)
        .await;
    let leihe_c = ausleihe_von(&g, c.id, "ausgeliehen")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/ausleihen/{leihe_c}"),
            &a.token,
            Some(json!({ "bis": tage(6) })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    // Der Entleiher verlängert nicht selbst.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/ausleihen/{leihe_c}"),
            &c.token,
            Some(json!({ "bis": tage(5) })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Gleichzeitig: Zwei wollen das letzte Stück für denselben Zeitraum –
    // genau einer bekommt es.
    let (_, h) = p
        .call(
            "POST",
            "/inventar",
            &a.token,
            Some(json!({ "conversationId": chat, "name": "Schlüssel Halle", "menge": 1 })),
        )
        .await;
    let h = h["id"].as_str().unwrap().to_string();
    let uri = format!("/inventar/{h}/ausleihen");
    let koerper = |wer: Uuid| Some(json!({ "entleiherId": wer, "von": tage(10), "bis": tage(11) }));
    let (eins, zwei) = tokio::join!(
        p.call("POST", &uri, &a.token, koerper(b.id)),
        p.call("POST", &uri, &a.token, koerper(c.id)),
    );
    let mut stati = [eins.0, zwei.0];
    stati.sort();
    assert_eq!(stati, [StatusCode::CREATED, StatusCode::CONFLICT]);

    // Übergeben einer Reservierung macht sie zur Ausleihe; absagen geht nur vorher.
    let (status, g) = p
        .call(
            "POST",
            &format!("/ausleihen/{res_b}/uebergeben"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{g}");
    let (status, g) = p
        .call(
            "POST",
            &format!("/ausleihen/{res_b}/stornieren"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{g}");
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{res_b}/stornieren"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    // Jetzt ist wieder Platz für c.
    let (status, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &a.token,
            Some(json!({ "menge": 1, "entleiherId": b.id, "von": tage(5), "bis": tage(6) })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
}

#[tokio::test(flavor = "multi_thread")]
async fn erinnern_und_ueberfaellig_genau_einmal() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ea{n}")).await;
    let b = p.konto(&format!("eb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let name = format!("Beamer {n}");
    let (_, g) = p
        .call(
            "POST",
            "/inventar",
            &a.token,
            Some(json!({ "conversationId": chat, "name": name })),
        )
        .await;
    let id = g["id"].as_str().unwrap().to_string();
    let jetzt = chrono::Utc::now();
    let bis = jetzt + chrono::Duration::days(3);
    let (status, g) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &a.token,
            Some(json!({ "entleiherId": b.id, "bis": bis })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{g}");
    let leihe = ausleihe_von(&g, b.id, "ausgeliehen")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let zaehle = |wer: Uuid, was: &str| {
        let muster = format!("{was}: „{name}“");
        p.pushes_an(wer)
            .iter()
            .filter(|t| t.starts_with(&muster))
            .count()
    };
    let takt = |nach: chrono::Duration| ausleihe::durchgang(&p.state, jetzt + nach);

    takt(chrono::Duration::days(1)).await.unwrap();
    assert_eq!(zaehle(b.id, "Erinnerung"), 0);
    takt(chrono::Duration::hours(49)).await.unwrap();
    takt(chrono::Duration::hours(50)).await.unwrap();
    assert_eq!(zaehle(b.id, "Erinnerung"), 1);
    assert_eq!(zaehle(a.id, "Erinnerung"), 0);

    takt(chrono::Duration::hours(73)).await.unwrap();
    takt(chrono::Duration::hours(74)).await.unwrap();
    assert_eq!(zaehle(b.id, "Überfällig"), 1);
    // Der Besitzer erfährt es mit Namen.
    assert_eq!(
        p.pushes_an(a.id)
            .iter()
            .filter(|t| t.starts_with(&format!("Überfällig: „{name}“ bei eb{n}")))
            .count(),
        1
    );

    // Verlängert: erneut erinnert und erneut überfällig – je einmal.
    let neu = jetzt + chrono::Duration::days(6);
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/ausleihen/{leihe}"),
            &a.token,
            Some(json!({ "bis": neu })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    takt(chrono::Duration::hours(121)).await.unwrap();
    takt(chrono::Duration::hours(122)).await.unwrap();
    assert_eq!(zaehle(b.id, "Erinnerung"), 2);
    takt(chrono::Duration::hours(145)).await.unwrap();
    assert_eq!(zaehle(b.id, "Überfällig"), 2);

    // Zurückgegeben: nichts mehr, auch nicht nach einem neuen Datum.
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{leihe}/zurueckgeben"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    takt(chrono::Duration::hours(146)).await.unwrap();
    assert_eq!(zaehle(b.id, "Überfällig"), 2);
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{leihe}/empfangen"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    // Sofort zurückfordern ersetzt Erinnerung und „überfällig“.
    let (_, g) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &a.token,
            Some(json!({ "entleiherId": b.id, "bis": tage(4) })),
        )
        .await;
    let zweite = ausleihe_von(&g, b.id, "ausgeliehen")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{zweite}/zurueckfordern"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    ausleihe::durchgang(&p.state, chrono::Utc::now() + chrono::Duration::minutes(1))
        .await
        .unwrap();
    assert_eq!(zaehle(b.id, "Überfällig"), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn austritte_und_bild() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("xa{n}")).await;
    let b = p.konto(&format!("xb{n}")).await;
    let c = p.konto(&format!("xc{n}")).await;
    let d = p.konto(&format!("xd{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;

    // Ein Bild: nur ein eigenes, und dann sehen es die Mitglieder.
    let bild = |wem: Uuid| {
        let pool = p.state.pool.clone();
        async move {
            let id = Uuid::now_v7();
            sqlx::query(
                "insert into attachments (id, uploader_id, kind, mime, size, storage_key, status)
                 values ($1, $2, 'image', 'image/jpeg', 10, $3, 'ready')",
            )
            .bind(id)
            .bind(wem)
            .bind(format!("probe/inventar/{id}.jpg"))
            .execute(&pool)
            .await
            .unwrap();
            id
        }
    };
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
    let fremd = bild(a.id).await;
    let eigen = bild(b.id).await;
    let (status, _) = p
        .call(
            "POST",
            "/inventar",
            &b.token,
            Some(json!({ "conversationId": chat, "name": "Bohrmaschine", "fotoId": fremd })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!darf(eigen, c.id).await);
    let (status, g) = p
        .call(
            "POST",
            "/inventar",
            &b.token,
            Some(
                json!({ "conversationId": chat, "name": "Bohrmaschine", "menge": 2,
                          "fotoId": eigen }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{g}");
    assert!(g["foto"]["id"].is_string());
    let id = g["id"].as_str().unwrap().to_string();
    assert!(darf(eigen, c.id).await);
    assert!(!darf(eigen, d.id).await);

    // c hat eines in der Hand, eine Reservierung und eine Anfrage – und geht.
    let (_, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &b.token,
            Some(json!({ "entleiherId": c.id, "bis": tage(2) })),
        )
        .await;
    let (_, _) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &b.token,
            Some(json!({ "entleiherId": c.id, "von": tage(5), "bis": tage(6) })),
        )
        .await;
    let (_, g) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &c.token,
            Some(json!({ "von": tage(8), "bis": tage(9) })),
        )
        .await;
    assert_eq!(g["ausleihen"].as_array().unwrap().len(), 3, "{g}");
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", c.id),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // c sieht weder Inventar noch Bild; was c noch hat, bleibt sichtbar.
    let (status, _) = p
        .call("GET", &format!("/inventar/{id}"), &c.token, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(!darf(eigen, c.id).await);
    let (_, meine) = p.call("GET", "/inventar/meine", &c.token, None).await;
    assert_eq!(meine["items"], json!([]));
    let (_, g) = p
        .call("GET", &format!("/inventar/{id}"), &a.token, None)
        .await;
    let offen = g["ausleihen"].as_array().unwrap();
    assert_eq!(offen.len(), 1, "{g}");
    assert_eq!(offen[0]["status"], "ausgeliehen");
    assert_eq!(offen[0]["entleiherImChat"], json!(false));
    assert_eq!(offen[0]["entleiherName"], json!(format!("xc{n}")));
    // Die Reservierung des Ausgetretenen hält nichts mehr fest: a (Admin,
    // reserviert direkt) bekommt beide Stück im selben Zeitraum.
    let (status, g) = p
        .call(
            "POST",
            &format!("/inventar/{id}/ausleihen"),
            &a.token,
            Some(json!({ "menge": 2, "von": tage(5), "bis": tage(6) })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{g}");
    assert_eq!(ausleihe_von(&g, a.id, "reserviert")["menge"], json!(2));

    // Der Besitzer geht: Jetzt verwalten die Admins – auch zurückfordern.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", b.id),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, g) = p
        .call("GET", &format!("/inventar/{id}"), &a.token, None)
        .await;
    assert_eq!(g["besitzerWeg"], json!(true));
    assert_eq!(g["rechte"]["zurueckfordern"], json!(true));
    // Das Bild bleibt für die Mitglieder (wie ein Beleg), b hat es ohnehin.
    assert!(darf(eigen, a.id).await);
    assert!(!darf(eigen, d.id).await);
    let leihe_c = ausleihe_von(&g, c.id, "ausgeliehen")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{leihe_c}/zurueckfordern"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    // Der Ausgetretene bekommt keine Mitteilung mit dem Namen des Gegenstands.
    assert!(!p.pushes_an(c.id).iter().any(|t| t.contains("braucht")));
    let (status, _) = p
        .call(
            "POST",
            &format!("/ausleihen/{leihe_c}/empfangen"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
}
