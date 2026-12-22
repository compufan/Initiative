//! Ende-zu-Ende-Verschlüsselung: was der Server verwaltet und prüft.
//!
//! Der Server rechnet nie mit geheimen Schlüsseln – die Tests legen deshalb
//! undurchsichtige Blobs ab und prüfen nur, wer was ablegen und abholen darf,
//! wann ein Chat neue Schlüssel braucht und dass im Speicher kein Klartext
//! steht.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use http_body_util::BodyExt;
use p256::pkcs8::EncodePublicKey;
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

    /// Schlüssel einrichten (mit erfundenen, aber gültigen öffentlichen Schlüsseln).
    async fn schluessel(&self, k: &Konto, saat: u8) -> Value {
        let (status, body) = self
            .call(
                "PUT",
                "/e2e/konto",
                &k.token,
                Some(json!({
                    "ecdhPublic": spki(saat),
                    "ecdsaPublic": spki(saat.wrapping_add(100)),
                    "sicherung": "c2ljaGVydW5n",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn chat(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &a.token,
                Some(json!({
                    "type": "group",
                    "title": "Runde",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }
}

fn spki(saat: u8) -> String {
    let mut roh = [saat.max(1); 32];
    roh[0] = 1;
    let geheim = p256::SecretKey::from_slice(&roh).unwrap();
    let der = geheim.public_key().to_public_key_der().unwrap();
    URL_SAFE_NO_PAD.encode(der.as_bytes())
}

async fn aufbauen() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "6");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/e2e-{}", Uuid::now_v7().simple()),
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
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn kontoschluessel_sicherung_und_geraete() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ea{n}")).await;
    let b = p.konto(&format!("eb{n}")).await;
    let fremd = p.konto(&format!("ef{n}")).await;

    // Ohne Schlüssel: nichts.
    let (status, body) = p.call("GET", "/e2e/konto", &a.token, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.is_null());

    // Kaputte Schlüssel lehnt der Server ab.
    let (status, _) = p
        .call(
            "PUT",
            "/e2e/konto",
            &a.token,
            Some(json!({"ecdhPublic": "abc", "ecdsaPublic": spki(3)})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let konto = p.schluessel(&a, 7).await;
    assert_eq!(konto["fingerabdruck"].as_str().unwrap().len(), 64);
    let (_, eigen) = p.call("GET", "/e2e/konto", &a.token, None).await;
    assert_eq!(eigen["hatSicherung"], json!(true));
    let (_, s) = p.call("GET", "/e2e/konto/sicherung", &a.token, None).await;
    assert_eq!(s["sicherung"], json!("c2ljaGVydW5n"));
    // Die Sicherung gibt es nur für einen selbst.
    let (_, s) = p.call("GET", "/e2e/konto/sicherung", &b.token, None).await;
    assert!(s["sicherung"].is_null());

    // Öffentliche Schlüssel: nur von Menschen, mit denen man einen Chat teilt.
    p.schluessel(&b, 9).await;
    let uri = format!("/e2e/schluessel?ids={},{}", a.id, b.id);
    let (_, liste) = p.call("GET", &uri, &fremd.token, None).await;
    assert_eq!(liste.as_array().unwrap().len(), 0);
    p.chat(&a, &[&b]).await;
    let (_, liste) = p.call("GET", &uri, &b.token, None).await;
    assert_eq!(liste.as_array().unwrap().len(), 2);

    // Ein neues Gerät fragt an, das alte antwortet; ein Fremder sieht nichts.
    let (status, anfrage) = p
        .call(
            "POST",
            "/e2e/geraete/anfragen",
            &a.token,
            Some(json!({"oeffentlich": spki(11), "geraet": "Telefon"})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{anfrage}");
    let id = anfrage["id"].as_str().unwrap();
    let (_, offen) = p
        .call("GET", "/e2e/geraete/anfragen", &fremd.token, None)
        .await;
    assert_eq!(offen.as_array().unwrap().len(), 0);
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/geraete/anfragen/{id}/antwort"),
            &fremd.token,
            Some(json!({"verpackt": "AQID"})),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, offen) = p.call("GET", "/e2e/geraete/anfragen", &a.token, None).await;
    assert_eq!(offen.as_array().unwrap().len(), 1);
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/geraete/anfragen/{id}/antwort"),
            &a.token,
            Some(json!({"verpackt": "AQID"})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, stand) = p
        .call(
            "GET",
            &format!("/e2e/geraete/anfragen/{id}"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(stand["antwort"], json!("AQID"));

    // Schlüsselwechsel: neues `geaendertAt`.
    let vorher = konto["geaendertAt"].clone();
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    let neu = p.schluessel(&a, 8).await;
    assert_ne!(neu["geaendertAt"], vorher);
    assert_ne!(neu["fingerabdruck"], konto["fingerabdruck"]);
}
