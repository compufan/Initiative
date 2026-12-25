//! Klingel-App für Android: koppeln, nur Anrufe bekommen, nicht doppelt klingeln.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::dto::PushPayload;
use initiative_api::push::ziele;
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

    async fn konto(&self, name: &str) -> Konto {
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
            id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        }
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
        format!("./.data/pushnachricht-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");

    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    state.push.mitschneiden();
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

/// Ein gültiger P-256-Punkt und ein Geheimnis (Beispiel aus RFC 8291).
const P256DH: &str =
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH: &str = "BTBZMqHH6r4Tts7J_aSIgg";

fn adresse() -> String {
    format!("https://push.example.com/{}", Uuid::now_v7())
}

async fn abos(p: &Probe, person: Uuid, kind: &str, tag: Option<String>) -> Vec<Uuid> {
    let mitteilung = PushPayload {
        title: "x".into(),
        body: "x".into(),
        tag,
        url: "/".into(),
        conversation_id: None,
        message_id: None,
        kind: kind.into(),
    };
    ziele(&p.state.pool, &[person], &mitteilung, None)
        .await
        .unwrap()
        .into_iter()
        .map(|abo| abo.id)
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn gekoppelt_klingelt_nur_die_klingel_app() {
    let Some(p) = aufbauen().await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let mut anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let (_, sitzung) = p
        .call(
            "POST",
            "/api/v1/auth/login",
            "",
            Some(json!({ "username": "Anna", "password": "richtigespasswort" })),
        )
        .await;
    anna.token = sitzung["accessToken"].as_str().unwrap().to_string();
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/push/subscriptions",
            &anna.token,
            Some(json!({ "endpoint": adresse(), "keys": { "p256dh": P256DH, "auth": AUTH } })),
        )
        .await;
    assert!(status.is_success());
    let web: Uuid = sqlx::query_scalar("select id from push_subscriptions where user_id = $1")
        .bind(anna.id)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();

    // Code holen, koppeln – und derselbe Code gilt kein zweites Mal.
    let (_, code) = p
        .call("POST", "/api/v1/klingel/code", &anna.token, None)
        .await;
    let koppeln = |code: &Value, endpoint: String| json!({ "code": code, "endpoint": endpoint, "p256dh": P256DH, "auth": AUTH, "geraet": "Pixel" });
    let weg = "/api/v1/klingel/koppeln";
    let (status, antwort) = p
        .call("POST", weg, "", Some(koppeln(&code["code"], adresse())))
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["name"], "Anna");
    let app: Uuid = antwort["geraet"].as_str().unwrap().parse().unwrap();
    for falsch in [&code["code"], &json!("geraten")] {
        let (status, _) = p
            .call("POST", weg, "", Some(koppeln(falsch, adresse())))
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    let (_, stand) = p.call("GET", "/api/v1/klingel", &anna.token, None).await;
    assert_eq!(stand["gekoppelt"], true);
    let (_, stand) = p.call("GET", "/api/v1/klingel", &bodo.token, None).await;
    assert_eq!(stand["gekoppelt"], false);

    // Nachrichten und alles andere gehen nur an die Web-App.
    assert_eq!(abos(&p, anna.id, "message", None).await, [web]);

    // Es klingelt: erst nur die App; bestätigt sie nichts, auch die Web-App.
    let anruf = Uuid::now_v7();
    let tag = || Some(format!("anruf:{anruf}"));
    assert_eq!(abos(&p, anna.id, "anruf", tag()).await, [app]);
    let mut beide = abos(&p, anna.id, "anruf", tag()).await;
    beide.sort();
    assert_eq!(beide, [web, app]);
    // Mit Bestätigung bleibt die Web-App still. Ohne Nachweis zählt sie nicht.
    let mut frage =
        json!({ "person": anna.id, "anruf": anruf, "nachweis": "falsch", "geraet": app });
    let (status, _) = p
        .call("POST", "/api/v1/push/klingelt", "", Some(frage.clone()))
        .await;
    assert!(status.is_client_error());
    assert_eq!(abos(&p, anna.id, "anruf", tag()).await.len(), 2);
    frage["nachweis"] = json!(p.state.push.anruf_nachweis(anna.id, anruf));
    let (status, _) = p
        .call("POST", "/api/v1/push/klingelt", "", Some(frage))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(abos(&p, anna.id, "anruf", tag()).await, [app]);
    // „Vorbei“ geht an beide.
    assert_eq!(abos(&p, anna.id, "anruf-ende", tag()).await.len(), 2);

    // Neue Adresse, Probe und Lösen nur mit dem Geheimnis des Abos.
    for (weg, rest) in [
        ("adresse", json!({ "endpoint": adresse() })),
        ("probe", json!({})),
    ] {
        let mut daten = rest;
        daten["geraet"] = json!(app);
        daten["auth"] = json!("falsch");
        let weg = format!("/api/v1/klingel/{weg}");
        let (status, _) = p.call("POST", &weg, "", Some(daten.clone())).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{weg}");
        daten["auth"] = json!(AUTH);
        let (status, _) = p.call("POST", &weg, "", Some(daten)).await;
        assert!(status.is_success(), "{weg}: {status}");
    }

    // Abmelden in der Web-App beendet auch die Kopplung.
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/auth/logout",
            "",
            Some(json!({ "refreshToken": sitzung["refreshToken"] })),
        )
        .await;
    assert!(status.is_success(), "{status}");
    let uebrig: i64 =
        sqlx::query_scalar("select count(*) from push_subscriptions where user_id = $1")
            .bind(anna.id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(uebrig, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn die_app_kommt_immer_mit_derselben_unterschrift() {
    let Some(p) = aufbauen().await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let laden = || async {
        let anfrage = Request::builder()
            .uri("/api/v1/klingel/app.apk")
            .body(Body::empty())
            .unwrap();
        let antwort = p.router.clone().oneshot(anfrage).await.unwrap();
        assert_eq!(antwort.status(), StatusCode::OK);
        assert_eq!(
            antwort.headers()["content-type"],
            "application/vnd.android.package-archive"
        );
        antwort.into_body().collect().await.unwrap().to_bytes()
    };
    let eins = laden().await;
    assert_eq!(&eins[..2], b"PK");
    assert_eq!(eins, laden().await);
    let zeilen: i64 = sqlx::query_scalar("select count(*) from klingel_signatur")
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(zeilen, 1);
}

/// Was der Server verschlüsselt, muss die App lesen können: erzeugt den
/// Prüfwert für `apps/klingel/…/AblaufTest.kt` (Schlüssel aus RFC 8291).
#[test]
#[ignore = "nur zum Erzeugen des Prüfwerts"]
fn pruefwert_fuer_die_app() {
    use base64::Engine as _;
    let text = r#"{"kind":"anruf","tag":"anruf:01a03dcd-7ceb-7461-9219-40a0f23da7f7","title":"Anna","body":"Videoanruf","url":"/chats/c1?anruf=01a03dcd-7ceb-7461-9219-40a0f23da7f7","klingeln":{"person":"p","anruf":"01a03dcd-7ceb-7461-9219-40a0f23da7f7","nachweis":"Ab_-9"}}"#;
    let roh = initiative_api::push::ece::encrypt(P256DH, AUTH, text.as_bytes()).unwrap();
    println!(
        "WERT {}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(roh)
    );
}
