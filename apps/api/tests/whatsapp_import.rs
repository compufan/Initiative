//! WhatsApp-Chat importieren: Rechte, Wiederaufnehmen ohne Doppel, keine
//! Ungelesenen und kein Hochschieben, Originalzeiten, zeitlich zwischen dem
//! Bestehenden einsortiert, Anhänge und die Sichtgrenze später Beigetretener.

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
    pool: sqlx::PgPool,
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

    async fn konto(&self, name: &str) -> (String, String) {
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

    async fn senden(&self, token: &str, chat: &str, text: &str) -> String {
        let (status, nachricht) = self
            .call(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                Some(token),
                Some(json!({ "type": "text", "body": text })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{nachricht}");
        nachricht["id"].as_str().unwrap().to_string()
    }

    /// Der Verlauf, älteste zuerst: (id, body, createdAt, metadata).
    async fn verlauf(&self, token: &str, chat: &str) -> Vec<Value> {
        let (status, liste) = self
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/messages?limit=100"),
                Some(token),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        let mut items = liste["items"].as_array().expect("Liste").clone();
        items.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        items
    }

    async fn ungelesen(&self, token: &str, chat: &str) -> i64 {
        let (status, liste) = self
            .call("GET", "/api/v1/conversations", Some(token), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == chat)
            .map(|c| c["unreadCount"].as_i64().unwrap())
            .expect("Chat in der Liste")
    }

    async fn hochladen(&self, token: &str) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/api/v1/media/uploads",
                Some(token),
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": "IMG-20240312-WA0001.png",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();

        let grenze = "----initiativeimport";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"bild.png\"\r\n",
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

    async fn importieren(&self, token: &str, chat: &str, body: Value) -> (StatusCode, Value) {
        self.call(
            "POST",
            &format!("/api/v1/conversations/{chat}/whatsapp-import"),
            Some(token),
            Some(body),
        )
        .await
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
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/whatsapp-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::remove_var("MEDIA_KEY");
    std::env::remove_var("MEDIA_AUTH");

    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        pool: state.pool.clone(),
        router: app::build(state),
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
async fn import_rechte_reihenfolge_und_wiederaufnahme() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("anna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("bodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("cleo{n}")).await;
    let (_dora, dora_id) = probe.konto(&format!("dora{n}")).await;

    let (status, chat) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Verein", "memberIds": [bodo_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let chat_id = chat["id"].as_str().unwrap().to_string();
    probe.senden(&anna, &chat_id, "Willkommen hier").await;

    let vorher_ungelesen = probe.ungelesen(&bodo, &chat_id).await;
    let vorher_zeit: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("select last_message_at from conversations where id = $1::uuid")
            .bind(&chat_id)
            .fetch_one(&probe.pool)
            .await
            .unwrap();

    let import_id = Uuid::now_v7().to_string();
    let bild = probe.hochladen(&anna).await;
    let paket = json!({
        "importId": import_id,
        "nachrichten": [
            { "index": 0, "zeit": "2024-03-12T17:44:00Z", "art": "system",
              "text": "Max hat die Gruppe erstellt" },
            { "index": 1, "zeit": "2024-03-12T17:45:00Z", "userId": bodo_id, "name": "Bodo WA",
              "text": "Hallo zusammen" },
            { "index": 2, "zeit": "2024-03-12T17:46:00Z", "name": "Max Mustermann",
              "text": "Moin", "bearbeitet": true },
            { "index": 3, "zeit": "2024-03-12T17:47:00Z", "name": "Max Mustermann",
              "anhangId": bild, "text": "Das Foto" },
        ],
    });

    // ---- Rechte -------------------------------------------------------
    let (status, _) = probe.importieren(&bodo, &chat_id, paket.clone()).await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "ein Mitglied darf nicht importieren"
    );
    let (status, _) = probe.importieren(&cleo, &chat_id, paket.clone()).await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "wer nicht im Chat ist, schon gar nicht"
    );
    let (status, _) = probe
        .importieren(
            &anna,
            &chat_id,
            json!({ "importId": Uuid::now_v7(), "nachrichten": [
                { "index": 0, "zeit": "2024-03-12T17:45:00Z", "userId": dora_id, "text": "x" }
            ]}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "nur Mitgliedern zuordnen");
    // Fremder Anhang.
    let fremd = probe.hochladen(&bodo).await;
    let (status, _) = probe
        .importieren(
            &anna,
            &chat_id,
            json!({ "importId": Uuid::now_v7(), "nachrichten": [
                { "index": 0, "zeit": "2024-03-12T17:45:00Z", "anhangId": fremd }
            ]}),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "nur eigene Uploads");

    // ---- Import und Wiederholung ----------------------------------------
    let (status, ergebnis) = probe.importieren(&anna, &chat_id, paket.clone()).await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert_eq!(ergebnis["angelegt"], 4);
    let (status, ergebnis) = probe.importieren(&anna, &chat_id, paket.clone()).await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert_eq!(
        ergebnis["angelegt"], 0,
        "ein wiederholtes Paket legt nichts doppelt an"
    );
    assert_eq!(ergebnis["vorhanden"], 4);

    let (status, stand) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat_id}/whatsapp-import/{import_id}"),
            Some(&anna),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{stand}");
    assert_eq!(stand["letzterIndex"], 3);
    assert_eq!(stand["anzahl"], 4);

    // Die Kennung gehört zu diesem Chat – in einem anderen nicht nutzbar.
    let (_, anderer) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Anderer", "memberIds": [bodo_id] })),
        )
        .await;
    let anderer_id = anderer["id"].as_str().unwrap();
    let (status, _) = probe
        .importieren(
            &anna,
            anderer_id,
            json!({ "importId": import_id, "nachrichten": [
                { "index": 9, "zeit": "2024-03-12T17:45:00Z", "text": "x" }
            ]}),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // ---- Reihenfolge, Zeiten, Markierung ----------------------------------
    let verlauf = probe.verlauf(&bodo, &chat_id).await;
    let texte: Vec<Option<&str>> = verlauf.iter().map(|m| m["body"].as_str()).collect();
    let willkommen = texte
        .iter()
        .position(|t| *t == Some("Willkommen hier"))
        .expect("Bestehendes");
    let hallo = texte
        .iter()
        .position(|t| *t == Some("Hallo zusammen"))
        .expect("Importiertes sichtbar für Bodo");
    assert!(hallo < willkommen, "Importiertes steht vor dem Bestehenden");
    let erstellt = texte
        .iter()
        .position(|t| *t == Some("Max hat die Gruppe erstellt"))
        .unwrap();
    assert!(erstellt < hallo, "in der Reihenfolge des Exports");
    let nachricht = &verlauf[hallo];
    assert_eq!(nachricht["senderId"], bodo_id.as_str());
    assert_eq!(
        nachricht["createdAt"].as_str().unwrap()[..19],
        *"2024-03-12T17:45:00",
        "Originalzeit"
    );
    assert_eq!(nachricht["metadata"]["importiert"]["quelle"], "whatsapp");
    let gast = &verlauf[hallo + 1];
    assert!(gast["senderId"].is_null());
    assert_eq!(gast["metadata"]["importiert"]["gast"], true);
    assert_eq!(gast["metadata"]["importiert"]["name"], "Max Mustermann");
    assert_eq!(gast["metadata"]["importiert"]["bearbeitet"], true);
    let foto = &verlauf[hallo + 2];
    assert_eq!(foto["type"], "image");
    assert_eq!(foto["attachments"].as_array().unwrap().len(), 1);
    assert_eq!(foto["attachments"][0]["id"], bild.as_str());
    assert_eq!(verlauf[erstellt]["type"], "system");

    // ---- Keine Ungelesenen, kein Hochschieben -------------------------------
    assert_eq!(
        probe.ungelesen(&bodo, &chat_id).await,
        vorher_ungelesen,
        "Import zählt nicht als ungelesen"
    );
    assert_eq!(probe.ungelesen(&anna, &chat_id).await, 0);
    let nachher_zeit: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("select last_message_at from conversations where id = $1::uuid")
            .bind(&chat_id)
            .fetch_one(&probe.pool)
            .await
            .unwrap();
    assert_eq!(
        vorher_zeit, nachher_zeit,
        "der Chat rutscht nicht nach oben"
    );

    // ---- Später Beigetretene sehen den Import nicht ----------------------------
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat_id}/members"),
            Some(&anna),
            Some(json!({ "memberIds": [cleo_id] })),
        )
        .await;
    assert!(status.is_success());
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    probe.senden(&anna, &chat_id, "Hallo Cleo").await;
    let bei_cleo = probe.verlauf(&cleo, &chat_id).await;
    assert!(
        bei_cleo
            .iter()
            .all(|m| m["metadata"]["importiert"].is_null()),
        "der Import öffnet den Verlauf vor dem Beitritt nicht"
    );

    // ---- Überschneidung: einsortiert nach der Originalzeit ------------------
    // Zwischen „Willkommen hier“ und „Hallo Cleo“, wie die Zeit es sagt.
    // Geordnet wird nach der Kennung (UUIDv7, Millisekunden vorn).
    let willkommen_id: Uuid = sqlx::query_scalar(
        "select id from messages where conversation_id = $1::uuid and body = 'Willkommen hier'",
    )
    .bind(&chat_id)
    .fetch_one(&probe.pool)
    .await
    .unwrap();
    let ms = {
        let b = willkommen_id.as_bytes();
        b[0..6]
            .iter()
            .fold(0i64, |acc, x| (acc << 8) | i64::from(*x))
    };
    let dazwischen = chrono::DateTime::from_timestamp_millis(ms + 10).unwrap();
    let (status, ergebnis) = probe
        .importieren(
            &anna,
            &chat_id,
            json!({ "importId": import_id, "nachrichten": [
                { "index": 4, "zeit": dazwischen.to_rfc3339(), "name": "Max Mustermann",
                  "text": "Dazwischen" }
            ]}),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    let verlauf = probe.verlauf(&anna, &chat_id).await;
    let texte: Vec<Option<&str>> = verlauf.iter().map(|m| m["body"].as_str()).collect();
    let pos = |t: &str| texte.iter().position(|x| *x == Some(t)).unwrap();
    assert!(
        pos("Willkommen hier") < pos("Dazwischen") && pos("Dazwischen") < pos("Hallo Cleo"),
        "zeitlich zwischen dem Bestehenden: {texte:?}"
    );
}
