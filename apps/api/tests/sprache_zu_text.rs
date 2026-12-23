//! Sprachnachrichten als Text: Auslieferung der Whisper-Modelle.
//!
//! Umgewandelt wird auf dem Gerät; der Server liefert nur Modelldateien aus
//! einem festen Katalog (sha256 je Datei). Hugging Face ist hier ein kleiner
//! nachgeahmter Dienst, der wie das Original erst umleitet und dann falsche
//! Bytes liefert – der Server muss sie verwerfen. Eine schon abgelegte Datei
//! geht ohne Rückfrage raus. `SPRACHE_ZU_TEXT=aus` blendet alles aus.
//!
//! Ein Test statt mehrerer: Die Schalter stehen in der Umgebung des Prozesses.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{Request, StatusCode, Uri};
use axum::response::{IntoResponse, Redirect};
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

impl Probe {
    async fn get(&self, uri: &str, token: &str) -> (StatusCode, Value, axum::http::HeaderMap) {
        let antwort = self
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1{uri}"))
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = antwort.status();
        let kopf = antwort.headers().clone();
        let bytes = antwort.into_body().collect().await.unwrap().to_bytes();
        let wert = serde_json::from_slice(&bytes).unwrap_or(json!({ "laenge": bytes.len() }));
        (status, wert, kopf)
    }

