//! Profil (Über mich, Spitzname, Geburtstag nach Sichtbarkeit) und Namen je
//! Chat (Spitzname, Beiname, Titel) – Sichtbarkeit und Rechte am Server.
//!
//! Ohne `TEST_DATABASE_URL`/`DATABASE_URL` überspringen sich die Tests.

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
            .uri(uri)
            .header("authorization", format!("Bearer {token}"))
            .header(
                "user-agent",
                "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0",
            );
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
        let (status, body) = self
            .call(
                "POST",
                "/api/v1/auth/register",
                "",
                Some(json!({ "username": name, "displayName": name, "password": "richtigespasswort" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        }
    }

    async fn chat(&self, a: &Konto, typ: &str, andere: &[&Konto]) -> String {
        let ids: Vec<Uuid> = andere.iter().map(|k| k.id).collect();
        let (status, chat) = self
            .call(
                "POST",
                "/api/v1/conversations",
                &a.token,
                Some(json!({ "type": typ, "title": "Runde", "memberIds": ids })),
            )
            .await;
        assert!(status.is_success(), "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn mitglied(
        &self,
        wer: &Konto,
        chat: &str,
        ziel: &Konto,
        body: Value,
    ) -> (StatusCode, Value) {
        self.call(
            "PATCH",
            &format!("/api/v1/conversations/{chat}/members/{}", ziel.id),
            &wer.token,
            Some(body),
        )
        .await
    }

    async fn profil(&self, wer: &Konto, von: &Konto) -> Value {
        let (status, body) = self
            .call(
                "GET",
                &format!("/api/v1/users/{}", von.id),
                &wer.token,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }
}

fn eintrag(chat: &Value, id: Uuid) -> Value {
    chat["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["userId"] == id.to_string())
        .cloned()
        .expect("Mitglied")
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
        format!("./.data/profil-{}", Uuid::now_v7().simple()),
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
async fn profilangaben_nach_sichtbarkeit_und_sperre() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("pa{n}")).await;
    let kontakt = p.konto(&format!("pb{n}")).await;
    let fremd = p.konto(&format!("pc{n}")).await;
    p.chat(&a, "direct", &[&kontakt]).await;

    let (s, ich) = p
        .call(
            "PATCH",
            "/api/v1/users/me",
            &a.token,
            Some(json!({ "bio": "Hallo", "spitzname": "  Ali\u{7}  ", "geburtstag": "05-17" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{ich}");
    assert_eq!(ich["spitzname"], "Ali", "getrimmt, Steuerzeichen raus");
    let (s, _) = p
        .call(
            "PATCH",
            "/api/v1/users/me",
            &a.token,
            Some(json!({ "spitzname": "x".repeat(33) })),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    // Voreinstellung: Geburtstag nur für Kontakte, Rest für alle.
    let sicht = p.profil(&kontakt, &a).await;
    assert_eq!(sicht["geburtstag"], "05-17");
    assert_eq!(sicht["spitzname"], "Ali");
    let sicht = p.profil(&fremd, &a).await;
    assert!(sicht.get("geburtstag").is_none(), "{sicht}");
    assert_eq!(sicht["bio"], "Hallo");

    // Eigene Wahl: Geburtstag niemand, Spitzname nur Kontakte.
    let (s, body) = p
        .call(
            "PATCH",
            "/api/v1/users/me",
            &a.token,
            Some(json!({ "settings": { "privacy": { "geburtstag": "niemand", "spitzname": "kontakte", "bio": "kontakte" } } })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let sicht = p.profil(&kontakt, &a).await;
    assert!(sicht.get("geburtstag").is_none());
    assert_eq!(sicht["spitzname"], "Ali");
    let sicht = p.profil(&fremd, &a).await;
    assert!(
        sicht.get("spitzname").is_none() && sicht["bio"].is_null(),
        "{sicht}"
    );
    let (s, _) = p
        .call(
            "PATCH",
            "/api/v1/users/me",
            &a.token,
            Some(json!({ "settings": { "privacy": { "geburtstag": "jeder" } } })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Wer gesperrt ist, sieht nur Name (und keinen Rest).
    let (s, _) = p
        .call(
            "PUT",
            &format!("/api/v1/users/{}/block", kontakt.id),
            &a.token,
            None,
        )
        .await;
    assert!(s.is_success());
    let sicht = p.profil(&kontakt, &a).await;
    assert!(
        sicht.get("spitzname").is_none() && sicht["bio"].is_null(),
        "{sicht}"
    );
    assert_eq!(sicht["displayName"], format!("pa{n}"));
}

#[tokio::test(flavor = "multi_thread")]
async fn chatnamen_rechte_in_gruppe_und_direktchat() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let besitzer = p.konto(&format!("qa{n}")).await;
    let admin = p.konto(&format!("qb{n}")).await;
    let mitglied = p.konto(&format!("qc{n}")).await;
    let gruppe = p.chat(&besitzer, "group", &[&admin, &mitglied]).await;
    let (s, _) = p
        .mitglied(&besitzer, &gruppe, &admin, json!({ "role": "admin" }))
        .await;
    assert!(s.is_success());

    // Eigener Spitzname und Beiname: jeder für sich.
    let (s, chat) = p
        .mitglied(
            &mitglied,
            &gruppe,
            &mitglied,
            json!({ "nickname": "Mo", "beiname": " die Schnelle " }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{chat}");
    let e = eintrag(&chat, mitglied.id);
    assert_eq!(
        (e["nickname"].as_str(), e["beiname"].as_str()),
        (Some("Mo"), Some("die Schnelle"))
    );
    // Fremder Beiname: auch Besitzer nicht.
    let (s, _) = p
        .mitglied(&besitzer, &gruppe, &mitglied, json!({ "beiname": "X" }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Titel: Mitglieder nicht, auch nicht für sich.
    let (s, _) = p
        .mitglied(&mitglied, &gruppe, &mitglied, json!({ "titel": "Chef" }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Admin vergibt Titel an alle – auch an den Besitzer und sich selbst.
    let (s, _) = p
        .mitglied(&admin, &gruppe, &besitzer, json!({ "titel": "Gründer" }))
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = p
        .mitglied(&admin, &gruppe, &admin, json!({ "titel": "Kassenwart" }))
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, chat) = p
        .mitglied(
            &admin,
            &gruppe,
            &mitglied,
            json!({ "titel": "x".repeat(32) }),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{chat}");
    let (s, _) = p
        .mitglied(
            &admin,
            &gruppe,
            &mitglied,
            json!({ "titel": "x".repeat(33) }),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    // Admin ändert den Spitznamen des Besitzers nicht (Rangordnung).
    let (s, _) = p
        .mitglied(&admin, &gruppe, &besitzer, json!({ "nickname": "Boss" }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Die anderen sehen Titel und Beiname; leer entfernt.
    let (_, chat) = p
        .call(
            "GET",
            &format!("/api/v1/conversations/{gruppe}"),
            &mitglied.token,
            None,
        )
        .await;
    assert_eq!(eintrag(&chat, besitzer.id)["titel"], "Gründer");
    let (_, chat) = p
        .mitglied(&admin, &gruppe, &besitzer, json!({ "titel": "  " }))
        .await;
    assert!(eintrag(&chat, besitzer.id)["titel"].is_null());

    // Direktchat: Titel für beide, von beiden; Beiname und Spitzname nicht fremd.
    let direkt = p.chat(&mitglied, "direct", &[&admin]).await;
    let (s, _) = p
        .mitglied(
            &mitglied,
            &direkt,
            &admin,
            json!({ "titel": "Bester Freund" }),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = p
        .mitglied(&admin, &direkt, &admin, json!({ "titel": "Ich" }))
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = p
        .mitglied(&mitglied, &direkt, &admin, json!({ "beiname": "X" }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = p
        .mitglied(&mitglied, &direkt, &admin, json!({ "nickname": "X" }))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (_, chat) = p
        .call(
            "GET",
            &format!("/api/v1/conversations/{direkt}"),
            &mitglied.token,
            None,
        )
        .await;
    assert_eq!(eintrag(&chat, admin.id)["titel"], "Ich");
}
