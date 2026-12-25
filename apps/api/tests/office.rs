//! Office-Dateien bearbeiten: Ausweis, Rechte, Speichern für alle Kopien,
//! frühere Stände – gesprochen wie Collabora (WOPI).

use axum::body::{Body, Bytes};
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

/// Steht für Collabora: sagt nur, unter welchem Pfad es was öffnet.
async fn editor() -> String {
    let xml = r#"<wopi-discovery><action ext="docx" name="edit" urlsrc="https://x/browser/abc/cool.html?"/></wopi-discovery>"#;
    let dienst = Router::new().route(
        "/hosting/discovery",
        axum::routing::get(move || async move { xml }),
    );
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let adresse = lauscher.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(lauscher, dienst).await.unwrap() });
    format!("http://{adresse}")
}

async fn probe() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "8");
    std::env::set_var("RATE_LIMIT", "false");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("LOCAL_STORAGE_DIR", "./.data/office");
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::set_var("OFFICE_ADRESSE", "https://office.test:8443");
    let mut config = Config::from_env().expect("config");
    config.office_url = editor().await;
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

macro_rules! probe {
    () => {
        match probe().await {
            Some(p) => p,
            None => {
                eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
                return;
            }
        }
    };
}

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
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

    async fn konto(&self, name: &str) -> Konto {
        let name = format!("{name}{}", kurz());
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

    async fn gruppe(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &a.token,
                Some(json!({
                    "type": "group",
                    "title": "Runde",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn neu(&self, wer: &Konto, name: &str) -> String {
        let (status, d) = self
            .call(
                "POST",
                "/office",
                &wer.token,
                Some(json!({ "art": "docx", "name": name })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{d}");
        assert_eq!(d["fileName"], format!("{name}.docx"));
        d["id"].as_str().unwrap().to_string()
    }

    async fn senden(&self, wer: &Konto, chat: &str, anhang: &str) {
        let (status, d) = self
            .call(
                "POST",
                &format!("/conversations/{chat}/messages"),
                &wer.token,
                Some(json!({ "clientId": Uuid::now_v7(), "type": "file", "attachmentIds": [anhang] })),
            )
            .await;
        assert!(status.is_success(), "{status} {d}");
    }

    /// (WOPI-Pfad, Ausweis)
    async fn oeffnen(&self, wer: &Konto, anhang: &str) -> (String, String, Value) {
        let (status, d) = self
            .call(
                "POST",
                &format!("/office/{anhang}/oeffnen"),
                &wer.token,
                Some(json!({})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{d}");
        let adresse = d["adresse"].as_str().unwrap();
        assert!(
            adresse.starts_with("https://office.test:8443/browser/abc/cool.html?WOPISrc="),
            "{adresse}"
        );
        let quelle = adresse
            .split("WOPISrc=")
            .nth(1)
            .unwrap()
            .split('&')
            .next()
            .unwrap();
        let quelle = urlencoding::decode(quelle).unwrap().into_owned();
        let pfad = quelle.strip_prefix("http://api:8080").unwrap().to_string();
        (pfad, d["ausweis"].as_str().unwrap().to_string(), d.clone())
    }

    async fn wopi(
        &self,
        method: &str,
        pfad: &str,
        ausweis: &str,
        kopf: &[(&str, &str)],
        inhalt: &'static [u8],
    ) -> (StatusCode, Bytes) {
        let mut anfrage = Request::builder()
            .method(method)
            .uri(format!("{pfad}?access_token={ausweis}"))
            // So schickt es Collabora zusätzlich.
            .header("authorization", format!("Bearer {ausweis}"))
            .header("x-cool-wopi-isexitsave", "true");
        for (name, wert) in kopf {
            anfrage = anfrage.header(*name, *wert);
        }
        let antwort = self
            .router
            .clone()
            .oneshot(anfrage.body(Body::from(inhalt)).unwrap())
            .await
            .unwrap();
        let status = antwort.status();
        (
            status,
            antwort.into_body().collect().await.unwrap().to_bytes(),
        )
    }

    async fn info(&self, pfad: &str, ausweis: &str) -> (StatusCode, Value) {
        let (status, b) = self.wopi("GET", pfad, ausweis, &[], b"").await;
        (status, serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn gemeinsam_bearbeiten_und_frueheren_stand_zurueckholen() {
    let p = probe!();
    let anna = p.konto("anna").await;
    let ben = p.konto("ben").await;
    let fremd = p.konto("fremd").await;
    let chat = p.gruppe(&anna, &[&ben]).await;
    let id = p.neu(&anna, "Packliste").await;
    p.senden(&anna, &chat, &id).await;

    let (status, _) = p
        .call(
            "POST",
            &format!("/office/{id}/oeffnen"),
            &fremd.token,
            Some(json!({})),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Neu angelegt: Beide dürfen, und beide landen in derselben Sitzung.
    let (pfad, ausweis, _) = p.oeffnen(&anna, &id).await;
    let (pfad_ben, ausweis_ben, offen) = p.oeffnen(&ben, &id).await;
    assert_eq!(pfad, pfad_ben);
    assert_eq!(offen["schreiben"], true);
    assert_eq!(offen["besitzer"], false);
    let (status, info) = p.info(&pfad, &ausweis_ben).await;
    assert_eq!(status, StatusCode::OK, "{info}");
    assert_eq!(info["UserCanWrite"], true);
    assert_eq!(info["BaseFileName"], "Packliste.docx");
    assert_eq!(info["PostMessageOrigin"], "http://localhost:5173");
    let inhalt = format!("{pfad}/contents");
    let (status, leer) = p.wopi("GET", &inhalt, &ausweis, &[], b"").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(leer.len() as i64, info["Size"].as_i64().unwrap());

    // Ben speichert; Anna sieht es, und die Adresse ist eine neue.
    let stand = info["LastModifiedTime"].as_str().unwrap();
    let (status, antwort) = p
        .wopi(
            "POST",
            &inhalt,
            &ausweis_ben,
            &[("x-cool-wopi-timestamp", stand)],
            b"zweiter Stand",
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort:?}");
    let antwort: Value = serde_json::from_slice(&antwort).unwrap();
    let (_, jetzt) = p.info(&pfad, &ausweis).await;
    assert_eq!(jetzt["LastModifiedTime"], antwort["LastModifiedTime"]);
    assert_eq!(jetzt["Size"], 13);
    let (_, bytes) = p.wopi("GET", &inhalt, &ausweis, &[], b"").await;
    assert_eq!(&bytes[..], b"zweiter Stand");
    let (_, verlauf) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/messages"),
            &ben.token,
            None,
        )
        .await;
    assert!(
        verlauf.to_string().contains(&format!("/media/{id}?v=1")),
        "{verlauf}"
    );

    // Auf einem alten Stand aufbauen: 1010, und nichts geht verloren.
    let (status, b) = p
        .wopi(
            "POST",
            &inhalt,
            &ausweis,
            &[("x-cool-wopi-timestamp", stand)],
            b"veraltet",
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(String::from_utf8_lossy(&b).contains("1010"));
    let (_, bytes) = p.wopi("GET", &inhalt, &ausweis, &[], b"").await;
    assert_eq!(&bytes[..], b"zweiter Stand");

    // Der leere Anfang ist ein früherer Stand und lässt sich zurückholen.
    let (_, liste) = p
        .call("GET", &format!("/office/{id}/fassungen"), &ben.token, None)
        .await;
    assert_eq!(liste.as_array().unwrap().len(), 1, "{liste}");
    let fassung = liste[0]["id"].as_str().unwrap();
    let (status, d) = p
        .call(
            "POST",
            &format!("/office/{id}/fassungen/{fassung}"),
            &ben.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{d}");
    let (_, bytes) = p.wopi("GET", &inhalt, &ausweis, &[], b"").await;
    assert_eq!(bytes, leer);
    let (_, liste) = p
        .call("GET", &format!("/office/{id}/fassungen"), &ben.token, None)
        .await;
    assert_eq!(liste.as_array().unwrap().len(), 2, "{liste}");

    // Nimmt Anna das Mitbearbeiten zurück, gilt das sofort, auch für Offenes.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/office/{id}/mitbearbeiten"),
            &ben.token,
            Some(json!({"an": true})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "PUT",
            &format!("/office/{id}/mitbearbeiten"),
            &anna.token,
            Some(json!({"an": false})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, info) = p.info(&pfad, &ausweis_ben).await;
    assert_eq!(info["UserCanWrite"], false);
    let (status, _) = p
        .wopi("POST", &inhalt, &ausweis_ben, &[], b"darf nicht")
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Und wer den Chat verlässt, sieht auch über den Ausweis nichts mehr.
    sqlx::query(
        "delete from conversation_members where conversation_id = $1::uuid and user_id = $2",
    )
    .bind(&chat)
    .bind(ben.id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    let (status, _) = p.info(&pfad, &ausweis_ben).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread")]
async fn ausweis_gilt_nur_fuer_seine_datei_und_nichts_sonst() {
    let p = probe!();
    let anna = p.konto("anna").await;
    let a = p.neu(&anna, "Eins").await;
    let b = p.neu(&anna, "Zwei").await;
    let (_, ausweis_a, _) = p.oeffnen(&anna, &a).await;
    let (pfad_b, _, _) = p.oeffnen(&anna, &b).await;
    assert_eq!(
        p.info(&pfad_b, &ausweis_a).await.0,
        StatusCode::UNAUTHORIZED
    );
    // Weder Ausweis als Anmeldung noch Anmeldung als Ausweis.
    assert_eq!(
        p.call("GET", "/conversations", &ausweis_a, None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        p.info(&pfad_b, &anna.token).await.0,
        StatusCode::UNAUTHORIZED
    );
    let mut kaputt = ausweis_a.into_bytes();
    kaputt[3] = if kaputt[3] == b'A' { b'B' } else { b'A' };
    let kaputt = String::from_utf8(kaputt).unwrap();
    assert_eq!(p.info(&pfad_b, &kaputt).await.0, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread")]
async fn verschluesselt_nie_und_geloescht_ganz() {
    let p = probe!();
    let anna = p.konto("anna").await;
    let id = p.neu(&anna, "Geheim").await;
    let (pfad, ausweis, _) = p.oeffnen(&anna, &id).await;
    let inhalt = format!("{pfad}/contents");
    assert_eq!(
        p.wopi("POST", &inhalt, &ausweis, &[], b"neu").await.0,
        StatusCode::OK
    );
    let wurzel: Uuid = sqlx::query_scalar("select wurzel_id from attachments where id = $1::uuid")
        .bind(&id)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    let alt: String =
        sqlx::query_scalar("select storage_key from office_fassungen where wurzel_id = $1")
            .bind(wurzel)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();

    sqlx::query("update attachments set im_tresor = true where id = $1::uuid")
        .bind(&id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(p.info(&pfad, &ausweis).await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        p.wopi("POST", &inhalt, &ausweis, &[], b"x").await.0,
        StatusCode::FORBIDDEN
    );

    // Geht die Datei, gehen auch ihre früheren Stände.
    sqlx::query("delete from attachments where id = $1::uuid")
        .bind(&id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let rest: i64 = sqlx::query_scalar(
        "select (select count(*) from office_fassungen where wurzel_id = $1)
              + (select count(*) from office_dateien where wurzel_id = $1)",
    )
    .bind(wurzel)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(rest, 0);
    let im_muell: bool =
        sqlx::query_scalar("select exists (select 1 from storage_muell where storage_key = $1)")
            .bind(&alt)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(im_muell);
}
