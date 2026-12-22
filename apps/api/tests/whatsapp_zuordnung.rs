//! WhatsApp-Import: zeitlich einsortiert, später zuordnen, ablehnen, Besitz
//! der Dateien („Meine Uploads“, Chat-Sammlung) und Löschen offener Dateien.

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
        format!("./.data/whatsapp-zuordnung-{}", Uuid::now_v7().simple()),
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

impl Probe {
    async fn freigeben_fuer(&self, token: &str, sammlung: &str, person: &str) {
        let (status, antwort) = self
            .call(
                "POST",
                &format!("/api/v1/collections/{sammlung}/grants"),
                Some(token),
                Some(json!({ "userId": person, "level": "view" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{antwort}");
    }

    async fn eigene_sammlung(&self, token: &str) -> String {
        let (status, liste) = self
            .call("GET", "/api/v1/collections", Some(token), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["art"] == "eigene")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    }

    /// Die Anhänge (Kennungen der Familienwurzel) einer Sammlung.
    async fn wurzeln_in(&self, token: &str, sammlung: &str) -> Vec<Uuid> {
        let (status, liste) = self
            .call(
                "GET",
                &format!("/api/v1/collections/{sammlung}/items"),
                Some(token),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        let mut raus = Vec::new();
        for e in liste["items"].as_array().cloned().unwrap_or_default() {
            let id = Uuid::parse_str(e["attachment"]["id"].as_str().unwrap()).unwrap();
            let wurzel: Uuid =
                sqlx::query_scalar("select wurzel_id from attachments where id = $1")
                    .bind(id)
                    .fetch_one(&self.pool)
                    .await
                    .unwrap();
            raus.push(wurzel);
        }
        raus
    }

    async fn besitz(&self, anhang: &str) -> (Option<Uuid>, Option<Uuid>) {
        sqlx::query_as("select besitzer_id, uploader_id from attachments where id = $1::uuid")
            .bind(anhang)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn zuordnen(
        &self,
        token: &str,
        chat: &str,
        import: &str,
        name: &str,
        person: Option<&str>,
    ) -> (StatusCode, Value) {
        self.call(
            "PUT",
            &format!("/api/v1/conversations/{chat}/whatsapp-importe/{import}/zuordnung"),
            Some(token),
            Some(json!({ "name": name, "userId": person })),
        )
        .await
    }

    async fn sieht(&self, token: &str, anhang: &str) -> bool {
        self.call("GET", &format!("/api/v1/media/{anhang}"), Some(token), None)
            .await
            .0
            == StatusCode::OK
    }
}

fn v7_ms(id: &str) -> i64 {
    let id = Uuid::parse_str(id).unwrap();
    id.as_bytes()[0..6]
        .iter()
        .fold(0i64, |acc, b| (acc << 8) | i64::from(*b))
}

fn zeit(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap()
        .to_rfc3339()
}

async fn pause() {
    tokio::time::sleep(std::time::Duration::from_millis(40)).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn einsortieren_zuordnen_ablehnen_und_besitz() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("zanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("zbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("zcleo{n}")).await;
    let (emil, emil_id) = probe.konto(&format!("zemil{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("zdora{n}")).await;
    let (fritz, fritz_id) = probe.konto(&format!("zfritz{n}")).await;

    // Anna gründet, Emil ist Admin und importiert.
    let (status, chat) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Verein",
                         "memberIds": [bodo_id, cleo_id, emil_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    let (status, antwort) = probe
        .call(
            "PATCH",
            &format!("/api/v1/conversations/{chat}/members/{emil_id}"),
            Some(&anna),
            Some(json!({ "role": "admin" })),
        )
        .await;
    assert!(status.is_success(), "{antwort}");

    // Zwei eigene Nachrichten mit Abstand; Bodo liest die erste.
    let erste = probe.senden(&anna, &chat, "Erste eigene").await;
    pause().await;
    let zweite = probe.senden(&anna, &chat, "Zweite eigene").await;
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/read"),
            Some(&bodo),
            Some(json!({ "messageId": erste })),
        )
        .await;
    assert!(status.is_success());
    assert_eq!(probe.ungelesen(&bodo, &chat).await, 1);
    pause().await;
    // Fritz kommt nach beiden eigenen Nachrichten dazu.
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/members"),
            Some(&anna),
            Some(json!({ "memberIds": [fritz_id] })),
        )
        .await;
    assert!(status.is_success());
    let fritz_ab: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "select sieht_ab from conversation_members where conversation_id = $1::uuid and user_id = $2::uuid",
    )
    .bind(&chat)
    .bind(&fritz_id)
    .fetch_one(&probe.pool)
    .await
    .unwrap();
    pause().await;

    let import_id = Uuid::now_v7().to_string();
    let bodo_bild = probe.hochladen(&emil).await;
    let max_bild = probe.hochladen(&emil).await;
    let cleo_bild = probe.hochladen(&emil).await;
    let zwischen = zeit(v7_ms(&erste) + 10);
    let nach_fritz = zeit(fritz_ab.timestamp_millis() + 5);
    let zukunft = (chrono::Utc::now() + chrono::Duration::hours(2)).to_rfc3339();
    let paket = json!({
        "importId": import_id,
        "nachrichten": [
            { "index": 0, "zeit": "2024-03-12T17:44:00Z", "userId": bodo_id, "name": "Bodo WA",
              "text": "Uralt", "anhangId": bodo_bild },
            { "index": 1, "zeit": zwischen, "name": "Max", "text": "Zwischendrin",
              "anhangId": max_bild },
            { "index": 2, "zeit": nach_fritz, "name": "Cleo WA", "text": "Nach Fritz",
              "anhangId": cleo_bild },
            { "index": 3, "zeit": zukunft, "name": "Max", "text": "Aus der Zukunft" },
        ],
    });
    // Ein Name, zwei Personen / eine Person, zwei Namen: abgelehnt.
    let (status, _) = probe
        .importieren(&emil, &chat, json!({ "importId": Uuid::now_v7(), "nachrichten": [
            { "index": 0, "zeit": "2024-03-12T17:44:00Z", "userId": bodo_id, "name": "A", "text": "x" },
            { "index": 1, "zeit": "2024-03-12T17:45:00Z", "userId": bodo_id, "name": "B", "text": "y" },
        ]}))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "eine Person, zwei Namen");

    let bodo_vorher = probe.ungelesen(&bodo, &chat).await;
    let cleo_vorher = probe.ungelesen(&cleo, &chat).await;
    let (status, ergebnis) = probe.importieren(&emil, &chat, paket.clone()).await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert_eq!(ergebnis["angelegt"], 4);
    // ---- Ungelesen: unverändert, obwohl Importiertes hinter Bodos Lesezeichen liegt
    assert_eq!(probe.ungelesen(&bodo, &chat).await, bodo_vorher);
    assert_eq!(probe.ungelesen(&cleo, &chat).await, cleo_vorher);
    let lesezeichen: Option<Uuid> = sqlx::query_scalar(
        "select last_read_message_id from conversation_members
          where conversation_id = $1::uuid and user_id = $2::uuid",
    )
    .bind(&chat)
    .bind(&bodo_id)
    .fetch_one(&probe.pool)
    .await
    .unwrap();
    assert_eq!(
        lesezeichen.map(|l| l.to_string()),
        Some(erste.clone()),
        "Lesezeichen bleibt"
    );
    pause().await;
    let danach = probe.senden(&anna, &chat, "Nach dem Import").await;

    // ---- Zeitlich einsortiert --------------------------------------------
    let verlauf = probe.verlauf(&anna, &chat).await;
    let texte: Vec<&str> = verlauf.iter().filter_map(|m| m["body"].as_str()).collect();
    let pos = |t: &str| {
        texte
            .iter()
            .position(|x| *x == t)
            .unwrap_or_else(|| panic!("{t}: {texte:?}"))
    };
    assert!(pos("Uralt") < pos("Erste eigene"));
    assert!(pos("Erste eigene") < pos("Zwischendrin"));
    assert!(pos("Zwischendrin") < pos("Zweite eigene"));
    assert!(pos("Zweite eigene") < pos("Nach Fritz"));
    assert!(
        pos("Nach Fritz") < pos("Aus der Zukunft")
            && pos("Aus der Zukunft") < pos("Nach dem Import"),
        "die Zukunft landet beim Start des Imports: {texte:?}"
    );
    for m in &verlauf {
        let id = m["id"].as_str().unwrap();
        let erstellt =
            chrono::DateTime::parse_from_rfc3339(m["createdAt"].as_str().unwrap()).unwrap();
        if !m["metadata"]["importiert"].is_null() {
            assert_eq!(
                v7_ms(id),
                erstellt.timestamp_millis(),
                "Kennung und Zeit gleich"
            );
        }
    }
    assert!(danach.as_str() > zweite.as_str());

    assert_eq!(probe.ungelesen(&bodo, &chat).await, bodo_vorher + 1);

    // ---- Sichtgrenze: Fritz sieht nur, was ab seinem Beitritt liegt ---------
    let bei_fritz = probe.verlauf(&fritz, &chat).await;
    let bei_fritz: Vec<&str> = bei_fritz
        .iter()
        .filter_map(|m| m["body"].as_str())
        .collect();
    assert!(bei_fritz.contains(&"Nach Fritz") && bei_fritz.contains(&"Aus der Zukunft"));
    assert!(
        !bei_fritz.contains(&"Uralt") && !bei_fritz.contains(&"Zwischendrin"),
        "{bei_fritz:?}"
    );
    assert!(
        !probe.sieht(&fritz, &max_bild).await,
        "Bild vor dem Beitritt bleibt zu"
    );
    assert!(probe.sieht(&fritz, &cleo_bild).await);
    // Bodo sah den Chat von Anfang an: auch das Uralte.
    let bei_bodo = probe.verlauf(&bodo, &chat).await;
    assert!(bei_bodo.iter().any(|m| m["body"] == "Uralt"));

    // ---- Besitz der Dateien -------------------------------------------------
    assert_eq!(
        probe.besitz(&bodo_bild).await,
        (
            Some(Uuid::parse_str(&bodo_id).unwrap()),
            Some(Uuid::parse_str(&bodo_id).unwrap())
        )
    );
    assert_eq!(
        probe.besitz(&max_bild).await,
        (None, None),
        "offen: gehört niemandem"
    );
    let emils = probe.eigene_sammlung(&emil).await;
    assert!(
        probe.wurzeln_in(&emil, &emils).await.is_empty(),
        "nichts davon in Emils Uploads"
    );
    let bodos = probe.eigene_sammlung(&bodo).await;
    assert_eq!(
        probe.wurzeln_in(&bodo, &bodos).await,
        vec![Uuid::parse_str(&bodo_bild).unwrap()],
        "Bodos Bild in seinen Uploads"
    );
    let (_, sammlung) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat}/sammlung"),
            Some(&bodo),
            None,
        )
        .await;
    let chat_sammlung = sammlung["id"].as_str().unwrap().to_string();
    let in_chat = probe.wurzeln_in(&bodo, &chat_sammlung).await;
    for bild in [&bodo_bild, &max_bild, &cleo_bild] {
        assert!(
            in_chat.contains(&Uuid::parse_str(bild).unwrap()),
            "in der Chat-Sammlung"
        );
    }

    // ---- Liste ----------------------------------------------------------
    let (status, liste) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat}/whatsapp-importe"),
            Some(&cleo),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{liste}");
    let namen = liste[0]["namen"].as_array().unwrap();
    assert_eq!(namen.len(), 3);
    let max = namen.iter().find(|x| x["name"] == "Max").unwrap();
    assert!(max["userId"].is_null());
    assert_eq!(max["nachrichten"], 2);
    assert_eq!(max["dateien"], 1);
    assert_eq!(liste[0]["darfZuordnen"], false, "Cleo ist kein Admin");
    let (status, _) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat}/whatsapp-importe"),
            Some(&dora),
            None,
        )
        .await;
    assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);

    // ---- Rechte beim Zuordnen ----------------------------------------------
    let (status, _) = probe
        .zuordnen(&cleo, &chat, &import_id, "Cleo WA", Some(&cleo_id))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "Mitglied ohne Admin");
    let (status, _) = probe
        .zuordnen(&dora, &chat, &import_id, "Cleo WA", Some(&dora_id))
        .await;
    assert!(
        status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
        "Fremde"
    );
    let (status, _) = probe
        .zuordnen(&anna, &chat, &import_id, "Cleo WA", Some(&dora_id))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "nur Mitglieder");
    let (status, _) = probe
        .zuordnen(&anna, &chat, &import_id, "Max", Some(&bodo_id))
        .await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "Bodo steht schon für „Bodo WA“"
    );

    // ---- Später zuordnen – durch die Besitzerin der Gruppe (nicht Importer) --
    let (status, ergebnis) = probe
        .zuordnen(&anna, &chat, &import_id, "Cleo WA", Some(&cleo_id))
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert_eq!(ergebnis["nachrichten"], 1);
    assert_eq!(ergebnis["dateien"], 1);
    let cleo_uuid = Uuid::parse_str(&cleo_id).unwrap();
    assert_eq!(
        probe.besitz(&cleo_bild).await,
        (Some(cleo_uuid), Some(cleo_uuid))
    );
    let cleos = probe.eigene_sammlung(&cleo).await;
    assert_eq!(
        probe.wurzeln_in(&cleo, &cleos).await,
        vec![Uuid::parse_str(&cleo_bild).unwrap()]
    );
    let verlauf = probe.verlauf(&bodo, &chat).await;
    let nach_fritz_m = verlauf.iter().find(|m| m["body"] == "Nach Fritz").unwrap();
    assert_eq!(nach_fritz_m["senderId"], cleo_id.as_str());
    assert!(nach_fritz_m["metadata"]["importiert"]["gast"].is_null());
    assert_eq!(nach_fritz_m["metadata"]["importiert"]["name"], "Cleo WA");

    // Was nur die Besitzerin darf, folgt ihr: Übersicht für Cleo, nicht für
    // Emil (importiert, aber nicht Besitzer).
    let uebersicht = format!("/api/v1/media/{cleo_bild}/uebersicht");
    assert_eq!(
        probe.call("GET", &uebersicht, Some(&cleo), None).await.0,
        StatusCode::OK
    );
    assert_eq!(
        probe.call("GET", &uebersicht, Some(&emil), None).await.0,
        StatusCode::NOT_FOUND
    );

    // Wiederholtes Paket: nichts doppelt, die neue Zuordnung bleibt; eine neue
    // Stelle des Namens bekommt die Person aus der Tabelle.
    let (status, ergebnis) = probe.importieren(&emil, &chat, paket.clone()).await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert_eq!(ergebnis["angelegt"], 0);
    let (status, ergebnis) = probe
        .importieren(&emil, &chat, json!({ "importId": import_id, "nachrichten": [
            { "index": 4, "zeit": "2024-03-12T18:00:00Z", "name": "Cleo WA", "text": "Noch eine" }
        ]}))
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    let verlauf = probe.verlauf(&bodo, &chat).await;
    assert_eq!(
        verlauf.iter().find(|m| m["body"] == "Noch eine").unwrap()["senderId"],
        cleo_id.as_str()
    );
    assert_eq!(probe.besitz(&cleo_bild).await.0, Some(cleo_uuid));
    let (_, stand) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat}/whatsapp-import/{import_id}"),
            Some(&emil),
            None,
        )
        .await;
    assert_eq!(stand["zuordnung"]["Cleo WA"], cleo_id.as_str());
    assert!(stand["zuordnung"]["Max"].is_null());

    // Die Herkunft steht an der Datei.
    let (status, herkunft) = probe
        .call(
            "GET",
            &format!("/api/v1/media/{cleo_bild}/whatsapp-herkunft"),
            Some(&bodo),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{herkunft}");
    assert_eq!(herkunft["importiertVon"], emil_id.as_str());
    assert_eq!(herkunft["name"], "Cleo WA");
    assert_eq!(herkunft["zugeordnet"], cleo_id.as_str());
    let (status, _) = probe
        .call(
            "GET",
            &format!("/api/v1/media/{cleo_bild}/whatsapp-herkunft"),
            Some(&dora),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "nur wer die Datei sieht");

    // ---- „Das bin ich nicht“ -------------------------------------------------
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/whatsapp-importe/{import_id}/ablehnen"),
            Some(&bodo),
            Some(json!({ "name": "Cleo WA" })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "nur die zugeordnete Person");
    let (status, ergebnis) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/whatsapp-importe/{import_id}/ablehnen"),
            Some(&cleo),
            Some(json!({ "name": "Cleo WA" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert_eq!(probe.besitz(&cleo_bild).await, (None, None));
    assert!(
        probe.wurzeln_in(&cleo, &cleos).await.is_empty(),
        "nicht mehr in Cleos Uploads"
    );
    let verlauf = probe.verlauf(&bodo, &chat).await;
    let m = verlauf.iter().find(|m| m["body"] == "Nach Fritz").unwrap();
    assert!(m["senderId"].is_null());
    assert_eq!(m["metadata"]["importiert"]["gast"], true);
    let (status, _) = probe
        .zuordnen(&anna, &chat, &import_id, "Cleo WA", Some(&cleo_id))
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "abgelehnt bleibt abgelehnt");
    assert!(
        probe.sieht(&bodo, &cleo_bild).await,
        "in der Chat-Sammlung weiter sichtbar"
    );

    // Umzuordnen geht: Bodo statt „Bodo WA“ jetzt Fritz – die Datei wandert mit.
    let (status, _) = probe
        .zuordnen(&emil, &chat, &import_id, "Bodo WA", Some(&fritz_id))
        .await;
    assert_eq!(status, StatusCode::OK);
    let fritz_uuid = Uuid::parse_str(&fritz_id).unwrap();
    assert_eq!(probe.besitz(&bodo_bild).await.0, Some(fritz_uuid));
    assert!(probe.wurzeln_in(&bodo, &bodos).await.is_empty());
    let fritz_eigene = probe.eigene_sammlung(&fritz).await;
    assert_eq!(
        probe.wurzeln_in(&fritz, &fritz_eigene).await,
        vec![Uuid::parse_str(&bodo_bild).unwrap()]
    );
    // Nur der Besitz wandert – Fritz' Verlaufsgrenze bleibt, und als
    // Besitzer sieht er seine Datei (wie jede eigene).
    assert!(probe.sieht(&fritz, &bodo_bild).await);
    // Fritz sperrt sie überall – Bodo (vorher Besitzer) sieht sie nicht mehr.
    let (status, antwort) = probe
        .call(
            "PUT",
            &format!("/api/v1/media/{bodo_bild}/schutz"),
            Some(&fritz),
            Some(json!({ "gesperrt": true })),
        )
        .await;
    assert!(status.is_success(), "{antwort}");
    assert!(!probe.sieht(&bodo, &bodo_bild).await);
    assert!(probe.sieht(&fritz, &bodo_bild).await);
    assert!(!probe
        .verlauf(&fritz, &chat)
        .await
        .iter()
        .any(|m| m["body"] == "Uralt"));

    // ---- Offene Dateien löschen --------------------------------------------
    let (status, dateien) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat}/whatsapp-importe/{import_id}/dateien?name=Max"),
            Some(&emil),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{dateien}");
    assert_eq!(dateien["items"].as_array().unwrap().len(), 1);
    assert_eq!(dateien["items"][0]["anhang"]["id"], max_bild.as_str());
    let pfad =
        format!("/api/v1/conversations/{chat}/whatsapp-importe/{import_id}/dateien/{max_bild}");
    let (status, _) = probe.call("DELETE", &pfad, Some(&cleo), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "Mitglied ohne Admin");
    let fremd =
        format!("/api/v1/conversations/{chat}/whatsapp-importe/{import_id}/dateien/{bodo_bild}");
    let (status, _) = probe.call("DELETE", &fremd, Some(&emil), None).await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "zugeordnete Datei gehört Fritz"
    );
    let (status, _) = probe.call("DELETE", &pfad, Some(&emil), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let noch: bool =
        sqlx::query_scalar("select exists (select 1 from attachments where id = $1::uuid)")
            .bind(&max_bild)
            .fetch_one(&probe.pool)
            .await
            .unwrap();
    assert!(!noch, "Datei überall weg");
    let verlauf = probe.verlauf(&bodo, &chat).await;
    let m = verlauf
        .iter()
        .find(|m| m["body"] == "Zwischendrin")
        .expect("Text bleibt");
    assert!(m["attachments"].as_array().unwrap().is_empty());
    let _ = anna_id;
}

/// Wer seinen Verlauf geleert hat, bekommt den alten Verlauf nicht über das
/// nächste Paket wieder geöffnet – auch nicht im Direktchat, in dem sonst
/// keine eigene Nachricht (auch keine Systemzeile) vor der Grenze liegt.
#[tokio::test(flavor = "multi_thread")]
async fn spaeterer_import_oeffnet_nichts_vor_der_grenze() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("ganna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("gbodo{n}")).await;
    let (status, chat) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "direct", "memberIds": [bodo_id] })),
        )
        .await;
    assert!(status.is_success(), "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    pause().await;

    let (status, ergebnis) = probe
        .importieren(&anna, &chat, json!({ "importId": Uuid::now_v7(), "nachrichten": [
            { "index": 0, "zeit": "2024-03-12T17:44:00Z", "name": "Max", "text": "Erster Import" }
        ]}))
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert!(probe
        .verlauf(&bodo, &chat)
        .await
        .iter()
        .any(|m| m["body"] == "Erster Import"));
    pause().await;

    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/leeren"),
            Some(&bodo),
            None,
        )
        .await;
    assert!(status.is_success());
    pause().await;

    let (status, ergebnis) = probe
        .importieren(&anna, &chat, json!({ "importId": Uuid::now_v7(), "nachrichten": [
            { "index": 0, "zeit": "2023-01-01T10:00:00Z", "name": "Max", "text": "Zweiter Import" }
        ]}))
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");

    let texte: Vec<Value> = probe
        .verlauf(&bodo, &chat)
        .await
        .iter()
        .map(|m| m["body"].clone())
        .collect();
    assert!(
        !texte.contains(&json!("Erster Import")) && !texte.contains(&json!("Zweiter Import")),
        "Bodo hat geleert und sieht nichts davon: {texte:?}"
    );
    // Wer nicht geleert hat, sieht beide Importe.
    let bei_anna = probe.verlauf(&anna, &chat).await;
    assert!(bei_anna.iter().any(|m| m["body"] == "Erster Import"));
    assert!(bei_anna.iter().any(|m| m["body"] == "Zweiter Import"));
}

