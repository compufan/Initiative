//! Wer darf was löschen – Rangordnung, Platzhalter, ganze Gruppe, verwaiste
//! Chats, Umfragen, feste Sammlungen, Dateien gelöschter Konten.
//!
//! Vor allem geprüft: was NICHT gehen darf (ein Admin löscht den Besitzer,
//! ein Mitglied eine Umfrage), und was beim Löschen einer Gruppe stehen
//! bleiben muss (die Datei in der Sammlung eines Mitglieds).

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

struct Konto {
    token: String,
    id: String,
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
        assert_eq!(
            response.status(),
            StatusCode::CREATED,
            "Registrierung {name}"
        );
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: body["user"]["id"].as_str().unwrap().to_string(),
        }
    }

    async fn gruppe(&self, besitzer: &Konto, titel: &str, mitglieder: &[&Konto]) -> String {
        let ids: Vec<&str> = mitglieder.iter().map(|k| k.id.as_str()).collect();
        let (status, chat) = self
            .call(
                "POST",
                "/api/v1/conversations",
                &besitzer.token,
                Some(json!({ "type": "group", "title": titel, "memberIds": ids })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn rolle(&self, besitzer: &Konto, chat: &str, wer: &Konto, rolle: &str) {
        let (status, body) = self
            .call(
                "PATCH",
                &format!("/api/v1/conversations/{chat}/members/{}", wer.id),
                &besitzer.token,
                Some(json!({ "role": rolle })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }

    async fn text(&self, wer: &Konto, chat: &str, text: &str) -> String {
        let (status, n) = self
            .call(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                &wer.token,
                Some(json!({ "type": "text", "body": text })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{n}");
        n["id"].as_str().unwrap().to_string()
    }

    async fn loeschen(&self, wer: &Konto, nachricht: &str) -> StatusCode {
        self.call(
            "DELETE",
            &format!("/api/v1/messages/{nachricht}?scope=all"),
            &wer.token,
            None,
        )
        .await
        .0
    }

    async fn nachricht(&self, wer: &Konto, chat: &str, id: &str) -> Value {
        let (status, liste) = self
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/messages"),
                &wer.token,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == id)
            .cloned()
            .unwrap_or(Value::Null)
    }

    async fn hochladen(&self, wer: &Konto, name: &str) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/api/v1/media/uploads",
                &wer.token,
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": name,
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----initiativemedien";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n")
                .as_bytes(),
        );
        body.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        body.extend_from_slice(&png_pixel());
        body.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", wer.token))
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

    async fn bild(&self, wer: &Konto, chat: &str, anhang: &str) -> String {
        let (status, n) = self
            .call(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                &wer.token,
                Some(json!({ "type": "image", "attachmentIds": [anhang] })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{n}");
        n["id"].as_str().unwrap().to_string()
    }

    async fn konto_loeschen(&self, wer: &Konto) {
        let (status, body) = self
            .call(
                "DELETE",
                "/api/v1/users/me",
                &wer.token,
                Some(json!({ "password": "richtigespasswort" })),
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    }

    /// Umfrage, Karte, erste Option.
    async fn umfrage(&self, wer: &Konto, chat: &str) -> (String, String, String) {
        let (status, u) = self
            .call(
                "POST",
                "/api/v1/polls",
                &wer.token,
                Some(json!({
                    "conversationId": chat,
                    "question": "Pizza?",
                    "options": [{ "label": "Ja" }, { "label": "Nein" }],
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{u}");
        (
            u["id"].as_str().unwrap().to_string(),
            u["messageId"].as_str().unwrap_or_default().to_string(),
            u["options"][0]["id"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        )
    }

    async fn zahl(&self, sql: &str, id: &str) -> i64 {
        sqlx::query_scalar(sql)
            .bind(Uuid::parse_str(id).unwrap())
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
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
        format!("./.data/loeschen-rechte-{}", Uuid::now_v7().simple()),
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
    voll[voll.len() - 8..].to_string()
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
async fn rangordnung_und_platzhalter() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let olga = p.konto(&format!("lolga{n}")).await;
    let anna = p.konto(&format!("lanna{n}")).await;
    let arne = p.konto(&format!("larne{n}")).await;
    let mia = p.konto(&format!("lmia{n}")).await;
    let dirk = p.konto(&format!("ldirk{n}")).await;
    let chat = p
        .gruppe(&olga, "Verein", &[&anna, &arne, &mia, &dirk])
        .await;
    p.rolle(&olga, &chat, &anna, "admin").await;
    p.rolle(&olga, &chat, &arne, "admin").await;

    let von_olga = p.text(&olga, &chat, "Besitzerin").await;
    let von_arne = p.text(&arne, &chat, "anderer Admin").await;
    let von_mia = p.text(&mia, &chat, "Mitglied").await;
    let von_mia2 = p.text(&mia, &chat, "Mitglied zwei").await;
    let von_anna = p.text(&anna, &chat, "eigene").await;
    let von_dirk = p.text(&dirk, &chat, "gleich weg").await;
    let von_dirk2 = p.text(&dirk, &chat, "noch eine").await;
    p.konto_loeschen(&dirk).await;

    // Mitglied: nichts Fremdes, auch nicht von gelöschten Konten.
    assert_eq!(p.loeschen(&mia, &von_anna).await, StatusCode::FORBIDDEN);
    assert_eq!(p.loeschen(&mia, &von_dirk).await, StatusCode::FORBIDDEN);
    // Admin: nicht den Besitzer, nicht den gleichrangigen Admin.
    assert_eq!(p.loeschen(&anna, &von_olga).await, StatusCode::FORBIDDEN);
    assert_eq!(p.loeschen(&anna, &von_arne).await, StatusCode::FORBIDDEN);
    // Admin: Mitglieder, gelöschte Konten und die eigenen.
    assert_eq!(p.loeschen(&anna, &von_mia).await, StatusCode::NO_CONTENT);
    assert_eq!(p.loeschen(&anna, &von_dirk).await, StatusCode::NO_CONTENT);
    assert_eq!(p.loeschen(&anna, &von_anna).await, StatusCode::NO_CONTENT);
    // Besitzer: alles.
    assert_eq!(p.loeschen(&olga, &von_arne).await, StatusCode::NO_CONTENT);
    assert_eq!(p.loeschen(&olga, &von_dirk2).await, StatusCode::NO_CONTENT);
    // Ein Admin, der zum Mitglied wird, verliert das Recht sofort.
    p.rolle(&olga, &chat, &anna, "member").await;
    assert_eq!(p.loeschen(&anna, &von_mia2).await, StatusCode::FORBIDDEN);

    // Der Platzhalter nennt, wer gelöscht hat – fremd ja, eigen nein.
    let m = p.nachricht(&mia, &chat, &von_mia).await;
    assert!(m["deletedAt"].is_string(), "{m}");
    assert!(m["body"].is_null());
    assert_eq!(m["metadata"]["geloeschtVon"], anna.id.as_str(), "{m}");
    assert_eq!(m["metadata"]["geloeschtRolle"], "admin");
    let m = p.nachricht(&mia, &chat, &von_arne).await;
    assert_eq!(m["metadata"]["geloeschtVon"], olga.id.as_str());
    assert_eq!(m["metadata"]["geloeschtRolle"], "owner");
    let m = p.nachricht(&mia, &chat, &von_dirk).await;
    assert!(m["senderId"].is_null(), "gelöschtes Konto ohne Absender");
    assert_eq!(m["metadata"]["geloeschtVon"], anna.id.as_str());
    let m = p.nachricht(&mia, &chat, &von_anna).await;
    assert!(m["deletedAt"].is_string());
    assert_eq!(m["metadata"], json!({}), "eigene Löschung nennt niemanden");
}

#[tokio::test(flavor = "multi_thread")]
async fn gruppe_loeschen_und_verwaiste_chats() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let olga = p.konto(&format!("gaolga{n}")).await;
    let anna = p.konto(&format!("gaanna{n}")).await;
    let mia = p.konto(&format!("gamia{n}")).await;
    let titel = format!("Hütte {n}");
    let chat = p.gruppe(&olga, &titel, &[&anna, &mia]).await;
    p.rolle(&olga, &chat, &anna, "admin").await;

    // Mias Foto steht im Chat UND in ihrer eigenen Sammlung.
    let foto = p.hochladen(&mia, "behalten.png").await;
    p.bild(&mia, &chat, &foto).await;
    let (status, sammlung) = p
        .call(
            "POST",
            "/api/v1/collections",
            &mia.token,
            Some(json!({ "name": "Meine Fotos" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{sammlung}");
    let sammlung = sammlung["id"].as_str().unwrap().to_string();
    let (status, eintrag) = p
        .call(
            "POST",
            &format!("/api/v1/collections/{sammlung}/items"),
            &mia.token,
            Some(json!({ "attachmentId": foto })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{eintrag}");
    // Ein zweites Foto nur im Chat – das geht mit.
    let weg = p.hochladen(&mia, "weg.png").await;
    p.bild(&mia, &chat, &weg).await;
    let weg_schluessel: String =
        sqlx::query_scalar("select storage_key from attachments where id = $1")
            .bind(Uuid::parse_str(&weg).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    p.umfrage(&anna, &chat).await;
    let (status, termin) = p
        .call(
            "POST",
            "/api/v1/calendar/events",
            &olga.token,
            Some(json!({
                "conversationId": chat,
                "title": "Treffen",
                "startsAt": "2027-01-10T10:00:00Z",
                "endsAt": "2027-01-10T11:00:00Z",
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{termin}");

    let pfad = format!("/api/v1/conversations/{chat}/gruppe-loeschen");
    // Nur der Besitzer, und nur mit dem richtigen Namen.
    let (status, _) = p
        .call("POST", &pfad, &anna.token, Some(json!({ "titel": titel })))
        .await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "Admin darf die Gruppe nicht löschen"
    );
    let (status, _) = p
        .call(
            "POST",
            &pfad,
            &olga.token,
            Some(json!({ "titel": "falsch" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let direkt = {
        let (status, d) = p
            .call(
                "POST",
                "/api/v1/conversations",
                &olga.token,
                Some(json!({ "type": "direct", "memberIds": [mia.id] })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{d}");
        d["id"].as_str().unwrap().to_string()
    };
    let (status, _) = p
        .call(
            "POST",
            &format!("/api/v1/conversations/{direkt}/gruppe-loeschen"),
            &olga.token,
            Some(json!({ "titel": "Gruppe" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "Direktchat ist keine Gruppe");

    let (status, body) = p
        .call(
            "POST",
            &pfad,
            &olga.token,
            Some(json!({ "titel": titel.to_lowercase() })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    // Alles am Chat ist fort …
    for sql in [
        "select count(*) from conversations where id = $1",
        "select count(*) from messages where conversation_id = $1",
        "select count(*) from polls where conversation_id = $1",
        "select count(*) from calendar_events where conversation_id = $1",
        "select count(*) from collections where art = 'chat' and conversation_id = $1",
    ] {
        assert_eq!(p.zahl(sql, &chat).await, 0, "{sql}");
    }
    let (status, _) = p
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat}"),
            &mia.token,
            None,
        )
        .await;
    assert!(
        status == StatusCode::NOT_FOUND || status == StatusCode::FORBIDDEN,
        "{status}"
    );
    // … das Foto aus Mias Sammlung nicht: Nur der Chat-Weg ist weg.
    let (status, liste) = p
        .call(
            "GET",
            &format!("/api/v1/collections/{sammlung}/items"),
            &mia.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{liste}");
    assert_eq!(liste["items"].as_array().unwrap().len(), 1, "{liste}");
    let eintrag_anhang = liste["items"][0]["attachment"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = p
        .call(
            "GET",
            &format!("/api/v1/media/{eintrag_anhang}/bytes"),
            &mia.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "Bytes der behaltenen Datei");
    // Die Bytes des Fotos, das nur im Chat lag, stehen zum Wegräumen an.
    let im_muell: i64 =
        sqlx::query_scalar("select count(*) from storage_muell where storage_key = $1")
            .bind(&weg_schluessel)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(im_muell, 1, "nicht mehr gebrauchte Bytes in storage_muell");

    // --- Verwaist: alle gehen, nach der Schonfrist räumt der Dienst ab ---
    let leer = p.gruppe(&olga, "Leer", &[&anna]).await;
    for wer in [&anna, &olga] {
        let (status, body) = p
            .call(
                "DELETE",
                &format!("/api/v1/conversations/{leer}/members/{}", wer.id),
                &wer.token,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    }
    assert_eq!(
        p.zahl(
            "select count(*) from conversations where id = $1 and verwaist_seit is not null",
            &leer
        )
        .await,
        1,
        "verwaist vermerkt"
    );
    let geloescht = initiative_api::services::loeschen::verwaiste_aufraeumen(&p.state, 7)
        .await
        .unwrap();
    assert_eq!(
        p.zahl("select count(*) from conversations where id = $1", &leer)
            .await,
        1,
        "innerhalb der Schonfrist bleibt er ({geloescht})"
    );
    sqlx::query("update conversations set verwaist_seit = now() - interval '8 days' where id = $1")
        .bind(Uuid::parse_str(&leer).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    // Ein Chat mit Mitgliedern bleibt, auch wenn der Vermerk (falsch) alt ist.
    let belebt = p.gruppe(&olga, "Belebt", &[&anna]).await;
    sqlx::query("update conversations set verwaist_seit = now() - interval '8 days' where id = $1")
        .bind(Uuid::parse_str(&belebt).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    initiative_api::services::loeschen::verwaiste_aufraeumen(&p.state, 7)
        .await
        .unwrap();
    assert_eq!(
        p.zahl("select count(*) from conversations where id = $1", &leer)
            .await,
        0,
        "nach der Schonfrist gelöscht"
    );
    assert_eq!(
        p.zahl("select count(*) from conversations where id = $1", &belebt)
            .await,
        1,
        "mit Mitgliedern nie"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn umfragen_feste_sammlungen_und_dateien_geloeschter_konten() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let olga = p.konto(&format!("uolga{n}")).await;
    let anna = p.konto(&format!("uanna{n}")).await;
    let mia = p.konto(&format!("umia{n}")).await;
    let max = p.konto(&format!("umax{n}")).await;
    let dirk = p.konto(&format!("udirk{n}")).await;
    let chat = p
        .gruppe(&olga, "Umfragen", &[&anna, &mia, &max, &dirk])
        .await;
    p.rolle(&olga, &chat, &anna, "admin").await;

    // --- Umfragen: Ersteller und Admins, sonst niemand ---------------------
    let (u1, karte1, option) = p.umfrage(&mia, &chat).await;
    let (status, body) = p
        .call(
            "POST",
            &format!("/api/v1/polls/{u1}/vote"),
            &max.token,
            Some(json!({ "votes": [{ "optionId": option }] })),
        )
        .await;
    assert!(status.is_success(), "{status} {body}");
    assert_eq!(
        p.zahl("select count(*) from poll_votes where poll_id = $1", &u1)
            .await,
        1
    );
    let (status, _) = p
        .call("DELETE", &format!("/api/v1/polls/{u1}"), &max.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "fremdes Mitglied");
    let (status, _) = p
        .call("DELETE", &format!("/api/v1/polls/{u1}"), &anna.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "Admin");
    assert_eq!(
        p.zahl("select count(*) from polls where id = $1", &u1)
            .await,
        0
    );
    assert_eq!(
        p.zahl("select count(*) from poll_votes where poll_id = $1", &u1)
            .await,
        0
    );
    let (status, _) = p
        .call("GET", &format!("/api/v1/polls/{u1}"), &mia.token, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    if !karte1.is_empty() {
        let karte = p.nachricht(&mia, &chat, &karte1).await;
        assert_eq!(karte["metadata"]["umfrageGeloescht"], true, "{karte}");
    }
    let (u2, _, _) = p.umfrage(&mia, &chat).await;
    let (status, _) = p
        .call("DELETE", &format!("/api/v1/polls/{u2}"), &mia.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "Ersteller");
    // Im Direktchat ist der „owner“ zufällig – er darf die fremde Umfrage nicht.
    let (status, d) = p
        .call(
            "POST",
            "/api/v1/conversations",
            &olga.token,
            Some(json!({ "type": "direct", "memberIds": [mia.id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{d}");
    let (u3, _, _) = p.umfrage(&mia, d["id"].as_str().unwrap()).await;
    let (status, _) = p
        .call("DELETE", &format!("/api/v1/polls/{u3}"), &olga.token, None)
        .await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "keine Verwaltung im Direktchat"
    );

    // --- Feste Sammlungen: nicht löschen, umbenennen, teilen ---------------
    let (_, liste) = p.call("GET", "/api/v1/collections", &mia.token, None).await;
    let feste: Vec<String> = liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["art"] == "eigene" || (s["art"] == "chat" && s["conversationId"] == chat))
        .map(|s| s["id"].as_str().unwrap().to_string())
        .collect();
    let chat_sammlung = {
        let (_, s) = p
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/sammlung"),
                &olga.token,
                None,
            )
            .await;
        s["id"].as_str().unwrap().to_string()
    };
    assert!(!feste.is_empty());
    for (wer, id) in feste
        .iter()
        .map(|id| (&mia, id.clone()))
        .chain([(&olga, chat_sammlung.clone())])
    {
        let (s, _) = p
            .call(
                "DELETE",
                &format!("/api/v1/collections/{id}"),
                &wer.token,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::FORBIDDEN, "löschen {id}");
        let (s, _) = p
            .call(
                "PATCH",
                &format!("/api/v1/collections/{id}"),
                &wer.token,
                Some(json!({ "name": "Anders" })),
            )
            .await;
        assert_eq!(s, StatusCode::FORBIDDEN, "umbenennen {id}");
        let (s, _) = p
            .call(
                "POST",
                &format!("/api/v1/collections/{id}/grants"),
                &wer.token,
                Some(json!({ "userId": max.id, "level": "view" })),
            )
            .await;
        assert_eq!(s, StatusCode::FORBIDDEN, "teilen {id}");
        let (s, _) = p
            .call(
                "DELETE",
                &format!("/api/v1/collections/{id}/grants/{}", Uuid::now_v7()),
                &wer.token,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::FORBIDDEN, "Freigabe zurücknehmen {id}");
    }

    // --- Dateien gelöschter Konten -----------------------------------------
    let foto = p.hochladen(&dirk, "dirk.png").await;
    let nachricht = p.bild(&dirk, &chat, &foto).await;
    p.konto_loeschen(&dirk).await;
    let pfad = format!("/api/v1/conversations/{chat}/dateien/{foto}");
    let (status, _) = p.call("DELETE", &pfad, &mia.token, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "Mitglied");
    // Eine Datei mit Besitzerin bleibt deren Sache.
    let eigenes = p.hochladen(&mia, "mia.png").await;
    p.bild(&mia, &chat, &eigenes).await;
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/api/v1/conversations/{chat}/dateien/{eigenes}"),
            &anna.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "fremde Besitzerin");
    let (status, body) = p.call("DELETE", &pfad, &anna.token, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        p.zahl("select count(*) from attachments where id = $1", &foto)
            .await,
        0
    );
    let m = p.nachricht(&mia, &chat, &nachricht).await;
    assert!(m["deletedAt"].is_string(), "{m}");
    assert_eq!(m["metadata"]["geloeschtVon"], anna.id.as_str());
}
