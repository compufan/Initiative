//! Funde aus dem Review der HTTP-Handler (`src/modules`).
//!
//! Jeder Test hält einen Weg fest, auf dem eine Prüfung fehlte, die an der
//! gleichwertigen Stelle daneben schon stand.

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
}

impl Probe {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (status, _, bytes) = self.roh(method, uri, token, vec![], body).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn roh(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        kopfzeilen: Vec<(&str, String)>,
        body: Option<Value>,
    ) -> (StatusCode, Vec<(String, String)>, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        for (name, wert) in kopfzeilen {
            builder = builder.header(name, wert);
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
        let kopf = response
            .headers()
            .iter()
            .map(|(name, wert)| {
                (
                    name.as_str().to_string(),
                    wert.to_str().unwrap_or_default().to_string(),
                )
            })
            .collect();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, kopf, bytes.to_vec())
    }

    /// Registriert ein Konto und gibt Token, Kennung und Medien-Keks zurück.
    async fn konto(&self, name: &str) -> (String, String, String) {
        let (status, kopf, bytes) = self
            .roh(
                "POST",
                "/api/v1/auth/register",
                None,
                vec![],
                Some(json!({
                    "username": name,
                    "displayName": name,
                    "password": "richtigespasswort",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "Registrierung von {name}");
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        let keks = kopf
            .iter()
            .find(|(n, _)| n == "set-cookie")
            .map(|(_, w)| w.clone())
            .expect("Sitzungsantwort muss einen Medien-Keks tragen");
        let wert = keks
            .split(';')
            .next()
            .and_then(|erstes| erstes.split_once('='))
            .map(|(_, wert)| wert.to_string())
            .expect("Keks mit Wert");
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().to_string(),
            wert,
        )
    }

    async fn hochladen(&self, token: &str) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/api/v1/media/uploads",
                Some(token),
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": "bild.png",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();

        let grenze = "----initiativemedien";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"bild.png\"\r\n",
        );
        body.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        body.extend_from_slice(&png_pixel());
        body.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());

        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {token}"))
            .header(
                "content-type",
                format!("multipart/form-data; boundary={grenze}"),
            )
            .body(Body::from(body))
            .unwrap();
        let antwort = self.router.clone().oneshot(request).await.unwrap();
        assert_eq!(antwort.status(), StatusCode::OK, "Hochladen");
        kennung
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
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/review-module-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::remove_var("MEDIA_KEY");
    std::env::remove_var("MEDIA_AUTH");

    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state),
    })
}

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
}

async fn sperren(probe: &Probe, token: &str, wen: &str) {
    let (status, antwort) = probe
        .call(
            "PUT",
            &format!("/api/v1/users/{wen}/block"),
            Some(token),
            None,
        )
        .await;
    assert!(status.is_success(), "Sperren: {status} {antwort}");
}

/// Weitergeben (`/media/teilen`) schreibt eine Nachricht – und muss dieselbe
/// Prüfung bestehen wie das Senden: Eine Sperre im Einzelchat gilt auch hier.
#[tokio::test(flavor = "multi_thread")]
async fn weitergeben_achtet_die_sperre() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id, _) = probe.konto(&format!("anna{n}")).await;
    let (bodo, bodo_id, _) = probe.konto(&format!("bodo{n}")).await;
    let (status, chat) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "direct", "memberIds": [bodo_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let chat_id = chat["id"].as_str().unwrap().to_string();
    let bild = probe.hochladen(&anna).await;

    sperren(&probe, &bodo, &anna_id).await;

    let (status, antwort) = probe
        .call(
            "POST",
            "/api/v1/media/teilen",
            Some(&anna),
            Some(json!({ "ids": [bild], "conversationId": chat_id })),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "wer gesperrt ist, kann auch nichts weitergeben: {antwort}"
    );
}

/// Eine neue Gruppe mit jemandem, der mich gesperrt hat, geht nicht – genau
/// wie das nachträgliche Hinzufügen (`add_members`).
#[tokio::test(flavor = "multi_thread")]
async fn eine_gruppe_mit_einer_person_die_mich_sperrt_geht_nicht() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id, _) = probe.konto(&format!("anna{n}")).await;
    let (bodo, bodo_id, _) = probe.konto(&format!("bodo{n}")).await;
    let (_cleo, cleo_id, _) = probe.konto(&format!("cleo{n}")).await;
    sperren(&probe, &bodo, &anna_id).await;

    let (status, antwort) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Runde", "memberIds": [bodo_id, cleo_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{antwort}");

    // Ohne die sperrende Person geht es.
    let (status, antwort) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Runde", "memberIds": [cleo_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{antwort}");
}

/// Eine nachgereichte Umfrageoption braucht Text oder Datum – wie beim Anlegen.
#[tokio::test(flavor = "multi_thread")]
async fn eine_leere_option_laesst_sich_nicht_nachreichen() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _, _) = probe.konto(&format!("anna{n}")).await;
    let (_bodo, bodo_id, _) = probe.konto(&format!("bodo{n}")).await;
    let (status, chat) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Runde", "memberIds": [bodo_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let (status, umfrage) = probe
        .call(
            "POST",
            "/api/v1/polls",
            Some(&anna),
            Some(json!({
                "conversationId": chat["id"],
                "question": "Pizza?",
                "options": [{ "label": "Ja" }, { "label": "Nein" }],
                "allowAddOptions": true,
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{umfrage}");
    let pfad = format!("/api/v1/polls/{}/options", umfrage["id"].as_str().unwrap());

    for leer in [
        json!({}),
        json!({ "label": "   " }),
        json!({ "label": "x".repeat(500) }),
    ] {
        let (status, antwort) = probe.call("POST", &pfad, Some(&anna), Some(leer)).await;
        assert!(status.is_client_error(), "{status} {antwort}");
    }
    let (status, antwort) = probe
        .call(
            "POST",
            &pfad,
            Some(&anna),
            Some(json!({ "label": " Vielleicht " })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{antwort}");
}
fn png_pixel() -> Vec<u8> {
    const ROH: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    ROH.to_vec()
}