/// Wechselt der Besitz (umzuordnen), bleibt keine Freigabe der bisherigen
/// Besitzerin zurück: Wer ihre Sammlung schon sah, behält die Datei; wer sie
/// später bekommt, nicht. Ihr Profilbild daraus verschwindet.
#[tokio::test(flavor = "multi_thread")]
async fn besitzwechsel_laesst_keine_alte_freigabe_zurueck() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("hanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("hbodo{n}")).await;
    let (_cleo, cleo_id) = probe.konto(&format!("hcleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("hdora{n}")).await;
    let (fritz, fritz_id) = probe.konto(&format!("hfritz{n}")).await;
    let (status, chat) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Verein",
                         "memberIds": [bodo_id, cleo_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    let import_id = Uuid::now_v7().to_string();
    let bild = probe.hochladen(&anna).await;
    let (status, ergebnis) = probe
        .importieren(
            &anna,
            &chat,
            json!({ "importId": import_id, "nachrichten": [
                { "index": 0, "zeit": "2024-03-12T17:44:00Z", "userId": bodo_id, "name": "WA",
                  "text": "Foto", "anhangId": bild }
            ]}),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    let bodo_uuid = Uuid::parse_str(&bodo_id).unwrap();
    assert_eq!(probe.besitz(&bild).await.0, Some(bodo_uuid));

    // Bodo (jetzt Besitzer) legt das Bild in seine Sammlung für Dora und
    // nimmt es als Profilbild.
    let (status, s) = probe
        .call(
            "POST",
            "/api/v1/collections",
            Some(&bodo),
            Some(json!({ "name": "Bodos Ordner" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{s}");
    let s = s["id"].as_str().unwrap().to_string();
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/api/v1/collections/{s}/items"),
            Some(&bodo),
            Some(json!({ "attachmentId": bild })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{antwort}");
    probe.freigeben_fuer(&bodo, &s, &dora_id).await;
    assert!(probe.sieht(&dora, &bild).await);
    let (status, antwort) = probe
        .call(
            "PATCH",
            "/api/v1/users/me",
            Some(&bodo),
            Some(json!({ "avatarAttachmentId": bild })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");

    // Anna ordnet „WA“ Cleo zu.
    let (status, _) = probe
        .zuordnen(&anna, &chat, &import_id, "WA", Some(&cleo_id))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(probe.sieht(&dora, &bild).await, "Dora behält, was sie sah");
    probe.freigeben_fuer(&bodo, &s, &fritz_id).await;
    assert!(
        !probe.sieht(&fritz, &bild).await,
        "wer Bodos Sammlung jetzt bekommt, sieht Cleos Datei nicht"
    );
    let avatar: Option<Uuid> =
        sqlx::query_scalar("select avatar_attachment_id from users where id = $1")
            .bind(bodo_uuid)
            .fetch_one(&probe.pool)
            .await
            .unwrap();
    assert_eq!(avatar, None, "Bodos Profilbild war Cleos Datei");
}

/// „Ja, das bin ich“: Nach der Bestätigung ändert die Zuordnung niemand mehr
/// ausser der Person selbst – weder Admins noch wer importiert hat. Hebt sie
/// sie auf, ist der Name offen und wieder frei zuzuordnen; unbestätigt bleibt
/// alles änderbar.
#[tokio::test(flavor = "multi_thread")]
async fn bestaetigte_zuordnung_aendert_nur_die_person() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("banna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("bbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("bcleo{n}")).await;

    // Anna gründet (Besitzerin), Cleo ist Admin und importiert.
    let (status, chat) = probe
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna),
            Some(json!({ "type": "group", "title": "Bestätigt",
                         "memberIds": [bodo_id, cleo_id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    let (status, antwort) = probe
        .call(
            "PATCH",
            &format!("/api/v1/conversations/{chat}/members/{cleo_id}"),
            Some(&anna),
            Some(json!({ "role": "admin" })),
        )
        .await;
    assert!(status.is_success(), "{antwort}");
    pause().await;
    let import_id = Uuid::now_v7().to_string();
    let (status, ergebnis) = probe
        .importieren(
            &cleo,
            &chat,
            json!({ "importId": import_id, "nachrichten": [
                { "index": 0, "zeit": "2024-03-12T17:44:00Z", "userId": bodo_id,
                  "name": "Bodo WA", "text": "Hallo" },
                { "index": 1, "zeit": "2024-03-12T17:45:00Z", "name": "Max", "text": "Moin" },
            ]}),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");

    let stand = |token: String| {
        let probe = &probe;
        let chat = chat.clone();
        async move {
            let (status, liste) = probe
                .call(
                    "GET",
                    &format!("/api/v1/conversations/{chat}/whatsapp-importe"),
                    Some(&token),
                    None,
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{liste}");
            liste[0]["namen"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["name"] == "Bodo WA")
                .cloned()
                .unwrap()
        }
    };
    let bestaetigen = |token: String| {
        let probe = &probe;
        let pfad = format!("/api/v1/conversations/{chat}/whatsapp-importe/{import_id}/bestaetigen");
        async move {
            probe
                .call(
                    "POST",
                    &pfad,
                    Some(&token),
                    Some(json!({ "name": "Bodo WA" })),
                )
                .await
                .0
        }
    };

    // Unbestätigt: Admin und Importeurin ändern frei.
    assert_eq!(stand(bodo.clone()).await["bestaetigt"], false);
    let (status, _) = probe
        .zuordnen(&anna, &chat, &import_id, "Bodo WA", None)
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = probe
        .zuordnen(&cleo, &chat, &import_id, "Bodo WA", Some(&bodo_id))
        .await;
    assert_eq!(status, StatusCode::OK);

    // Bestätigen darf nur, wem der Name zugeordnet ist.
    assert_eq!(bestaetigen(cleo.clone()).await, StatusCode::NOT_FOUND);
    assert_eq!(bestaetigen(bodo.clone()).await, StatusCode::NO_CONTENT);
    assert_eq!(bestaetigen(bodo.clone()).await, StatusCode::NO_CONTENT);
    let eintrag = stand(anna.clone()).await;
    assert_eq!(eintrag["bestaetigt"], true, "{eintrag}");
    assert_eq!(eintrag["userId"], bodo_id.as_str());

    // Bestätigt: weder die Besitzerin noch die Importeurin ändern etwas.
    for (wer, person) in [
        (&anna, None),
        (&anna, Some(cleo_id.as_str())),
        (&cleo, None),
        (&cleo, Some(cleo_id.as_str())),
    ] {
        let (status, antwort) = probe
            .zuordnen(wer, &chat, &import_id, "Bodo WA", person)
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{antwort}");
        assert!(
            antwort.to_string().contains("nur sie selbst"),
            "deutscher Hinweis: {antwort}"
        );
    }
    assert_eq!(stand(anna.clone()).await["userId"], bodo_id.as_str());
    let absender: Option<Uuid> = sqlx::query_scalar(
        "select sender_id from messages where conversation_id = $1::uuid and body = 'Hallo'",
    )
    .bind(&chat)
    .fetch_one(&probe.pool)
    .await
    .unwrap();
    assert_eq!(absender.map(|u| u.to_string()), Some(bodo_id.clone()));

    // Bodo selbst (ohne Zuordnungsrecht) hebt auf: offen, ohne Ablehnung.
    let (status, antwort) = probe
        .zuordnen(&bodo, &chat, &import_id, "Bodo WA", None)
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    let eintrag = stand(anna.clone()).await;
    assert!(eintrag["userId"].is_null(), "{eintrag}");
    assert_eq!(eintrag["bestaetigt"], false);
    assert_eq!(eintrag["abgelehntVon"], json!([]));
    let absender: Option<Uuid> = sqlx::query_scalar(
        "select sender_id from messages where conversation_id = $1::uuid and body = 'Hallo'",
    )
    .bind(&chat)
    .fetch_one(&probe.pool)
    .await
    .unwrap();
    assert!(absender.is_none(), "wieder offen");

    // Danach ordnet die Besitzerin wieder zu – unbestätigt, also änderbar.
    let (status, _) = probe
        .zuordnen(&anna, &chat, &import_id, "Bodo WA", Some(&bodo_id))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(stand(anna.clone()).await["bestaetigt"], false);
    let (status, _) = probe
        .zuordnen(&anna, &chat, &import_id, "Bodo WA", Some(&cleo_id))
        .await;
    assert_eq!(status, StatusCode::OK);
    // Bodo ist es nicht mehr – freigeben darf er nichts.
    let (status, _) = probe
        .zuordnen(&bodo, &chat, &import_id, "Bodo WA", None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(bestaetigen(bodo.clone()).await, StatusCode::NOT_FOUND);
}
