//! Instanzen: vollständig getrennte Ablagen auf einem Server.
//!
//! Geprüft wird vor allem, was NICHT gehen darf: Ein Token aus Instanz A
//! liest oder schreibt in B nichts – über jede Klasse von Endpunkten
//! (Nachrichten, Dateien, Sammlungen, Kalender/ICS, Suche, Export, Bots und
//! Webhooks, Echtzeit, Einladungen, Verwaltung). Die Trennung steckt in der
//! Verbindung (eigenes Schema je Instanz, `search_path`), nicht in einzelnen
//! `where`-Bedingungen – deshalb treffen die Proben hier dieselben Pfade wie
//! jede Anfrage, nur mit dem Schlüssel der falschen Instanz.
//!
//! Dazu: Ohne Schalter (`INSTANZEN` aus) sieht alles aus wie bisher, und die
//! Migrationen lassen sich beliebig oft wiederholen – in der ersten Instanz
//! wie in jeder weiteren.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use base64::Engine;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, instanzen, MIGRATOR};

const GEHEIMNIS: &str = "test-secret-value-at-least-16-characters";
const PASSWORT: &str = "richtigespasswort";

struct Probe {
    router: Router,
    state: AppState,
}

#[derive(Clone)]
struct Konto {
    name: String,
    token: String,
    erneuern: String,
    id: String,
    antwort: Value,
}

struct Antwort {
    status: StatusCode,
    kopf: axum::http::HeaderMap,
    rumpf: Value,
    roh: Vec<u8>,
}

impl Probe {
    async fn senden(
        &self,
        methode: &str,
        pfad: &str,
        token: Option<&str>,
        instanz: Option<&str>,
        rumpf: Option<Value>,
    ) -> Antwort {
        let mut anfrage = Request::builder().method(methode).uri(pfad);
        if let Some(token) = token {
            anfrage = anfrage.header("authorization", format!("Bearer {token}"));
        }
        if let Some(instanz) = instanz {
            anfrage = anfrage.header(instanzen::KOPF, instanz);
        }
        let anfrage = match rumpf {
            Some(rumpf) => anfrage
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&rumpf).unwrap()))
                .unwrap(),
            None => anfrage.body(Body::empty()).unwrap(),
        };
        let antwort = self.router.clone().oneshot(anfrage).await.unwrap();
        let status = antwort.status();
        let kopf = antwort.headers().clone();
        let roh = antwort
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        Antwort {
            status,
            kopf,
            rumpf: serde_json::from_slice(&roh).unwrap_or(Value::Null),
            roh,
        }
    }

    async fn rufen(
        &self,
        methode: &str,
        pfad: &str,
        wer: &Konto,
        rumpf: Option<Value>,
    ) -> (StatusCode, Value) {
        let a = self
            .senden(methode, pfad, Some(&wer.token), None, rumpf)
            .await;
        (a.status, a.rumpf)
    }

    async fn registrieren(&self, name: &str, instanz: Option<&str>, code: Option<&str>) -> Konto {
        let a = self
            .senden(
                "POST",
                "/api/v1/auth/register",
                None,
                instanz,
                Some(json!({
                    "username": name,
                    "displayName": name,
                    "password": PASSWORT,
                    "email": format!("{name}@example.org"),
                    "inviteCode": code,
                })),
            )
            .await;
        assert_eq!(
            a.status,
            StatusCode::CREATED,
            "Registrierung {name}: {}",
            a.rumpf
        );
        konto_aus(name, a.rumpf)
    }

    async fn anmelden(&self, name: &str, instanz: Option<&str>) -> Konto {
        let a = self
            .senden(
                "POST",
                "/api/v1/auth/login",
                None,
                instanz,
                Some(json!({ "username": name, "password": PASSWORT })),
            )
            .await;
        assert_eq!(a.status, StatusCode::OK, "Anmeldung {name}: {}", a.rumpf);
        konto_aus(name, a.rumpf)
    }

    async fn gruppe(&self, besitzer: &Konto, mitglieder: &[&Konto]) -> String {
        let ids: Vec<&str> = mitglieder.iter().map(|k| k.id.as_str()).collect();
        let (status, chat) = self
            .rufen(
                "POST",
                "/api/v1/conversations",
                besitzer,
                Some(json!({ "type": "group", "title": "Geheimrat", "memberIds": ids })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn hochladen(&self, wer: &Konto) -> String {
        let (status, upload) = self
            .rufen(
                "POST",
                "/api/v1/media/uploads",
                wer,
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": "geheim.png",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        assert!(
            upload["uploadUrl"].as_str().unwrap().contains("instanz="),
            "Die Upload-Adresse einer weiteren Instanz trägt ihre Marke: {upload}"
        );
        let grenze = "----initiativemedien";
        let mut rumpf = Vec::new();
        rumpf.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        rumpf.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"geheim.png\"\r\n",
        );
        rumpf.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        rumpf.extend_from_slice(&png_pixel());
        rumpf.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let anfrage = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", wer.token))
            .header(
                "content-type",
                format!("multipart/form-data; boundary={grenze}"),
            )
            .body(Body::from(rumpf))
            .unwrap();
        let antwort = self.router.clone().oneshot(anfrage).await.unwrap();
        assert_eq!(antwort.status(), StatusCode::OK, "Hochladen");
        kennung
    }
}

fn konto_aus(name: &str, rumpf: Value) -> Konto {
    Konto {
        name: name.to_string(),
        token: rumpf["accessToken"].as_str().unwrap().to_string(),
        erneuern: rumpf["refreshToken"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        id: rumpf["user"]["id"].as_str().unwrap().to_string(),
        antwort: rumpf,
    }
}

fn png_pixel() -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
        .unwrap()
}

fn vorlage(schluessel: &str) -> Value {
    let pfad = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/shared/src/bots/vorlagen.json"
    );
    let alle: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(pfad).unwrap()).unwrap();
    alle.into_iter()
        .find(|v| v["schluessel"] == schluessel)
        .unwrap()["regeln"]
        .clone()
}

