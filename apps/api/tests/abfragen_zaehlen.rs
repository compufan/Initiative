//! Wie viele Datenbankabfragen kostet es, ein Bild in eine grosse Gruppe zu
//! stellen?
//!
//! Ein Verweis auf ein fremdes Bild wird je Empfänger geschwärzt, wenn er es
//! nicht sehen darf. Früher hiess das: die Nachricht für JEDES Mitglied neu
//! laden – gut zehn Abfragen mal Gruppengrösse, bei zweihundert Leuten über
//! zweitausend Runden zur Datenbank für ein einziges Foto. Jetzt fragt eine
//! Abfrage für alle, wer welchen Verweis nicht sehen darf.
//!
//! Gezählt wird mit einer eigenen `tracing`-Schicht: sqlx meldet jede
//! Anweisung als Ereignis unter `sqlx::query`. Gezählt wird nur, was innerhalb
//! der Spanne „zaehlen“ geschieht – also nicht die Hintergrundarbeiter, die
//! nebenher ihre eigenen Abfragen stellen.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use tracing::Instrument;
use tracing_subscriber::layer::{Context, SubscriberExt};
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::Layer;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

struct Zaehler(Arc<AtomicUsize>);

impl<S> Layer<S> for Zaehler
where
    S: tracing::Subscriber + for<'a> LookupSpan<'a>,
{
    fn on_event(&self, event: &tracing::Event<'_>, ctx: Context<'_, S>) {
        if event.metadata().target() != "sqlx::query" {
            return;
        }
        if let Some(scope) = ctx.event_scope(event) {
            if scope.from_root().any(|span| span.name() == "zaehlen") {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
    }
}

fn zaehler() -> Arc<AtomicUsize> {
    static ZAEHLER: OnceLock<Arc<AtomicUsize>> = OnceLock::new();
    ZAEHLER
        .get_or_init(|| {
            let zahl = Arc::new(AtomicUsize::new(0));
            tracing::subscriber::set_global_default(
                tracing_subscriber::registry().with(Zaehler(zahl.clone())),
            )
            .expect("eine Schicht für diesen Testlauf");
            zahl
        })
        .clone()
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

impl Probe {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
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

    async fn konto(&self, name: &str) -> (String, Uuid) {
        let (status, body) = self
            .call(
                "POST",
                "/api/v1/auth/register",
                None,
                Some(json!({
                    "username": name,
                    "displayName": name,
                    "password": "richtigespasswort",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "Registrierung von {name}");
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().parse().unwrap(),
        )
    }

    async fn hochladen(&self, token: &str) -> String {
        let png = png_pixel();
        let (status, upload) = self
            .call(
                "POST",
                "/api/v1/media/uploads",
                Some(token),
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png.len(),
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
        body.extend_from_slice(&png);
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

    /// Bodo stellt Annas Bild (aus ihrer Sammlung, die er sehen darf) in eine
    /// Gruppe mit `andere` weiteren Leuten, die das Bild NICHT sehen dürfen.
    /// Zurück: die Zahl der Abfragen für das Teilen und was Bodo und eine der
    /// anderen über den Rundruf bekommen haben.
    async fn teilen_in_gruppe(&self, andere: usize) -> (usize, Value, Value) {
        let n = kurz();
        let (anna, _) = self.konto(&format!("qanna{n}")).await;
        let (bodo, bodo_id) = self.konto(&format!("qbodo{n}")).await;
        let mut mitglieder = Vec::new();
        for i in 0..andere {
            mitglieder.push(self.konto(&format!("q{i}x{n}")).await.1);
        }
        let (status, sammlung) = self
            .call(
                "POST",
                "/api/v1/collections",
                Some(&anna),
                Some(json!({ "name": "Urlaub" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);
        let sammlung = sammlung["id"].as_str().unwrap().to_string();
        let (status, _) = self
            .call(
                "POST",
                &format!("/api/v1/collections/{sammlung}/grants"),
                Some(&anna),
                Some(json!({ "userId": bodo_id, "level": "view" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);
        let bild = self.hochladen(&anna).await;
        let (status, _) = self
            .call(
                "POST",
                &format!("/api/v1/collections/{sammlung}/items"),
                Some(&anna),
                Some(json!({ "attachmentId": bild })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);

        let (status, chat) = self
            .call(
                "POST",
                "/api/v1/conversations",
                Some(&bodo),
                Some(json!({ "type": "group", "title": "Gross", "memberIds": mitglieder })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{chat}");
        let chat = chat["id"].as_str().unwrap().to_string();

        let (_, mut bei_bodo, _) = self.state.hub.register(bodo_id);
        let (_, mut bei_erstem, _) = self.state.hub.register(mitglieder[0]);

        let zahl = zaehler();
        let vorher = zahl.load(Ordering::SeqCst);
        let (status, nachricht) = self
            .call(
                "POST",
                "/api/v1/media/teilen",
                Some(&bodo),
                Some(json!({ "ids": [bild], "conversationId": chat })),
            )
            .instrument(tracing::info_span!("zaehlen"))
            .await;
        let abfragen = zahl.load(Ordering::SeqCst) - vorher;
        assert_eq!(status, StatusCode::OK, "{nachricht}");
        let id = nachricht["id"].as_str().unwrap().to_string();

        let anhang = |ausgang: &mut initiative_api::realtime::hub::Ausgang| -> Value {
            while let Ok(rahmen) = ausgang.empfang.try_recv() {
                let rahmen: Value = serde_json::from_str(&rahmen).unwrap();
                if rahmen["type"] == "message.new" {
                    let n = rahmen
                        .get("payload")
                        .or_else(|| rahmen.get("data"))
                        .and_then(|p| p.get("message"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    if n["id"] == id.as_str() {
                        return n["attachments"][0].clone();
                    }
                }
            }
            panic!("keine message.new für {id}");
        };
        (abfragen, anhang(&mut bei_bodo), anhang(&mut bei_erstem))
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
    std::env::set_var("RATE_LIMIT", "false");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/zaehlen-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::remove_var("MEDIA_KEY");
    std::env::remove_var("MEDIA_AUTH");
    let _ = zaehler();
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

#[tokio::test(flavor = "multi_thread")]
async fn verweis_in_grosser_gruppe_kostet_nicht_mehr_abfragen() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let (klein, bodo_klein, fremd_klein) = probe.teilen_in_gruppe(2).await;
    let (gross, bodo_gross, fremd_gross) = probe.teilen_in_gruppe(12).await;
    eprintln!("Abfragen beim Teilen: 3 Mitglieder {klein}, 13 Mitglieder {gross}");

    // Dasselbe Ergebnis wie vorher: Wer Zugriff hat, sieht das Bild; wer
    // keinen hat, bekommt die geschwärzte Fassung mit dem Sammlungsnamen.
    for (bodo, fremd) in [(&bodo_klein, &fremd_klein), (&bodo_gross, &fremd_gross)] {
        assert!(bodo.get("freigabeFehlt").is_none(), "{bodo}");
        assert_eq!(bodo["fileName"], "bild.png", "{bodo}");
        assert_eq!(fremd["freigabeFehlt"], true, "{fremd}");
        assert_eq!(fremd["sammlungName"], "Urlaub", "{fremd}");
        assert!(fremd.get("fileName").is_none_or(Value::is_null), "{fremd}");
    }

    // Zehn Mitglieder mehr dürfen höchstens eine Handvoll Abfragen mehr kosten
    // (etwa für Mitteilungen) – nicht zehn Mal eine ganze Nachricht.
    assert!(
        gross <= klein + 10,
        "Abfragen wachsen mit der Gruppe: {klein} → {gross}"
    );
}
