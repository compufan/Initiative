//! Bearbeitete Fassungen (Migration 0113): Herkunft, Weitergabe-Sperre,
//! Mitsperre durch die Besitzerin der Ausgangsdatei, ungeteilte Fassungen in
//! der Sammlung eines Chats und „Bearbeitete Dateien“ – samt Trennung der
//! Instanzen.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, instanzen, MIGRATOR};

const PASSWORT: &str = "richtigespasswort";

struct Probe {
    router: Router,
    state: AppState,
}

#[derive(Clone)]
struct Konto {
    token: String,
    id: String,
}

impl Probe {
    async fn senden(
        &self,
        methode: &str,
        pfad: &str,
        token: Option<&str>,
        instanz: Option<&str>,
        rumpf: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut anfrage = Request::builder().method(methode).uri(pfad);
        if let Some(token) = token {
            anfrage = anfrage.header("authorization", format!("Bearer {token}"));
        }
        if let Some(instanz) = instanz {
            anfrage = anfrage.header(instanzen::KOPF, instanz);
        }
        let anfrage = match rumpf {
            Some(rumpf) => anfrage
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&rumpf).unwrap()))
                .unwrap(),
            None => anfrage.body(Body::empty()).unwrap(),
        };
        let antwort = self.router.clone().oneshot(anfrage).await.unwrap();
        let status = antwort.status();
        let roh = antwort.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&roh).unwrap_or(Value::Null))
    }

    async fn rufen(
        &self,
        methode: &str,
        pfad: &str,
        wer: &Konto,
        rumpf: Option<Value>,
    ) -> (StatusCode, Value) {
        self.senden(methode, pfad, Some(&wer.token), None, rumpf)
            .await
    }

    async fn konto(&self, name: &str, instanz: Option<&str>) -> Konto {
        let (status, rumpf) = self
            .senden(
                "POST",
                "/api/v1/auth/register",
                None,
                instanz,
                Some(json!({
                    "username": name,
                    "displayName": name,
                    "password": PASSWORT,
                    "email": format!("{name}@example.org"),
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "Registrierung {name}: {rumpf}");
        Konto {
            token: rumpf["accessToken"].as_str().unwrap().to_string(),
            id: rumpf["user"]["id"].as_str().unwrap().to_string(),
        }
    }

    /// Hochladen; `extra` landet in der Anlage (z. B. `bearbeitetAus`).
    /// Gibt den Status der Anlage zurück und – wenn sie ging – die Kennung.
    async fn hochladen_mit(
        &self,
        wer: &Konto,
        name: &str,
        instanz: Option<&str>,
        extra: Value,
    ) -> (StatusCode, Option<String>, Value) {
        let mut anlage = json!({
            "kind": "image", "mime": "image/png", "size": png_pixel().len(), "fileName": name,
        });
        for (k, v) in extra.as_object().cloned().unwrap_or_default() {
            anlage[k] = v;
        }
        let (status, upload) = self
            .senden(
                "POST",
                "/api/v1/media/uploads",
                Some(&wer.token),
                instanz,
                Some(anlage),
            )
            .await;
        if status != StatusCode::CREATED {
            return (status, None, upload);
        }
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----initiativemedien";
        let mut rumpf = Vec::new();
        rumpf.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        rumpf.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n")
                .as_bytes(),
        );
        rumpf.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        rumpf.extend_from_slice(&png_pixel());
        rumpf.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let mut anfrage = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", wer.token))
            .header(
                "content-type",
                format!("multipart/form-data; boundary={grenze}"),
            );
        if let Some(instanz) = instanz {
            anfrage = anfrage.header(instanzen::KOPF, instanz);
        }
        let antwort = self
            .router
            .clone()
            .oneshot(anfrage.body(Body::from(rumpf)).unwrap())
            .await
            .unwrap();
        assert_eq!(antwort.status(), StatusCode::OK, "Hochladen {name}");
        (status, Some(kennung), upload)
    }

    async fn bild(&self, wer: &Konto, name: &str) -> String {
        self.hochladen_mit(wer, name, None, json!({}))
            .await
            .1
            .unwrap()
    }

    /// Eine bearbeitete Fassung von `aus` (optional: Editor im Chat `im`).
    async fn bearbeiten(&self, wer: &Konto, aus: &str, im: Option<&str>, name: &str) -> String {
        let mut extra = json!({ "bearbeitetAus": aus });
        if let Some(im) = im {
            extra["bearbeitetIm"] = json!(im);
        }
        let (s, id, r) = self.hochladen_mit(wer, name, None, extra).await;
        assert_eq!(s, StatusCode::CREATED, "Bearbeiten {name}: {r}");
        id.unwrap()
    }

    async fn gruppe(&self, wer: &Konto, titel: &str, mitglieder: &[&Konto]) -> String {
        let ids: Vec<&str> = mitglieder.iter().map(|k| k.id.as_str()).collect();
        let (s, c) = self
            .rufen(
                "POST",
                "/api/v1/conversations",
                wer,
                Some(json!({ "type": "group", "title": titel, "memberIds": ids })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{c}");
        c["id"].as_str().unwrap().to_string()
    }

    async fn senden_bild(&self, wer: &Konto, chat: &str, anhang: &str) {
        let (s, n) = self
            .rufen(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                wer,
                Some(json!({ "type": "image", "attachmentIds": [anhang] })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{n}");
    }

    /// „Im Chat teilen“ – gibt die Kennung der Fassung im Chat zurück.
    async fn im_chat_teilen(&self, wer: &Konto, chat: &str, anhang: &str) -> String {
        let (s, n) = self
            .rufen(
                "POST",
                "/api/v1/media/teilen",
                wer,
                Some(json!({ "ids": [anhang], "conversationId": chat })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{n}");
        n["attachments"][0]["id"].as_str().unwrap().to_string()
    }

    async fn sieht(&self, wer: &Konto, anhang: &str) -> bool {
        self.rufen("GET", &format!("/api/v1/media/{anhang}"), wer, None)
            .await
            .0
            == StatusCode::OK
    }

    async fn schutz(&self, wer: &Konto, anhang: &str, rumpf: Value) {
        let (s, r) = self
            .rufen(
                "PUT",
                &format!("/api/v1/media/{anhang}/schutz"),
                wer,
                Some(rumpf),
            )
            .await;
        assert_eq!(s, StatusCode::NO_CONTENT, "{r}");
    }

    async fn sammlungen(&self, wer: &Konto) -> Vec<Value> {
        let (s, r) = self.rufen("GET", "/api/v1/collections", wer, None).await;
        assert_eq!(s, StatusCode::OK, "{r}");
        r["items"].as_array().cloned().unwrap_or_default()
    }

    /// Kennung und Zahl einer festen Sammlung (`art`, beim Chat: dessen Kennung).
    async fn feste(&self, wer: &Konto, art: &str, chat: Option<&str>) -> (String, i64) {
        let s = self
            .sammlungen(wer)
            .await
            .into_iter()
            .find(|s| s["art"] == art && chat.is_none_or(|c| s["conversationId"] == c))
            .unwrap_or_else(|| panic!("keine Sammlung {art}"));
        (
            s["id"].as_str().unwrap().to_string(),
            s["itemCount"].as_i64().unwrap(),
        )
    }

    async fn eintraege(&self, wer: &Konto, sammlung: &str, anzahl: i64) -> Vec<Value> {
        let mut alle = Vec::new();
        let mut nach: Option<String> = None;
        for _ in 0..50 {
            let uri = match &nach {
                Some(z) => format!("/api/v1/collections/{sammlung}/items?anzahl={anzahl}&nach={z}"),
                None => format!("/api/v1/collections/{sammlung}/items?anzahl={anzahl}"),
            };
            let (s, seite) = self.rufen("GET", &uri, wer, None).await;
            assert_eq!(s, StatusCode::OK, "{seite}");
            alle.extend(seite["items"].as_array().cloned().unwrap_or_default());
            match seite["nextCursor"].as_str() {
                Some(z) => nach = Some(z.replace('+', "%2B").replace(':', "%3A")),
                None => return alle,
            }
        }
        panic!("zu viele Seiten");
    }

    async fn auskunft(&self, wer: &Konto, anhang: &str) -> (StatusCode, Value) {
        self.rufen(
            "GET",
            &format!("/api/v1/media/{anhang}/bearbeitung"),
            wer,
            None,
        )
        .await
    }
}

fn kurz() -> String {
    Uuid::now_v7().simple().to_string()[20..].to_string()
}

fn ids(eintraege: &[Value]) -> Vec<String> {
    eintraege
        .iter()
        .map(|e| e["attachment"]["id"].as_str().unwrap().to_string())
        .collect()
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
    std::env::set_var("ADMIN_PASSWORD", "admin-passwort-fuer-tests");
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::remove_var("MEDIA_KEY");
    std::env::remove_var("MEDIA_AUTH");
    let mut config = Config::from_env().expect("config");
    config.instanzen = true;
    config.local_storage_dir = format!("./.data/bearbeitet-{}", Uuid::now_v7().simple());
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    state.instanzen.alle_hochfahren().await;
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

macro_rules! probe {
    () => {
        match aufbauen().await {
            Some(p) => p,
            None => {
                eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
                return;
            }
        }
    };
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
async fn herkunft_wird_geprueft() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("anna{k}"), None).await;
    let ben = p.konto(&format!("ben{k}"), None).await;
    let cara = p.konto(&format!("cara{k}"), None).await;
    let dora = p.konto(&format!("dora{k}"), None).await;
    let chat = p.gruppe(&anna, "Ausflug", &[&ben]).await;
    let fremder_chat = p.gruppe(&cara, "Anderswo", &[&dora]).await;
    let foto = p.bild(&anna, "Berg.png").await;
    p.senden_bild(&anna, &chat, &foto).await;

    // Wer das Bild nicht sieht, kann daraus keine Fassung machen – und
    // erfährt nicht, ob es das Bild gibt.
    let (s, _, _) = p
        .hochladen_mit(&cara, "x.png", None, json!({ "bearbeitetAus": foto }))
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _, _) = p
        .hochladen_mit(
            &cara,
            "x.png",
            None,
            json!({ "bearbeitetAus": Uuid::now_v7() }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    // Ein Chat, in dem man nicht ist, gilt nicht – und ohne Herkunft schon gar nicht.
    let (s, _, _) = p
        .hochladen_mit(
            &ben,
            "x.png",
            None,
            json!({ "bearbeitetAus": foto, "bearbeitetIm": fremder_chat }),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _, _) = p
        .hochladen_mit(&ben, "x.png", None, json!({ "bearbeitetIm": chat }))
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Ben bearbeitet – die Fassung gehört ihm und nennt ihre Herkunft.
    let fassung = p
        .bearbeiten(&ben, &foto, Some(&chat), "Berg hell.png")
        .await;
    let (s, a) = p.auskunft(&ben, &fassung).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["quelle"]["sichtbar"], true);
    assert_eq!(a["quelle"]["anhang"]["fileName"], "Berg.png");
    assert_eq!(a["quelle"]["mitgesperrt"], false);
    let eigentum: Option<Uuid> =
        sqlx::query_scalar("select besitzer_id from attachments where id = $1")
            .bind(Uuid::parse_str(&fassung).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(eigentum.unwrap().to_string(), ben.id);

    // Weiter bearbeitet: dieselbe Gruppe (Anfang der Kette = Annas Foto).
    let weiter = p
        .bearbeiten(&ben, &fassung, None, "Berg hell kalt.png")
        .await;
    let stamm: Uuid =
        sqlx::query_scalar("select stamm from datei_bearbeitung where wurzel_id = $1")
            .bind(Uuid::parse_str(&weiter).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(stamm.to_string(), foto);

    // Anna sieht an ihrem Foto die Fassung nicht, die nur Ben hat – aber dass
    // es zwei gibt (es ist ihr Bild). Cara bekommt gar nichts.
    let (s, a) = p.auskunft(&anna, &foto).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["versionen"].as_array().unwrap().len(), 0);
    assert_eq!(a["weitere"], 2);
    assert_eq!(a["darfBearbeiten"], true);
    let (s, a) = p.auskunft(&ben, &foto).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(a["versionen"].as_array().unwrap().len(), 2);
    assert_eq!(a["weitere"], 0, "nur die Besitzerin erfährt den Rest");
    assert_eq!(p.auskunft(&cara, &foto).await.0, StatusCode::NOT_FOUND);

    // Teilt Ben die Fassung im Chat, erbt die Fassung im Chat die Herkunft
    // und Anna sieht sie an ihrem Foto.
    let geteilt = p.im_chat_teilen(&ben, &chat, &fassung).await;
    let aus: Option<Uuid> =
        sqlx::query_scalar("select bearbeitet_aus from attachments where id = $1")
            .bind(Uuid::parse_str(&geteilt).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(aus.unwrap().to_string(), foto);
    let (_, a) = p.auskunft(&anna, &foto).await;
    assert_eq!(a["versionen"].as_array().unwrap().len(), 1);
    assert_eq!(a["versionen"][0]["vonName"], format!("ben{k}"));
    assert_eq!(a["weitere"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn weitergabe_sperre_verbietet_bearbeiten() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("wanna{k}"), None).await;
    let ben = p.konto(&format!("wben{k}"), None).await;
    let chat = p.gruppe(&anna, "Verein", &[&ben]).await;
    let foto = p.bild(&anna, "Plakat.png").await;
    p.senden_bild(&anna, &chat, &foto).await;
    p.schutz(&anna, &foto, json!({ "weitergabe": "niemand" }))
        .await;

    let (s, _, r) = p
        .hochladen_mit(
            &ben,
            "Plakat neu.png",
            None,
            json!({ "bearbeitetAus": foto }),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{r}");
    let (_, a) = p.auskunft(&ben, &foto).await;
    assert_eq!(a["darfBearbeiten"], false);
    assert!(a["grund"].as_str().unwrap().contains("Weitergeben"));
    // Die Besitzerin selbst darf weiter bearbeiten.
    p.bearbeiten(&anna, &foto, None, "Plakat eigen.png").await;
    // Und wieder frei: Ben darf.
    p.schutz(&anna, &foto, json!({ "weitergabe": "alle" }))
        .await;
    p.bearbeiten(&ben, &foto, None, "Plakat neu.png").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn ueberall_sperren_sperrt_fremde_fassungen() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("sanna{k}"), None).await;
    let ben = p.konto(&format!("sben{k}"), None).await;
    let cara = p.konto(&format!("scara{k}"), None).await;
    let chat = p.gruppe(&anna, "Familie", &[&ben, &cara]).await;
    let foto = p.bild(&anna, "Oma.png").await;
    p.senden_bild(&anna, &chat, &foto).await;
    let eigenes = p.bild(&ben, "Bens Hund.png").await;
    p.senden_bild(&ben, &chat, &eigenes).await;
    let annas_fassung = p.bearbeiten(&anna, &foto, None, "Oma eigen.png").await;
    let fassung = p.bearbeiten(&ben, &foto, Some(&chat), "Oma s-w.png").await;
    let im_chat = p.im_chat_teilen(&ben, &chat, &fassung).await;
    assert!(p.sieht(&cara, &im_chat).await);
    assert!(p.sieht(&ben, &fassung).await);

    // Anna sperrt ihr Foto überall: Bens Fassung ist mitgesperrt – für alle
    // ausser Ben. Bens eigenes Bild und Annas eigene Fassung bleiben frei.
    p.schutz(&anna, &foto, json!({ "gesperrt": true })).await;
    assert!(
        !p.sieht(&cara, &im_chat).await,
        "Cara sieht die Fassung nicht mehr"
    );
    assert!(!p.sieht(&anna, &im_chat).await, "auch Anna nicht");
    assert!(p.sieht(&ben, &fassung).await, "Ben behält seine Fassung");
    assert!(p.sieht(&ben, &im_chat).await);
    assert!(p.sieht(&cara, &eigenes).await, "Bens Original bleibt frei");
    assert!(p.sieht(&anna, &annas_fassung).await);
    let (_, a) = p.auskunft(&ben, &fassung).await;
    assert_eq!(a["quelle"]["mitgesperrt"], true);
    assert_eq!(a["quelle"]["sichtbar"], false);
    // Im Verlauf steht für Cara nur noch der Platzhalter.
    let (_, verlauf) = p
        .rufen(
            "GET",
            &format!("/api/v1/conversations/{chat}/messages"),
            &cara,
            None,
        )
        .await;
    let blase = verlauf["items"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| m["attachments"].as_array().cloned().unwrap_or_default())
        .find(|a| a["id"] == im_chat.as_str())
        .unwrap();
    assert_eq!(blase["freigabeFehlt"], true, "{blase}");

    // Entsperrt: wieder offen.
    p.schutz(&anna, &foto, json!({ "gesperrt": false })).await;
    assert!(p.sieht(&cara, &im_chat).await);

    // Überall gelöscht: Die Fassung bleibt gesperrt, obwohl es das Foto nicht
    // mehr gibt.
    let (s, r) = p
        .rufen(
            "DELETE",
            &format!("/api/v1/media/{foto}/ueberall"),
            &anna,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{r}");
    assert!(!p.sieht(&cara, &im_chat).await);
    assert!(p.sieht(&ben, &fassung).await);
    assert!(p.sieht(&cara, &eigenes).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn ungeteilte_fassung_nur_bei_der_bearbeiterin() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("uanna{k}"), None).await;
    let ben = p.konto(&format!("uben{k}"), None).await;
    let chat = p.gruppe(&anna, "Chor", &[&ben]).await;
    let foto = p.bild(&anna, "Probe.png").await;
    p.senden_bild(&anna, &chat, &foto).await;
    let (sammlung, zahl_vorher) = p.feste(&ben, "chat", Some(&chat)).await;
    assert_eq!(zahl_vorher, 1);

    let fassung = p.bearbeiten(&ben, &foto, Some(&chat), "Probe zu.png").await;
    // Ben: in der Chat-Sammlung, markiert „nicht geteilt“, gezählt.
    let bei_ben = p.eintraege(&ben, &sammlung, 200).await;
    let eintrag = bei_ben
        .iter()
        .find(|e| e["attachment"]["id"] == fassung.as_str())
        .expect("Ben sieht seine Fassung");
    assert_eq!(eintrag["attachment"]["imChatGeteilt"], false);
    assert_eq!(eintrag["attachment"]["bearbeitetAus"], foto.as_str());
    assert_eq!(p.feste(&ben, "chat", Some(&chat)).await.1, 2);
    // Annas Foto in der Sammlung trägt keine Markierung.
    let original = bei_ben
        .iter()
        .find(|e| e["attachment"]["id"] == foto.as_str())
        .unwrap();
    assert!(original["attachment"].get("imChatGeteilt").is_none());
    // Seitenweise kommt jede Datei genau einmal.
    let seitenweise = p.eintraege(&ben, &sammlung, 1).await;
    assert_eq!(ids(&seitenweise).len(), 2);
    // Anna: nichts davon, auch nicht die Datei selbst.
    let bei_anna = p.eintraege(&anna, &sammlung, 200).await;
    assert_eq!(ids(&bei_anna), vec![foto.clone()]);
    assert_eq!(p.feste(&anna, "chat", Some(&chat)).await.1, 1);
    assert!(!p.sieht(&anna, &fassung).await);
    // In „Meine Uploads“ steht sie bei Ben, obwohl sie nirgends liegt.
    let (uploads, _) = p.feste(&ben, "eigene", None).await;
    assert!(ids(&p.eintraege(&ben, &uploads, 200).await).contains(&fassung));

    // „Im Chat teilen“: jetzt sehen es alle, markiert „im Chat geteilt“.
    let im_chat = p.im_chat_teilen(&ben, &chat, &fassung).await;
    for wer in [&ben, &anna] {
        let liste = p.eintraege(wer, &sammlung, 200).await;
        assert_eq!(liste.len(), 2, "{liste:?}");
        let e = liste
            .iter()
            .find(|e| e["attachment"]["id"] == im_chat.as_str())
            .expect("die Fassung im Chat");
        assert_eq!(e["attachment"]["imChatGeteilt"], true);
        assert_eq!(p.feste(wer, "chat", Some(&chat)).await.1, 2);
    }
    assert!(p.sieht(&anna, &im_chat).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn bearbeitete_dateien_in_gruppen() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("ganna{k}"), None).await;
    let ben = p.konto(&format!("gben{k}"), None).await;
    let chat = p.gruppe(&anna, "Fotos", &[&ben]).await;
    let berg = p.bild(&anna, "Berg.png").await;
    p.senden_bild(&anna, &chat, &berg).await;
    let see = p.bild(&ben, "See.png").await;

    let b1 = p.bearbeiten(&ben, &berg, Some(&chat), "Berg 1.png").await;
    let b2 = p.bearbeiten(&ben, &berg, Some(&chat), "Berg 2.png").await;
    let b3 = p.bearbeiten(&ben, &b1, None, "Berg 1 weiter.png").await;
    // Annas eigene Fassung gehört in IHRE Sammlung, nicht in Bens.
    let a1 = p.bearbeiten(&anna, &berg, None, "Berg Anna.png").await;
    let s1 = p.bearbeiten(&ben, &see, None, "See 1.png").await;

    let (sammlung, zahl) = p.feste(&ben, "bearbeitet", None).await;
    assert_eq!(zahl, 2 + 4, "zwei Ausgangsdateien, vier Fassungen");
    let liste = p.eintraege(&ben, &sammlung, 200).await;
    // Neueste Gruppe zuerst (See), darin die Ausgangsdatei vorn.
    assert_eq!(
        ids(&liste),
        vec![
            see.clone(),
            s1.clone(),
            berg.clone(),
            b1.clone(),
            b2.clone(),
            b3.clone()
        ]
    );
    assert_eq!(liste[0]["attachment"]["bearbeitungRolle"], "quelle");
    assert_eq!(liste[1]["attachment"]["bearbeitungRolle"], "version");
    assert_eq!(liste[2]["attachment"]["bearbeitungGruppe"], berg.as_str());
    assert_eq!(liste[5]["attachment"]["bearbeitungGruppe"], berg.as_str());
    assert!(!ids(&liste).contains(&a1));
    let (anna_sammlung, anna_zahl) = p.feste(&anna, "bearbeitet", None).await;
    assert_eq!(anna_zahl, 2);
    assert_eq!(
        ids(&p.eintraege(&anna, &anna_sammlung, 200).await),
        vec![berg.clone(), a1.clone()]
    );

    // Seiten bestehen aus ganzen Gruppen: bei zwei je Seite erst „See“
    // (zwei), dann „Berg“ (vier – eine Gruppe wird nie geteilt).
    let (_, erste) = p
        .rufen(
            "GET",
            &format!("/api/v1/collections/{sammlung}/items?anzahl=2"),
            &ben,
            None,
        )
        .await;
    assert_eq!(erste["items"].as_array().unwrap().len(), 2);
    assert!(erste["nextCursor"].is_string());
    assert_eq!(ids(&p.eintraege(&ben, &sammlung, 2).await), ids(&liste));

    // Fest: nichts von Hand hinein, kein Umbenennen, kein Löschen.
    let (s, r) = p
        .rufen(
            "POST",
            &format!("/api/v1/collections/{sammlung}/items"),
            &ben,
            Some(json!({ "attachmentId": see })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{r}");
    let (s, _) = p
        .rufen(
            "PATCH",
            &format!("/api/v1/collections/{sammlung}"),
            &ben,
            Some(json!({ "name": "Anders" })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = p
        .rufen(
            "DELETE",
            &format!("/api/v1/collections/{sammlung}"),
            &ben,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Anna kommt an Bens Sammlung nicht heran.
    let (s, _) = p
        .rufen(
            "GET",
            &format!("/api/v1/collections/{sammlung}/items"),
            &anna,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Ben verlässt den Chat: Annas Berg wird zum 🔒 ohne Namen.
    let (s, r) = p
        .rufen(
            "DELETE",
            &format!("/api/v1/conversations/{chat}/members/{}", ben.id),
            &ben,
            None,
        )
        .await;
    assert!(s.is_success(), "{s} {r}");
    let liste = p.eintraege(&ben, &sammlung, 200).await;
    let quelle = &liste[2]["attachment"];
    assert_eq!(quelle["id"], berg.as_str());
    assert_eq!(quelle["freigabeFehlt"], true);
    assert!(quelle.get("fileName").is_none_or(|n| n.is_null()));
    assert!(quelle.get("previewDataUrl").is_none_or(|n| n.is_null()));
    assert_eq!(p.feste(&ben, "bearbeitet", None).await.1, 6);
    // Die eigenen Fassungen bleiben sichtbar.
    assert!(p.sieht(&ben, &b1).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn andere_instanz_bleibt_getrennt() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("ianna{k}"), None).await;
    let foto = p.bild(&anna, "Hier.png").await;
    p.bearbeiten(&anna, &foto, None, "Hier hell.png").await;

    let slug = format!("b{k}");
    p.state
        .instanzen
        .anlegen(&slug, "Instanz B", anna.id.parse().unwrap(), None)
        .await
        .expect("anlegen");
    let dora = p.konto(&format!("dora{k}"), Some(&slug)).await;
    // Annas Foto gibt es in B nicht – auch nicht als Ausgangsdatei.
    let (s, _, _) = p
        .hochladen_mit(
            &dora,
            "Dort.png",
            Some(&slug),
            json!({ "bearbeitetAus": foto }),
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, sammlungen) = p
        .senden(
            "GET",
            "/api/v1/collections",
            Some(&dora.token),
            Some(&slug),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let bearbeitet = sammlungen["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["art"] == "bearbeitet")
        .expect("Doras eigene „Bearbeitete Dateien“")
        .clone();
    assert_eq!(bearbeitet["itemCount"], 0);
    assert_eq!(bearbeitet["name"], "Bearbeitete Dateien");
}
