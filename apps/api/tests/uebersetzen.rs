//! Übersetzen über ein selbst betriebenes LibreTranslate – gegen einen
//! kleinen nachgeahmten Dienst auf einem freien lokalen Port.
//!
//! Geprüft: nur Sichtbares (Mitglied, nicht geleert, nicht gelöscht, kein
//! Einmal-Ansehen), Formatierungsmarken gehen nicht an den Dienst, der
//! Zwischenspeicher fragt nicht doppelt, eine Bearbeitung übersetzt neu, die
//! Bremse je Konto, und „Dienst aus“ ist ein klares 503.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::routing::{get, post};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

/// Was der nachgeahmte Dienst gesehen hat.
#[derive(Default)]
struct Mitschrift {
    anfragen: AtomicUsize,
    texte: Mutex<Vec<String>>,
}

/// Startet den nachgeahmten LibreTranslate und liefert seine Adresse.
async fn nachgeahmter_dienst(mitschrift: Arc<Mitschrift>) -> String {
    let fuer_uebersetzen = mitschrift.clone();
    let dienst = Router::new()
        .route(
            "/languages",
            get(|| async {
                axum::Json(json!([
                    { "code": "en", "name": "English", "targets": ["de"] },
                    { "code": "de", "name": "German", "targets": ["en"] },
                ]))
            }),
        )
        .route(
            "/translate",
            post(move |axum::Json(anfrage): axum::Json<Value>| {
                let mitschrift = fuer_uebersetzen.clone();
                async move {
                    mitschrift.anfragen.fetch_add(1, Ordering::SeqCst);
                    let q = anfrage["q"].as_str().unwrap_or("").to_string();
                    mitschrift.texte.lock().unwrap().push(q.clone());
                    let ziel = anfrage["target"].as_str().unwrap_or("");
                    if ziel == "xx" {
                        return (
                            axum::http::StatusCode::BAD_REQUEST,
                            axum::Json(json!({ "error": "xx is not supported" })),
                        );
                    }
                    assert_eq!(anfrage["source"], "auto");
                    (
                        axum::http::StatusCode::OK,
                        axum::Json(json!({
                            "translatedText": format!("[{ziel}] {q}"),
                            "detectedLanguage": { "confidence": 90.0, "language": "en" },
                        })),
                    )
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

    async fn senden(&self, von: &Konto, chat: &str, text: &str) -> String {
        let (status, nachricht) = self
            .call(
                "POST",
                &format!("/conversations/{chat}/messages"),
                &von.token,
                Some(json!({ "type": "text", "body": text })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{nachricht}");
        nachricht["id"].as_str().unwrap().to_string()
    }

    async fn uebersetzen(&self, wer: &Konto, nachricht: &str, ziel: &str) -> (StatusCode, Value) {
        self.call(
            "POST",
            &format!("/messages/{nachricht}/uebersetzen?ziel={ziel}"),
            &wer.token,
            None,
        )
        .await
    }
}

async fn aufbauen(name: &str, uebersetzen_url: String) -> Option<Probe> {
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
        uebersetzen_url,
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

#[tokio::test(flavor = "multi_thread")]
async fn uebersetzt_nur_sichtbares_mit_zwischenspeicher() {
    let mitschrift = Arc::new(Mitschrift::default());
    let dienst = nachgeahmter_dienst(mitschrift.clone()).await;
    let Some(p) = aufbauen("uebersetzen", dienst).await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let anna = p.konto("uea").await;
    let bodo = p.konto("ueb").await;
    let fremd = p.konto("uef").await;
    let chat = p.chat(&anna, &[&bodo]).await;

    // Die Sprachliste für die Oberfläche.
    let (status, liste) = p
        .call("GET", "/uebersetzen/sprachen", &bodo.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(liste["an"], true);
    assert_eq!(liste["sprachen"][0]["code"], "de", "sortiert: {liste}");

    // Formatierung geht nicht an den Dienst, der Spoiler bleibt verdeckt.
    let nachricht = p.senden(&anna, &chat, "*Hello* _world_ ||geheim||").await;
    let (status, antwort) = p.uebersetzen(&bodo, &nachricht, "de").await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["quelle"], "en");
    assert_eq!(antwort["ziel"], "de");
    let gesendet = mitschrift.texte.lock().unwrap().last().cloned().unwrap();
    assert!(!gesendet.contains(['*', '_', '|']), "{gesendet}");
    assert!(!gesendet.contains("geheim"), "{gesendet}");
    assert_eq!(antwort["text"], format!("[de] {gesendet}"));

    // Zweimal dasselbe (auch von jemand anderem): kein zweiter Weg zum Dienst.
    let vorher = mitschrift.anfragen.load(Ordering::SeqCst);
    let (status, _) = p.uebersetzen(&anna, &nachricht, "de").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mitschrift.anfragen.load(Ordering::SeqCst), vorher);

    // Nach einer Bearbeitung wird neu übersetzt.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/messages/{nachricht}"),
            &anna.token,
            Some(json!({ "body": "Good morning" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, antwort) = p.uebersetzen(&bodo, &nachricht, "de").await;
    assert_eq!(antwort["text"], "[de] Good morning");
    assert_eq!(mitschrift.anfragen.load(Ordering::SeqCst), vorher + 1);

    // Wer nicht im Chat ist, bekommt nichts – nicht einmal die Bestätigung,
    // dass es die Nachricht gibt.
    let (status, _) = p.uebersetzen(&fremd, &nachricht, "de").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Eine Sprache, die der Dienst nicht kann, und kein Code: 400.
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "xx").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "DEUTSCH").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Für sich geleert: weg, auch für die Übersetzung (Zwischenspeicher
    // eingeschlossen – die Sichtprüfung kommt vor ihm).
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/leeren"),
            &bodo.token,
            None,
        )
        .await;
    assert!(status.is_success());
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "de").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Für alle gelöscht: auch für die Absenderin nicht mehr übersetzbar.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/messages/{nachricht}"),
            &anna.token,
            None,
        )
        .await;
    assert!(status.is_success());
    let (status, _) = p.uebersetzen(&anna, &nachricht, "de").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Einmal ansehbar: nie.
    sqlx::query("update messages set metadata = '{\"einmalAnsehen\": true}', deleted_at = null, body = 'x' where id = $1::uuid")
        .bind(&nachricht)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let (status, _) = p.uebersetzen(&anna, &nachricht, "de").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test(flavor = "multi_thread")]
async fn bremse_je_konto() {
    let mitschrift = Arc::new(Mitschrift::default());
    let dienst = nachgeahmter_dienst(mitschrift.clone()).await;
    let Some(p) = aufbauen("uebersetzen-bremse", dienst).await else {
        return;
    };
    let anna = p.konto("ubra").await;
    let bodo = p.konto("ubrb").await;
    let chat = p.chat(&anna, &[&bodo]).await;
    let nachricht = p.senden(&anna, &chat, "Hello").await;

    // Jede Zielsprache ist eine neue Übersetzung; nach dem Vorrat ist Schluss.
    let codes: Vec<String> = (b'a'..=b'z')
        .flat_map(|a| [format!("{}a", a as char), format!("{}b", a as char)])
        .collect();
    let mut gebremst = None;
    for (i, ziel) in codes.iter().enumerate() {
        let (status, _) = p.uebersetzen(&bodo, &nachricht, ziel).await;
        if status == StatusCode::TOO_MANY_REQUESTS {
            gebremst = Some(i);
            break;
        }
        assert_eq!(status, StatusCode::OK);
    }
    assert_eq!(gebremst, Some(30));
    // Ein anderes Konto ist davon nicht betroffen, und ein Treffer aus dem
    // Zwischenspeicher geht auch gebremst noch.
    let (status, _) = p.uebersetzen(&anna, &nachricht, "zz").await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "aa").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread")]
async fn dienst_aus_ist_ein_klares_503() {
    // Nicht eingerichtet.
    let Some(p) = aufbauen("uebersetzen-aus", String::new()).await else {
        return;
    };
    let anna = p.konto("uaa").await;
    let bodo = p.konto("uab").await;
    let chat = p.chat(&anna, &[&bodo]).await;
    let nachricht = p.senden(&anna, &chat, "Hello").await;
    let (status, liste) = p
        .call("GET", "/uebersetzen/sprachen", &bodo.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(liste, json!({ "an": false, "sprachen": [] }));
    let (status, antwort) = p.uebersetzen(&bodo, &nachricht, "de").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(
        antwort["error"]["message"]
            .as_str()
            .or(antwort["message"].as_str())
            .unwrap_or_default()
            .contains("nicht eingerichtet"),
        "{antwort}"
    );
    drop(p);

    // Eingetragen, aber niemand lauscht: ebenfalls 503, die Sprachliste leer.
    let frei = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tot = format!("http://{}", frei.local_addr().unwrap());
    drop(frei);
    let Some(p) = aufbauen("uebersetzen-tot", tot).await else {
        return;
    };
    let anna = p.konto("uta").await;
    let bodo = p.konto("utb").await;
    let chat = p.chat(&anna, &[&bodo]).await;
    let nachricht = p.senden(&anna, &chat, "Hello").await;
    let (_, liste) = p
        .call("GET", "/uebersetzen/sprachen", &bodo.token, None)
        .await;
    assert_eq!(liste, json!({ "an": true, "sprachen": [] }));
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "de").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}