    async fn konto(&self) -> String {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("stt{}", &kennung[kennung.len() - 10..]);
        let antwort = self
            .router
            .clone()
            .oneshot(
                Request::builder()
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
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(antwort.status(), StatusCode::CREATED);
        let bytes = antwort.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        body["accessToken"].as_str().unwrap().to_string()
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
    std::env::set_var("DATABASE_POOL_MAX", "4");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/stt-{}", Uuid::now_v7().simple()),
    );
    let config = Config {
        rate_limit: false,
        ..Config::from_env().expect("config")
    };
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn liefert_nur_gepruefte_whisper_modelle() {
    // Nachgeahmtes Hugging Face: /resolve/… leitet um, das Ziel liefert Unsinn.
    let pfade = Arc::new(Mutex::new(Vec::<String>::new()));
    let anfragen = Arc::new(AtomicUsize::new(0));
    let (p2, a2) = (pfade.clone(), anfragen.clone());
    let hf = Router::new().fallback(move |uri: Uri| {
        let (pfade, anfragen) = (p2.clone(), a2.clone());
        async move {
            anfragen.fetch_add(1, Ordering::SeqCst);
            pfade.lock().unwrap().push(uri.path().to_string());
            if uri.path().contains("/resolve/") {
                Redirect::temporary("/cdn/datei").into_response()
            } else {
                "keine echte Modelldatei".into_response()
            }
        }
    });
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let adresse = format!("http://{}/", lauscher.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(lauscher, hf).await.unwrap() });
    let ablage = format!("./.data/stt-modelle-{}", Uuid::now_v7().simple());
    std::env::set_var("SPRACHE_ZU_TEXT_QUELLE", &adresse);
    std::env::set_var("UEBERSETZEN_GERAET_DIR", &ablage);
    std::env::remove_var("SPRACHE_ZU_TEXT");

    let Some(p) = aufbauen().await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let anna = p.konto().await;

    // Katalog: Tiny bis Turbo, mit Form für den Decoder, ohne Pfade beim Dienst.
    let (status, katalog, _) = p.get("/sprache-zu-text/katalog", &anna).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(katalog["an"], true);
    let pakete = katalog["pakete"].as_array().unwrap();
    let tiny = pakete
        .iter()
        .find(|p| p["id"] == "whisper-tiny")
        .expect("Tiny im Katalog");
    assert!(pakete.iter().any(|p| p["id"] == "whisper-base"));
    let turbo = pakete
        .iter()
        .find(|p| p["id"] == "whisper-large-v3-turbo")
        .expect("Turbo im Katalog");
    assert_eq!(turbo["mel"], 128);
    assert_eq!(turbo["sprachen"], 100);
    assert_eq!(turbo["fuer"], "grafik");
    assert_eq!(tiny["mel"], 80);
    assert_eq!(tiny["schichten"], 4);
    assert_eq!(tiny["koepfe"], 6);
    let dateien = tiny["dateien"].as_array().unwrap();
    assert_eq!(
        tiny["groesse"].as_u64().unwrap(),
        dateien
            .iter()
            .map(|d| d["groesse"].as_u64().unwrap())
            .sum::<u64>()
    );
    assert!(dateien.iter().all(|d| d.get("pfad").is_none()));
    let vocab = dateien.iter().find(|d| d["typ"] == "vocab").unwrap();
    let sha = vocab["sha256"].as_str().unwrap();
    let groesse = vocab["groesse"].as_u64().unwrap();

    // Unbekannt: 404, ohne nachzufragen.
    let (status, _, _) = p
        .get(&format!("/sprache-zu-text/datei/{}", "0".repeat(64)), &anna)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(anfragen.load(Ordering::SeqCst), 0);

    // Falsche Bytes (nach der Umleitung): verworfen, nichts bleibt liegen.
    let (status, _, _) = p.get(&format!("/sprache-zu-text/datei/{sha}"), &anna).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    let gefragt = pfade.lock().unwrap().clone();
    assert_eq!(gefragt.len(), 2, "{gefragt:?}");
    assert!(
        gefragt[0].starts_with("/onnx-community/whisper-tiny/resolve/")
            && gefragt[0].ends_with("/vocab.json")
            && !gefragt[0].contains("/main/"),
        "auf einen Commit festgenagelt: {gefragt:?}"
    );
    assert!(!std::path::Path::new(&ablage).join(sha).exists());

    // Liegt die Datei schon (Platzhalter in passender Grösse), geht sie ohne
    // Rückfrage raus – das ist auch der Weg, den die Verwaltung von Hand legt.
    std::fs::create_dir_all(&ablage).unwrap();
    std::fs::File::create(std::path::Path::new(&ablage).join(sha))
        .unwrap()
        .set_len(groesse)
        .unwrap();
    let (status, wert, kopf) = p.get(&format!("/sprache-zu-text/datei/{sha}"), &anna).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(wert["laenge"].as_u64(), Some(groesse));
    assert!(kopf["cache-control"]
        .to_str()
        .unwrap()
        .contains("immutable"));
    assert_eq!(anfragen.load(Ordering::SeqCst), 2);
    assert_eq!(kopf["accept-ranges"], "bytes");

    // Weiterladen nach einem Abbruch: ein Ausschnitt mit 206.
    let antwort = p
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/sprache-zu-text/datei/{sha}"))
                .header("authorization", format!("Bearer {anna}"))
                .header("range", "bytes=1000-")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(antwort.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        antwort.headers()["content-range"],
        format!("bytes 1000-{}/{groesse}", groesse - 1).as_str()
    );
    let rest = antwort.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(rest.len() as u64, groesse - 1000);
    let antwort = p
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/sprache-zu-text/datei/{sha}"))
                .header("authorization", format!("Bearer {anna}"))
                .header("range", format!("bytes={groesse}-"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(antwort.status(), StatusCode::RANGE_NOT_SATISFIABLE);

    // Ohne Anmeldung: nichts.
    let (status, _, _) = p.get("/sprache-zu-text/katalog", "kaputt").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _, _) = p
        .get(&format!("/sprache-zu-text/datei/{sha}"), "kaputt")
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Ausgeschaltet: leerer Katalog (die App blendet die Funktion aus), 503.
    std::env::set_var("SPRACHE_ZU_TEXT", "aus");
    let (status, katalog, _) = p.get("/sprache-zu-text/katalog", &anna).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(katalog["an"], false);
    assert_eq!(katalog["pakete"], json!([]));
    let (status, _, _) = p.get(&format!("/sprache-zu-text/datei/{sha}"), &anna).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    std::env::remove_var("SPRACHE_ZU_TEXT");
    let _ = std::fs::remove_dir_all(&ablage);
}
