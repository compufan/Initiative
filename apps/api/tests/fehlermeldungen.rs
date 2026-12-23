//! „Fehler melden“: wer was sehen und ändern darf.
//!
//! * Melden darf jede angemeldete Person; das Bildschirmfoto muss ein eigener,
//!   fertiger Bild-Anhang sein.
//! * Lesen dürfen nur Admins – und der Meldende seine eigenen. Fremde
//!   Meldungen (und ihre Fotos) sind „nicht gefunden“.
//! * Bearbeiten (Status, Antwort) dürfen nur Admins; der Meldende sieht die
//!   Antwort bei seinen Meldungen.
//! * Die Admins bekommen eine Mail – der Meldende selbst nicht.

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

impl Probe {
    async fn roh(
        &self,
        method: &str,
        uri: &str,
        token: &str,
        body: Option<Value>,
    ) -> (StatusCode, Vec<u8>) {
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
        let antwort = self.router.clone().oneshot(request).await.unwrap();
        let status = antwort.status();
        let bytes = antwort.into_body().collect().await.unwrap().to_bytes();
        (status, bytes.to_vec())
    }

    async fn call(
        &self,
        method: &str,
        uri: &str,
        token: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (status, bytes) = self.roh(method, uri, token, body).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// Neues Konto: (Token, Kennung).
    async fn konto(&self) -> (String, String) {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("fm{}", &kennung[kennung.len() - 10..]);
        let antwort = self
            .router
            .clone()
            .oneshot(
                Request::builder()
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
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(antwort.status(), StatusCode::CREATED);
        let bytes = antwort.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().to_string(),
        )
    }

    async fn hochladen(&self, token: &str) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/media/uploads",
                token,
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": "bildschirmfoto.png",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();

        let grenze = "----initiativefehler";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"bildschirmfoto.png\"\r\n",
        );
        body.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        body.extend_from_slice(&png_pixel());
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
    std::env::set_var("MAIL_MODUS", "senke");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/fehler-{}", Uuid::now_v7().simple()),
    );
    let config = Config {
        rate_limit: false,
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
async fn nur_admins_und_der_meldende_sehen_eine_fehlermeldung() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let (anna, anna_id) = p.konto().await;
    let (bert, _) = p.konto().await;
    let (admin, admin_id) = p.konto().await;
    sqlx::query("update users set is_admin = true where id = $1::uuid")
        .bind(&admin_id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    // Eine Mail-Adresse, damit die Benachrichtigung überhaupt jemanden hat.
    sqlx::query(
        "update users set email = 'admin-fm@example.org', email_bestaetigt_at = now()
          where id = $1::uuid",
    )
    .bind(&admin_id)
    .execute(&p.state.pool)
    .await
    .unwrap();

    // Zu kurz: abgelehnt.
    let (status, _) = p
        .call(
            "POST",
            "/fehlermeldungen",
            &anna,
            Some(json!({ "beschreibung": " a " })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Ein fremdes Bild lässt sich nicht unterschieben.
    let fremdes = p.hochladen(&bert).await;
    let (status, _) = p
        .call(
            "POST",
            "/fehlermeldungen",
            &anna,
            Some(json!({ "beschreibung": "Knopf tut nichts", "bildschirmfotoId": fremdes })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Mit eigenem Bild: angelegt.
    let foto = p.hochladen(&anna).await;
    let (status, meldung) = p
        .call(
            "POST",
            "/fehlermeldungen",
            &anna,
            Some(json!({
                "beschreibung": "Beim Senden bleibt die Nachricht grau.",
                "diagnose": { "app": "abc1234", "route": "/chats/1", "fehler": [] },
                "bildschirmfotoId": foto,
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{meldung}");
    let id = meldung["id"].as_str().unwrap().to_string();
    assert_eq!(meldung["status"], "offen");
    assert_eq!(meldung["reporterId"], anna_id.as_str());
    assert_eq!(meldung["diagnose"]["route"], "/chats/1");

    // Der Meldende sieht seine eigene – Liste, Einzelansicht, Foto.
    let (status, meine) = p.call("GET", "/fehlermeldungen/meine", &anna, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(meine["items"].as_array().unwrap().len(), 1);
    let (status, _) = p
        .call("GET", &format!("/fehlermeldungen/{id}"), &anna, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, bytes) = p
        .roh(
            "GET",
            &format!("/fehlermeldungen/{id}/bildschirmfoto"),
            &anna,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes, png_pixel());

    // Jemand anderes: weder Liste noch Einzelansicht noch Foto noch Bearbeiten.
    let (_, fremd_meine) = p.call("GET", "/fehlermeldungen/meine", &bert, None).await;
    assert!(fremd_meine["items"].as_array().unwrap().is_empty());
    let (status, _) = p
        .call("GET", &format!("/fehlermeldungen/{id}"), &bert, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = p
        .roh(
            "GET",
            &format!("/fehlermeldungen/{id}/bildschirmfoto"),
            &bert,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = p.call("GET", "/admin/fehlermeldungen", &bert, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Auch der Meldende selbst ist kein Admin.
    for wer in [&anna, &bert] {
        let (status, _) = p
            .call(
                "PATCH",
                &format!("/admin/fehlermeldungen/{id}"),
                wer,
                Some(json!({ "status": "erledigt" })),
            )
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    // Der Admin sieht alles, auch das Foto.
    let (status, alle) = p
        .call("GET", "/admin/fehlermeldungen?status=offen", &admin, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(alle["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["id"] == id.as_str()));
    let (status, bytes) = p
        .roh(
            "GET",
            &format!("/fehlermeldungen/{id}/bildschirmfoto"),
            &admin,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes, png_pixel());
    let (status, _) = p
        .call("GET", "/admin/fehlermeldungen?status=quatsch", &admin, None)
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Bearbeiten: Antwort und Status – der Meldende sieht beides.
    let (status, bearbeitet) = p
        .call(
            "PATCH",
            &format!("/admin/fehlermeldungen/{id}"),
            &admin,
            Some(json!({ "status": "erledigt", "antwort": "Ist behoben, bitte aktualisieren." })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{bearbeitet}");
    assert_eq!(bearbeitet["status"], "erledigt");
    let (_, meine) = p.call("GET", "/fehlermeldungen/meine", &anna, None).await;
    assert_eq!(
        meine["items"][0]["antwort"],
        "Ist behoben, bitte aktualisieren."
    );
    assert_eq!(meine["items"][0]["status"], "erledigt");
    let (_, offen) = p
        .call("GET", "/admin/fehlermeldungen?status=offen", &admin, None)
        .await;
    assert!(!offen["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["id"] == id.as_str()));

    // Unbekannte Kennung: nicht gefunden, auch für den Admin.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/admin/fehlermeldungen/{}", Uuid::now_v7()),
            &admin,
            Some(json!({ "status": "offen" })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Datenexport (Art. 15/20 DSGVO): die eigene Meldung mit allem, was zu
    // ihr gehört – beim Meldenden, nicht bei anderen.
    let (status, export) = p.call("GET", "/users/me/export", &anna, None).await;
    assert_eq!(status, StatusCode::OK);
    let eigene = export["meineFehlermeldungen"].as_array().unwrap();
    assert_eq!(eigene.len(), 1, "{export}");
    let eintrag = &eigene[0];
    assert_eq!(eintrag["id"], id.as_str());
    assert_eq!(
        eintrag["beschreibung"],
        "Beim Senden bleibt die Nachricht grau."
    );
    assert_eq!(eintrag["geraetedaten"]["route"], "/chats/1");
    assert_eq!(eintrag["status"], "erledigt");
    assert_eq!(
        eintrag["antwortDerAdmins"],
        "Ist behoben, bitte aktualisieren."
    );
    assert_eq!(eintrag["bildschirmfoto"]["anhangId"], foto.as_str());
    assert_eq!(eintrag["bildschirmfoto"]["typ"], "image/png");
    assert_eq!(
        eintrag["bildschirmfoto"]["abruf"],
        format!("/api/v1/fehlermeldungen/{id}/bildschirmfoto").as_str()
    );
    assert!(eintrag.get("bearbeitetVon").is_none());
    let (_, fremd_export) = p.call("GET", "/users/me/export", &bert, None).await;
    assert!(fremd_export["meineFehlermeldungen"]
        .as_array()
        .unwrap()
        .is_empty());

    // Die Mail ging an den Admin, nicht an den Meldenden.
    let mails: Vec<Option<Uuid>> = sqlx::query_scalar(
        "select user_id from mail_ausgang where vorlage = 'verwaltung_fehlermeldung' \
         and user_id = any($1)",
    )
    .bind(vec![
        anna_id.parse::<Uuid>().unwrap(),
        admin_id.parse::<Uuid>().unwrap(),
    ])
    .fetch_all(&p.state.pool)
    .await
    .unwrap();
    let admin_uuid: Uuid = admin_id.parse().unwrap();
    assert_eq!(mails, vec![Some(admin_uuid)]);
}
