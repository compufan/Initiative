//! GIF-Suche über GIPHY: Der Server reicht nur Einstellungen und Schlüssel
//! weiter (GIPHY verbietet Proxys und Zwischenspeicher, siehe
//! `modules/gifs.rs`) und nimmt GIF-Nachrichten nur mit Adressen auf GIPHYs
//! Medien-Hosts an – kein Zählpixel und keine fremde Seite über diesen Weg.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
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
    id: String,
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

    async fn konto(&self, vorne: &str) -> Konto {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("{vorne}{}", &kennung[kennung.len() - 10..]);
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
            id: body["user"]["id"].as_str().unwrap().to_string(),
        }
    }

    async fn chat(&self, von: &Konto, andere: &[&Konto]) -> String {
        let ids: Vec<&str> = andere.iter().map(|k| k.id.as_str()).collect();
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &von.token,
                Some(json!({ "type": "group", "title": "Runde", "memberIds": ids })),
            )
            .await;
        assert!(status.is_success(), "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }
}

async fn aufbauen(name: &str, schluessel: &str) -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "4");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/{name}-{}", Uuid::now_v7().simple()),
    );
    let config = Config {
        giphy_api_key: schluessel.to_string(),
        giphy_rating: "g".to_string(),
        ..Config::from_env().expect("config")
    };
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

fn gif(mp4: &str) -> Value {
    json!({
        "type": "gif",
        "metadata": { "gif": {
            "id": "xT9IgG50Fb7Mi0prBC",
            "titel": "Winken",
            "breite": 200,
            "hoehe": 150,
            "quelle": "giphy",
            "mp4": mp4,
            "webp": "https://media2.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w.webp?cid=abc&ct=g",
        }},
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn einstellungen_nur_angemeldet_und_aus_ohne_schluessel() {
    let Some(p) = aufbauen("gifs-aus", "").await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let anna = p.konto("gfa").await;
    let (status, antwort) = p
        .call("GET", "/gifs/einstellungen", &anna.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(antwort["an"], false);
    assert!(antwort.get("schluessel").is_none(), "{antwort}");
    drop(p);

    let Some(p) = aufbauen("gifs-an", "testschluessel").await else {
        return;
    };
    let (status, _) = p
        .call("GET", "/gifs/einstellungen", "kein-token", None)
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let bodo = p.konto("gfb").await;
    let (status, antwort) = p
        .call("GET", "/gifs/einstellungen", &bodo.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(antwort["an"], true);
    assert_eq!(antwort["schluessel"], "testschluessel");
    assert_eq!(antwort["rating"], "g");
    assert_eq!(antwort["sprache"], "de");
}

#[tokio::test(flavor = "multi_thread")]
async fn gif_senden_nur_mit_giphy_adressen_und_weiterleiten() {
    let Some(p) = aufbauen("gifs-senden", "testschluessel").await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let anna = p.konto("gsa").await;
    let bodo = p.konto("gsb").await;
    let chat = p.chat(&anna, &[&bodo]).await;
    let ziel = p.chat(&bodo, &[&anna]).await;
    let pfad = format!("/conversations/{chat}/messages");

    let (status, nachricht) = p
        .call(
            "POST",
            &pfad,
            &anna.token,
            Some(gif(
                "https://media1.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w.mp4?cid=abc&ct=g",
            )),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{nachricht}");
    assert_eq!(nachricht["type"], "gif");
    // Die Adresse bleibt unverändert – samt Parametern (GIPHY-Bedingung).
    assert_eq!(
        nachricht["metadata"]["gif"]["mp4"],
        "https://media1.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w.mp4?cid=abc&ct=g"
    );

    // Fremde Hosts, Tricks mit Anmeldedaten und Zählpixel fallen durch.
    for fremd in [
        "https://tracker.example/p.mp4",
        "https://media.giphy.com.example.org/media/x/200w.mp4",
        "https://media.giphy.com@example.org/media/x/200w.mp4",
        "http://media.giphy.com/media/x/200w.mp4",
    ] {
        let (status, antwort) = p.call("POST", &pfad, &anna.token, Some(gif(fremd))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{fremd}: {antwort}");
    }
    // Kein `gif` ohne Art „gif“ und umgekehrt.
    let mut falsch = gif("https://media1.giphy.com/media/x/200w.mp4");
    falsch["type"] = json!("text");
    falsch["body"] = json!("hallo");
    let (status, _) = p.call("POST", &pfad, &anna.token, Some(falsch)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p
        .call(
            "POST",
            &pfad,
            &anna.token,
            Some(json!({ "type": "gif", "body": "x" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Weiterleiten: Das GIF kommt samt Angaben an.
    let id = nachricht["id"].as_str().unwrap();
    let (status, ergebnis) = p
        .call(
            "POST",
            &format!("/messages/{id}/weiterleiten"),
            &bodo.token,
            Some(json!({ "conversationIds": [ziel], "herkunft": true })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{ergebnis}");
    let kopie = &ergebnis["items"][0];
    assert_eq!(kopie["type"], "gif");
    assert_eq!(kopie["metadata"]["gif"], nachricht["metadata"]["gif"]);
    assert!(kopie["metadata"]["weitergeleitet"].is_object());
}
