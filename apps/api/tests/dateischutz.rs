//! „Wo ist diese Datei?“ – Übersicht, Sperre, Ausschluss, Zurückziehen,
//! Weitergabe-Sperre und „überall löschen“ (Migration 0090).
//!
//! Der Kern ist eine Prüfung über ALLE Wege, auf denen eine Datei oder etwas
//! über sie herauskommt: Bytes, Download, Bytes-durch-die-API, Miniaturbild,
//! Fernseh-Eintrittskarte, die Rückfrage des Dienst-Arbeiters
//! (`/media/entzogen`), der Verlauf (Name, Vorschau), die Medienübersicht des
//! Chats, die Suche nach dem Dateinamen, die Chat-Sammlung samt Zahl, eine
//! normale Sammlung samt Zahl, die Termin-Dokumente, das Weiterleiten. Für
//! jeden Fall (verweigert, gesperrt, im Chat zurückgezogen, aus der Sammlung
//! genommen) muss jeder dieser Wege zu sein – und nach dem Rücknehmen wieder
//! auf.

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
        assert_eq!(status, StatusCode::CREATED, "Registrierung {name}: {body}");
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().to_string(),
        )
    }

    async fn hochladen(&self, token: &str, name: &str) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/api/v1/media/uploads",
                Some(token),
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

    async fn teilen(&self, token: &str, chat: &str, anhang: &str) -> (StatusCode, Value) {
        self.call(
            "POST",
            "/api/v1/media/teilen",
            Some(token),
            Some(json!({ "ids": [anhang], "conversationId": chat })),
        )
        .await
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

    async fn chat_sammlung(&self, token: &str, chat: &str) -> String {
        let (_, antwort) = self
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/sammlung"),
                Some(token),
                None,
            )
            .await;
        antwort["id"].as_str().unwrap().to_string()
    }

    /// Alle Einträge einer Sammlung – Seite für Seite (`anzahl` je Seite).
    async fn alle_eintraege(&self, token: &str, sammlung: &str, anzahl: i64) -> Vec<Value> {
        let mut alle = Vec::new();
        let mut nach: Option<String> = None;
        for _ in 0..100 {
            let uri = match &nach {
                Some(z) => format!("/api/v1/collections/{sammlung}/items?anzahl={anzahl}&nach={z}"),
                None => format!("/api/v1/collections/{sammlung}/items?anzahl={anzahl}"),
            };
            let (status, seite) = self.call("GET", &uri, Some(token), None).await;
            assert_eq!(status, StatusCode::OK, "{seite}");
            alle.extend(seite["items"].as_array().cloned().unwrap_or_default());
            match seite["nextCursor"].as_str() {
                Some(z) => nach = Some(urlencode(z)),
                None => return alle,
            }
        }
        panic!("zu viele Seiten");
    }

    /// Die Zahl neben der Sammlung in der Liste.
    async fn zahl(&self, token: &str, sammlung: &str) -> i64 {
        let (_, liste) = self
            .call("GET", "/api/v1/collections", Some(token), None)
            .await;
        let zahl = liste["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == sammlung)
            .map(|s| s["itemCount"].as_i64().unwrap())
            .unwrap_or(0);
        let (_, einzeln) = self
            .call(
                "GET",
                &format!("/api/v1/collections/{sammlung}"),
                Some(token),
                None,
            )
            .await;
        if einzeln["itemCount"].is_i64() {
            assert_eq!(
                einzeln["itemCount"].as_i64().unwrap(),
                zahl,
                "Liste und Einzelabruf"
            );
        }
        zahl
    }

    async fn status(&self, token: &str, uri: &str) -> StatusCode {
        self.call("GET", uri, Some(token), None).await.0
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

    /// Der Anhang dieser Familie in einer Nachrichtenliste des Chats.
    async fn im_verlauf(&self, token: &str, chat: &str, nachricht: &str) -> Value {
        let (status, liste) = self
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/messages"),
                Some(token),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == nachricht)
            .map(|m| m["attachments"][0].clone())
            .unwrap_or(Value::Null)
    }

    /**
     * Jeder Weg, auf dem `token` an die Datei `anhang` (gepostet als
     * `nachricht` im Chat `chat`, Name `name`) kommen könnte. `true`, wenn
     * ALLE offen sind; `false`, wenn ALLE zu sind; sonst schlägt der Test fehl
     * und nennt den Weg, der aus der Reihe tanzt.
     */
    async fn alle_wege(
        &self,
        token: &str,
        anhang: &str,
        chat: &str,
        nachricht: &str,
        name: &str,
    ) -> bool {
        let mut offen: Vec<(&str, bool)> = Vec::new();
        offen.push((
            "Bytes",
            self.status(token, &format!("/api/v1/media/{anhang}")).await == StatusCode::OK,
        ));
        offen.push((
            "Download",
            self.status(token, &format!("/api/v1/media/{anhang}/download"))
                .await
                == StatusCode::OK,
        ));
        offen.push((
            "Bytes durch die API",
            self.status(token, &format!("/api/v1/media/{anhang}/bytes"))
                .await
                == StatusCode::OK,
        ));
        let miniatur = self
            .status(token, &format!("/api/v1/media/{anhang}/miniatur"))
            .await;
        offen.push(("Miniatur", miniatur == StatusCode::OK));
        let karte = self
            .call(
                "POST",
                &format!("/api/v1/media/{anhang}/fernsehticket"),
                Some(token),
                None,
            )
            .await
            .0;
        offen.push(("Fernsehkarte", karte == StatusCode::OK));
        let (_, entzogen) = self
            .call(
                "POST",
                "/api/v1/media/entzogen",
                Some(token),
                Some(json!({ "ids": [anhang] })),
            )
            .await;
        offen.push((
            "Dienst-Arbeiter",
            entzogen["ids"].as_array().unwrap().is_empty(),
        ));
        let im_verlauf = self.im_verlauf(token, chat, nachricht).await;
        offen.push((
            "Verlauf: Name/Vorschau",
            im_verlauf["fileName"] == name && im_verlauf["freigabeFehlt"] != true,
        ));
        let (_, medien) = self
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/anhaenge?art=medien"),
                Some(token),
                None,
            )
            .await;
        offen.push((
            "Medienübersicht",
            medien["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["attachment"]["fileName"] == name),
        ));
        let suchwort = name.trim_end_matches(".png");
        let (_, treffer) = self
            .call(
                "GET",
                &format!("/api/v1/search/messages?q={suchwort}&conversationId={chat}"),
                Some(token),
                None,
            )
            .await;
        offen.push((
            "Suche nach Dateiname",
            treffer["items"]
                .as_array()
                .map(|t| t.iter().any(|m| m["id"] == nachricht))
                .unwrap_or(false),
        ));
        let sammlung = self.chat_sammlung(token, chat).await;
        let eintraege = self.alle_eintraege(token, &sammlung, 50).await;
        offen.push((
            "Chat-Sammlung",
            eintraege
                .iter()
                .any(|e| e["attachment"]["fileName"] == name),
        ));
        let alle_offen = offen.iter().all(|(_, o)| *o);
        let alle_zu = offen.iter().all(|(_, o)| !*o);
        assert!(
            alle_offen || alle_zu,
            "uneinheitlich: {:?}",
            offen
                .iter()
                .map(|(w, o)| format!("{w}={}", if *o { "offen" } else { "zu" }))
                .collect::<Vec<_>>()
        );
        alle_offen
    }
}