/// Die Nutzlast eines JWT, ungeprüft gelesen.
fn nutzlast(token: &str) -> Value {
    let teil = token.split('.').nth(1).unwrap();
    serde_json::from_slice(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(teil)
            .unwrap(),
    )
    .unwrap()
}

fn kurz() -> String {
    Uuid::now_v7().simple().to_string()[20..].to_string()
}

fn ablage() -> String {
    format!("./.data/instanzen-{}", Uuid::now_v7().simple())
}

async fn aufbauen(an: bool) -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    let url = eigene_datenbank(&url, "in").await;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", GEHEIMNIS);
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("RATE_LIMIT", "false");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("ADMIN_PASSWORD", "admin-passwort-fuer-tests");
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    let mut config = Config::from_env().expect("config");
    config.database_pool_max = 4;
    // Der Schalter hier statt über die Umgebung: Beide Arten laufen in
    // diesem Programm nebeneinander.
    config.instanzen = an;
    config.local_storage_dir = ablage();
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    if an {
        state.instanzen.alle_hochfahren().await;
    }
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

/// Eine eigene, frische Datenbank je Testdatei: Instanzen anderer Testdateien
/// (alle mit eigenem Verbindungsvorrat) brächten Postgres sonst an seine
/// Grenze von 100 Verbindungen.
async fn eigene_datenbank(url: &str, zusatz: &str) -> String {
    static FERTIG: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
    FERTIG
        .get_or_init(|| async {
            let (basis, name) = url.rsplit_once('/').expect("Datenbank-Adresse");
            let name = name.split('?').next().unwrap_or(name);
            let neu = format!("{name}_{zusatz}");
            let verwaltung = sqlx::PgPool::connect(&format!("{basis}/postgres"))
                .await
                .expect("postgres");
            let _ = sqlx::query(&format!("drop database if exists {neu} with (force)"))
                .execute(&verwaltung)
                .await;
            sqlx::query(&format!("create database {neu}"))
                .execute(&verwaltung)
                .await
                .expect("create database");
            verwaltung.close().await;
            format!("{basis}/{neu}")
        })
        .await
        .clone()
}

macro_rules! probe {
    ($an:expr) => {
        match aufbauen($an).await {
            Some(p) => p,
            None => {
                eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
                return;
            }
        }
    };
}

