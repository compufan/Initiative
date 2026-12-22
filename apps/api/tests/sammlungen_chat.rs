//! Jeder Chat ist eine Sammlung, jede Person hat „Meine Uploads“ (Migration 0074).
//!
//! Geprüft wird vor allem, dass die neuen Sammlungen KEINE der bestehenden
//! Regeln umgehen: Verweis statt Freigabe (Modus A), Verlaufsgrenze,
//! Austreten, Löschen, „frei“ (C), Teilen/Umbenennen, Fernseher – und dass
//! eine Datei an vier Plätzen einmal auf der Platte liegt.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use tracing::Instrument;
use tracing_subscriber::layer::{Context, SubscriberExt};
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::Layer;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

struct Zaehler(Arc<AtomicUsize>);

impl<S> Layer<S> for Zaehler
where
    S: tracing::Subscriber + for<'a> LookupSpan<'a>,
{
    fn on_event(&self, event: &tracing::Event<'_>, ctx: Context<'_, S>) {
        if event.metadata().target() != "sqlx::query" {
            return;
        }
        if let Some(scope) = ctx.event_scope(event) {
            if scope.from_root().any(|span| span.name() == "zaehlen") {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
    }
}

fn zaehler() -> Arc<AtomicUsize> {
    static ZAEHLER: OnceLock<Arc<AtomicUsize>> = OnceLock::new();
    ZAEHLER
        .get_or_init(|| {
            let zahl = Arc::new(AtomicUsize::new(0));
            tracing::subscriber::set_global_default(
                tracing_subscriber::registry().with(Zaehler(zahl.clone())),
            )
            .expect("eine Schicht für diesen Testlauf");
            zahl
        })
        .clone()
}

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
        assert_eq!(
            status,
            StatusCode::CREATED,
            "Registrierung von {name}: {body}"
        );
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().to_string(),
        )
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
                    "fileName": "bild.png",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----initiativemedien";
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

    async fn chat(&self, token: &str, titel: &str, mitglieder: &[&str]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/api/v1/conversations",
                Some(token),
                Some(json!({ "type": "group", "title": titel, "memberIds": mitglieder })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn chat_sammlung(&self, token: &str, chat: &str) -> (StatusCode, String) {
        let (status, antwort) = self
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/sammlung"),
                Some(token),
                None,
            )
            .await;
        (
            status,
            antwort["id"].as_str().unwrap_or_default().to_string(),
        )
    }

    async fn sammlung(&self, token: &str, name: &str) -> String {
        let (status, s) = self
            .call(
                "POST",
                "/api/v1/collections",
                Some(token),
                Some(json!({ "name": name })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{s}");
        s["id"].as_str().unwrap().to_string()
    }

    async fn ablegen(&self, token: &str, sammlung: &str, anhang: &str) -> (StatusCode, Value) {
        self.call(
            "POST",
            &format!("/api/v1/collections/{sammlung}/items"),
            Some(token),
            Some(json!({ "attachmentId": anhang })),
        )
        .await
    }

    async fn senden(&self, token: &str, chat: &str, anhang: &str) -> String {
        let (status, n) = self
            .call(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                Some(token),
                Some(json!({ "type": "image", "attachmentIds": [anhang] })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{n}");
        n["id"].as_str().unwrap().to_string()
    }

    async fn teilen(&self, token: &str, chat: &str, anhang: &str) -> (String, String) {
        let (status, n) = self
            .call(
                "POST",
                "/api/v1/media/teilen",
                Some(token),
                Some(json!({ "ids": [anhang], "conversationId": chat })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{n}");
        (
            n["id"].as_str().unwrap().to_string(),
            n["attachments"][0]["id"].as_str().unwrap().to_string(),
        )
    }

    async fn inhalt(&self, token: &str, sammlung: &str) -> (StatusCode, Vec<Value>) {
        let (status, liste) = self
            .call(
                "GET",
                &format!("/api/v1/collections/{sammlung}/items"),
                Some(token),
                None,
            )
            .await;
        (
            status,
            liste["items"].as_array().cloned().unwrap_or_default(),
        )
    }

    async fn sieht(&self, token: &str, anhang: &str) -> bool {
        self.call("GET", &format!("/api/v1/media/{anhang}"), Some(token), None)
            .await
            .0
            == StatusCode::OK
    }

    async fn wurzel(&self, anhang: &str) -> Uuid {
        sqlx::query_scalar("select wurzel_id from attachments where id = $1")
            .bind(Uuid::parse_str(anhang).unwrap())
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }

    async fn modus(&self, token: &str, modus: &str) {
        let (status, antwort) = self
            .call(
                "PATCH",
                "/api/v1/users/me",
                Some(token),
                Some(json!({ "settings": { "privacy": { "bilderInSammlungen": modus } } })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{antwort}");
    }
}

/// Der Eintrag zu einem Bild (gleich welche Fassung) in einer Liste.
async fn eintrag_zu(probe: &Probe, liste: &[Value], anhang: &str) -> Option<Value> {
    let wurzel = probe.wurzel(anhang).await;
    for e in liste {
        let id = e["attachment"]["id"].as_str().unwrap();
        if probe.wurzel(id).await == wurzel {
            return Some(e.clone());
        }
    }
    None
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
        format!("./.data/sammlungen-chat-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::remove_var("MEDIA_KEY");
    std::env::remove_var("MEDIA_AUTH");
    let _ = zaehler();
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
async fn die_chat_sammlung_folgt_dem_chat_und_erweitert_nichts() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("sanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("sbodo{n}")).await;
    let (cleo, _cleo_id) = probe.konto(&format!("scleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("sdora{n}")).await;
    let (emil, _emil_id) = probe.konto(&format!("semil{n}")).await;

    // Jeder Chat hat seine Sammlung – für alle Mitglieder dieselbe.
    let g = probe.chat(&anna, "Verein", &[&bodo_id]).await;
    let (status, s) = probe.chat_sammlung(&anna, &g).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(probe.chat_sammlung(&bodo, &g).await.1, s);
    assert_eq!(
        probe.chat_sammlung(&emil, &g).await.0,
        StatusCode::FORBIDDEN,
        "Fremde bekommen die Sammlung eines Chats nicht"
    );
    let (status, _) = probe.inhalt(&emil, &s).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, liste) = probe
        .call("GET", "/api/v1/collections", Some(&bodo), None)
        .await;
    let meine = liste["items"].as_array().unwrap();
    let chat_eintrag = meine
        .iter()
        .find(|c| c["id"] == s.as_str())
        .expect("in Dateien");
    assert_eq!(chat_eintrag["art"], "chat");
    assert_eq!(chat_eintrag["name"], "Verein");
    assert_eq!(chat_eintrag["myLevel"], "view");

    // Was im Chat geschickt wird, liegt von selbst in der Sammlung – einmal,
    // auch wenn es zweimal geschickt wird.
    let b1 = probe.hochladen(&anna).await;
    probe.senden(&anna, &g, &b1).await;
    probe.teilen(&anna, &g, &b1).await;
    let (_, inhalt) = probe.inhalt(&bodo, &s).await;
    assert_eq!(inhalt.len(), 1, "{inhalt:?}");
    assert_eq!(inhalt[0]["herkunft"], "chat");
    assert_ne!(inhalt[0]["attachment"]["freigabeFehlt"], true);

    // ---- Modus A: ein fremder Verweis öffnet über die Sammlung nichts -----
    // Cleo zeigt Bodo ihr Bild in ihrer Sammlung; Bodo stellt es in den Chat.
    let privat = probe.sammlung(&cleo, "Privat").await;
    let c1 = probe.hochladen(&cleo).await;
    assert_eq!(
        probe.ablegen(&cleo, &privat, &c1).await.0,
        StatusCode::CREATED
    );
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/collections/{privat}/grants"),
            Some(&cleo),
            Some(json!({ "userId": bodo_id, "level": "view" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let (_, verweis) = probe.teilen(&bodo, &g, &c1).await;
    let (_, bei_anna) = probe.inhalt(&anna, &s).await;
    let e = eintrag_zu(&probe, &bei_anna, &c1)
        .await
        .expect("Verweis in der Chat-Sammlung");
    assert_eq!(
        e["attachment"]["freigabeFehlt"], true,
        "Platzhalter wie im Chat"
    );
    assert!(e["attachment"]["fileName"].is_null());
    assert!(!probe.sieht(&anna, &verweis).await && !probe.sieht(&anna, &c1).await);
    let (_, bei_bodo) = probe.inhalt(&bodo, &s).await;
    let e = eintrag_zu(&probe, &bei_bodo, &c1).await.unwrap();
    assert_ne!(
        e["attachment"]["freigabeFehlt"], true,
        "Bodo sieht es ohnehin"
    );
    // Die Chat-Sammlung hat keine eigenen Einträge, über die der Sammlungsweg
    // greifen könnte.
    let eintraege: i64 =
        sqlx::query_scalar("select count(*) from collection_items where collection_id = $1")
            .bind(Uuid::parse_str(&s).unwrap())
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert_eq!(eintraege, 0);

    // Direkt hineinlegen geht nicht – auch nicht für die Besitzerin; der Weg
    // in die Chat-Sammlung ist der Chat.
    let b0 = probe.hochladen(&anna).await;
    let (status, antwort) = probe.ablegen(&anna, &s, &b0).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{antwort}");
    assert_eq!(probe.ablegen(&bodo, &s, &c1).await.0, StatusCode::FORBIDDEN);

    // ---- Umbenennen, Löschen, Teilen, Unterordner: fest -------------------
    for (methode, pfad, body) in [
        (
            "PATCH",
            format!("/api/v1/collections/{s}"),
            json!({ "name": "Neu" }),
        ),
        ("DELETE", format!("/api/v1/collections/{s}"), Value::Null),
        (
            "POST",
            format!("/api/v1/collections/{s}/grants"),
            json!({ "userId": dora_id, "level": "view" }),
        ),
        (
            "POST",
            "/api/v1/collections".to_string(),
            json!({ "name": "Unter", "parentId": s }),
        ),
    ] {
        let body = if body.is_null() { None } else { Some(body) };
        let (status, antwort) = probe.call(methode, &pfad, Some(&anna), body).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{methode} {pfad}: {antwort}");
    }

    // ---- Verlaufsgrenze: Neue sehen alte Dateien nicht ---------------------
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{g}/members"),
            Some(&anna),
            Some(json!({ "memberIds": [dora_id] })),
        )
        .await;
    assert!(status.is_success(), "{status}");
    sqlx::query(
        "update conversation_members set sieht_ab = now() where conversation_id = $1 and user_id = $2",
    )
    .bind(Uuid::parse_str(&g).unwrap())
    .bind(Uuid::parse_str(&dora_id).unwrap())
    .execute(&probe.state.pool)
    .await
    .unwrap();
    let (status, bei_dora) = probe.inhalt(&dora, &s).await;
    assert_eq!(status, StatusCode::OK, "Dora hat Zugang zur Sammlung");
    assert!(
        bei_dora.is_empty(),
        "nichts von vor dem Beitritt: {bei_dora:?}"
    );
    assert!(!probe.sieht(&dora, &b1).await);
    let b2 = probe.hochladen(&anna).await;
    let m2 = probe.senden(&anna, &g, &b2).await;
    let (_, bei_dora) = probe.inhalt(&dora, &s).await;
    assert_eq!(bei_dora.len(), 1);
    assert!(eintrag_zu(&probe, &bei_dora, &b2).await.is_some());

    // ---- Fernseher: dieselbe Auswahl ---------------------------------------
    let (status, sitzung) = probe.call("POST", "/api/v1/tv/sitzungen", None, None).await;
    assert_eq!(status, StatusCode::CREATED, "{sitzung}");
    let code = sitzung["code"].as_str().unwrap().to_string();
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/api/v1/tv/sitzungen/{code}/programm"),
            Some(&dora),
            Some(json!({ "collectionId": s, "modus": "reihe", "sekunden": 4 })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(
        antwort["stueckzahl"],
        json!(1),
        "nur b2 – nicht b1, nicht der Verweis"
    );

    // ---- Löschen: weg aus der Sammlung -------------------------------------
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/messages/{m2}"),
            Some(&anna),
            None,
        )
        .await;
    assert!(status.is_success());
    let (_, bei_dora) = probe.inhalt(&dora, &s).await;
    assert!(bei_dora.is_empty());
    let (_, bei_anna) = probe.inhalt(&anna, &s).await;
    assert!(eintrag_zu(&probe, &bei_anna, &b1).await.is_some());
    assert_eq!(bei_anna.len(), 2, "b1 und der Verweis");

    // ---- Modus C des Besitzers öffnet den Verweis – auch hier --------------
    probe.modus(&cleo, "frei").await;
    let (_, bei_anna) = probe.inhalt(&anna, &s).await;
    let e = eintrag_zu(&probe, &bei_anna, &c1).await.unwrap();
    assert_ne!(e["attachment"]["freigabeFehlt"], true);
    probe.modus(&cleo, "nurIch").await;
    let (_, bei_anna) = probe.inhalt(&anna, &s).await;
    let e = eintrag_zu(&probe, &bei_anna, &c1).await.unwrap();
    assert_eq!(
        e["attachment"]["freigabeFehlt"], true,
        "zurück auf A: wieder zu"
    );

    // ---- Austreten: Sammlung und Bilder sind weg ---------------------------
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/conversations/{g}/members/{bodo_id}"),
            Some(&bodo),
            None,
        )
        .await;
    assert!(status.is_success(), "{status}");
    assert_eq!(probe.inhalt(&bodo, &s).await.0, StatusCode::NOT_FOUND);
    assert!(!probe.sieht(&bodo, &b1).await);
    let (_, liste) = probe
        .call("GET", "/api/v1/collections", Some(&bodo), None)
        .await;
    assert!(liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|c| c["id"] != s.as_str()));
}

#[tokio::test(flavor = "multi_thread")]
async fn meine_uploads_und_eine_datei_an_vier_plaetzen() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("uanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("ubodo{n}")).await;
    let (_cleo, cleo_id) = probe.konto(&format!("ucleo{n}")).await;

    // „Meine Uploads“ gibt es von Anfang an, privat.
    let (_, liste) = probe
        .call("GET", "/api/v1/collections", Some(&anna), None)
        .await;
    let eigene = liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["art"] == "eigene")
        .expect("Meine Uploads")
        .clone();
    assert_eq!(eigene["name"], "Meine Uploads");
    assert_eq!(eigene["myLevel"], "own");
    let e = eigene["id"].as_str().unwrap().to_string();
    assert_eq!(probe.inhalt(&bodo, &e).await.0, StatusCode::NOT_FOUND);

    // Hochgeladen und verschickt: liegt in Chat UND in „Meine Uploads“.
    let g = probe.chat(&anna, "Anna+Bodo", &[&bodo_id]).await;
    let s = probe.chat_sammlung(&anna, &g).await.1;
    let b1 = probe.hochladen(&anna).await;
    probe.senden(&anna, &g, &b1).await;
    // Ein bloss hochgeladener Entwurf (nie verschickt, nirgends abgelegt)
    // gehört nicht dazu.
    let entwurf = probe.hochladen(&anna).await;

    // Und in zwei weitere Sammlungen.
    let x = probe.sammlung(&anna, "Vorstand").await;
    let y = probe.sammlung(&anna, "Archiv").await;
    assert_eq!(probe.ablegen(&anna, &x, &b1).await.0, StatusCode::CREATED);
    assert_eq!(probe.ablegen(&anna, &y, &b1).await.0, StatusCode::CREATED);

    // Bodo leitet es weiter – es bleibt Annas Upload, nicht seiner.
    let h = probe.chat(&bodo, "Bodo+Cleo", &[&cleo_id]).await;
    probe.teilen(&bodo, &h, &b1).await;

    let (_, bei_anna) = probe.inhalt(&anna, &e).await;
    assert_eq!(bei_anna.len(), 1, "einmal, trotz Weitergabe: {bei_anna:?}");
    assert_eq!(bei_anna[0]["herkunft"], "eigene");
    assert!(eintrag_zu(&probe, &bei_anna, &entwurf).await.is_none());
    let bodos_eigene = probe
        .call("GET", "/api/v1/collections", Some(&bodo), None)
        .await
        .1["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["art"] == "eigene")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (_, bei_bodo) = probe.inhalt(&bodo, &bodos_eigene).await;
    assert!(
        bei_bodo.is_empty(),
        "Weitergeleitetes ist kein eigener Upload"
    );

    // Vier Plätze, eine Datei auf der Platte.
    let (_, im_chat) = probe.inhalt(&anna, &s).await;
    assert!(eintrag_zu(&probe, &im_chat, &b1).await.is_some());
    for sammlung in [&x, &y] {
        let (_, inhalt) = probe.inhalt(&anna, sammlung).await;
        assert!(eintrag_zu(&probe, &inhalt, &b1).await.is_some());
    }
    let wurzel = probe.wurzel(&b1).await;
    let (zeilen, schluessel): (i64, i64) = sqlx::query_as(
        "select count(*), count(distinct storage_key) from attachments where wurzel_id = $1",
    )
    .bind(wurzel)
    .fetch_one(&probe.state.pool)
    .await
    .unwrap();
    assert_eq!(schluessel, 1, "ein Speicherobjekt für {zeilen} Fassungen");
    let auf_wurzel: i64 = sqlx::query_scalar(
        "select count(*) from collection_items i join attachments a on a.id = i.attachment_id
          where a.wurzel_id = $1 and i.deleted_at is null and a.quelle_id is null",
    )
    .bind(wurzel)
    .fetch_one(&probe.state.pool)
    .await
    .unwrap();
    assert_eq!(
        auf_wurzel, 2,
        "Einträge zeigen aufs Original, nicht auf Kopien"
    );

    // „Meine Uploads“: nur eigene Dateien hinein, und fest.
    let (status, _) = probe.ablegen(&anna, &e, &entwurf).await;
    assert_eq!(
        status,
        StatusCode::CREATED,
        "eigene Datei direkt hineinlegen"
    );
    let (_, bei_anna) = probe.inhalt(&anna, &e).await;
    assert_eq!(bei_anna.len(), 2);
    let b_bodo = probe.hochladen(&bodo).await;
    probe.senden(&bodo, &g, &b_bodo).await;
    let (status, antwort) = probe.ablegen(&anna, &e, &b_bodo).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "Fremdes nicht: {antwort}");
    assert_eq!(
        probe.ablegen(&bodo, &e, &b_bodo).await.0,
        StatusCode::NOT_FOUND
    );
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/collections/{e}/grants"),
            Some(&anna),
            Some(json!({ "userId": bodo_id, "level": "view" })),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "Meine Uploads lässt sich nicht teilen"
    );
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/collections/{e}"),
            Some(&anna),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = probe
        .call(
            "PATCH",
            &format!("/api/v1/collections/{e}"),
            Some(&anna),
            Some(json!({ "name": "Anders" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Aus „Meine Uploads“ in eine weitere Sammlung – ohne neue Bytes.
    let z = probe.sammlung(&anna, "Fotobuch").await;
    let id_aus_eigene = bei_anna[0]["attachment"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        probe.ablegen(&anna, &z, &id_aus_eigene).await.0,
        StatusCode::CREATED
    );
    let schluessel_danach: i64 = sqlx::query_scalar(
        "select count(distinct storage_key) from attachments where uploader_id = $1",
    )
    .bind(Uuid::parse_str(&anna_id).unwrap())
    .fetch_one(&probe.state.pool)
    .await
    .unwrap();
    assert!(
        schluessel_danach <= 2,
        "keine neue Kopie: {schluessel_danach}"
    );
}

/// Eine Chat-Sammlung mit vielen Dateien kostet eine Handvoll Abfragen.
#[tokio::test(flavor = "multi_thread")]
async fn eine_grosse_chat_sammlung_kostet_wenige_abfragen() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("panna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("pbodo{n}")).await;
    let g = probe.chat(&anna, "Gross", &[&bodo_id]).await;
    let s = probe.chat_sammlung(&anna, &g).await.1;
    let anna_id = Uuid::parse_str(&anna_id).unwrap();
    let chat_id = Uuid::parse_str(&g).unwrap();
    const ANZAHL: i64 = 500;
    sqlx::query(
        "with neu as (
           select gen_random_uuid() as m, gen_random_uuid() as a, i
             from generate_series(1, $3) as i
         ), nachrichten as (
           insert into messages (id, conversation_id, sender_id, type, body, created_at)
           select m, $1, $2, 'image', null, now() + (i || ' milliseconds')::interval from neu
         )
         insert into attachments (id, message_id, uploader_id, kind, mime, size, storage_key, status)
         select a, m, $2, 'image', 'image/png', 1, 'probe/' || a, 'ready' from neu",
    )
    .bind(chat_id)
    .bind(anna_id)
    .bind(ANZAHL as i32)
    .execute(&probe.state.pool)
    .await
    .unwrap();

    let zahl = zaehler();
    let vorher = zahl.load(Ordering::SeqCst);
    let start = std::time::Instant::now();
    // Seitenweise (Migration 0090: keine feste Obergrenze mehr) – hier die
    // grösste Seite, damit alle 500 auf einmal kommen.
    let (status, seite) = probe
        .call(
            "GET",
            &format!("/api/v1/collections/{s}/items?anzahl={ANZAHL}"),
            Some(&bodo),
            None,
        )
        .instrument(tracing::info_span!("zaehlen"))
        .await;
    let inhalt = seite["items"].as_array().cloned().unwrap_or_default();
    let dauer = start.elapsed();
    let abfragen = zahl.load(Ordering::SeqCst) - vorher;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(inhalt.len() as i64, ANZAHL);
    eprintln!("{ANZAHL} Dateien: {abfragen} Abfragen, {dauer:?}");
    assert!(
        abfragen <= 12,
        "{abfragen} Abfragen – wächst mit der Zahl der Dateien?"
    );
}

/// Ein WhatsApp-Import legt Nachrichten und Anhänge direkt an, nicht über
/// den gewöhnlichen Sendeweg. Weil die Sammlungen ableiten statt verbuchen,
/// stehen importierte Medien trotzdem in der Chat-Sammlung (so weit, wie der
/// Verlauf sie zeigt) und in „Meine Uploads“ der Person, die importiert hat.
#[tokio::test(flavor = "multi_thread")]
async fn importierte_medien_landen_in_chat_sammlung_und_meinen_uploads() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("wanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("wbodo{n}")).await;
    let g = probe.chat(&anna, "Altverein", &[&bodo_id]).await;
    let s = probe.chat_sammlung(&anna, &g).await.1;
    let bild = probe.hochladen(&anna).await;
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{g}/whatsapp-import"),
            Some(&anna),
            Some(json!({
                "importId": Uuid::now_v7(),
                "nachrichten": [{
                    "index": 0,
                    "zeit": "2024-05-01T10:00:00Z",
                    "userId": anna_id,
                    "name": "Anna",
                    "text": "Sommerfest",
                    "anhangId": bild,
                }],
            })),
        )
        .await;
    assert!(status.is_success(), "{status}: {antwort}");

    let (_, bei_anna) = probe.inhalt(&anna, &s).await;
    let e = eintrag_zu(&probe, &bei_anna, &bild)
        .await
        .expect("importiertes Bild in der Chat-Sammlung");
    assert_eq!(e["herkunft"], "chat");

    let (_, liste) = probe
        .call("GET", "/api/v1/collections", Some(&anna), None)
        .await;
    let eigene = liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["art"] == "eigene")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (_, uploads) = probe.inhalt(&anna, &eigene).await;
    assert!(eintrag_zu(&probe, &uploads, &bild).await.is_some());

    // Bodo: die Chat-Sammlung zeigt genau, was ihm die Medienübersicht des
    // Chats zeigt – dieselbe Regel, kein Sonderweg für Importe.
    let (_, medien) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{g}/anhaenge?art=medien"),
            Some(&bodo),
            None,
        )
        .await;
    let (_, bei_bodo) = probe.inhalt(&bodo, &s).await;
    assert_eq!(
        bei_bodo.len(),
        medien["items"].as_array().map(Vec::len).unwrap_or(0),
        "{bei_bodo:?} / {medien}"
    );
    assert_eq!(probe.sieht(&bodo, &bild).await, !bei_bodo.is_empty());
}
