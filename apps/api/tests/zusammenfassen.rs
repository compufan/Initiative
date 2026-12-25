//! Protokolle zusammenfassen – gegen einen nachgeahmten llama.cpp-Server.
//!
//! Geprüft: nur Mitglieder, nie in verschlüsselten Chats, das Ergebnis sieht
//! nur, wer gefragt hat, Abholen und Abbrechen vergessen den Text, und ohne
//! Dienst gibt es die Funktion nicht.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::routing::post;
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

async fn nachgeahmter_dienst(gesehen: Arc<Mutex<Vec<Value>>>) -> String {
    let dienst = Router::new().route(
        "/v1/chat/completions",
        post(move |axum::Json(anfrage): axum::Json<Value>| {
            let gesehen = gesehen.clone();
            async move {
                let text = anfrage["messages"][1]["content"].to_string();
                gesehen.lock().unwrap().push(anfrage);
                if text.contains("LANGSAM") {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
                axum::Json(json!({ "choices": [{ "message": { "content": " Kurz: fertig. " } }] }))
            }
        }),
    );
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let adresse = format!("http://{}", lauscher.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(lauscher, dienst).await.unwrap() });
    adresse
}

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

async fn aufbauen(name: &str, zusammenfassen_url: String) -> Option<Probe> {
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
        zusammenfassen_url,
        rate_limit: true,
        ..Config::from_env().expect("config")
    };
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

impl Probe {
    async fn bitten(&self, wer: &Konto, chat: &str, text: &str) -> (StatusCode, Value) {
        self.call(
            "POST",
            "/zusammenfassung",
            &wer.token,
            Some(json!({ "conversationId": chat, "text": text })),
        )
        .await
    }

    async fn stand(&self, wer: &Konto, id: &str) -> (StatusCode, Value) {
        self.call("GET", &format!("/zusammenfassung/{id}"), &wer.token, None)
            .await
    }
}

/// Ein Test, weil sich alle Aufträge eines Prozesses eine Schlange teilen.
#[tokio::test(flavor = "multi_thread")]
async fn nur_fuer_die_person_und_nie_verschluesselt() {
    let gesehen = Arc::new(Mutex::new(Vec::new()));
    let dienst = nachgeahmter_dienst(gesehen.clone()).await;
    let Some(p) = aufbauen("zusammenfassen", dienst).await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let anna = p.konto("zfa").await;
    let bodo = p.konto("zfb").await;
    let fremd = p.konto("zff").await;
    let chat = p.chat(&anna, &[&bodo]).await;

    let (_, an) = p.call("GET", "/zusammenfassung", &anna.token, None).await;
    assert_eq!(an["an"], true);
    assert_eq!(
        p.bitten(&fremd, &chat, "Hallo").await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        p.bitten(&anna, &chat, "  ").await.0,
        StatusCode::BAD_REQUEST
    );
    let lang = "ä".repeat(40_001);
    assert_eq!(
        p.bitten(&anna, &chat, &lang).await.0,
        StatusCode::BAD_REQUEST
    );
    assert!(gesehen.lock().unwrap().is_empty());

    let (status, auftrag) = p.bitten(&anna, &chat, "Anna: Wir grillen.").await;
    assert_eq!(status, StatusCode::ACCEPTED, "{auftrag}");
    let id = auftrag["id"].as_str().unwrap().to_string();
    let mut fertig = Value::Null;
    for _ in 0..100 {
        fertig = p.stand(&anna, &id).await.1;
        if fertig["stand"] != "laeuft" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(
        fertig,
        json!({ "stand": "fertig", "text": "Kurz: fertig." })
    );
    assert_eq!(
        gesehen.lock().unwrap()[0]["messages"][1]["content"],
        "Anna: Wir grillen."
    );

    // Auch wer im selben Chat ist, sieht es nicht und kann es nicht löschen.
    assert_eq!(p.stand(&bodo, &id).await.0, StatusCode::NOT_FOUND);
    let weg = format!("/zusammenfassung/{id}");
    p.call("DELETE", &weg, &bodo.token, None).await;
    assert_eq!(p.stand(&anna, &id).await.0, StatusCode::OK);
    p.call("DELETE", &weg, &anna.token, None).await;
    assert_eq!(p.stand(&anna, &id).await.0, StatusCode::NOT_FOUND);

    // Abbrechen macht den Platz sofort für die Nächste frei.
    let (_, erster) = p.bitten(&anna, &chat, "LANGSAM").await;
    let erster = erster["id"].as_str().unwrap().to_string();
    assert_eq!(p.stand(&anna, &erster).await.1["stand"], "laeuft");
    p.call(
        "DELETE",
        &format!("/zusammenfassung/{erster}"),
        &anna.token,
        None,
    )
    .await;
    let (_, zweiter) = p.bitten(&bodo, &chat, "Bodo: Ja.").await;
    let zweiter = zweiter["id"].as_str().unwrap().to_string();
    let mut stand = Value::Null;
    for _ in 0..100 {
        stand = p.stand(&bodo, &zweiter).await.1;
        if stand["stand"] != "laeuft" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(stand["stand"], "fertig");

    // Verschlüsselt: Der Server nimmt den Text nicht an.
    sqlx::query(
        "insert into e2e_chats (conversation_id, an) values ($1, true)
         on conflict (conversation_id) do update set an = true",
    )
    .bind(Uuid::parse_str(&chat).unwrap())
    .execute(&p.state.pool)
    .await
    .unwrap();
    let bisher = gesehen.lock().unwrap().len();
    assert_eq!(
        p.bitten(&anna, &chat, "Geheim").await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(gesehen.lock().unwrap().len(), bisher);
}

#[tokio::test(flavor = "multi_thread")]
async fn ohne_dienst_gibt_es_das_nicht() {
    let Some(p) = aufbauen("zusammenfassen-aus", String::new()).await else {
        return;
    };
    let anna = p.konto("zfc").await;
    let bodo = p.konto("zfd").await;
    let chat = p.chat(&anna, &[&bodo]).await;
    let (_, an) = p.call("GET", "/zusammenfassung", &anna.token, None).await;
    assert_eq!(an["an"], false);
    assert_eq!(
        p.bitten(&anna, &chat, "Hallo").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
}
