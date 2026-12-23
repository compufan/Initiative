//! Offline nachgespielte Änderungen (Web: `lib/warteschlange.ts`): Ein doppelt
//! gesendeter Eintrag wirkt genau einmal, ein veralteter Stand verliert gegen
//! den Server, gleichzeitige Einstellungen gehen nicht verloren.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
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
        self.mit_kopf(method, uri, token, body, &[]).await
    }

    async fn mit_kopf(
        &self,
        method: &str,
        uri: &str,
        token: &str,
        body: Option<Value>,
        kopf: &[(&str, &str)],
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {token}"));
        for (k, v) in kopf {
            builder = builder.header(*k, *v);
        }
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
        format!("./.data/nachspielen-{}", Uuid::now_v7().simple()),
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
async fn doppelt_nachgespieltes_abhaken_wirkt_einmal() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("na{n}")).await;
    let b = p.konto(&format!("nb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let (status, aufgabe) = p
        .call(
            "POST",
            "/aufgaben",
            &a.token,
            Some(json!({ "conversationId": chat, "titel": "Stühle", "zustaendig": [b.id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{aufgabe}");
    let id = aufgabe["id"].as_str().unwrap().to_string();
    let stand = aufgabe["updatedAt"].as_str().unwrap().to_string();
    let pfad = format!("/aufgaben/{id}/erledigt");
    let kopf = [
        ("x-initiative-stand", stand.as_str()),
        ("x-client-id", "k1"),
    ];

    // Derselbe Eintrag zweimal gleichzeitig und einmal danach (Antwort verloren).
    let (r1, r2) = tokio::join!(
        p.mit_kopf("POST", &pfad, &b.token, None, &kopf),
        p.mit_kopf("POST", &pfad, &b.token, None, &kopf),
    );
    let (r3, letzte) = p.mit_kopf("POST", &pfad, &b.token, None, &kopf).await;
    for status in [r1.0, r2.0, r3] {
        assert_eq!(status, StatusCode::OK);
    }
    assert_eq!(
        r1.1["erledigtAt"], letzte["erledigtAt"],
        "kein zweites Abhaken"
    );
    assert_eq!(r2.1["erledigtAt"], letzte["erledigtAt"]);
    // Die Mitteilung an den Ersteller kam genau einmal.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let erledigt: Vec<_> = p
        .pushes_an(a.id)
        .into_iter()
        .filter(|t| t.contains("erledigt"))
        .collect();
    assert_eq!(erledigt.len(), 1, "{erledigt:?}");

    // Inzwischen geändert (anderer Titel): Der alte Stand verliert – 409, und
    // die Aufgabe bleibt, wie der Server sie hat.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/aufgaben/{id}"),
            &a.token,
            Some(json!({ "titel": "Stühle und Tische" })),
        )
        .await;
    assert!(status.is_success());
    let (status, _) = p
        .mit_kopf(
            "POST",
            &format!("/aufgaben/{id}/oeffnen"),
            &b.token,
            None,
            &[("x-initiative-stand", stand.as_str())],
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (_, jetzt) = p
        .call("GET", &format!("/aufgaben/{id}"), &a.token, None)
        .await;
    assert!(jetzt["erledigtAt"].is_string(), "bleibt erledigt: {jetzt}");
    // Unsinniger Stand: abgelehnt, nicht still übergangen.
    let (status, _) = p
        .mit_kopf(
            "POST",
            &pfad,
            &b.token,
            None,
            &[("x-initiative-stand", "gestern")],
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test(flavor = "multi_thread")]
async fn gleichzeitige_einstellungen_gehen_nicht_verloren() {
    let Some(p) = aufbauen().await else { return };
    let a = p.konto(&format!("ne{}", kurz())).await;
    // Zwei Geräte ändern gleichzeitig verschiedene Schalter derselben Gruppe.
    let eins = json!({ "settings": { "notifications": { "mentions": false } } });
    let zwei = json!({ "settings": { "notifications": { "reactions": false } } });
    for _ in 0..5 {
        let (x, y) = tokio::join!(
            p.call("PATCH", "/users/me", &a.token, Some(eins.clone())),
            p.call("PATCH", "/users/me", &a.token, Some(zwei.clone())),
        );
        assert!(x.0.is_success() && y.0.is_success(), "{x:?} {y:?}");
        let (_, ich) = p.call("GET", "/auth/me", &a.token, None).await;
        let n = &ich["settings"]["notifications"];
        assert_eq!(n["mentions"], json!(false), "{n}");
        assert_eq!(n["reactions"], json!(false), "{n}");
        // Zurück für die nächste Runde.
        let (status, _) = p
            .call(
                "PATCH",
                "/users/me",
                &a.token,
                Some(json!({ "settings": { "notifications": { "mentions": true, "reactions": true } } })),
            )
            .await;
        assert!(status.is_success());
    }
}