/// Nicht erlaubt: alles ausser 2xx. Erlaubt sind 401/403/404 – welche der
/// drei, hängt vom Endpunkt ab (die fremde Kennung gibt es hier schlicht
/// nicht).
fn abgelehnt(status: StatusCode, was: &str, rumpf: &Value) {
    assert!(
        matches!(
            status,
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
        ),
        "{was}: erwartet abgelehnt, war {status}: {rumpf}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn ohne_schalter_bleibt_alles_wie_bisher() {
    let p = probe!(false);
    assert!(!p.state.instanzen.an);
    assert!(p.state.instanz.ist_erste());
    let name = format!("ohne{}", kurz());
    let k = p.registrieren(&name, None, None).await;
    // Keine Instanz im Token, keine im Rumpf, kein Zusatz am Erneuerungs-Token.
    assert!(
        nutzlast(&k.token).get("ins").is_none(),
        "{}",
        nutzlast(&k.token)
    );
    assert!(k.antwort.get("instanz").is_none(), "{}", k.antwort);
    assert!(!k.erneuern.contains(".h"));
    // Der Kopf wird nicht beachtet – auch nicht mit Unsinn darin.
    let a = p
        .senden(
            "GET",
            "/api/v1/auth/me",
            Some(&k.token),
            Some("gibtsnicht"),
            None,
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
    // Erneuern wie bisher.
    let a = p
        .senden(
            "POST",
            "/api/v1/auth/refresh",
            None,
            None,
            Some(json!({ "refreshToken": k.erneuern })),
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
    assert!(a.rumpf.get("instanz").is_none());
    // Medien-Adressen ohne Marke, der Keks unter seinem alten Namen.
    assert!(!p.state.config.media_url(&Uuid::nil()).contains("instanz="));
    let anmeldung = p
        .senden(
            "POST",
            "/api/v1/auth/login",
            None,
            None,
            Some(json!({ "username": name, "password": PASSWORT })),
        )
        .await;
    let kekse: Vec<String> = anmeldung
        .kopf
        .get_all("set-cookie")
        .iter()
        .map(|w| w.to_str().unwrap().to_string())
        .collect();
    assert!(
        kekse.iter().any(|k| k.starts_with("initiative_medien=")),
        "{kekse:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn migrationen_lassen_sich_wiederholen() {
    let p = probe!(true);
    let slug = format!("mig{}", kurz());
    let alice = p.registrieren(&format!("mig{}", kurz()), None, None).await;
    let zeile = p
        .state
        .instanzen
        .anlegen(&slug, "Migration", alice.id.parse().unwrap(), None)
        .await
        .expect("anlegen");
    let zwei = p.state.instanzen.zustand(zeile.id).await.unwrap();
    // Noch einmal alles – in beiden Ablagen nichts Neues, kein Fehler.
    MIGRATOR.run(&p.state.pool).await.expect("erneut, erste");
    MIGRATOR.run(&zwei.pool).await.expect("erneut, zweite");
    let sql = include_str!("../migrations/0109_instanzen.sql");
    sqlx::raw_sql(sql)
        .execute(&p.state.pool)
        .await
        .expect("0109 erste");
    sqlx::raw_sql(sql)
        .execute(&zwei.pool)
        .await
        .expect("0109 zweite");
    sqlx::raw_sql(sql)
        .execute(&zwei.pool)
        .await
        .expect("0109 zweite, wieder");
    // Die neue Ablage hat dieselben Tabellen wie die erste.
    let tabellen = |schema: String| {
        let pool = p.state.pool.clone();
        async move {
            sqlx::query_scalar::<_, String>(
                "select table_name::text from information_schema.tables
                  where table_schema = $1 and table_type = 'BASE TABLE' order by 1",
            )
            .bind(schema)
            .fetch_all(&pool)
            .await
            .unwrap()
        }
    };
    let erste = tabellen("public".into()).await;
    let weitere = tabellen(zwei.instanz.schema.clone()).await;
    assert_eq!(erste, weitere, "dieselben Tabellen in beiden Ablagen");
    // Und die Verbindung der zweiten sieht zuerst ihr eigenes Schema.
    let pfad: String = sqlx::query_scalar("show search_path")
        .fetch_one(&zwei.pool)
        .await
        .unwrap();
    assert!(pfad.starts_with(&zwei.instanz.schema), "{pfad}");
    // Das Verzeichnis abzugleichen ist ebenfalls wiederholbar.
    instanzen::konten::verzeichnis_angleichen(&p.state.pool)
        .await
        .unwrap();
    instanzen::konten::verzeichnis_angleichen(&p.state.pool)
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn ein_token_aus_a_erreicht_in_b_nichts() {
    let p = probe!(true);
    let k = kurz();
    let alice = p.registrieren(&format!("alice{k}"), None, None).await;
    let bob = p.registrieren(&format!("bob{k}"), None, None).await;
    assert!(nutzlast(&alice.token).get("ins").is_none());
    assert_eq!(alice.antwort["instanz"]["slug"], "haupt");

    // Instanz B, von Alice angelegt (sie ist dort Admin).
    let slug = format!("b{k}");
    let zeile = p
        .state
        .instanzen
        .anlegen(&slug, "Instanz B", alice.id.parse().unwrap(), None)
        .await
        .expect("anlegen");
    let b = p.state.instanzen.zustand(zeile.id).await.unwrap();
    assert_eq!(b.instanz.schema, format!("instanz_{}", zeile.id));

    // Carol und Dora registrieren sich in B – ihr Konto hat dort die Heimat.
    let carol = p
        .registrieren(&format!("carol{k}"), Some(&slug), None)
        .await;
    let dora = p.registrieren(&format!("dora{k}"), Some(&slug), None).await;
    assert_eq!(nutzlast(&carol.token)["ins"], zeile.id);
    assert_eq!(carol.antwort["instanz"]["slug"], slug.as_str());
    assert!(carol.erneuern.ends_with(&format!(".h{}", zeile.id)));
    // Eine Anmeldung gilt für alle Instanzen, das Profil nicht: Alice holt
    // sich ein Token für B.
    let alice_b = p.anmelden(&alice.name, Some(&slug)).await;
    assert_eq!(nutzlast(&alice_b.token)["ins"], zeile.id);

    // ---------- Inhalte in B ----------
    let chat = p.gruppe(&carol, &[&dora]).await;
    let (s, nachricht) = p
        .rufen(
            "POST",
            &format!("/api/v1/conversations/{chat}/messages"),
            &carol,
            Some(json!({ "type": "text", "body": "geheimniszwei" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{nachricht}");
    let nachricht = nachricht["id"].as_str().unwrap().to_string();
    let anhang = p.hochladen(&carol).await;
    let (s, sammlung) = p
        .rufen(
            "POST",
            "/api/v1/collections",
            &carol,
            Some(json!({ "name": "Geheimakten" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{sammlung}");
    let sammlung = sammlung["id"].as_str().unwrap().to_string();
    let beginn = chrono::Utc::now() + chrono::Duration::days(3);
    let (s, termin) = p
        .rufen(
            "POST",
            "/api/v1/calendar/events",
            &carol,
            Some(
                json!({ "conversationId": chat, "title": "Geheimtreffen", "startsAt": beginn,
                         "endsAt": beginn + chrono::Duration::hours(1) }),
            ),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{termin}");
    let termin = termin["id"]
        .as_str()
        .or(termin["termin"]["id"].as_str())
        .unwrap()
        .to_string();
    let (s, bot) = p
        .rufen(
            "POST",
            &format!("/api/v1/conversations/{chat}/bots"),
            &carol,
            Some(json!({ "name": "Geheimbot", "regeln": vorlage("eigener") })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{bot}");
    let bot_id = bot["id"].as_str().unwrap().to_string();

    // Positive Kontrolle: Carol sieht alles in B.
    let (s, _) = p
        .rufen(
            "GET",
            &format!("/api/v1/conversations/{chat}/messages"),
            &carol,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, treffer) = p
        .rufen(
            "GET",
            "/api/v1/search/messages?q=geheimniszwei",
            &carol,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{treffer}");
    assert!(treffer.to_string().contains("geheimniszwei"), "{treffer}");

    // ---------- Proben mit Tokens der ersten Instanz ----------
    for (wer, konto) in [("Alice (A)", &alice), ("Bob (A)", &bob)] {
        let proben: Vec<(&str, String, Option<Value>)> = vec![
            ("GET", format!("/api/v1/conversations/{chat}"), None),
            (
                "GET",
                format!("/api/v1/conversations/{chat}/messages"),
                None,
            ),
            (
                "POST",
                format!("/api/v1/conversations/{chat}/messages"),
                Some(json!({ "type": "text", "body": "eingedrungen" })),
            ),
            (
                "DELETE",
                format!("/api/v1/messages/{nachricht}?scope=all"),
                None,
            ),
            ("GET", format!("/api/v1/media/{anhang}"), None),
            ("GET", format!("/api/v1/media/{anhang}/miniatur"), None),
            ("GET", format!("/api/v1/collections/{sammlung}"), None),
            ("GET", format!("/api/v1/collections/{sammlung}/items"), None),
            ("DELETE", format!("/api/v1/collections/{sammlung}"), None),
            ("GET", format!("/api/v1/calendar/events/{termin}"), None),
            (
                "GET",
                format!("/api/v1/calendar/events/{termin}/event.ics"),
                None,
            ),
            (
                "POST",
                format!("/api/v1/conversations/{chat}/export"),
                Some(json!({ "mitMedien": false })),
            ),
            ("GET", format!("/api/v1/bots/{bot_id}/laeufe"), None),
            (
                "PATCH",
                format!("/api/v1/bots/{bot_id}"),
                Some(json!({ "name": "übernommen" })),
            ),
            ("GET", format!("/api/v1/conversations/{chat}/bots"), None),
            ("GET", format!("/api/v1/users/{}", carol.id), None),
        ];
        for (methode, pfad, rumpf) in proben {
            let (s, r) = p.rufen(methode, &pfad, konto, rumpf).await;
            abgelehnt(s, &format!("{wer} {methode} {pfad}"), &r);
        }
        // Suche: findet nichts aus B.
        let (s, treffer) = p
            .rufen(
                "GET",
                "/api/v1/search/messages?q=geheimniszwei",
                konto,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::OK);
        assert!(
            !treffer.to_string().contains("geheimniszwei"),
            "{wer}: {treffer}"
        );
        // Eigener Datenexport: nichts aus B.
        let a = p
            .senden(
                "GET",
                "/api/v1/users/me/export",
                Some(&konto.token),
                None,
                None,
            )
            .await;
        assert!(
            !String::from_utf8_lossy(&a.roh).contains("geheimniszwei"),
            "{wer}: Export enthält Daten aus B"
        );
        // Mit ausdrücklicher Angabe von B: abgelehnt, bevor B etwas sieht.
        let a = p
            .senden(
                "GET",
                &format!("/api/v1/conversations/{chat}/messages"),
                Some(&konto.token),
                Some(&slug),
                None,
            )
            .await;
        assert_eq!(a.status, StatusCode::FORBIDDEN, "{}", a.rumpf);
        assert_eq!(a.rumpf["error"]["code"], "falsche_instanz", "{}", a.rumpf);
        let a = p
            .senden(
                "GET",
                &format!("/api/v1/conversations/{chat}/messages?instanz={slug}"),
                Some(&konto.token),
                None,
                None,
            )
            .await;
        assert_eq!(a.status, StatusCode::FORBIDDEN, "{}", a.rumpf);
    }

    // Kein Mitglied von B, also kein Token für B: Bob landet in seiner Instanz.
    let bob_b = p.anmelden(&bob.name, Some(&slug)).await;
    assert_eq!(bob_b.antwort["instanz"]["slug"], "haupt");
    assert!(nutzlast(&bob_b.token).get("ins").is_none());
    let a = p
        .senden(
            "POST",
            "/api/v1/auth/refresh",
            None,
            Some(&slug),
            Some(json!({ "refreshToken": bob_b.erneuern })),
        )
        .await;
    assert_eq!(a.status, StatusCode::FORBIDDEN, "{}", a.rumpf);
    assert_eq!(a.rumpf["error"]["code"], "keine_mitgliedschaft");
    // … und die Sitzung lebt danach weiter (nicht verbrannt).
    let a = p
        .senden(
            "POST",
            "/api/v1/auth/refresh",
            None,
            None,
            Some(json!({ "refreshToken": bob_b.erneuern })),
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);

    // ---------- Gefälschte Tokens ----------
    let claims = nutzlast(&carol.token);
    let sub = claims["sub"].as_str().unwrap();
    // B in der Nutzlast, aber mit dem Geheimnis von A unterschrieben.
    let falsch = initiative_api::auth::jwt::encode_fuer_instanz(
        sub,
        "access",
        GEHEIMNIS,
        600,
        None,
        Some(zeile.id),
    );
    let a = p
        .senden("GET", "/api/v1/auth/me", Some(&falsch), None, None)
        .await;
    assert_eq!(a.status, StatusCode::UNAUTHORIZED, "{}", a.rumpf);
    // Mit dem Geheimnis von B, aber ohne Instanz (also an A gerichtet).
    let falsch = initiative_api::auth::jwt::encode_fuer_instanz(
        sub,
        "access",
        &instanzen::geheimnis_fuer(GEHEIMNIS, zeile.id),
        600,
        None,
        None,
    );
    let a = p
        .senden("GET", "/api/v1/auth/me", Some(&falsch), None, None)
        .await;
    assert_eq!(a.status, StatusCode::UNAUTHORIZED, "{}", a.rumpf);

    // ---------- Proben mit Tokens aus B gegen A ----------
    let (s, a_chat) = p
        .rufen(
            "POST",
            "/api/v1/conversations",
            &alice,
            Some(json!({ "type": "group", "title": "A-Gruppe", "memberIds": [bob.id] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{a_chat}");
    let a_chat = a_chat["id"].as_str().unwrap().to_string();
    for (wer, konto) in [("Carol (B)", &carol), ("Alice (B)", &alice_b)] {
        for (methode, pfad) in [
            ("GET", format!("/api/v1/conversations/{a_chat}/messages")),
            ("GET", format!("/api/v1/conversations/{a_chat}")),
            ("GET", format!("/api/v1/users/{}", bob.id)),
        ] {
            let (s, r) = p.rufen(methode, &pfad, konto, None).await;
            abgelehnt(s, &format!("{wer} {methode} {pfad}"), &r);
        }
        let a = p
            .senden(
                "GET",
                "/api/v1/auth/me",
                Some(&konto.token),
                Some("haupt"),
                None,
            )
            .await;
        assert_eq!(a.status, StatusCode::FORBIDDEN, "{wer}: {}", a.rumpf);
    }
    // Alice hat in B ihr eigenes Profil – nicht das aus A.
    let (s, ich) = p.rufen("GET", "/api/v1/auth/me", &alice_b, None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ich["id"], alice.id.as_str());

    // ---------- Kalender-Abo (ICS) ----------
    let (_, ich) = p.rufen("GET", "/api/v1/auth/me", &carol, None).await;
    let kalender = ich["calendarToken"].as_str().unwrap().to_string();
    let ohne = p
        .senden(
            "GET",
            &format!("/api/v1/calendar/{kalender}/feed.ics"),
            None,
            None,
            None,
        )
        .await;
    abgelehnt(ohne.status, "ICS-Abo ohne Instanz", &ohne.rumpf);
    let mit = p
        .senden(
            "GET",
            &format!("/api/v1/calendar/{kalender}/feed.ics?instanz={slug}"),
            None,
            None,
            None,
        )
        .await;
    assert_eq!(mit.status, StatusCode::OK);
    let text = String::from_utf8_lossy(&mit.roh).to_string();
    assert!(text.contains("Geheimtreffen"), "{text}");
    assert!(
        text.contains(&format!("/i/{slug}/")),
        "Termin-Link mit Marke: {text}"
    );

    // ---------- Webhook eines Bots ----------
    {
        let adresse = bot["webhookUrl"]
            .as_str()
            .expect("Webhook-Adresse für die Besitzerin");
        assert!(adresse.contains(&format!("instanz={slug}")), "{adresse}");
        let pfad = adresse
            .trim_start_matches("http://localhost:8080")
            .split('?')
            .next()
            .unwrap()
            .to_string();
        let a = p
            .senden("POST", &pfad, None, None, Some(json!({ "text": "hallo" })))
            .await;
        abgelehnt(a.status, "Webhook von B an A", &a.rumpf);
    }

    // ---------- Echtzeit ----------
    let a = p
        .senden(
            "POST",
            "/api/v1/realtime/ticket",
            Some(&carol.token),
            None,
            None,
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
    let in_b: i64 = sqlx::query_scalar("select count(*) from echtzeit_tickets")
        .fetch_one(&b.pool)
        .await
        .unwrap();
    let in_a: i64 =
        sqlx::query_scalar("select count(*) from public.echtzeit_tickets where user_id = $1::uuid")
            .bind(&carol.id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(in_b >= 1 && in_a == 0, "Tickets nur in B: {in_b} / {in_a}");
    let a = p
        .senden(
            "POST",
            "/api/v1/realtime/ticket",
            Some(&carol.token),
            Some("haupt"),
            None,
        )
        .await;
    assert_eq!(a.status, StatusCode::FORBIDDEN);

    // ---------- Einladungen und Verwaltung ----------
    let (s, code) = p
        .rufen(
            "POST",
            "/api/v1/admin/invites",
            &alice_b,
            Some(json!({ "note": "für B", "maxUses": 5 })),
        )
        .await;
    assert!(s.is_success(), "{code}");
    let code = code["code"].as_str().unwrap().to_string();
    // Dora ist in B kein Admin.
    let (s, r) = p.rufen("GET", "/api/v1/admin/members", &dora, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{r}");
    // Alice' Mitgliederliste in B kennt Bob nicht.
    let (s, liste) = p
        .rufen("GET", "/api/v1/admin/members", &alice_b, None)
        .await;
    assert_eq!(s, StatusCode::OK, "{liste}");
    assert!(liste.to_string().contains(&carol.id));
    assert!(!liste.to_string().contains(&bob.id), "{liste}");
    // In A ist Alice (noch) kein Admin – ihre Rolle in B gilt dort nicht.
    let (s, r) = p.rufen("GET", "/api/v1/admin/members", &alice, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{r}");
    // A-Admin (Admin-Passwort) sieht die Codes von B nicht.
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/admin/unlock",
            &bob,
            Some(json!({ "password": "admin-passwort-fuer-tests" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, codes) = p.rufen("GET", "/api/v1/admin/invites", &bob, None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!codes.to_string().contains(&code), "{codes}");
    let (s, liste) = p.rufen("GET", "/api/v1/admin/members", &bob, None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!liste.to_string().contains(&carol.id), "{liste}");
    // Der Code von B bringt ein neues Konto nach B – auch ohne Angabe.
    let erna = p.registrieren(&format!("erna{k}"), None, Some(&code)).await;
    assert_eq!(
        erna.antwort["instanz"]["slug"],
        slug.as_str(),
        "{}",
        erna.antwort
    );

    // ---------- Ablage der Dateien ----------
    let schluessel: String =
        sqlx::query_scalar("select storage_key from attachments where id = $1::uuid")
            .bind(&anhang)
            .fetch_one(&b.pool)
            .await
            .unwrap();
    let wurzel = std::path::PathBuf::from(&p.state.config.local_storage_dir);
    assert!(
        wurzel
            .join(format!("i/{}", zeile.id))
            .join(&schluessel)
            .exists(),
        "Datei unter i/{}/{schluessel}",
        zeile.id
    );
    assert!(!wurzel.join(&schluessel).exists());
    let in_a: i64 =
        sqlx::query_scalar("select count(*) from public.attachments where id = $1::uuid")
            .bind(&anhang)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(in_a, 0);
}

/// `/tv` kennt keine Instanzen: Der Code entsteht in der ersten und gilt
/// trotzdem in jeder. Vorher hiess es aus einer weiteren „Sitzung nicht gefunden“.
#[tokio::test(flavor = "multi_thread")]
async fn der_fernseher_folgt_in_jede_instanz() {
    let p = probe!(true);
    let k = kurz();
    let alice = p.registrieren(&format!("tvalice{k}"), None, None).await;
    let bob = p.registrieren(&format!("tvbob{k}"), None, None).await;
    let (s, _) = p
        .rufen(
            "POST",
            "/api/v1/admin/unlock",
            &alice,
            Some(json!({ "password": "admin-passwort-fuer-tests" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let slug = format!("tv{k}");
    let (s, neu) = p
        .rufen(
            "POST",
            "/api/v1/admin/instanzen",
            &alice,
            Some(json!({ "slug": slug, "name": "Fernsehverein" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{neu}");
    let alice_v = p.anmelden(&alice.name, Some(&slug)).await;
    let (_, einladung) = p
        .rufen(
            "POST",
            "/api/v1/admin/invites",
            &alice_v,
            Some(json!({ "maxUses": 1 })),
        )
        .await;
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/instanzen/beitreten",
            &bob,
            Some(json!({ "code": einladung["code"] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    let bob_v = p.anmelden(&bob.name, Some(&slug)).await;

    let tv = p
        .senden("POST", "/api/v1/tv/sitzungen", None, None, None)
        .await
        .rumpf;
    let code = tv["code"].as_str().unwrap().to_string();
    let geheim = tv["geheim"].as_str().unwrap().to_string();
    let hier = format!("/api/v1/tv/sitzungen/{code}/stand?geheim={geheim}");
    let dort = format!("{hier}&instanz={slug}");
    let programm = format!("/api/v1/tv/sitzungen/{code}/programm");
    // Ein eigener Chat je Person und Instanz.
    let mut chats = Vec::new();
    for (wer, mit) in [(&alice, &bob), (&alice_v, &bob_v), (&bob, &alice)] {
        let (s, c) = p
            .rufen(
                "POST",
                "/api/v1/conversations",
                wer,
                Some(json!({ "type": "group", "title": "TV", "memberIds": [mit.id] })),
            )
            .await;
        assert!(s.is_success(), "{c}");
        chats.push(json!({ "conversationId": c["id"] }));
    }

    // Aus der weiteren Instanz verbinden: Die erste schickt das Blatt dorthin.
    let (s, r) = p
        .rufen("POST", &programm, &alice_v, Some(chats[1].clone()))
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let a = p.senden("GET", &hier, None, None, None).await;
    assert_eq!(a.rumpf["instanz"], slug.as_str(), "{}", a.rumpf);
    let a = p.senden("GET", &dort, None, None, None).await;
    assert_eq!(a.rumpf["verbunden"], true, "{}", a.rumpf);

    // Ein Fremder bekommt den laufenden Fernseher nicht.
    let (s, r) = p
        .rufen("POST", &programm, &bob, Some(chats[2].clone()))
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND, "{r}");
    let a = p.senden("GET", &dort, None, None, None).await;
    assert_eq!(a.rumpf["verbunden"], true, "{}", a.rumpf);

    // Dieselbe Person holt ihn zurück: drüben weg, hier verbunden.
    let (s, r) = p
        .rufen("POST", &programm, &alice, Some(chats[0].clone()))
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let a = p.senden("GET", &dort, None, None, None).await;
    assert_eq!(a.status, StatusCode::NOT_FOUND);
    let a = p.senden("GET", &hier, None, None, None).await;
    assert_eq!(a.rumpf["verbunden"], true, "{}", a.rumpf);
    assert!(a.rumpf["instanz"].is_null());
}

#[tokio::test(flavor = "multi_thread")]
async fn beitritt_rollen_und_anmeldung_ueber_instanzen() {
    let p = probe!(true);
    let k = kurz();
    // Alice kennt das Admin-Passwort: globale Admin.
    let alice = p.registrieren(&format!("galice{k}"), None, None).await;
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/admin/unlock",
            &alice,
            Some(json!({ "password": "admin-passwort-fuer-tests" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["global"], true, "{r}");

    // Eine Instanz in der App anlegen.
    let slug = format!("v{k}");
    let (s, neu) = p
        .rufen(
            "POST",
            "/api/v1/admin/instanzen",
            &alice,
            Some(json!({ "slug": slug, "name": "Verein" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{neu}");
    let id = neu["id"].as_i64().unwrap();
    let alice_v = p.anmelden(&alice.name, Some(&slug)).await;
    assert_eq!(alice_v.antwort["instanz"]["slug"], slug.as_str());

    // Ein Code der neuen Instanz; Carol (bisher nur in der ersten) tritt
    // damit bei – ohne zweites Konto.
    let (s, code) = p
        .rufen(
            "POST",
            "/api/v1/admin/invites",
            &alice_v,
            Some(json!({ "maxUses": 3 })),
        )
        .await;
    assert!(s.is_success(), "{code}");
    let code = code["code"].as_str().unwrap().to_string();
    let carol = p.registrieren(&format!("gcarol{k}"), None, None).await;
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/instanzen/beitreten",
            &carol,
            Some(json!({ "code": code.to_lowercase() })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(r["slug"], slug.as_str());
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/instanzen/beitreten",
            &carol,
            Some(json!({ "code": code })),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");
    let (s, meine) = p
        .rufen("GET", "/api/v1/instanzen/meine", &carol, None)
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(meine["items"].as_array().unwrap().len(), 2, "{meine}");
    // Eine Verwendung des Codes ist verbraucht.
    let (_, codes) = p
        .rufen("GET", "/api/v1/admin/invites", &alice_v, None)
        .await;
    let eintrag = codes
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["code"] == code.as_str())
        .unwrap()
        .clone();
    assert_eq!(eintrag["uses"], 1, "{eintrag}");

    // Wechseln = Erneuern mit Angabe der Instanz.
    let a = p
        .senden(
            "POST",
            "/api/v1/auth/refresh",
            None,
            Some(&slug),
            Some(json!({ "refreshToken": carol.erneuern })),
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
    let carol_v = konto_aus(&carol.name, a.rumpf);
    assert_eq!(nutzlast(&carol_v.token)["ins"], id);
    // Das Profil dort ist ein Vorschlag aus dem bisherigen – und danach eigen.
    let (_, ich) = p.rufen("GET", "/api/v1/auth/me", &carol_v, None).await;
    assert_eq!(ich["displayName"], carol.name.as_str());
    let (s, r) = p
        .rufen(
            "PATCH",
            "/api/v1/users/me",
            &carol_v,
            Some(json!({ "displayName": "Carola im Verein" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (_, ich) = p.rufen("GET", "/api/v1/auth/me", &carol, None).await;
    assert_eq!(
        ich["displayName"],
        carol.name.as_str(),
        "Profil der ersten unverändert"
    );

    // Das Passwort gilt überall: in der neuen Instanz geändert, in der ersten
    // damit angemeldet.
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/auth/password",
            &carol_v,
            Some(json!({ "currentPassword": PASSWORT, "newPassword": "ganzneuespasswort" })),
        )
        .await;
    assert!(s.is_success(), "{r}");
    let a = p
        .senden(
            "POST",
            "/api/v1/auth/login",
            None,
            None,
            Some(json!({ "username": carol.name, "password": "ganzneuespasswort" })),
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
    // Die alten Sitzungen sind damit beendet, in jeder Instanz.
    for alt in [&carol, &carol_v] {
        let (s, _) = p.rufen("GET", "/api/v1/auth/me", alt, None).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }
    let mut neu = Vec::new();
    for ort in [None, Some(slug.as_str())] {
        let a = p
            .senden(
                "POST",
                "/api/v1/auth/login",
                None,
                ort,
                Some(json!({ "username": carol.name, "password": "ganzneuespasswort" })),
            )
            .await;
        assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
        neu.push(konto_aus(&carol.name, a.rumpf));
    }
    let carol_v = neu.pop().unwrap();
    let carol = neu.pop().unwrap();

    // ---------- Instanz-Admin ----------
    let (s, r) = p
        .rufen(
            "PUT",
            &format!("/api/v1/admin/instanzen/{id}/admins/{}", carol.id),
            &alice,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{r}");
    let (s, status) = p.rufen("GET", "/api/v1/admin/status", &carol_v, None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(status["isAdmin"], true);
    assert_eq!(status["global"], false);
    // Verwalten darf sie ihre Instanz …
    let (s, r) = p
        .rufen("GET", "/api/v1/admin/members", &carol_v, None)
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, r) = p
        .rufen(
            "PATCH",
            "/api/v1/instanz",
            &carol_v,
            Some(json!({ "akzent": "#E11D48" })),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{r}");
    let (s, r) = p
        .rufen("GET", "/api/v1/admin/uebersicht", &carol_v, None)
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["nurInstanz"], true, "ohne Server-Interna: {r}");
    assert!(r.get("speicher").is_none());
    // … aber nichts Sicherheitskritisches und nichts in anderen Instanzen.
    for (methode, pfad, rumpf) in [
        ("GET", "/api/v1/admin/storage-check".to_string(), None),
        ("GET", "/api/v1/admin/storage-check/kalt".to_string(), None),
        (
            "PUT",
            "/api/v1/admin/zweiter-faktor".to_string(),
            Some(json!({ "adminsPflicht": false })),
        ),
        (
            "POST",
            format!("/api/v1/admin/members/{}/passwort-code", alice.id),
            Some(
                json!({ "identitaetGeprueft": true, "begruendung": "persönlich geprüft, Ausweis" }),
            ),
        ),
        ("GET", "/api/v1/admin/instanzen".to_string(), None),
        (
            "POST",
            "/api/v1/admin/instanzen".to_string(),
            Some(json!({ "slug": format!("x{k}"), "name": "X" })),
        ),
        (
            "PUT",
            format!("/api/v1/admin/instanzen/{id}/admins/{}", carol.id),
            None,
        ),
        (
            "PATCH",
            format!("/api/v1/admin/instanzen/{id}"),
            Some(json!({ "name": "Übernommen" })),
        ),
    ] {
        let (s, r) = p.rufen(methode, &pfad, &carol_v, rumpf).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{methode} {pfad}: {r}");
        assert_eq!(r["error"]["code"], "nur_global", "{methode} {pfad}: {r}");
    }
    let (s, _) = p.rufen("GET", "/api/v1/admin/members", &carol, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "in der ersten Instanz kein Admin");
    // Die globale Admin sieht den vollen Befund – samt der Sicherung, die der
    // Server der ersten Instanz meldet und die für alle gilt.
    sqlx::query("insert into betrieb_ereignisse (art, erfolg) values ('backup', true)")
        .execute(&p.state.pool)
        .await
        .unwrap();
    let (s, r) = p
        .rufen("GET", "/api/v1/admin/uebersicht", &alice_v, None)
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(r.get("speicher").is_some(), "{r}");
    assert_eq!(r["sicherung"]["zustand"], "ok", "{}", r["sicherung"]);

    // ---------- Marke und Manifest ----------
    let a = p
        .senden("GET", "/api/v1/instanz", None, Some(&slug), None)
        .await;
    assert_eq!(a.rumpf["akzent"], "#e11d48", "{}", a.rumpf);
    assert_eq!(a.rumpf["name"], "Verein");
    let erste = p.senden("GET", "/api/v1/instanz", None, None, None).await;
    assert_eq!(erste.rumpf["slug"], "haupt");
    assert!(erste.rumpf["akzent"].is_null());
    let png = image_bild();
    let anfrage = Request::builder()
        .method("PUT")
        .uri("/api/v1/instanz/bild/logo")
        .header("authorization", format!("Bearer {}", carol_v.token))
        .header("content-type", "image/png")
        .body(Body::from(png))
        .unwrap();
    let antwort = p.router.clone().oneshot(anfrage).await.unwrap();
    assert_eq!(antwort.status(), StatusCode::NO_CONTENT);
    let stand = p
        .senden("GET", "/api/v1/instanz", None, Some(&slug), None)
        .await
        .rumpf;
    let logo = stand["logo"].as_str().unwrap().to_string();
    assert!(logo.contains(&format!("instanz={slug}")), "{logo}");
    let manifest_v = p
        .senden(
            "GET",
            &format!("/api/v1/instanz/manifest.webmanifest?instanz={slug}"),
            None,
            None,
            None,
        )
        .await;
    assert_eq!(manifest_v.status, StatusCode::OK);
    let manifest_h = p
        .senden(
            "GET",
            "/api/v1/instanz/manifest.webmanifest?basis=/icons/icon-192.ab.png,/icons/icon-512.cd.png",
            None,
            None,
            None,
        )
        .await;
    let (mv, mh) = (manifest_v.rumpf, manifest_h.rumpf);
    assert_ne!(mv["id"], mh["id"], "eigene App je Instanz");
    assert_eq!(mh["id"], "http://localhost:5173/");
    assert!(mv["start_url"]
        .as_str()
        .unwrap()
        .ends_with(&format!("/i/{slug}/")));
    // Eigener Bereich, sonst hält Chrome die nächste Instanz für installiert.
    assert_eq!(mv["scope"], mv["start_url"]);
    assert_eq!(mv["id"], format!("http://localhost:5173/?instanz={slug}"));
    assert_eq!(mv["name"], "Verein");
    // Rechtstexte nennen die Gemeinschaft, in der man ist, und bleiben dort.
    for seite in ["datenschutz", "impressum"] {
        let a = p
            .senden("GET", &format!("/{seite}?instanz={slug}"), None, None, None)
            .await;
        assert_eq!(a.status, StatusCode::OK);
        let text = String::from_utf8(a.roh).unwrap();
        assert!(text.contains("– Verein</title>"), "{seite}: Titel");
        assert!(text.contains("<p>Verein ist eine selbst betriebene App"));
        assert!(!text.contains("Initiative ist eine"), "{seite}");
        assert!(text.contains(&format!("/impressum?instanz={slug}")));
        let a = p
            .senden("GET", &format!("/{seite}"), None, None, None)
            .await;
        let text = String::from_utf8(a.roh).unwrap();
        assert!(!text.contains("Verein ist eine"), "{seite} der ersten");
    }
    // Geteiltes und Verknüpfungen landen in der Instanz, nicht in der ersten.
    assert_eq!(
        mv["share_target"]["action"],
        format!("http://localhost:5173/i/{slug}/teilen")
    );
    assert_eq!(
        mv["shortcuts"][0]["url"],
        format!("http://localhost:5173/i/{slug}/chats?new=1")
    );
    // Ihr eigenes Symbol (aus dem Logo gerechnet), nie das der ersten.
    assert!(mv["icons"][0]["src"]
        .as_str()
        .unwrap()
        .contains("instanz/symbol"));
    assert_eq!(
        mh["icons"][0]["src"],
        "http://localhost:5173/icons/icon-192.ab.png"
    );
    let symbol = p
        .senden(
            "GET",
            &format!("/api/v1/instanz/bild/logo?instanz={slug}&kante=192&maskierbar=1"),
            None,
            None,
            None,
        )
        .await;
    assert_eq!(symbol.status, StatusCode::OK);
    assert!(symbol.roh.starts_with(b"\x89PNG"));
    // In der ersten Instanz gibt es kein Logo.
    let a = p
        .senden("GET", "/api/v1/instanz/bild/logo", None, None, None)
        .await;
    assert_eq!(a.status, StatusCode::NOT_FOUND);

    // ---------- „Anmelden und beitreten“ statt zweitem Konto ----------
    let a = p
        .senden(
            "POST",
            "/api/v1/auth/register",
            None,
            None,
            Some(json!({
                "username": format!("doppel{k}"),
                "displayName": "Doppelt",
                "password": PASSWORT,
                "email": format!("{}@example.org", carol.name),
                "inviteCode": code,
            })),
        )
        .await;
    assert_eq!(a.status, StatusCode::CONFLICT, "{}", a.rumpf);
    assert_eq!(a.rumpf["error"]["code"], "konto_vorhanden");
    // Auch der Benutzername ist über alle Instanzen eindeutig.
    let a = p
        .senden(
            "POST",
            "/api/v1/auth/register",
            None,
            Some(&slug),
            Some(json!({
                "username": carol.name,
                "displayName": "Doppelt",
                "password": PASSWORT,
            })),
        )
        .await;
    assert_eq!(a.status, StatusCode::CONFLICT, "{}", a.rumpf);

    // ---------- Aus der Heimat entfernt: die Anmeldung zieht um ----------
    let dora = p
        .registrieren(&format!("gdora{k}"), Some(&slug), None)
        .await;
    let (s, haupt_code) = p
        .rufen(
            "POST",
            "/api/v1/admin/invites",
            &alice,
            Some(json!({ "maxUses": 1 })),
        )
        .await;
    assert!(s.is_success(), "{haupt_code}");
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/instanzen/beitreten",
            &dora,
            Some(json!({ "code": haupt_code["code"] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    let (s, r) = p
        .rufen(
            "DELETE",
            &format!("/api/v1/admin/members/{}", dora.id),
            &alice_v,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let heimat: i32 = sqlx::query_scalar("select heimat from konten.konten where id = $1::uuid")
        .bind(&dora.id)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(heimat, 1);
    let dora_neu = p.anmelden(&dora.name, Some(&slug)).await;
    assert_eq!(dora_neu.antwort["instanz"]["slug"], "haupt");

    // ---------- Konto ganz löschen ----------
    let (s, r) = p
        .rufen(
            "DELETE",
            "/api/v1/users/me",
            &carol_v,
            Some(json!({ "password": "ganzneuespasswort" })),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{r}");
    let uebrig: i64 = sqlx::query_scalar(
        "select (select count(*) from konten.konten where id = $1::uuid)
              + (select count(*) from public.users where id = $1::uuid)",
    )
    .bind(&carol.id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(uebrig, 0, "nirgends mehr ein Profil");
}

fn image_bild() -> Vec<u8> {
    // Ein Punkt als PNG – genug für Logo und Symbol.
    png_pixel()
}

/// „Ich auf Fotos“ und die Schalter der Verwaltung gelten nur in der Instanz,
/// in der sie gesetzt wurden.
#[tokio::test]
async fn gesichter_einstellungen_bleiben_in_ihrer_instanz() {
    let p = probe!(true);
    let k = kurz();
    let alice = p.registrieren(&format!("anna{k}"), None, None).await;
    let slug = format!("g{k}");
    let zeile = p
        .state
        .instanzen
        .anlegen(&slug, "Instanz G", alice.id.parse().unwrap(), None)
        .await
        .expect("anlegen");
    let b = p.state.instanzen.zustand(zeile.id).await.unwrap();
    let alice_b = p.anmelden(&alice.name, Some(&slug)).await;

    let (s, r) = p
        .rufen(
            "PUT",
            "/api/v1/gesichter/ich",
            &alice,
            Some(json!({ "an": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(r["zugestimmtAt"].is_string());
    sqlx::query("update gesicht_einstellungen set private_gruppen = true, modell = 'buffalo_l'")
        .execute(&p.state.pool)
        .await
        .unwrap();

    let (s, r) = p
        .rufen("GET", "/api/v1/gesichter/ich", &alice_b, None)
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(r["zugestimmtAt"].is_null(), "{r}");
    assert_eq!(r["privatErlaubt"], false, "{r}");
    let (tabelle, modell): (String, String) = sqlx::query_as(
        "select 'gesicht_einstellungen'::regclass::oid::regclass::text, modell from gesicht_einstellungen",
    )
    .fetch_one(&b.pool)
    .await
    .unwrap();
    assert_eq!(modell, "sface", "{tabelle}");
    // Zurück: Die Datenbank gehört allen Tests.
    sqlx::query("update gesicht_einstellungen set private_gruppen = false, modell = 'sface'")
        .execute(&p.state.pool)
        .await
        .unwrap();
}
