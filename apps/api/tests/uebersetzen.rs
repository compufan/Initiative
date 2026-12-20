//! Übersetzen über den eigenen Übersetzer (Schnittstelle wie LibreTranslate)
//! – gegen einen kleinen nachgeahmten Dienst auf einem freien lokalen Port –
//! und die Modell-Auslieferung für den Geräte-Weg.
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
    quellen: Mutex<Vec<String>>,
}

/// Startet den nachgeahmten Übersetzer (Sprachen en, de, ga) und liefert
/// seine Adresse.
async fn nachgeahmter_dienst(mitschrift: Arc<Mitschrift>) -> String {
    let sprachen = ["en", "de", "ga"].map(String::from).to_vec();
    nachgeahmter_dienst_mit(mitschrift, sprachen).await
}

async fn nachgeahmter_dienst_mit(mitschrift: Arc<Mitschrift>, sprachen: Vec<String>) -> String {
    let fuer_uebersetzen = mitschrift.clone();
    let liste: Vec<Value> = sprachen
        .iter()
        .map(|code| json!({ "code": code, "name": code, "targets": sprachen }))
        .collect();
    let dienst = Router::new()
        .route(
            "/languages",
            get(move || {
                let liste = liste.clone();
                async move { axum::Json(Value::Array(liste)) }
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
                    let quelle = anfrage["source"].as_str().unwrap_or("").to_string();
                    mitschrift.quellen.lock().unwrap().push(quelle.clone());
                    if quelle == "auto" {
                        (
                            axum::http::StatusCode::OK,
                            axum::Json(json!({
                                "translatedText": format!("[{ziel}] {q}"),
                                "detectedLanguage": { "confidence": 90.0, "language": "en" },
                            })),
                        )
                    } else {
                        // Mit bekannter Ausgangssprache meldet der echte
                        // Dienst keine erkannte Sprache.
                        (
                            axum::http::StatusCode::OK,
                            axum::Json(
                                json!({ "translatedText": format!("[{quelle}>{ziel}] {q}") }),
                            ),
                        )
                    }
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
    assert_eq!(liste["geraet"], true);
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

    // Eine Sprache, die der Dienst nicht anbietet, und kein Code: 400 –
    // und zwar ohne den Dienst zu fragen (Server-Weg nur für Server-Sprachen).
    let vorher = mitschrift.anfragen.load(Ordering::SeqCst);
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "fr").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "DEUTSCH").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p
        .call(
            "POST",
            &format!("/messages/{nachricht}/uebersetzen?ziel=de&quelle=fr"),
            &bodo.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(mitschrift.anfragen.load(Ordering::SeqCst), vorher);

    // Die vom Gerät erkannte Ausgangssprache geht als `source` mit
    // (der Dienst erkennt Irisch nicht selbst).
    let irisch = p.senden(&anna, &chat, "Dia duit").await;
    let (status, antwort) = p
        .call(
            "POST",
            &format!("/messages/{irisch}/uebersetzen?ziel=de&quelle=ga"),
            &bodo.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["text"], "[ga>de] Dia duit");
    assert_eq!(antwort["quelle"], "ga");
    assert_eq!(
        mitschrift
            .quellen
            .lock()
            .unwrap()
            .last()
            .map(String::as_str),
        Some("ga")
    );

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
    // Viele Zielsprachen, damit die Bremse greift und nicht die Sprachliste.
    let codes: Vec<String> = (b'a'..=b'z')
        .flat_map(|a| [format!("{}a", a as char), format!("{}b", a as char)])
        .collect();
    let dienst = nachgeahmter_dienst_mit(mitschrift.clone(), codes.clone()).await;
    let Some(p) = aufbauen("uebersetzen-bremse", dienst).await else {
        return;
    };
    let anna = p.konto("ubra").await;
    let bodo = p.konto("ubrb").await;
    let chat = p.chat(&anna, &[&bodo]).await;
    let nachricht = p.senden(&anna, &chat, "Hello").await;

    // Jede Zielsprache ist eine neue Übersetzung; nach dem Vorrat ist Schluss.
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
    let (status, _) = p.uebersetzen(&anna, &nachricht, "zb").await;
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
    assert_eq!(
        liste,
        json!({ "an": false, "geraet": true, "sprachen": [] })
    );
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
    assert_eq!(liste, json!({ "an": true, "geraet": true, "sprachen": [] }));
    let (status, _) = p.uebersetzen(&bodo, &nachricht, "de").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

/// Geräte-Weg: Katalog und Modelldateien. Mozillas CDN ist nachgeahmt – er
/// liefert absichtlich falsche Bytes, die der Server verwerfen muss. Eine
/// schon abgelegte Datei geht ohne Rückfrage beim CDN raus.
#[tokio::test(flavor = "multi_thread")]
async fn geraet_liefert_nur_gepruefte_modelle() {
    let cdn_anfragen = Arc::new(AtomicUsize::new(0));
    let zaehler = cdn_anfragen.clone();
    let cdn = Router::new().fallback(move || {
        let zaehler = zaehler.clone();
        async move {
            zaehler.fetch_add(1, Ordering::SeqCst);
            "keine echte Modelldatei"
        }
    });
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let cdn_adresse = format!("http://{}", lauscher.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(lauscher, cdn).await.unwrap() });
    let ablage = format!("./.data/uebersetzen-geraet-{}", Uuid::now_v7().simple());
    std::env::set_var("UEBERSETZEN_GERAET_QUELLE", &cdn_adresse);
    std::env::set_var("UEBERSETZEN_GERAET_DIR", &ablage);

    let Some(p) = aufbauen("uebersetzen-geraet", String::new()).await else {
        return;
    };
    let anna = p.konto("uga").await;
    let (status, katalog) = p
        .call("GET", "/uebersetzen/geraet/katalog", &anna.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(katalog["an"], true);
    let pakete = katalog["pakete"].as_array().unwrap();
    let ende = pakete
        .iter()
        .find(|p| p["von"] == "en" && p["nach"] == "de")
        .expect("en>de im Katalog");
    let modell = ende["dateien"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["typ"] == "model")
        .unwrap();
    assert!(
        modell.get("pfad").is_none(),
        "CDN-Pfad geht nicht ans Gerät"
    );
    let sha = modell["sha256"].as_str().unwrap();
    let groesse = modell["groesse"].as_u64().unwrap();

    // Unbekannt: 404, ohne das CDN zu fragen.
    let (status, _) = p
        .call(
            "GET",
            &format!("/uebersetzen/geraet/datei/{}", "0".repeat(64)),
            &anna.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(cdn_anfragen.load(Ordering::SeqCst), 0);

    // Falsche Bytes vom CDN: verworfen, nichts bleibt liegen.
    let (status, _) = p
        .call(
            "GET",
            &format!("/uebersetzen/geraet/datei/{sha}"),
            &anna.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(cdn_anfragen.load(Ordering::SeqCst), 1);
    assert!(!std::path::Path::new(&ablage).join(sha).exists());
    assert!(!std::path::Path::new(&ablage)
        .join(format!("{sha}.teil"))
        .exists());

    // Liegt die Datei schon (hier: Platzhalter in passender Grösse), geht sie
    // ohne CDN raus, mit einer Kopfzeile, die das Gerät für immer behalten darf.
    std::fs::create_dir_all(&ablage).unwrap();
    std::fs::File::create(std::path::Path::new(&ablage).join(sha))
        .unwrap()
        .set_len(groesse)
        .unwrap();
    let antwort = p
        .router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/uebersetzen/geraet/datei/{sha}"))
                .header("authorization", format!("Bearer {}", anna.token))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(antwort.status(), StatusCode::OK);
    assert!(antwort.headers()["cache-control"]
        .to_str()
        .unwrap()
        .contains("immutable"));
    let bytes = antwort.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(bytes.len() as u64, groesse);
    assert_eq!(cdn_anfragen.load(Ordering::SeqCst), 1);

    // Ohne Anmeldung: nichts.
    let (status, _) = p
        .call("GET", "/uebersetzen/geraet/katalog", "kaputt", None)
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let _ = std::fs::remove_dir_all(&ablage);
}
