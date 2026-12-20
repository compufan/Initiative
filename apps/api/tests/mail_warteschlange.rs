//! Die Mail-Warteschlange gegen einen lokalen Server, der Brevo nachahmt:
//! genau einmal gesendet, Wiederholung nach einem Fehler, Anhang dabei,
//! Schlüssel im Kopf, nach dem Versand keine Werte mehr in der Tabelle.
//!
//! Eigene Testdatei (eigener Prozess), damit kein anderer Test mit Senke
//! dieselben Zeilen beansprucht.

use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::{Json, Router};
use initiative_api::config::Config;
use initiative_api::mail::{self, Anhang, MailEinstellungen, MailModus, NeueMail};
use initiative_api::state::AppState;
use initiative_api::MIGRATOR;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Default)]
struct Nachahmung {
    /// (api-key, Rumpf) je Aufruf.
    aufrufe: Vec<(String, Value)>,
}

async fn brevo(
    State(zustand): State<Arc<Mutex<Nachahmung>>>,
    kopf: HeaderMap,
    Json(rumpf): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let mut zustand = zustand.lock().unwrap();
    let schluessel = kopf
        .get("api-key")
        .and_then(|w| w.to_str().ok())
        .unwrap_or("")
        .to_string();
    zustand.aufrufe.push((schluessel, rumpf));
    // Der erste Aufruf scheitert wie ein überlasteter Dienst.
    if zustand.aufrufe.len() == 1 {
        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({})));
    }
    (
        StatusCode::CREATED,
        Json(json!({ "messageId": "<test@brevo>" })),
    )
}

#[tokio::test]
async fn genau_einmal_und_wiederholung_nach_fehler() {
    let Ok(url) = std::env::var("TEST_DATABASE_URL").or_else(|_| std::env::var("DATABASE_URL"))
    else {
        return;
    };
    let zustand = Arc::new(Mutex::new(Nachahmung::default()));
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let adresse = lauscher.local_addr().unwrap();
    let server = Router::new()
        .route("/v3/smtp/email", post(brevo))
        .with_state(zustand.clone());
    tokio::spawn(async move { axum::serve(lauscher, server).await.unwrap() });

    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("LOCAL_STORAGE_DIR", "./.data/test-uploads");
    let mut config = Config::from_env().expect("config");
    config.mail = MailEinstellungen {
        modus: MailModus::Brevo,
        api_key: Some("test-schluessel".into()),
        api_url: format!("http://{adresse}/v3/smtp/email"),
        absender: "app@beispiel.de".into(),
        ..MailEinstellungen::senke()
    };
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    // Liegengebliebenes aus früheren Läufen soll diesen Test nicht stören.
    sqlx::query("update mail_ausgang set status = 'verworfen' where status in ('offen', 'sendet')")
        .execute(&state.pool)
        .await
        .unwrap();

    let an = format!("q{}@beispiel.de", Uuid::now_v7().simple());
    let mut tx = state.pool.begin().await.unwrap();
    let eingereiht = mail::einreihen(
        &mut tx,
        &state.config.mail,
        NeueMail {
            user_id: None,
            an: &an,
            vorlage: "passwort_geaendert",
            werte: json!({ "name": "<Tim>", "wie": "in der App" }),
            token_id: None,
            anhaenge: vec![Anhang {
                name: "termin.ics".into(),
                typ: "text/calendar".into(),
                inhalt: b"BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n".to_vec(),
            }],
        },
    )
    .await
    .unwrap();
    assert!(eingereiht);
    // Zurückgerollt heisst: keine Mail.
    tx.rollback().await.unwrap();
    assert_eq!(mail::dienst::durchgang(&state).await.unwrap(), 0);
    assert!(zustand.lock().unwrap().aufrufe.is_empty());

    let mut tx = state.pool.begin().await.unwrap();
    mail::einreihen(
        &mut tx,
        &state.config.mail,
        NeueMail {
            user_id: None,
            an: &an,
            vorlage: "passwort_geaendert",
            werte: json!({ "name": "<Tim>", "wie": "in der App" }),
            token_id: None,
            anhaenge: vec![Anhang {
                name: "termin.ics".into(),
                typ: "text/calendar".into(),
                inhalt: b"BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n".to_vec(),
            }],
        },
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    // Erster Versuch: 503 → später erneut.
    assert_eq!(mail::dienst::durchgang(&state).await.unwrap(), 0);
    let (status, versuche, fehler): (String, i32, Option<String>) =
        sqlx::query_as("select status, versuche, fehler from mail_ausgang where empfaenger = $1")
            .bind(&an)
            .fetch_one(&state.pool)
            .await
            .unwrap();
    assert_eq!(
        (status.as_str(), versuche, fehler.as_deref()),
        ("offen", 1, Some("http_503"))
    );
    // Noch nicht fällig: nichts passiert.
    assert_eq!(mail::dienst::durchgang(&state).await.unwrap(), 0);
    assert_eq!(zustand.lock().unwrap().aufrufe.len(), 1);

    sqlx::query("update mail_ausgang set naechster_versuch_at = now() where empfaenger = $1")
        .bind(&an)
        .execute(&state.pool)
        .await
        .unwrap();
    assert_eq!(mail::dienst::durchgang(&state).await.unwrap(), 1);
    // Danach nie wieder.
    assert_eq!(mail::dienst::durchgang(&state).await.unwrap(), 0);

    let aufrufe = zustand.lock().unwrap().aufrufe.clone();
    assert_eq!(aufrufe.len(), 2);
    let (schluessel, rumpf) = &aufrufe[1];
    assert_eq!(schluessel, "test-schluessel");
    assert_eq!(rumpf["to"][0]["email"], json!(an));
    assert_eq!(rumpf["sender"]["email"], json!("app@beispiel.de"));
    assert_eq!(rumpf["attachment"][0]["name"], json!("termin.ics"));
    assert!(rumpf["htmlContent"]
        .as_str()
        .unwrap()
        .contains("&lt;Tim&gt;"));
    assert!(rumpf["textContent"].as_str().unwrap().contains("<Tim>"));

    let (status, werte, anhaenge, anbieter): (String, Value, Value, Option<String>) =
        sqlx::query_as(
            "select status, werte, anhaenge, anbieter_id from mail_ausgang where empfaenger = $1",
        )
        .bind(&an)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert_eq!(status, "gesendet");
    assert_eq!(werte, json!({}));
    assert_eq!(anhaenge, json!([]));
    assert_eq!(anbieter.as_deref(), Some("<test@brevo>"));
}
