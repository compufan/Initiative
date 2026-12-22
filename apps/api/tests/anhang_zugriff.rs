//! Zugriff je Bild: Besitzer, Verweis, Sammlung (Migration 0066).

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
        let (status, _, bytes) = self.roh(method, uri, token, vec![], body).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn roh(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        kopfzeilen: Vec<(&str, String)>,
        body: Option<Value>,
    ) -> (StatusCode, Vec<(String, String)>, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        for (name, wert) in kopfzeilen {
            builder = builder.header(name, wert);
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
        let kopf = response
            .headers()
            .iter()
            .map(|(name, wert)| {
                (
                    name.as_str().to_string(),
                    wert.to_str().unwrap_or_default().to_string(),
                )
            })
            .collect();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, kopf, bytes.to_vec())
    }

    /// Registriert ein Konto und gibt Token, Kennung und Medien-Keks zurück.
    async fn konto(&self, name: &str) -> (String, String, String) {
        let (status, kopf, bytes) = self
            .roh(
                "POST",
                "/api/v1/auth/register",
                None,
                vec![],
                Some(json!({
                    "username": name,
                    "displayName": name,
                    "password": "richtigespasswort",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "Registrierung von {name}");
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        let keks = kopf
            .iter()
            .find(|(n, _)| n == "set-cookie")
            .map(|(_, w)| w.clone())
            .expect("Sitzungsantwort muss einen Medien-Keks tragen");
        let wert = keks
            .split(';')
            .next()
            .and_then(|erstes| erstes.split_once('='))
            .map(|(_, wert)| wert.to_string())
            .expect("Keks mit Wert");
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().to_string(),
            wert,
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
        format!("./.data/zugriff-{}", Uuid::now_v7().simple()),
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
    voll[voll.len() - 10..].to_string()
}

impl Probe {
    async fn status(&self, uri: &str, token: &str, kopf: Vec<(&str, String)>) -> StatusCode {
        self.roh("GET", uri, Some(token), kopf, None).await.0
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

    async fn freigeben(&self, token: &str, sammlung: &str, person: &str) {
        let (status, _) = self
            .call(
                "POST",
                &format!("/api/v1/collections/{sammlung}/grants"),
                Some(token),
                Some(json!({ "userId": person, "level": "view" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);
    }

    /// Teilt Anhänge in einen Chat (der Weg von „Aus Sammlung“) und gibt
    /// Nachricht und Kennung der Fassung im Chat zurück.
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

    async fn anhang_im_verlauf(&self, token: &str, chat: &str, nachricht: &str) -> Value {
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
            .expect("Nachricht im Verlauf")
    }

    async fn sieht(&self, token: &str, anhang: &str) -> bool {
        self.status(&format!("/api/v1/media/{anhang}"), token, vec![])
            .await
            == StatusCode::OK
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn zugriff_je_bild_besitzer_verweis_sammlung() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id, _) = probe.konto(&format!("zanna{n}")).await;
    let (bodo, bodo_id, _) = probe.konto(&format!("zbodo{n}")).await;
    let (cleo, cleo_id, _) = probe.konto(&format!("zcleo{n}")).await;
    let (dora, dora_id, _) = probe.konto(&format!("zdora{n}")).await;
    let _ = anna_id;

    // Annas Sammlung „Urlaub“, Bodo darf sie sehen.
    let urlaub = probe.sammlung(&anna, "Urlaub").await;
    probe.freigeben(&anna, &urlaub, &bodo_id).await;
    let b1 = probe.hochladen(&anna).await;
    let b2 = probe.hochladen(&anna).await;
    assert_eq!(
        probe.ablegen(&anna, &urlaub, &b1).await.0,
        StatusCode::CREATED
    );
    assert_eq!(
        probe.ablegen(&anna, &urlaub, &b2).await.0,
        StatusCode::CREATED
    );
    assert!(probe.sieht(&bodo, &b1).await && probe.sieht(&bodo, &b2).await);

    // ---- 1. Besitzerin stellt aus der Sammlung in einen Chat ---------------
    let g1 = probe.chat(&anna, "Anna+Cleo", &[&cleo_id]).await;
    let (n1, k1) = probe.teilen(&anna, &g1, &b1).await;
    assert!(
        probe.sieht(&cleo, &k1).await,
        "Chat der Besitzerin sieht die Fassung"
    );
    assert!(
        probe.sieht(&cleo, &b1).await,
        "Zugriff gilt fürs Bild, nicht für die Zeile"
    );
    assert!(
        !probe.sieht(&cleo, &b2).await,
        "der Rest der Sammlung bleibt zu"
    );
    let a1 = probe.anhang_im_verlauf(&cleo, &g1, &n1).await;
    assert!(a1.get("freigabeFehlt").is_none(), "{a1}");

    // ---- 2. Jemand anderes stellt ein fremdes Bild ein: nur ein Verweis ----
    let g2 = probe.chat(&bodo, "Bodo+Dora", &[&dora_id]).await;
    let (n2, k2) = probe.teilen(&bodo, &g2, &b2).await;
    assert!(
        probe.sieht(&bodo, &k2).await,
        "Bodo hat Zugriff über die Sammlung"
    );
    let a2 = probe.anhang_im_verlauf(&dora, &g2, &n2).await;
    assert_eq!(a2["freigabeFehlt"], true, "{a2}");
    assert_eq!(a2["sammlungName"], "Urlaub", "{a2}");
    assert!(a2.get("previewDataUrl").is_none_or(Value::is_null), "{a2}");
    assert!(a2.get("fileName").is_none_or(Value::is_null), "{a2}");
    assert!(a2.get("width").is_none_or(Value::is_null), "{a2}");
    let a2_bodo = probe.anhang_im_verlauf(&bodo, &g2, &n2).await;
    assert!(a2_bodo.get("freigabeFehlt").is_none(), "{a2_bodo}");
    assert_eq!(a2_bodo["fileName"], "bild.png");
    // Der Chat-Rundruf (letzte Nachricht = der Verweis) schwärzt je
    // Betrachter – in beiden Reihenfolgen. Vorher bekam jeder die Fassung des
    // ersten Lesers: Dora Bodos Dateinamen, oder Bodo die geschwärzte.
    for leser in [[&bodo_id, &dora_id], [&dora_id, &bodo_id]] {
        let ids: Vec<Uuid> = leser.iter().map(|id| id.parse().unwrap()).collect();
        let fassungen = initiative_api::services::conversations::load_conversation_fuer_mitglieder(
            &probe.state,
            g2.parse().unwrap(),
            &ids,
        )
        .await
        .unwrap();
        let anhang = |wer: &str| {
            let v = serde_json::to_value(&fassungen[&wer.parse::<Uuid>().unwrap()]).unwrap();
            v["lastMessage"]["attachments"][0].clone()
        };
        let fuer_dora = anhang(&dora_id);
        assert_eq!(fuer_dora["freigabeFehlt"], true, "{fuer_dora}");
        assert!(
            fuer_dora.get("fileName").is_none_or(Value::is_null),
            "{fuer_dora}"
        );
        let fuer_bodo = anhang(&bodo_id);
        assert_eq!(fuer_bodo["fileName"], "bild.png", "{fuer_bodo}");
    }
    for weg in ["", "/download", "/bytes", "/miniatur"] {
        assert_eq!(
            probe
                .status(&format!("/api/v1/media/{k2}{weg}"), &dora, vec![])
                .await,
            StatusCode::NOT_FOUND,
            "Verweis ohne Freigabe: {weg}"
        );
    }
    assert_eq!(
        probe
            .status(
                &format!("/api/v1/media/{k2}"),
                &dora,
                vec![("range", "bytes=0-3".into())]
            )
            .await,
        StatusCode::NOT_FOUND,
        "auch nicht stückweise"
    );
    assert!(
        !probe.sieht(&dora, &b2).await,
        "und das Original erst recht nicht"
    );
    // Weiterleiten, weitergeben, ablegen: alles zu.
    let g3 = probe.chat(&dora, "Dora allein", &[&cleo_id]).await;
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/messages/{n2}/weiterleiten"),
            Some(&dora),
            Some(json!({ "conversationIds": [g3] })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "weiterleiten ohne Freigabe");
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/media/teilen",
            Some(&dora),
            Some(json!({ "ids": [k2], "conversationId": g3 })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "teilen ohne Freigabe");
    let doras = probe.sammlung(&dora, "Doras").await;
    assert_eq!(
        probe.ablegen(&dora, &doras, &k2).await.0,
        StatusCode::FORBIDDEN,
        "ablegen ohne Freigabe"
    );
    // Und Doras Medienübersicht des Chats zeigt den Verweis gar nicht.
    let (status, medien) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{g2}/anhaenge?art=medien"),
            Some(&dora),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!medien.to_string().contains(&k2), "{medien}");
    // Leitet Bodo weiter, bleibt es ein Verweis.
    let (status, weiter) = probe
        .call(
            "POST",
            &format!("/api/v1/messages/{n2}/weiterleiten"),
            Some(&bodo),
            Some(json!({ "conversationIds": [g2] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{weiter}");
    let k2b = weiter["items"][0]["attachments"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        !probe.sieht(&dora, &k2b).await,
        "Weiterleiten erweitert nicht"
    );

    // ---- 3. Erst Chat, dann eingeschränkte Sammlung ------------------------
    let b3 = probe.hochladen(&anna).await;
    let b4 = probe.hochladen(&anna).await;
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{g1}/messages"),
            Some(&anna),
            Some(json!({ "type": "image", "attachmentIds": [b3] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let geheim = probe.sammlung(&anna, "Geheim").await;
    assert_eq!(
        probe.ablegen(&anna, &geheim, &b4).await.0,
        StatusCode::CREATED
    );
    let (status, eintrag) = probe.ablegen(&anna, &geheim, &b3).await;
    assert_eq!(status, StatusCode::CREATED);
    let eintrag_b3 = eintrag["id"].as_str().unwrap().to_string();
    assert!(probe.sieht(&cleo, &b3).await, "Chat behält seinen Zugriff");
    assert!(
        !probe.sieht(&cleo, &b4).await,
        "bekommt aber nicht die Sammlung dazu"
    );
    let (status, _) = probe
        .call(
            "GET",
            &format!("/api/v1/collections/{geheim}/items"),
            Some(&cleo),
            None,
        )
        .await;
    assert_ne!(status, StatusCode::OK, "Sammlung bleibt zu");

    // ---- 4. Wer nicht besitzt, darf nicht erweitern ------------------------
    let bodos = probe.sammlung(&bodo, "Bodos").await;
    probe.freigeben(&bodo, &bodos, &dora_id).await;
    let (status, antwort) = probe.ablegen(&bodo, &bodos, &b2).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{antwort}");
    assert!(antwort
        .to_string()
        .contains("Nur die Person, die das Bild hochgeladen hat"));
    assert!(!probe.sieht(&dora, &b2).await);
    // Ohne Erweiterung (nur Bodo selbst) geht es – sobald Anna anderen das
    // Ablegen erlaubt (Vorgabe „Nur ich“).
    probe.modus(&anna, "ohneErweitern").await;
    let bodos_privat = probe.sammlung(&bodo, "Bodo privat").await;
    assert_eq!(
        probe.ablegen(&bodo, &bodos_privat, &b2).await.0,
        StatusCode::CREATED
    );
    // Herausnehmen aus Annas Sammlung darf Bodo nicht.
    let (_, items) = probe
        .call(
            "GET",
            &format!("/api/v1/collections/{urlaub}/items"),
            Some(&anna),
            None,
        )
        .await;
    let eintrag_b1 = items["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["attachment"]["id"] == b1.as_str())
        .map(|i| i["id"].as_str().unwrap().to_string())
        .expect("Eintrag b1");
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/collections/{urlaub}/items/{eintrag_b1}"),
            Some(&bodo),
            None,
        )
        .await;
    assert!(
        status.is_client_error(),
        "Bodo darf nicht einschränken: {status}"
    );

    // ---- 5. Besitzerin nimmt aus der Sammlung: nur dieser Zugriff geht -----
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/collections/{urlaub}/items/{eintrag_b1}"),
            Some(&anna),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(
        !probe.sieht(&bodo, &b1).await,
        "Zugriff nur über die Sammlung ist weg"
    );
    assert!(
        probe.sieht(&cleo, &b1).await,
        "Zugriff über den Chat bleibt"
    );
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/collections/{geheim}/items/{eintrag_b3}"),
            Some(&anna),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(probe.sieht(&cleo, &b3).await);
}

impl Probe {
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

    /// Sieht `token` Datei UND Vorschau?
    async fn sieht_ganz(&self, token: &str, anhang: &str) -> bool {
        self.sieht(token, anhang).await
            && self
                .status(&format!("/api/v1/media/{anhang}/miniatur"), token, vec![])
                .await
                .is_success()
    }

    async fn eintraege(&self, token: &str, sammlung: &str) -> Vec<Value> {
        let (status, liste) = self
            .call(
                "GET",
                &format!("/api/v1/collections/{sammlung}/items"),
                Some(token),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"].as_array().unwrap().clone()
    }
}

/// „Meine Bilder in Sammlungen“: Nur ich / ohne Erweitern / frei.
#[tokio::test(flavor = "multi_thread")]
async fn sammel_modus_des_besitzers() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _, _) = probe.konto(&format!("manna{n}")).await;
    let (bodo, bodo_id, _) = probe.konto(&format!("mbodo{n}")).await;
    let (cleo, cleo_id, _) = probe.konto(&format!("mcleo{n}")).await;
    let (dora, dora_id, _) = probe.konto(&format!("mdora{n}")).await;

    // Anna zeigt Bodo und Cleo ihr Bild über einen Chat.
    let chat = probe.chat(&anna, "Drei", &[&bodo_id, &cleo_id]).await;
    let bild = probe.hochladen(&anna).await;
    let (_, im_chat) = probe.teilen(&anna, &chat, &bild).await;
    assert!(probe.sieht(&bodo, &im_chat).await);

    // ---- A (Vorgabe): Nur Anna legt ab --------------------------------------
    let bodos = probe.sammlung(&bodo, "Bodos").await;
    probe.freigeben(&bodo, &bodos, &cleo_id).await;
    let (status, antwort) = probe.ablegen(&bodo, &bodos, &im_chat).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{antwort}");
    assert!(antwort.to_string().contains("in Sammlungen legen"));

    // ---- B: ablegen ohne Erweitern, später Hinzugekommene sehen nichts ----
    probe.modus(&anna, "ohneErweitern").await;
    let (status, eintrag) = probe.ablegen(&bodo, &bodos, &im_chat).await;
    assert_eq!(status, StatusCode::CREATED, "{eintrag}");
    assert_eq!(eintrag["freigegeben"], false);
    let eintrag_id = eintrag["id"].as_str().unwrap().to_string();
    assert!(probe.sieht_ganz(&cleo, &bild).await);
    probe.freigeben(&bodo, &bodos, &dora_id).await;
    assert!(
        !probe.sieht_ganz(&dora, &bild).await,
        "später Hinzugekommene sieht den Eintrag eines anderen nicht"
    );
    assert!(!probe.sieht(&dora, &im_chat).await);
    let liste = probe.eintraege(&dora, &bodos).await;
    assert_eq!(liste[0]["attachment"]["freigabeFehlt"], true, "Platzhalter");
    assert_eq!(liste[0]["attachment"]["sammlungName"], "Bodos");
    // Erweitern geht in B weiterhin nicht.
    let (status, _) = probe.ablegen(&bodo, &bodos, &bild).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "Dora sähe es dadurch");
    let neue = probe.sammlung(&bodo, "Neu").await;
    probe.freigeben(&bodo, &neue, &dora_id).await;
    assert_eq!(
        probe.ablegen(&bodo, &neue, &im_chat).await.0,
        StatusCode::FORBIDDEN
    );
    // Nur Anna gibt frei.
    let freigabe = format!("/api/v1/collections/{bodos}/items/{eintrag_id}/freigeben");
    assert_eq!(
        probe.call("POST", &freigabe, Some(&bodo), None).await.0,
        StatusCode::FORBIDDEN
    );
    // Anna muss Bodos Sammlung dafür nicht sehen: Es ist ihr Bild.
    assert_eq!(
        probe.call("POST", &freigabe, Some(&anna), None).await.0,
        StatusCode::OK
    );
    assert!(probe.sieht_ganz(&dora, &bild).await, "nach Freigabe");
    assert_eq!(probe.eintraege(&dora, &bodos).await[0]["freigegeben"], true);

    // ---- C: frei – ablegen erweitert, auch spätere Freigaben -------------
    let bild2 = probe.hochladen(&anna).await;
    let (_, im_chat2) = probe.teilen(&anna, &chat, &bild2).await;
    probe.modus(&anna, "frei").await;
    let (emil, emil_id, _) = probe.konto(&format!("memil{n}")).await;
    let (fritz, fritz_id, _) = probe.konto(&format!("mfritz{n}")).await;
    let offen = probe.sammlung(&bodo, "Offen").await;
    probe.freigeben(&bodo, &offen, &emil_id).await;
    assert_eq!(
        probe.ablegen(&bodo, &offen, &im_chat2).await.0,
        StatusCode::CREATED
    );
    assert!(probe.sieht_ganz(&emil, &bild2).await, "C erweitert");
    probe.freigeben(&bodo, &offen, &fritz_id).await;
    assert!(probe.sieht_ganz(&fritz, &bild2).await, "auch später");

    // Umschalten auf C gibt auch frühere B-Einträge frei (Dora sah bild schon;
    // prüfen mit einer frischen Sammlung unter B).
    probe.modus(&anna, "ohneErweitern").await;
    let bild3 = probe.hochladen(&anna).await;
    let (_, im_chat3) = probe.teilen(&anna, &chat, &bild3).await;
    let spaet = probe.sammlung(&bodo, "Spät").await;
    assert_eq!(
        probe.ablegen(&bodo, &spaet, &im_chat3).await.0,
        StatusCode::CREATED
    );
    probe.freigeben(&bodo, &spaet, &emil_id).await;
    assert!(!probe.sieht(&emil, &bild3).await);
    probe.modus(&anna, "frei").await;
    assert!(probe.sieht(&emil, &bild3).await, "C gibt frei");
    // Zurück auf A: kein neues Ablegen anderer.
    probe.modus(&anna, "nurIch").await;
    assert_eq!(
        probe.ablegen(&bodo, &neue, &im_chat).await.0,
        StatusCode::FORBIDDEN
    );

    // ---- Besitzerin legt in jedem Modus ab und erweitert --------------------
    for (i, modus) in ["nurIch", "ohneErweitern", "frei"].iter().enumerate() {
        probe.modus(&anna, modus).await;
        let eigenes = probe.hochladen(&anna).await;
        let annas = probe.sammlung(&anna, &format!("Annas {i}")).await;
        assert_eq!(
            probe.ablegen(&anna, &annas, &eigenes).await.0,
            StatusCode::CREATED
        );
        probe.freigeben(&anna, &annas, &dora_id).await;
        assert!(probe.sieht_ganz(&dora, &eigenes).await, "{modus}");
    }

    // ---- C gilt auch im Chat: Bodo postet Annas Bild für Gerd ---------------
    let (gerd, gerd_id, _) = probe.konto(&format!("mgerd{n}")).await;
    probe.modus(&anna, "ohneErweitern").await;
    let bild4 = probe.hochladen(&anna).await;
    let (_, im_chat4) = probe.teilen(&anna, &chat, &bild4).await;
    let bodo_gerd = probe.chat(&bodo, "Bodo+Gerd", &[&gerd_id]).await;
    let (n4, k4) = probe.teilen(&bodo, &bodo_gerd, &im_chat4).await;
    assert!(!probe.sieht(&gerd, &k4).await, "B: nur ein Verweis");
    let a4 = probe.anhang_im_verlauf(&gerd, &bodo_gerd, &n4).await;
    assert_eq!(a4["freigabeFehlt"], true, "{a4}");
    probe.modus(&anna, "frei").await;
    assert!(
        probe.sieht_ganz(&gerd, &k4).await,
        "C: jeder im Chat sieht es"
    );
    let a4 = probe.anhang_im_verlauf(&gerd, &bodo_gerd, &n4).await;
    assert!(a4.get("freigabeFehlt").is_none(), "{a4}");
    probe.modus(&anna, "nurIch").await;
    assert!(!probe.sieht(&gerd, &k4).await, "zurück: wieder zu");

    let _ = (emil, fritz, cleo);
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
