//! Passwort zurücksetzen über einen Einmal-Code vom Admin (Migration 0049).
//!
//! Geprüft wird der ganze Weg: Admin erzeugt, Mitglied löst ein, alte
//! Sitzungen sind weg, Code ist verbraucht, Hinweis kommt genau einmal –
//! und dass die Antwort für ein unbekanntes Konto dieselbe ist.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

struct Probe {
    router: Router,
    state: AppState,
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

    /// Legt ein Konto an: (Zugriffstoken, Kennung).
    async fn konto(&self, vorne: &str) -> (String, String) {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("{vorne}{}", &kennung[kennung.len() - 12..]);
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
        assert_eq!(status, StatusCode::CREATED, "{body}");
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().to_string(),
        )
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
    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

/// Die Pflichtangaben des Notfallwegs: persönlich geprüft, mit Begründung.
fn notfall() -> Value {
    json!({ "identitaetGeprueft": true, "begruendung": "Persönlich gesprochen, kein Zugriff auf Mail" })
}

#[tokio::test]
async fn admin_code_setzt_passwort_zurueck() {
    let Some(probe) = aufbauen().await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let (admin, admin_id) = probe.konto("pwa").await;
    let (mitglied, mitglied_id) = probe.konto("pwm").await;
    let (fremd, _) = probe.konto("pwf").await;
    sqlx::query("update users set is_admin = true where id = $1::uuid")
        .bind(&admin_id)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    let name: String = sqlx::query_scalar("select username from users where id = $1::uuid")
        .bind(&mitglied_id)
        .fetch_one(&probe.state.pool)
        .await
        .unwrap();
    let pfad = format!("/api/v1/admin/members/{mitglied_id}/passwort-code");

    // Nur ein Admin darf.
    let (status, _) = probe
        .call("POST", &pfad, Some(&fremd), Some(notfall()))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Erster Code wird vom zweiten ersetzt.
    let (status, erster) = probe
        .call("POST", &pfad, Some(&admin), Some(notfall()))
        .await;
    assert_eq!(status, StatusCode::OK, "{erster}");
    let (_, zweiter) = probe
        .call("POST", &pfad, Some(&admin), Some(notfall()))
        .await;
    let code = zweiter["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 14);
    let gespeichert: String =
        sqlx::query_scalar("select code_hash from passwort_codes where user_id = $1::uuid")
            .bind(&mitglied_id)
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert!(
        !gespeichert.contains(&code.replace('-', "")),
        "nur der Hash"
    );

    // Die Mitgliederliste zeigt den offenen Code.
    let (_, liste) = probe
        .call("GET", "/api/v1/admin/members", Some(&admin), None)
        .await;
    let eintrag = liste
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == mitglied_id.as_str())
        .unwrap();
    assert!(eintrag["passwortCodeBis"].is_string(), "{eintrag}");

    let einloesen = |nutzer: &str, code: &str| json!({ "username": nutzer, "code": code, "newPassword": "ganzneuespasswort" });
    // Alter Code, unbekanntes Konto: dieselbe Antwort.
    let alt = erster["code"].as_str().unwrap();
    let (s1, b1) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-code",
            None,
            Some(einloesen(&name, alt)),
        )
        .await;
    let (s2, b2) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-code",
            None,
            Some(einloesen("gibtsnicht123", &code)),
        )
        .await;
    assert_eq!(s1, StatusCode::UNAUTHORIZED);
    assert_eq!((s1, b1), (s2, b2));

    // Richtig – klein geschrieben, mit Leerzeichen statt Strichen.
    let getippt = code.to_lowercase().replace('-', " ");
    let (status, body) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-code",
            None,
            Some(einloesen(&name, &getippt)),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    // Alte Sitzung ist beendet, Code verbraucht.
    let (status, _) = probe
        .call("GET", "/api/v1/auth/me", Some(&mitglied), None)
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let offen: i64 =
        sqlx::query_scalar("select count(*) from refresh_tokens where user_id = $1::uuid")
            .bind(&mitglied_id)
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert_eq!(offen, 0);
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-code",
            None,
            Some(einloesen(&name, &code)),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "Code gilt nur einmal");

    // Anmelden mit dem neuen Passwort: Hinweis genau einmal.
    let anmelden = json!({ "username": name, "password": "ganzneuespasswort" });
    let (status, sitzung) = probe
        .call("POST", "/api/v1/auth/login", None, Some(anmelden.clone()))
        .await;
    assert_eq!(status, StatusCode::OK, "{sitzung}");
    assert!(sitzung["passwortHinweis"].is_string(), "{sitzung}");
    let (_, wieder) = probe
        .call("POST", "/api/v1/auth/login", None, Some(anmelden))
        .await;
    assert!(wieder.get("passwortHinweis").is_none());

    // Protokoll: zweimal erzeugt (vom Admin), einmal eingelöst.
    let aktionen: Vec<(String, Option<uuid::Uuid>)> = sqlx::query_as(
        "select aktion, admin_id from passwort_code_protokoll where user_id = $1::uuid order by at, id",
    )
    .bind(&mitglied_id)
    .fetch_all(&probe.state.pool)
    .await
    .unwrap();
    let admin_uuid: uuid::Uuid = admin_id.parse().unwrap();
    assert_eq!(
        aktionen,
        vec![
            ("erzeugt".into(), Some(admin_uuid)),
            ("erzeugt".into(), Some(admin_uuid)),
            ("eingeloest".into(), None),
        ]
    );

    // Zurückziehen: danach gilt der Code nicht mehr.
    let (_, dritter) = probe
        .call("POST", &pfad, Some(&admin), Some(notfall()))
        .await;
    let (status, _) = probe.call("DELETE", &pfad, Some(&admin), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-code",
            None,
            Some(einloesen(&name, dritter["code"].as_str().unwrap())),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn einloesen_wird_gebremst() {
    let Some(probe) = aufbauen().await else {
        return;
    };
    let name = format!("pwb{}", &uuid::Uuid::now_v7().simple().to_string()[20..]);
    let mut letzte = StatusCode::OK;
    for _ in 0..8 {
        let (status, _) = probe
            .call(
                "POST",
                "/api/v1/auth/passwort-code",
                None,
                Some(json!({ "username": name, "code": "AAAA-BBBB-CCCC", "newPassword": "ganzneuespasswort" })),
            )
            .await;
        letzte = status;
    }
    assert_eq!(letzte, StatusCode::TOO_MANY_REQUESTS);
}
