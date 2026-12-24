//! Verwaltung → Übersicht: nur für Admins, plausible Zahlen; Sicherungs-
//! meldungen (Erfolg ohne Mail) und die Warnung „Sicherung fehlt“.
//!
//! Gegen eine eigene Datenbank (`TEST_DATABASE_URL`), weil die Mail-Senke und
//! `mail_drossel` prozessweit bzw. datenbankweit geteilt sind.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use initiative_api::config::{Config, RegistrationMode};
use initiative_api::mail::{self, MailEinstellungen};
use initiative_api::services::uebersicht;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

const GEHEIMNIS: &str = "betrieb-geheimnis-fuer-tests-uebersicht-0123";

struct Probe {
    router: Router,
    state: AppState,
}

struct Konto {
    id: String,
    token: String,
    email: String,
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

    async fn sql(&self, anweisung: &str) {
        sqlx::query(anweisung)
            .execute(&self.state.pool)
            .await
            .unwrap();
    }

    async fn konto(&self) -> Konto {
        let code = format!("U{}", &Uuid::now_v7().simple().to_string()[20..]).to_uppercase();
        self.sql(&format!(
            "insert into invite_codes (code, max_uses) values ('{code}', 1)"
        ))
        .await;
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("ub{}", &kennung[kennung.len() - 12..]);
        let email = format!("{name}@beispiel.de");
        let (status, antwort) = self
            .call(
                "POST",
                "/api/v1/auth/register",
                None,
                Some(json!({
                    "username": name, "displayName": name, "password": "richtigespasswort",
                    "inviteCode": code, "email": email,
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{antwort}");
        let id = antwort["user"]["id"].as_str().unwrap().to_string();
        self.sql(&format!(
            "update users set email_bestaetigt_at = now() where id = '{id}'"
        ))
        .await;
        Konto {
            id,
            token: antwort["accessToken"].as_str().unwrap().to_string(),
            email,
        }
    }

    async fn melden(&self, art: &str, erfolg: bool) -> (StatusCode, Value) {
        let request = Request::builder()
            .method("POST")
            .uri("/api/v1/betrieb/meldung")
            .header("authorization", format!("Bearer {GEHEIMNIS}"))
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({ "art": art, "erfolg": erfolg, "hinweis": "Exit 2" }))
                    .unwrap(),
            ))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn mails(&self, an: &str, vorlage: &str) -> usize {
        // Ein Durchgang nimmt höchstens 20 Mails, die ältesten zuerst – andere
        // Tests hinterlassen in derselben Datenbank welche –, und ein paralleler
        // Test kann die Zeile gerade selbst beansprucht haben. Also so lange, bis
        // für diese Adresse nichts mehr ansteht.
        for _ in 0..100 {
            mail::dienst::durchgang(&self.state).await.unwrap();
            let sendet: i64 = sqlx::query_scalar(
                "select count(*) from mail_ausgang
                  where empfaenger = $1
                    and (status = 'sendet'
                         or (status = 'offen' and naechster_versuch_at <= now()))",
            )
            .bind(an.trim().to_lowercase())
            .fetch_one(&self.state.pool)
            .await
            .unwrap();
            if sendet == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        mail::senke_abholen(an)
            .into_iter()
            .filter(|m| m.vorlage == vorlage)
            .count()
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
    std::env::set_var("LOCAL_STORAGE_DIR", "./.data/test-uploads");
    let mut config = Config::from_env().expect("config");
    config.registration_mode = RegistrationMode::Invite;
    config.rate_limit = false;
    config.mail = MailEinstellungen::senke();
    config.betrieb_geheimnis = Some(GEHEIMNIS.into());
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

#[tokio::test]
async fn uebersicht_nur_fuer_admins_und_zahlen_plausibel() {
    let Some(p) = aufbauen().await else { return };
    let admin = p.konto().await;
    let mitglied = p.konto().await;
    p.sql(&format!(
        "update users set is_admin = true where id = '{}'",
        admin.id
    ))
    .await;
    // Einer war gerade da, einer vor zehn Tagen, einer nie.
    p.sql(&format!(
        "update users set last_seen_at = now() - interval '10 days' where id = '{}'",
        mitglied.id
    ))
    .await;
    p.sql(&format!(
        "update users set last_seen_at = now() where id = '{}'",
        admin.id
    ))
    .await;

    let (status, _) = p.call("GET", "/api/v1/admin/uebersicht", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = p
        .call(
            "GET",
            "/api/v1/admin/uebersicht",
            Some(&mitglied.token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "nur Admins");

    let (status, u) = p
        .call("GET", "/api/v1/admin/uebersicht", Some(&admin.token), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{u}");
    let n = &u["nutzer"];
    let gesamt = n["gesamt"].as_i64().unwrap();
    let a24 = n["aktiv24h"].as_i64().unwrap();
    let a7 = n["aktiv7d"].as_i64().unwrap();
    let a30 = n["aktiv30d"].as_i64().unwrap();
    assert!(gesamt >= 2);
    assert!(a24 >= 1 && a24 <= a7 && a7 <= a30 && a30 <= gesamt, "{n}");
    assert!(a30 >= 2, "zehn Tage zählt in 30 Tagen: {n}");
    assert!(n["neu7d"].as_i64().unwrap() >= 2);
    assert!(n["alarmEmpfaenger"].as_i64().unwrap() >= 1);
    assert!(u["speicher"]["datenbankBytes"].as_i64().unwrap() > 0);
    let platte = &u["speicher"]["platte"];
    assert!(platte["prozent"].as_u64().unwrap() <= 100, "{platte}");
    assert!(platte["freiBytes"].as_u64().unwrap() > 0);
    // Ohne Storage Box: nicht eingerichtet, kein Fehler.
    assert_eq!(u["speicher"]["storageBox"]["eingerichtet"], false);
    let dienste = u["dienste"].as_array().unwrap();
    let auslagern = dienste.iter().find(|d| d["name"] == "auslagern").unwrap();
    assert_eq!(auslagern["zustand"], "aus");
    assert!(dienste.iter().any(|d| d["name"] == "mail"));
    assert_eq!(u["sicherung"]["geheimnisGesetzt"], true);
    assert!(u["fehler"]["letzte"].is_array());
    assert!(u["version"].is_string());
}

#[tokio::test]
async fn sicherung_erfolg_ohne_mail_und_warnung_wenn_sie_fehlt() {
    let Some(p) = aufbauen().await else { return };
    let admin = p.konto().await;
    p.sql(&format!(
        "update users set is_admin = true where id = '{}'",
        admin.id
    ))
    .await;
    // Wie beim Freischalten mit dem Admin-Passwort: auch globaler Admin – nur
    // die bekommen Betriebsmeldungen, sobald es weitere Instanzen gibt (siehe
    // `mail::arten::betriebs_admins`), etwa aus `tests/instanzen.rs`.
    p.sql(&format!(
        "insert into konten.globale_admins (konto_id) values ('{}') on conflict do nothing",
        admin.id
    ))
    .await;
    p.sql("delete from betrieb_ereignisse").await;
    p.sql("delete from mail_drossel where schluessel = 'sicherung_fehlt'")
        .await;

    // Noch nie ein Erfolg gemeldet (altes backup.sh): keine Warnung.
    assert_eq!(uebersicht::sicherung_pruefen(&p.state).await.unwrap(), 0);
    let (_, u) = p
        .call("GET", "/api/v1/admin/uebersicht", Some(&admin.token), None)
        .await;
    assert_eq!(u["sicherung"]["zustand"], "nichtEingerichtet");

    // Erfolg: vermerkt, keine Mail.
    let (status, antwort) = p.melden("backup", true).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_eq!(antwort["gemeldet"], 0);
    assert_eq!(p.mails(&admin.email, "betrieb_sicherung").await, 0);
    let (_, u) = p
        .call("GET", "/api/v1/admin/uebersicht", Some(&admin.token), None)
        .await;
    assert_eq!(u["sicherung"]["zustand"], "ok", "{}", u["sicherung"]);
    assert!(u["sicherung"]["letzteAt"].is_string());
    assert_eq!(uebersicht::sicherung_pruefen(&p.state).await.unwrap(), 0);

    // 27 Stunden alt: Warnung, gedrosselt.
    p.sql("update betrieb_ereignisse set at = now() - interval '27 hours'")
        .await;
    let (_, u) = p
        .call("GET", "/api/v1/admin/uebersicht", Some(&admin.token), None)
        .await;
    assert_eq!(u["sicherung"]["zustand"], "fehlt");
    assert!(uebersicht::sicherung_pruefen(&p.state).await.unwrap() >= 1);
    assert_eq!(uebersicht::sicherung_pruefen(&p.state).await.unwrap(), 0);
    assert_eq!(p.mails(&admin.email, "betrieb_sicherung_fehlt").await, 1);

    // Ein Fehlschlag danach: Mail wie bisher, Zustand gestört bzw. fehlt.
    p.sql("delete from mail_drossel where schluessel = 'sicherung:auswaerts'")
        .await;
    let (status, antwort) = p.melden("auswaerts", false).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert!(antwort["gemeldet"].as_u64().unwrap() >= 1);
    let (_, u) = p
        .call("GET", "/api/v1/admin/uebersicht", Some(&admin.token), None)
        .await;
    let art = u["sicherung"]["arten"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["art"] == "auswaerts")
        .unwrap()
        .clone();
    assert_eq!(art["hinweis"], "Exit 2");
    assert!(art["letzterErfolgAt"].is_null());
}