fn urlencode(text: &str) -> String {
    text.replace('+', "%2B").replace(':', "%3A")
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
        format!("./.data/dateischutz-{}", Uuid::now_v7().simple()),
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
async fn besitzerin_sieht_alles_und_nimmt_jede_leihe_zurueck() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("danna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("dbodo{n}")).await;
    let (cleo, _cleo_id) = probe.konto(&format!("dcleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("ddora{n}")).await;

    let g = probe.chat(&anna, "Verein", &[&bodo_id, &_cleo_id]).await;
    let name = format!("geheimbild{n}.png");
    let foto = probe.hochladen(&anna, &name).await;
    let nachricht = probe.senden(&anna, &g, &foto).await;

    // ---- Freigegeben: alle Wege offen ------------------------------------
    assert!(probe.alle_wege(&bodo, &foto, &g, &nachricht, &name).await);
    assert!(probe.alle_wege(&cleo, &foto, &g, &nachricht, &name).await);

    // ---- Übersicht: nur für die Besitzerin -------------------------------
    let (status, ueber) = probe
        .call(
            "GET",
            &format!("/api/v1/media/{foto}/uebersicht"),
            Some(&anna),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ueber}");
    assert!(ueber["orte"]
        .as_array()
        .unwrap()
        .iter()
        .any(|o| o["art"] == "chat" && o["bezug"] == g.as_str()));
    let personen = ueber["personen"].as_array().unwrap();
    let bodo_eintrag = personen
        .iter()
        .find(|p| p["id"] == bodo_id.as_str())
        .unwrap();
    assert_eq!(bodo_eintrag["sieht"], true);
    assert!(bodo_eintrag["wege"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["art"] == "gespraech" && w["name"] == "Verein"));
    assert!(personen.iter().all(|p| p["id"] != anna_id.as_str()));
    for fremd in [&bodo, &dora] {
        for (methode, pfad, rumpf) in [
            ("GET", format!("/api/v1/media/{foto}/uebersicht"), None),
            (
                "PUT",
                format!("/api/v1/media/{foto}/schutz"),
                Some(json!({ "gesperrt": true })),
            ),
            (
                "PUT",
                format!("/api/v1/media/{foto}/schutz/personen/{dora_id}"),
                Some(json!({ "sehenVerwehrt": true })),
            ),
            (
                "POST",
                format!("/api/v1/media/{foto}/entziehen"),
                Some(json!({ "art": "chat", "bezug": g })),
            ),
            ("DELETE", format!("/api/v1/media/{foto}/ueberall"), None),
        ] {
            let (status, _) = probe.call(methode, &pfad, Some(fremd), rumpf).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{methode} {pfad} für Fremde");
        }
    }
    // Der Kreis (`/media/{id}/zugriff`) folgt derselben Regel.
    let (_, kreis) = probe
        .call(
            "GET",
            &format!("/api/v1/media/{foto}/zugriff"),
            Some(&anna),
            None,
        )
        .await;
    assert!(kreis["leihen"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["person"] == bodo_id.as_str()));

    // ---- Bodo ausschliessen: jeder Weg zu, für Cleo bleibt alles offen ----
    let chat_sammlung = probe.chat_sammlung(&bodo, &g).await;
    assert_eq!(probe.zahl(&bodo, &chat_sammlung).await, 1);
    let (status, _) = probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz/personen/{bodo_id}"),
            Some(&anna),
            Some(json!({ "sehenVerwehrt": true })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!probe.alle_wege(&bodo, &foto, &g, &nachricht, &name).await);
    assert!(probe.alle_wege(&cleo, &foto, &g, &nachricht, &name).await);
    let im_verlauf = probe.im_verlauf(&bodo, &g, &nachricht).await;
    assert_eq!(im_verlauf["zurueckgezogen"], true);
    assert!(im_verlauf["previewDataUrl"].is_null() && im_verlauf["besitzerId"].is_null());
    assert_eq!(probe.zahl(&bodo, &chat_sammlung).await, 0, "genaue Zahl");
    assert_eq!(probe.zahl(&cleo, &chat_sammlung).await, 1);
    // Weiterleiten geht nur mit Zugriff.
    let h = probe.chat(&bodo, "Bodos Runde", &[&dora_id]).await;
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/messages/{nachricht}/weiterleiten"),
            Some(&bodo),
            Some(json!({ "conversationIds": [h] })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (_, ueber) = probe
        .call(
            "GET",
            &format!("/api/v1/media/{foto}/uebersicht"),
            Some(&anna),
            None,
        )
        .await;
    let bodo_eintrag = ueber["personen"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == bodo_id.as_str())
        .unwrap()
        .clone();
    assert_eq!(bodo_eintrag["verwehrt"], true);
    assert_eq!(bodo_eintrag["sieht"], false);
    assert!(
        !bodo_eintrag["wege"].as_array().unwrap().is_empty(),
        "Weg bleibt sichtbar"
    );
    // Wieder erlauben.
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz/personen/{bodo_id}"),
            Some(&anna),
            Some(json!({ "sehenVerwehrt": false })),
        )
        .await;
    assert!(probe.alle_wege(&bodo, &foto, &g, &nachricht, &name).await);
    let schutzzeilen: i64 =
        sqlx::query_scalar("select count(*) from datei_schutz where wurzel_id = $1")
            .bind(probe.wurzel(&foto).await)
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert_eq!(schutzzeilen, 0, "wirkungsloser Schutz wird aufgeräumt");

    // ---- Überall sperren: niemand ausser Anna --------------------------
    let (status, _) = probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz"),
            Some(&anna),
            Some(json!({ "gesperrt": true })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!probe.alle_wege(&bodo, &foto, &g, &nachricht, &name).await);
    assert!(!probe.alle_wege(&cleo, &foto, &g, &nachricht, &name).await);
    assert!(probe.alle_wege(&anna, &foto, &g, &nachricht, &name).await);
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz"),
            Some(&anna),
            Some(json!({ "gesperrt": false })),
        )
        .await;
    assert!(probe.alle_wege(&cleo, &foto, &g, &nachricht, &name).await);

    // ---- Im Chat zurückziehen: Nachricht bleibt, Datei nicht --------------
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/media/{foto}/entziehen"),
            Some(&anna),
            Some(json!({ "art": "chat", "bezug": g })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!probe.alle_wege(&bodo, &foto, &g, &nachricht, &name).await);
    assert_eq!(
        probe.im_verlauf(&cleo, &g, &nachricht).await["zurueckgezogen"],
        true
    );
    let bei_anna = probe.im_verlauf(&anna, &g, &nachricht).await;
    assert_eq!(bei_anna["zurueckgezogen"], true, "Anna sieht den Hinweis");
    assert_ne!(bei_anna["freigabeFehlt"], true, "… und ihr Bild");
    probe
        .call(
            "POST",
            &format!("/api/v1/media/{foto}/entziehen"),
            Some(&anna),
            Some(json!({ "art": "chat", "bezug": g, "wieder": true })),
        )
        .await;
    assert!(probe.alle_wege(&bodo, &foto, &g, &nachricht, &name).await);

    // ---- Sammlung: Einzelweg zurücknehmen --------------------------------
    let s = probe.sammlung(&anna, "Für Dora").await;
    assert_eq!(probe.ablegen(&anna, &s, &foto).await.0, StatusCode::CREATED);
    probe.freigeben_fuer(&anna, &s, &dora_id).await;
    assert_eq!(
        probe.status(&dora, &format!("/api/v1/media/{foto}")).await,
        StatusCode::OK
    );
    assert_eq!(probe.zahl(&dora, &s).await, 1);
    // Sperre trifft auch die Sammlung: weder Datei noch Eintrag noch Zahl.
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz/personen/{dora_id}"),
            Some(&anna),
            Some(json!({ "sehenVerwehrt": true })),
        )
        .await;
    assert_eq!(probe.zahl(&dora, &s).await, 0);
    assert!(probe.alle_eintraege(&dora, &s, 50).await.is_empty());
    assert_eq!(
        probe.status(&dora, &format!("/api/v1/media/{foto}")).await,
        StatusCode::NOT_FOUND
    );
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz/personen/{dora_id}"),
            Some(&anna),
            Some(json!({ "sehenVerwehrt": false })),
        )
        .await;
    assert_eq!(probe.zahl(&dora, &s).await, 1);
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/media/{foto}/entziehen"),
            Some(&anna),
            Some(json!({ "art": "sammlung", "bezug": s })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        probe.status(&dora, &format!("/api/v1/media/{foto}")).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(probe.zahl(&dora, &s).await, 0);

    // ---- Überall löschen -------------------------------------------------
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/media/{foto}/ueberall"),
            Some(&anna),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let rest: i64 = sqlx::query_scalar("select count(*) from attachments where wurzel_id = $1")
        .bind(Uuid::parse_str(&foto).unwrap())
        .fetch_one(&probe.state.pool)
        .await
        .unwrap();
    assert_eq!(rest, 0);
    let geloescht: bool =
        sqlx::query_scalar("select deleted_at is not null from messages where id = $1")
            .bind(Uuid::parse_str(&nachricht).unwrap())
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert!(
        geloescht,
        "eine Nachricht nur aus dieser Datei ist gelöscht"
    );
    assert_eq!(
        probe.status(&anna, &format!("/api/v1/media/{foto}")).await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn weitergabe_sperre_haelt_ueberall() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("wanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("wbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("wcleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("wdora{n}")).await;
    let (emil, emil_id) = probe.konto(&format!("wemil{n}")).await;
    // Modus C: Wer das Bild sieht, darf es überall ablegen und weitergeben.
    probe.modus(&anna, "frei").await;

    let g = probe.chat(&anna, "Anna und Bodo", &[&bodo_id]).await;
    let foto = probe.hochladen(&anna, &format!("w{n}.png")).await;
    probe.senden(&anna, &g, &foto).await;

    // Vor der Sperre: Bodo legt das Bild in seine Sammlung und teilt sie mit
    // Cleo; er stellt es in seinen Chat mit Dora.
    let b = probe.sammlung(&bodo, "Bodos Ordner").await;
    assert_eq!(probe.ablegen(&bodo, &b, &foto).await.0, StatusCode::CREATED);
    probe.freigeben_fuer(&bodo, &b, &cleo_id).await;
    assert_eq!(
        probe.status(&cleo, &format!("/api/v1/media/{foto}")).await,
        StatusCode::OK
    );
    let h = probe.chat(&bodo, "Bodo und Dora", &[&dora_id]).await;
    let (status, _) = probe.teilen(&bodo, &h, &foto).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        probe.status(&dora, &format!("/api/v1/media/{foto}")).await,
        StatusCode::OK
    );

    // Anna: niemand darf weitergeben.
    let (status, _) = probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz"),
            Some(&anna),
            Some(json!({ "weitergabe": "niemand" })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // Teilen, Weiterleiten, Ablegen: abgewiesen, mit klarem Satz.
    let (status, antwort) = probe.teilen(&bodo, &h, &foto).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{antwort}");
    assert!(antwort["error"]["message"]
        .as_str()
        .unwrap()
        .contains("Weitergeben gesperrt"));
    let g_nachricht: Uuid = sqlx::query_scalar("select message_id from attachments where id = $1")
        .bind(Uuid::parse_str(&foto).unwrap())
        .fetch_one(&probe.state.pool)
        .await
        .unwrap();
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/messages/{g_nachricht}/weiterleiten"),
            Some(&bodo),
            Some(json!({ "conversationIds": [h] })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let b2 = probe.sammlung(&bodo, "Noch ein Ordner").await;
    let (status, antwort) = probe.ablegen(&bodo, &b2, &foto).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{antwort}");

    // Was Bodo schon weitergegeben hatte: Cleo (sah es über die Sammlung)
    // behält es; wer die Sammlung NEU bekommt, sieht es nicht. Der Verweis
    // im Chat mit Dora öffnet unter „frei“ nichts mehr.
    assert_eq!(
        probe.status(&cleo, &format!("/api/v1/media/{foto}")).await,
        StatusCode::OK
    );
    probe.freigeben_fuer(&bodo, &b, &emil_id).await;
    assert_eq!(
        probe.status(&emil, &format!("/api/v1/media/{foto}")).await,
        StatusCode::NOT_FOUND,
        "neu Hinzugekommene sehen die Datei nicht"
    );
    let bei_emil = probe.alle_eintraege(&emil, &b, 50).await;
    assert!(bei_emil
        .iter()
        .all(|e| e["attachment"]["freigabeFehlt"] == true));
    assert_eq!(
        probe.status(&dora, &format!("/api/v1/media/{foto}")).await,
        StatusCode::NOT_FOUND
    );

    // Anna selbst gibt weiter wie immer.
    let a2 = probe.chat(&anna, "Anna und Emil", &[&emil_id]).await;
    let (status, _) = probe.teilen(&anna, &a2, &foto).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        probe.status(&emil, &format!("/api/v1/media/{foto}")).await,
        StatusCode::OK
    );

    // Nur bestimmte Personen: Bodo nicht, Cleo schon.
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz"),
            Some(&anna),
            Some(json!({ "weitergabe": "liste" })),
        )
        .await;
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz/personen/{bodo_id}"),
            Some(&anna),
            Some(json!({ "weitergabeVerboten": true })),
        )
        .await;
    assert_eq!(
        probe.teilen(&bodo, &h, &foto).await.0,
        StatusCode::FORBIDDEN
    );
    let c = probe.sammlung(&cleo, "Cleos Ordner").await;
    assert_eq!(probe.ablegen(&cleo, &c, &foto).await.0, StatusCode::CREATED);

    // Aufheben: alles wie vorher (Modus C).
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz"),
            Some(&anna),
            Some(json!({ "weitergabe": "alle" })),
        )
        .await;
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{foto}/schutz/personen/{bodo_id}"),
            Some(&anna),
            Some(json!({ "weitergabeVerboten": false })),
        )
        .await;
    assert_eq!(probe.teilen(&bodo, &h, &foto).await.0, StatusCode::OK);
    assert_eq!(
        probe.status(&dora, &format!("/api/v1/media/{foto}")).await,
        StatusCode::OK
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn abgeleitete_sammlungen_blaettern_ohne_grenze_und_zaehlen_genau() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("panna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("pbodo{n}")).await;
    let g = probe.chat(&anna, "Viele Bilder", &[&bodo_id]).await;
    let mut fotos = Vec::new();
    for i in 0..7 {
        let foto = probe.hochladen(&anna, &format!("p{n}-{i}.png")).await;
        probe.senden(&anna, &g, &foto).await;
        fotos.push(foto);
    }
    // Dasselbe Bild noch einmal geschickt zählt einmal.
    probe.teilen(&anna, &g, &fotos[0]).await;

    let s = probe.chat_sammlung(&bodo, &g).await;
    let seitenweise = probe.alle_eintraege(&bodo, &s, 3).await;
    assert_eq!(
        seitenweise.len(),
        7,
        "über drei Seiten, ohne Lücke und doppelt"
    );
    let mut ids: Vec<&str> = seitenweise
        .iter()
        .map(|e| e["attachment"]["id"].as_str().unwrap())
        .collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 7);
    assert_eq!(probe.zahl(&bodo, &s).await, 7);

    // „Meine Uploads“ ebenso.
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
    assert_eq!(probe.alle_eintraege(&anna, &eigene, 2).await.len(), 7);
    assert_eq!(probe.zahl(&anna, &eigene).await, 7);

    // Ausgeschlossen von einem Bild, eines im Chat zurückgezogen, eines
    // „für mich gelöscht“: Liste und Zahl stimmen überein.
    probe
        .call(
            "PUT",
            &format!("/api/v1/media/{}/schutz/personen/{bodo_id}", fotos[1]),
            Some(&anna),
            Some(json!({ "sehenVerwehrt": true })),
        )
        .await;
    probe
        .call(
            "POST",
            &format!("/api/v1/media/{}/entziehen", fotos[2]),
            Some(&anna),
            Some(json!({ "art": "chat", "bezug": g })),
        )
        .await;
    let nachricht3: Uuid = sqlx::query_scalar("select message_id from attachments where id = $1")
        .bind(Uuid::parse_str(&fotos[3]).unwrap())
        .fetch_one(&probe.state.pool)
        .await
        .unwrap();
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/messages/{nachricht3}?scope=me"),
            Some(&bodo),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let erwartet = 4;
    assert_eq!(probe.alle_eintraege(&bodo, &s, 3).await.len(), erwartet);
    assert_eq!(probe.zahl(&bodo, &s).await, erwartet as i64);
    // Anna sieht weiter alles.
    assert_eq!(probe.zahl(&anna, &s).await, 7);
    assert_eq!(probe.alle_eintraege(&anna, &s, 4).await.len(), 7);
}

/// Eine weitergegebene Fassung (Verweis) gehört weiter der Besitzerin: Als
/// Profil- oder Gruppenbild öffnete sie die Datei sonst für alle – an
/// Modus „nur ich“, Sperre und Weitergabe-Sperre vorbei.
#[tokio::test(flavor = "multi_thread")]
async fn verweis_taugt_nicht_als_profil_oder_gruppenbild() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("vanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("vbodo{n}")).await;
    let (_dora, dora_id) = probe.konto(&format!("vdora{n}")).await;
    let g = probe.chat(&anna, "Anna und Bodo", &[&bodo_id]).await;
    let foto = probe.hochladen(&anna, &format!("v{n}.png")).await;
    probe.senden(&anna, &g, &foto).await;
    let h = probe.chat(&bodo, "Bodo und Dora", &[&dora_id]).await;
    let (status, geteilt) = probe.teilen(&bodo, &h, &foto).await;
    assert_eq!(status, StatusCode::OK, "{geteilt}");
    let verweis = geteilt["attachments"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(verweis, foto);

    let (status, _) = probe
        .call(
            "PATCH",
            "/api/v1/users/me",
            Some(&bodo),
            Some(json!({ "avatarAttachmentId": verweis })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "fremde Datei als Profilbild");
    let (status, _) = probe
        .call(
            "PATCH",
            &format!("/api/v1/conversations/{h}"),
            Some(&bodo),
            Some(json!({ "avatarAttachmentId": verweis })),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "fremde Datei als Gruppenbild"
    );
    // Steht es (aus der Zeit vor dieser Prüfung) doch als Profilbild da,
    // nimmt Anna es zurück.
    sqlx::query("update users set avatar_attachment_id = $1 where id = $2")
        .bind(Uuid::parse_str(&verweis).unwrap())
        .bind(Uuid::parse_str(&bodo_id).unwrap())
        .execute(&probe.state.pool)
        .await
        .unwrap();
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/api/v1/media/{foto}/entziehen"),
            Some(&anna),
            Some(json!({ "art": "profilbild" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    let avatar: Option<Uuid> =
        sqlx::query_scalar("select avatar_attachment_id from users where id = $1")
            .bind(Uuid::parse_str(&bodo_id).unwrap())
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert_eq!(avatar, None, "Bodos Profilbild war Annas Datei");
    // Das eigene geht weiter.
    let eigenes = probe.hochladen(&bodo, &format!("b{n}.png")).await;
    let (status, antwort) = probe
        .call(
            "PATCH",
            "/api/v1/users/me",
            Some(&bodo),
            Some(json!({ "avatarAttachmentId": eigenes })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
}

/// Zurückziehen gilt für EINEN Chat: Liegt das Original (das zugleich die
/// Fassung in diesem Chat ist) in einer Sammlung, bleibt es dort – Liste und
/// Zahl wie der Zugriff selbst.
#[tokio::test(flavor = "multi_thread")]
async fn im_chat_zurueckziehen_laesst_die_sammlung_stehen() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("sanna{n}")).await;
    let (_bodo, bodo_id) = probe.konto(&format!("sbodo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("sdora{n}")).await;
    let g = probe.chat(&anna, "Anna und Bodo", &[&bodo_id]).await;
    let foto = probe.hochladen(&anna, &format!("s{n}.png")).await;
    probe.senden(&anna, &g, &foto).await;
    let s = probe.sammlung(&anna, "Für Dora").await;
    assert_eq!(probe.ablegen(&anna, &s, &foto).await.0, StatusCode::CREATED);
    probe.freigeben_fuer(&anna, &s, &dora_id).await;

    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/media/{foto}/entziehen"),
            Some(&anna),
            Some(json!({ "art": "chat", "bezug": g })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        probe.status(&dora, &format!("/api/v1/media/{foto}")).await,
        StatusCode::OK,
        "über die Sammlung weiter offen"
    );
    let eintraege = probe.alle_eintraege(&dora, &s, 50).await;
    assert_eq!(eintraege.len(), 1, "Eintrag bleibt in der Liste");
    assert_ne!(eintraege[0]["attachment"]["freigabeFehlt"], true);
    assert_eq!(probe.zahl(&dora, &s).await, 1);
}

/// Ein Mitbesitzer (Stufe „own“), dem die Besitzerin das Weitergeben
/// verboten hat, öffnet die Datei für niemanden neu – weder durch Freigeben
/// der Sammlung noch über einen Strohmann mit „own“, noch durch Umhängen
/// unter einen weit geteilten Ordner, noch durch Öffnen für den Chat. Was
/// die Besitzerin selbst freigibt, gilt.
#[tokio::test(flavor = "multi_thread")]
async fn weitergabe_sperre_haelt_ueber_mitbesitz() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("manna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("mbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("mcleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("mdora{n}")).await;
    let (emil, emil_id) = probe.konto(&format!("memil{n}")).await;
    let (fritz, fritz_id) = probe.konto(&format!("mfritz{n}")).await;
    let (gerd, _gerd_id) = probe.konto(&format!("mgerd{n}")).await;
    let (hans, hans_id) = probe.konto(&format!("mhans{n}")).await;
    let (ida, ida_id) = probe.konto(&format!("mida{n}")).await;
    let foto = probe.hochladen(&anna, &format!("m{n}.png")).await;
    let s = probe.sammlung(&anna, "Annas Ordner").await;
    assert_eq!(probe.ablegen(&anna, &s, &foto).await.0, StatusCode::CREATED);
    recht(&probe, &anna, &s, &bodo_id, "own").await;

    // Bodo darf nicht weitergeben.
    for (uri, body) in [
        (
            format!("/api/v1/media/{foto}/schutz"),
            json!({ "weitergabe": "liste" }),
        ),
        (
            format!("/api/v1/media/{foto}/schutz/personen/{bodo_id}"),
            json!({ "weitergabeVerboten": true }),
        ),
    ] {
        let (status, _) = probe.call("PUT", &uri, Some(&anna), Some(body)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }
    let bild = format!("/api/v1/media/{foto}");
    assert_eq!(probe.status(&bodo, &bild).await, StatusCode::OK);

    // 1. Bodo teilt Annas Sammlung mit Cleo.
    recht(&probe, &bodo, &s, &cleo_id, "view").await;
    assert_eq!(
        probe.status(&cleo, &bild).await,
        StatusCode::NOT_FOUND,
        "Freigabe durch den Mitbesitzer öffnet die Datei nicht"
    );
    assert!(probe
        .alle_eintraege(&cleo, &s, 50)
        .await
        .iter()
        .all(|e| e["attachment"]["freigabeFehlt"] == true));

    // 2. Über einen Strohmann: Bodo gibt Dora „own“, Dora teilt mit Emil.
    recht(&probe, &bodo, &s, &dora_id, "own").await;
    recht(&probe, &dora, &s, &emil_id, "view").await;
    assert_eq!(probe.status(&dora, &bild).await, StatusCode::NOT_FOUND);
    assert_eq!(probe.status(&emil, &bild).await, StatusCode::NOT_FOUND);

    // 3. Anna selbst gibt frei: gilt.
    recht(&probe, &anna, &s, &fritz_id, "view").await;
    assert_eq!(probe.status(&fritz, &bild).await, StatusCode::OK);

    // 4. Umhängen: Gerd teilt seinen Ordner mit Hans und lässt Bodo darin
    //    ändern; Bodo hängt Annas Sammlung darunter.
    let p = probe.sammlung(&gerd, "Gerds Ordner").await;
    recht(&probe, &gerd, &p, &hans_id, "view").await;
    recht(&probe, &gerd, &p, &bodo_id, "edit").await;
    let (status, antwort) = probe
        .call(
            "PATCH",
            &format!("/api/v1/collections/{s}"),
            Some(&bodo),
            Some(json!({ "parentId": p })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(
        probe.status(&hans, &bild).await,
        StatusCode::NOT_FOUND,
        "Umhängen durch den Mitbesitzer öffnet die Datei nicht"
    );
    assert_eq!(probe.status(&fritz, &bild).await, StatusCode::OK);

    // 5. Für den Chat öffnen: Annas Sammlung zum Chat mit Bodo und Ida, für
    //    den Chat zu; Bodo (own) öffnet sie.
    let k = probe
        .chat(&anna, "Anna, Bodo, Ida", &[&bodo_id, &ida_id])
        .await;
    let (status, t) = probe
        .call(
            "POST",
            "/api/v1/collections",
            Some(&anna),
            Some(json!({ "name": "Chatordner", "conversationId": k, "memberLevel": "none" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{t}");
    let t = t["id"].as_str().unwrap().to_string();
    assert_eq!(probe.ablegen(&anna, &t, &foto).await.0, StatusCode::CREATED);
    recht(&probe, &anna, &t, &bodo_id, "own").await;
    oeffnen(&probe, &bodo, &t, "view").await;
    assert_eq!(
        probe.status(&ida, &bild).await,
        StatusCode::NOT_FOUND,
        "Öffnen für den Chat durch den Mitbesitzer öffnet die Datei nicht"
    );
    oeffnen(&probe, &anna, &t, "none").await;
    oeffnen(&probe, &anna, &t, "view").await;
    assert_eq!(probe.status(&ida, &bild).await, StatusCode::OK);

    // Aufheben: Bodos Freigaben gelten wieder.
    for (uri, body) in [
        (
            format!("/api/v1/media/{foto}/schutz"),
            json!({ "weitergabe": "alle" }),
        ),
        (
            format!("/api/v1/media/{foto}/schutz/personen/{bodo_id}"),
            json!({ "weitergabeVerboten": false }),
        ),
    ] {
        probe.call("PUT", &uri, Some(&anna), Some(body)).await;
    }
    assert_eq!(probe.status(&cleo, &bild).await, StatusCode::OK);
    assert_eq!(probe.status(&hans, &bild).await, StatusCode::OK);
}

/// Hat die Besitzerin die Freigabe in einem Chat zurückgezogen, öffnet ein
/// erneutes Teilen oder Weiterleiten durch jemand anderen sie dort nicht
/// wieder – auch nicht unter „frei“. Stellt die Besitzerin selbst neu ein,
/// gilt das.
#[tokio::test(flavor = "multi_thread")]
async fn zurueckziehen_haelt_gegen_erneutes_weiterleiten() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _anna_id) = probe.konto(&format!("ranna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("rbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("rcleo{n}")).await;
    probe.modus(&anna, "frei").await;

    let g = probe
        .chat(&anna, "Anna, Bodo, Cleo", &[&bodo_id, &cleo_id])
        .await;
    let h = probe.chat(&anna, "Anna und Bodo", &[&bodo_id]).await;
    let foto = probe.hochladen(&anna, &format!("r{n}.png")).await;
    probe.senden(&anna, &g, &foto).await;
    let (status, _) = probe.teilen(&anna, &h, &foto).await;
    assert_eq!(status, StatusCode::OK);
    let bild = format!("/api/v1/media/{foto}");
    assert_eq!(probe.status(&cleo, &bild).await, StatusCode::OK);

    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/media/{foto}/entziehen"),
            Some(&anna),
            Some(json!({ "art": "chat", "bezug": g })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(probe.status(&cleo, &bild).await, StatusCode::NOT_FOUND);

    // Bodo sieht es über den Chat mit Anna und stellt es erneut in den Chat,
    // in dem Anna zurückgezogen hat – geteilt und weitergeleitet.
    assert_eq!(probe.status(&bodo, &bild).await, StatusCode::OK);
    let (status, antwort) = probe.teilen(&bodo, &g, &foto).await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(
        probe.status(&cleo, &bild).await,
        StatusCode::NOT_FOUND,
        "erneutes Teilen hebt den Rückzug nicht auf"
    );
    let h_nachricht: Uuid = sqlx::query_scalar(
        "select a.message_id from attachments a join messages m on m.id = a.message_id
          where a.wurzel_id = $1 and m.conversation_id = $2",
    )
    .bind(probe.wurzel(&foto).await)
    .bind(Uuid::parse_str(&h).unwrap())
    .fetch_one(&probe.state.pool)
    .await
    .unwrap();
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/api/v1/messages/{h_nachricht}/weiterleiten"),
            Some(&bodo),
            Some(json!({ "conversationIds": [g] })),
        )
        .await;
    assert!(status.is_success(), "{status} {antwort}");
    assert_eq!(
        probe.status(&cleo, &bild).await,
        StatusCode::NOT_FOUND,
        "erneutes Weiterleiten hebt den Rückzug nicht auf"
    );
    // Im Chat Anna/Bodo bleibt Bodos Weg offen.
    assert_eq!(probe.status(&bodo, &bild).await, StatusCode::OK);

    // Anna stellt es selbst neu ein: ihr neuer Entschluss gilt.
    let (status, _) = probe.teilen(&anna, &g, &foto).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(probe.status(&cleo, &bild).await, StatusCode::OK);
}

/// Wer einen Termin angelegt hat und die Datei nicht weitergeben darf, lädt
/// niemanden neu zu ihr ein: Neue Gäste sehen das Termin-Dokument der
/// Besitzerin nicht – ob die Sperre vor oder nach dem Anhängen kam. Wer es
/// schon sah, behält es; erlaubt die Besitzerin das Weitergeben wieder, gilt
/// es für alle Gäste.
#[tokio::test(flavor = "multi_thread")]
async fn weitergabe_sperre_haelt_ueber_termin() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("tanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("tbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("tcleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("tdora{n}")).await;
    let (emil, emil_id) = probe.konto(&format!("temil{n}")).await;
    probe
        .chat(&bodo, "Alle", &[&anna_id, &cleo_id, &dora_id, &emil_id])
        .await;
    let beginn = chrono::Utc::now() + chrono::Duration::days(3);
    let (status, termin) = probe
        .call(
            "POST",
            "/api/v1/calendar/events",
            Some(&bodo),
            Some(json!({
                "title": "Treffen",
                "startsAt": beginn,
                "endsAt": beginn + chrono::Duration::hours(2),
                "attendeeIds": [anna_id, cleo_id],
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{termin}");
    let termin = termin["id"].as_str().unwrap().to_string();
    let anhaengen = |datei: String| {
        let termin = termin.clone();
        let anna = anna.clone();
        let probe = &probe;
        async move {
            let (status, antwort) = probe
                .call(
                    "POST",
                    &format!("/api/v1/calendar/events/{termin}/documents"),
                    Some(&anna),
                    Some(json!({ "attachmentId": datei })),
                )
                .await;
            assert_eq!(status, StatusCode::CREATED, "{antwort}");
        }
    };
    let sperren = |datei: String, verboten: bool| {
        let anna = anna.clone();
        let bodo_id = bodo_id.clone();
        let probe = &probe;
        async move {
            let modus = if verboten { "liste" } else { "alle" };
            for (uri, body) in [
                (
                    format!("/api/v1/media/{datei}/schutz"),
                    json!({ "weitergabe": modus }),
                ),
                (
                    format!("/api/v1/media/{datei}/schutz/personen/{bodo_id}"),
                    json!({ "weitergabeVerboten": verboten }),
                ),
            ] {
                let (status, _) = probe.call("PUT", &uri, Some(&anna), Some(body)).await;
                assert_eq!(status, StatusCode::NO_CONTENT);
            }
        }
    };
    let gaeste = |liste: Vec<String>| {
        let termin = termin.clone();
        let bodo = bodo.clone();
        let probe = &probe;
        async move {
            let (status, antwort) = probe
                .call(
                    "PATCH",
                    &format!("/api/v1/calendar/events/{termin}"),
                    Some(&bodo),
                    Some(json!({ "attendeeIds": liste })),
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{antwort}");
        }
    };

    // Sperre NACH dem Anhängen.
    let vorher = probe.hochladen(&anna, &format!("t{n}a.png")).await;
    anhaengen(vorher.clone()).await;
    sperren(vorher.clone(), true).await;
    // Sperre VOR dem Anhängen.
    let danach = probe.hochladen(&anna, &format!("t{n}b.png")).await;
    sperren(danach.clone(), true).await;
    anhaengen(danach.clone()).await;

    for datei in [&vorher, &danach] {
        let bild = format!("/api/v1/media/{datei}");
        assert_eq!(probe.status(&bodo, &bild).await, StatusCode::OK);
        assert_eq!(probe.status(&cleo, &bild).await, StatusCode::OK);
    }
    // Bodo lädt Dora ein.
    gaeste(vec![anna_id.clone(), cleo_id.clone(), dora_id.clone()]).await;
    for datei in [&vorher, &danach] {
        let bild = format!("/api/v1/media/{datei}");
        assert_eq!(
            probe.status(&dora, &bild).await,
            StatusCode::NOT_FOUND,
            "neue Gäste des Erstellers sehen das Dokument nicht"
        );
        assert_eq!(probe.status(&cleo, &bild).await, StatusCode::OK);
    }

    // Anna erlaubt Bodo das Weitergeben wieder: Dora und neue Gäste sehen es.
    sperren(vorher.clone(), false).await;
    gaeste(vec![
        anna_id.clone(),
        cleo_id.clone(),
        dora_id.clone(),
        emil_id.clone(),
    ])
    .await;
    let bild = format!("/api/v1/media/{vorher}");
    assert_eq!(probe.status(&dora, &bild).await, StatusCode::OK);
    assert_eq!(probe.status(&emil, &bild).await, StatusCode::OK);
    assert_eq!(
        probe
            .status(&emil, &format!("/api/v1/media/{danach}"))
            .await,
        StatusCode::NOT_FOUND
    );
}

/// Auch wer über eine Terminfindung hinzukommt, sieht das beschränkte
/// Termin-Dokument nur, wenn ihn jemand mit Weitergaberecht aufgenommen hat:
/// Bestätigt ein Gruppen-Admin, dem die Besitzerin das Weitergeben verboten
/// hat, öffnet das nichts. Wen der (berechtigte) Ersteller einlädt, sieht es.
#[tokio::test(flavor = "multi_thread")]
async fn weitergabe_sperre_haelt_ueber_terminfindung() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("fanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("fbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("fcleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("fdora{n}")).await;
    let (emil, emil_id) = probe.konto(&format!("femil{n}")).await;
    // Bodo legt die Gruppe an (Admin), Cleo plant darin einen Termin.
    let g = probe.chat(&bodo, "Gruppe", &[&anna_id, &cleo_id]).await;
    probe.chat(&cleo, "Nebenchat", &[&dora_id, &emil_id]).await;
    let start = chrono::Utc::now() + chrono::Duration::days(2);
    let (status, geplant) = probe
        .call(
            "POST",
            "/api/v1/calendar/planning",
            Some(&cleo),
            Some(json!({
                "conversationId": g,
                "title": "Wann?",
                "slots": [
                    { "startsAt": start },
                    { "startsAt": start + chrono::Duration::days(1) }
                ]
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{geplant}");
    let termin = geplant["id"].as_str().unwrap().to_string();
    let umfrage = Uuid::parse_str(geplant["pollId"].as_str().unwrap()).unwrap();

    let doku = probe.hochladen(&anna, &format!("f{n}.png")).await;
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/api/v1/calendar/events/{termin}/documents"),
            Some(&anna),
            Some(json!({ "attachmentId": doku })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{antwort}");
    for (uri, body) in [
        (
            format!("/api/v1/media/{doku}/schutz"),
            json!({ "weitergabe": "liste" }),
        ),
        (
            format!("/api/v1/media/{doku}/schutz/personen/{bodo_id}"),
            json!({ "weitergabeVerboten": true }),
        ),
    ] {
        let (status, _) = probe.call("PUT", &uri, Some(&anna), Some(body)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    // Dora hat (ausserhalb der Gruppe) für den ersten Vorschlag gestimmt.
    let zeit: Uuid = sqlx::query_scalar(
        "select id from poll_options where poll_id = $1 order by position asc limit 1",
    )
    .bind(umfrage)
    .fetch_one(&probe.state.pool)
    .await
    .unwrap();
    sqlx::query(
        "insert into poll_votes (poll_id, option_id, user_id, value) values ($1, $2, $3, 'yes')",
    )
    .bind(umfrage)
    .bind(zeit)
    .bind(Uuid::parse_str(&dora_id).unwrap())
    .execute(&probe.state.pool)
    .await
    .unwrap();

    // Bodo (Admin, darf nicht weitergeben) bestätigt: Dora wird Gast.
    let (status, bestaetigt) = probe
        .call(
            "POST",
            &format!("/api/v1/calendar/events/{termin}/confirm"),
            Some(&bodo),
            Some(json!({ "optionId": zeit })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{bestaetigt}");
    let bild = format!("/api/v1/media/{doku}");
    assert_eq!(probe.status(&cleo, &bild).await, StatusCode::OK);
    assert_eq!(
        probe.status(&dora, &bild).await,
        StatusCode::NOT_FOUND,
        "Bestätigen durch einen gesperrten Admin öffnet das Dokument nicht"
    );

    // Cleo (Ersteller, darf weitergeben) lädt Emil ein: Er sieht es.
    let gaeste: Vec<String> = bestaetigt["attendees"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["userId"].as_str().unwrap().to_string())
        .filter(|id| *id != cleo_id)
        .chain([emil_id.clone()])
        .collect();
    let (status, antwort) = probe
        .call(
            "PATCH",
            &format!("/api/v1/calendar/events/{termin}"),
            Some(&cleo),
            Some(json!({ "attendeeIds": gaeste })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(probe.status(&emil, &bild).await, StatusCode::OK);
    assert_eq!(probe.status(&dora, &bild).await, StatusCode::NOT_FOUND);
}

async fn recht(probe: &Probe, token: &str, sammlung: &str, person: &str, stufe: &str) {
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/api/v1/collections/{sammlung}/grants"),
            Some(token),
            Some(json!({ "userId": person, "level": stufe })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{antwort}");
}

async fn oeffnen(probe: &Probe, token: &str, sammlung: &str, stufe: &str) {
    let (status, antwort) = probe
        .call(
            "PATCH",
            &format!("/api/v1/collections/{sammlung}"),
            Some(token),
            Some(json!({ "memberLevel": stufe })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
}
