//! Dateisuche über alle Sammlungen (`GET/POST /dateien/suche`, Migration 0112).
//!
//! Vor allem, was NICHT gefunden werden darf: Dateien aus Sammlungen ohne
//! Zugriff, aus Chats, in denen man nicht (mehr) ist, gesperrte oder
//! ausgeschlossene Dateien, fremde Verweise ohne Freigabe (🔒), Dateien einer
//! anderen Instanz. Dazu Wortteile, Umlaute in beide Richtungen, UND,
//! Zeitraum nach Aufnahme- bzw. Hochladedatum, Art, Blättern und die blinde
//! Suche für verschlüsselte Dateien.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, instanzen, suche_token, MIGRATOR};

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

    async fn hochladen(
        &self,
        wer: &Konto,
        kind: &str,
        mime: &str,
        name: &str,
        bytes: &[u8],
    ) -> String {
        let (status, upload) = self
            .rufen(
                "POST",
                "/api/v1/media/uploads",
                wer,
                Some(json!({ "kind": kind, "mime": mime, "size": bytes.len(), "fileName": name })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----initiativemedien";
        let mut rumpf = Vec::new();
        rumpf.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        rumpf.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n")
                .as_bytes(),
        );
        rumpf.extend_from_slice(format!("Content-Type: {mime}\r\n\r\n").as_bytes());
        rumpf.extend_from_slice(bytes);
        rumpf.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let anfrage = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", wer.token))
            .header(
                "content-type",
                format!("multipart/form-data; boundary={grenze}"),
            )
            .body(Body::from(rumpf))
            .unwrap();
        let antwort = self.router.clone().oneshot(anfrage).await.unwrap();
        assert_eq!(antwort.status(), StatusCode::OK, "Hochladen {name}");
        kennung
    }

    async fn bild(&self, wer: &Konto, name: &str) -> String {
        self.hochladen(wer, "image", "image/png", name, &png_pixel())
            .await
    }

    async fn sammlung(&self, wer: &Konto, name: &str) -> String {
        let (s, c) = self
            .rufen(
                "POST",
                "/api/v1/collections",
                wer,
                Some(json!({ "name": name })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{c}");
        c["id"].as_str().unwrap().to_string()
    }

    async fn ablegen(&self, wer: &Konto, sammlung: &str, anhang: &str) -> StatusCode {
        self.rufen(
            "POST",
            &format!("/api/v1/collections/{sammlung}/items"),
            wer,
            Some(json!({ "attachmentId": anhang })),
        )
        .await
        .0
    }

    async fn teilen_mit(&self, wer: &Konto, sammlung: &str, mit: &Konto) {
        let (s, r) = self
            .rufen(
                "POST",
                &format!("/api/v1/collections/{sammlung}/grants"),
                wer,
                Some(json!({ "userId": mit.id, "level": "view" })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{r}");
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

    async fn senden_bild(&self, wer: &Konto, chat: &str, anhang: &str, text: &str) {
        let (s, n) = self
            .rufen(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                wer,
                Some(json!({ "type": "image", "body": text, "attachmentIds": [anhang] })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{n}");
    }

    async fn suche(&self, wer: &Konto, abfrage: &str) -> Value {
        let (s, r) = self
            .rufen(
                "GET",
                &format!("/api/v1/dateien/suche?{abfrage}"),
                wer,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{abfrage}: {r}");
        r
    }

    /// Die gefundenen Dateinamen, sortiert.
    async fn namen(&self, wer: &Konto, abfrage: &str) -> Vec<String> {
        let mut n = namen_aus(&self.suche(wer, abfrage).await);
        n.sort();
        n
    }

    async fn sql(&self, text: &str, id: &str) {
        sqlx::query(text)
            .bind(Uuid::parse_str(id).unwrap())
            .execute(&self.state.pool)
            .await
            .unwrap();
    }
}

fn namen_aus(seite: &Value) -> Vec<String> {
    seite["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| {
            t["attachment"]["fileName"]
                .as_str()
                .unwrap_or("?")
                .to_string()
        })
        .collect()
}

fn q(text: &str) -> String {
    format!("q={}", urlencoding::encode(text))
}

fn kurz() -> String {
    Uuid::now_v7().simple().to_string()[20..].to_string()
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
    config.local_storage_dir = format!("./.data/dateisuche-{}", Uuid::now_v7().simple());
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

/// Ein JPEG mit EXIF `DateTimeOriginal` (Motorola-Reihenfolge, ohne Versatz).
fn jpeg_mit_datum(datum: &str) -> Vec<u8> {
    let mut wert = datum.as_bytes().to_vec();
    wert.push(0);
    let mut t = Vec::new();
    t.extend_from_slice(b"MM\x00\x2a\x00\x00\x00\x08");
    // IFD0: ein Eintrag, der Zeiger auf die Exif-IFD bei 26.
    t.extend_from_slice(&[0, 1, 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0]);
    // Exif-IFD bei 26: DateTimeOriginal (ASCII) bei 44.
    t.extend_from_slice(&[0, 1, 0x90, 0x03, 0, 2]);
    t.extend_from_slice(&(wert.len() as u32).to_be_bytes());
    t.extend_from_slice(&44u32.to_be_bytes());
    t.extend_from_slice(&[0, 0, 0, 0]);
    t.extend_from_slice(&wert);
    let mut inhalt = b"Exif\0\0".to_vec();
    inhalt.extend_from_slice(&t);
    let mut b = vec![0xFF, 0xD8, 0xFF, 0xE1];
    b.extend_from_slice(&((inhalt.len() + 2) as u16).to_be_bytes());
    b.extend_from_slice(&inhalt);
    b.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x02, 0xFF, 0xD9]);
    b
}

/// HMAC wie auf dem Gerät (`blindToken`, `lib/e2e/krypto.ts`).
fn blind(schluessel: &[u8], token: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(schluessel).unwrap();
    mac.update(token.as_bytes());
    hex::encode(&mac.finalize().into_bytes()[..16])
}

/// Die blinde Anfrage wie `blindeAnfrageFuer` auf dem Gerät, aufgefüllt.
fn blinde_anfrage(schluessel: &[u8], text: &str) -> Value {
    let begriffe = suche_token::anfrage(text);
    let mut saetze: Vec<Value> = Vec::new();
    for (b, begriff) in begriffe.iter().enumerate() {
        let anfang: String = begriff
            .wort
            .chars()
            .take(suche_token::MAX_PRAEFIX)
            .collect();
        saetze.push(json!({
            "b": b,
            "w": blind(schluessel, &format!("w:{}", begriff.wort)),
            "p": blind(schluessel, &format!("p:{anfang}")),
            "f": begriff.pflicht.iter().map(|t| blind(schluessel, t)).collect::<Vec<_>>(),
        }));
    }
    let mut n = 0u32;
    while saetze.len() % 16 != 0 {
        n += 1;
        saetze.push(
            json!({ "b": 0, "w": format!("{n:032x}"), "p": format!("{:032x}", n + 1000),
                            "f": [format!("{:032x}", n + 2000)] }),
        );
    }
    let laengster = begriffe
        .iter()
        .enumerate()
        .max_by_key(|(_, b)| b.wort.chars().count())
        .map(|(i, _)| i)
        .unwrap_or(0);
    json!({ "begriffe": begriffe.len(), "laengster": laengster, "blind": saetze })
}

#[tokio::test(flavor = "multi_thread")]
async fn findet_ueber_alle_sammlungen_nur_was_man_oeffnen_darf() {
    let p = probe!();
    let k = kurz();
    let alice = p.konto(&format!("alice{k}"), None).await;
    let bob = p.konto(&format!("bob{k}"), None).await;
    let carol = p.konto(&format!("carol{k}"), None).await;

    // Alice: „Urlaub Lettland“ (mit Bob geteilt) und „Familie“ (privat).
    let urlaub = p.sammlung(&alice, &format!("Urlaub Lettland {k}")).await;
    p.teilen_mit(&alice, &urlaub, &bob).await;
    let familie = p.sammlung(&alice, "Familie").await;
    let hut = p.bild(&alice, &format!("Grüner Hut {k}.png")).await;
    assert_eq!(p.ablegen(&alice, &urlaub, &hut).await, StatusCode::CREATED);
    let fest = p.bild(&alice, &format!("Straßenfest {k}.png")).await;
    assert_eq!(
        p.ablegen(&alice, &familie, &fest).await,
        StatusCode::CREATED
    );
    // Bob: eigene Sammlung.
    let belege = p.sammlung(&bob, "Belege").await;
    let rechnung = p.bild(&bob, &format!("Hutmacher Rechnung {k}.png")).await;
    assert_eq!(
        p.ablegen(&bob, &belege, &rechnung).await,
        StatusCode::CREATED
    );
    // Ein Chat: Alice schickt ein Foto, der Hut steht nur im Text.
    let chat = p.gruppe(&alice, "Wandergruppe", &[&bob]).await;
    let gipfel = p.bild(&alice, &format!("Gipfel {k}.png")).await;
    p.senden_bild(&alice, &chat, &gipfel, &format!("Aussicht mit Hut {k}"))
        .await;

    // Über alle Sammlungen: geteilte, eigene und Chat (Text der Nachricht).
    let gefunden = p.suche(&bob, &q(&format!("hut {k}"))).await;
    let mut namen = namen_aus(&gefunden);
    namen.sort();
    assert_eq!(
        namen,
        vec![
            format!("Gipfel {k}.png"),
            format!("Grüner Hut {k}.png"),
            format!("Hutmacher Rechnung {k}.png"),
        ],
        "Familie ist nicht geteilt: {gefunden}"
    );
    // Ganzes Wort vor Wortanfang: „Hut“ schlägt „Hutmacher“.
    let erste = &gefunden["items"][0];
    assert!(erste["attachment"]["fileName"]
        .as_str()
        .unwrap()
        .starts_with("G"));
    let rechnung_treffer = gefunden["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["attachment"]["id"] == rechnung.as_str())
        .unwrap();
    assert!(rechnung_treffer["punkte"].as_i64() < erste["punkte"].as_i64());
    // Die Sammlungen am Treffer: nur sichtbare, mit Namen wie für Bob.
    let am_hut = gefunden["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["attachment"]["id"] == hut.as_str())
        .unwrap();
    let orte: Vec<&str> = am_hut["sammlungen"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    assert_eq!(orte, vec![format!("Urlaub Lettland {k}").as_str()]);
    assert_eq!(am_hut["datumArt"], "hochgeladen");
    assert!(gefunden["personen"].as_array().unwrap().len() >= 2);

    // Wer hochgeladen hat, trifft nicht mit – der Name kommt als Filter.
    let nach_name = p.suche(&bob, &q(&format!("alice{k}"))).await;
    assert_eq!(
        nach_name["items"].as_array().unwrap().len(),
        0,
        "{nach_name}"
    );
    assert_eq!(
        nach_name["hochlader"],
        json!([{ "id": alice.id, "rest": "" }])
    );
    let mut von_alice = p.namen(&bob, &format!("q=&person={}", alice.id)).await;
    von_alice.sort();
    assert!(
        von_alice.contains(&format!("Gipfel {k}.png")),
        "{von_alice:?}"
    );
    // In der Sammlung des Chats: mit der Nachricht zum Springen.
    let (_, ort) = p
        .rufen(
            "GET",
            &format!("/api/v1/conversations/{chat}/sammlung"),
            &bob,
            None,
        )
        .await;
    let im_chat = p
        .suche(
            &bob,
            &format!("{}&sammlung={}", q("gipfel"), ort["id"].as_str().unwrap()),
        )
        .await;
    assert!(im_chat["items"][0]["nachrichtId"].is_string(), "{im_chat}");

    // Wortteile, Umlaute in beide Richtungen, ß.
    assert_eq!(
        p.namen(&bob, &q(&format!("hutm {k}"))).await,
        vec![format!("Hutmacher Rechnung {k}.png")]
    );
    assert_eq!(
        p.namen(&bob, &q(&format!("gruener {k}"))).await,
        vec![format!("Grüner Hut {k}.png")]
    );
    assert_eq!(
        p.namen(&alice, &q(&format!("strassen {k}"))).await,
        vec![format!("Straßenfest {k}.png")]
    );
    assert_eq!(
        p.namen(&alice, &q(&format!("STRASSENFEST {k}"))).await,
        p.namen(&alice, &q(&format!("straßenf {k}"))).await
    );
    // UND: jedes Wort muss treffen – irgendwo (Name der Sammlung zählt).
    assert_eq!(
        p.namen(&bob, &q(&format!("grüner lettland {k}"))).await,
        vec![format!("Grüner Hut {k}.png")]
    );
    assert!(p
        .namen(&bob, &q(&format!("grüner rechnung {k}")))
        .await
        .is_empty());
    // Der Filter „Hochgeladen von“ – mit und ohne weiteres Wort.
    assert_eq!(
        p.namen(&bob, &format!("{}&person={}", q("gipfel"), alice.id))
            .await,
        vec![format!("Gipfel {k}.png")]
    );
    assert_eq!(
        p.namen(&bob, &format!("q=&person={}", alice.id)).await,
        vec![format!("Gipfel {k}.png"), format!("Grüner Hut {k}.png")],
        "Alices Familie bleibt draussen"
    );
    // Wer nirgends dabei ist, findet nichts davon.
    assert!(p.namen(&carol, &q(&format!("hut {k}"))).await.is_empty());
    let fremd = p.suche(&carol, &q(&format!("alice{k}"))).await;
    assert!(fremd["items"].as_array().unwrap().is_empty());
    assert!(fremd["hochlader"].is_null(), "{fremd}");

    // 🔒 Ein fremder Verweis ohne Freigabe: Bob teilt Carols Bild in den
    // Chat – Alice sieht dort nur einen Platzhalter, die Suche nichts.
    let geheim_sammlung = p.sammlung(&carol, "Privat").await;
    let carol_bild = p.bild(&carol, &format!("Hutschachtel {k}.png")).await;
    assert_eq!(
        p.ablegen(&carol, &geheim_sammlung, &carol_bild).await,
        StatusCode::CREATED
    );
    p.teilen_mit(&carol, &geheim_sammlung, &bob).await;
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/media/teilen",
            &bob,
            Some(json!({ "ids": [carol_bild], "conversationId": chat })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(
        !p.namen(&alice, &q(&format!("hutschachtel {k}")))
            .await
            .iter()
            .any(|n| n.contains("Hutschachtel")),
        "Ohne Freigabe kein Name über die Suche"
    );
    assert_eq!(
        p.namen(&bob, &q(&format!("hutschachtel {k}"))).await,
        vec![format!("Hutschachtel {k}.png")],
        "Bob darf es sehen"
    );

    // Ausgeschlossen (Dateischutz): Alice nimmt Bob den Hut.
    let (s, r) = p
        .rufen(
            "PUT",
            &format!("/api/v1/media/{hut}/schutz/personen/{}", bob.id),
            &alice,
            Some(json!({ "sehenVerwehrt": true })),
        )
        .await;
    assert!(s.is_success(), "{s}: {r}");
    assert!(p.namen(&bob, &q(&format!("grüner {k}"))).await.is_empty());
    assert_eq!(
        p.namen(&alice, &q(&format!("grüner {k}"))).await,
        vec![format!("Grüner Hut {k}.png")],
        "Die Besitzerin findet ihre Datei weiter"
    );
    // Gesperrt: ganz weg für alle anderen.
    p.sql(
        "insert into datei_schutz (wurzel_id, besitzer_id, gesperrt)
         select wurzel_id, besitzer_id, true from attachments where id = $1
         on conflict (wurzel_id) do update set gesperrt = true",
        &gipfel,
    )
    .await;
    assert!(p.namen(&bob, &q(&format!("gipfel {k}"))).await.is_empty());

    // Aus dem Chat ausgetreten: auch der Text der Nachricht findet nichts mehr.
    p.sql(
        "update datei_schutz set gesperrt = false
          where wurzel_id = (select wurzel_id from attachments where id = $1)",
        &gipfel,
    )
    .await;
    assert_eq!(
        p.namen(&bob, &q(&format!("aussicht {k}"))).await,
        vec![format!("Gipfel {k}.png")]
    );
    let (s, _) = p
        .rufen(
            "DELETE",
            &format!("/api/v1/conversations/{chat}/members/{}", bob.id),
            &bob,
            None,
        )
        .await;
    assert!(s.is_success(), "Austreten: {s}");
    assert!(p.namen(&bob, &q(&format!("aussicht {k}"))).await.is_empty());

    // Ohne Begriff und ohne Filter: keine Suche.
    assert!(p.namen(&alice, "q=").await.is_empty());
    let (s, _) = p
        .rufen("GET", "/api/v1/dateien/suche?arten=exe", &alice, None)
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test(flavor = "multi_thread")]
async fn zeitraum_art_und_blaettern() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("anna{k}"), None).await;
    let reise = p.sammlung(&anna, &format!("Reise {k}")).await;

    // Fünf Bilder einer Serie, dazu ein PDF.
    let mut serie = Vec::new();
    for i in 0..5 {
        let id = p.bild(&anna, &format!("Serie {k} {i}.png")).await;
        assert_eq!(p.ablegen(&anna, &reise, &id).await, StatusCode::CREATED);
        serie.push(id);
    }
    let pdf = p
        .hochladen(
            &anna,
            "file",
            "application/pdf",
            &format!("Serie {k} Bericht.pdf"),
            b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n",
        )
        .await;
    assert_eq!(p.ablegen(&anna, &reise, &pdf).await, StatusCode::CREATED);

    // Blättern: je zwei, keine doppelt, keine fehlt.
    let mut gesehen = Vec::new();
    let mut cursor: Option<String> = None;
    let mut seiten = 0;
    loop {
        let mut abfrage = format!("{}&limit=2", q(&format!("serie {k}")));
        if let Some(c) = &cursor {
            abfrage.push_str(&format!("&cursor={}", urlencoding::encode(c)));
        }
        let seite = p.suche(&anna, &abfrage).await;
        seiten += 1;
        for t in seite["items"].as_array().unwrap() {
            gesehen.push(t["attachment"]["id"].as_str().unwrap().to_string());
        }
        match seite["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => break,
        }
        assert!(seiten < 10, "endlos");
    }
    assert_eq!(seiten, 3);
    let mut erwartet = serie.clone();
    erwartet.push(pdf.clone());
    erwartet.sort();
    gesehen.sort();
    assert_eq!(gesehen, erwartet);

    // Art: nur Dokumente bzw. nur Bilder.
    assert_eq!(
        p.namen(&anna, &format!("{}&arten=file", q(&format!("serie {k}"))))
            .await,
        vec![format!("Serie {k} Bericht.pdf")]
    );
    assert_eq!(
        p.namen(&anna, &format!("{}&arten=image", q(&format!("serie {k}"))))
            .await
            .len(),
        5
    );
    assert!(p
        .namen(&anna, &format!("{}&arten=video", q(&format!("serie {k}"))))
        .await
        .is_empty());

    // Zeitraum: Bild 0 entstand im Dezember 2025 (Aufnahmedatum vor
    // Hochladedatum), die übrigen sind von heute.
    p.sql(
        "update attachments set aufgenommen_at = '2025-12-24T17:30:00Z' where id = $1",
        &serie[0],
    )
    .await;
    let dezember = "von=2025-12-01T00:00:00Z&bis=2026-01-01T00:00:00Z";
    let seite = p
        .suche(&anna, &format!("{}&{dezember}", q(&format!("serie {k}"))))
        .await;
    assert_eq!(namen_aus(&seite), vec![format!("Serie {k} 0.png")]);
    assert_eq!(seite["items"][0]["datumArt"], "aufgenommen");
    assert_eq!(
        seite["items"][0]["datum"].as_str().unwrap(),
        "2025-12-24T17:30:00Z"
    );
    // Welches Datum zählt, ist wählbar.
    let frage = |datum: &str| format!("{}&{dezember}&datum={datum}", q(&format!("serie {k}")));
    assert_eq!(p.namen(&anna, &frage("hochgeladen")).await.len(), 0);
    assert_eq!(p.namen(&anna, &frage("aufgenommen")).await.len(), 1);
    assert_eq!(p.namen(&anna, &frage("beide")).await.len(), 1);
    // Bild 0 wurde heute hochgeladen: zählt bei „hochgeladen“ und „beide“ ab gestern.
    let ab = urlencoding::encode(&(chrono::Utc::now() - chrono::Duration::days(1)).to_rfc3339())
        .into_owned();
    for (datum, anzahl) in [
        ("auto", 5),
        ("aufgenommen", 0),
        ("hochgeladen", 6),
        ("beide", 6),
    ] {
        let n = p
            .namen(
                &anna,
                &format!("{}&von={ab}&datum={datum}", q(&format!("serie {k}"))),
            )
            .await;
        assert_eq!(n.len(), anzahl, "{datum}: {n:?}");
    }
    // Nur ein Zeitraum, ohne Begriff, geht auch.
    let heute = chrono::Utc::now();
    let ab_gestern = format!(
        "von={}",
        urlencoding::encode(&(heute - chrono::Duration::days(1)).to_rfc3339())
    );
    let jetzt = p.namen(&anna, &ab_gestern).await;
    assert_eq!(jetzt.len(), 5, "{jetzt:?}");
    assert!(!jetzt.contains(&format!("Serie {k} 0.png")));
    let (s, _) = p
        .rufen(
            "GET",
            "/api/v1/dateien/suche?von=2026-01-01T00:00:00Z&bis=2025-01-01T00:00:00Z",
            &anna,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Aufnahmedatum vom Gerät beim Hochladen …
    let (s, r) = p
        .rufen(
            "POST",
            &format!("/api/v1/media/uploads/{}/complete", serie[1]),
            &anna,
            Some(json!({ "aufgenommenAt": "2024-07-15T10:00:00Z" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let sommer = "von=2024-06-01T00:00:00Z&bis=2024-09-01T00:00:00Z";
    assert_eq!(
        p.namen(&anna, &format!("{}&{sommer}", q(&format!("serie {k}"))))
            .await,
        vec![format!("Serie {k} 1.png")]
    );
    // … und aus den Bytes (EXIF), über eine Runde des Dienstes.
    let foto = p
        .hochladen(
            &anna,
            "file",
            "image/jpeg",
            &format!("Original {k}.jpg"),
            &jpeg_mit_datum("2023:05:01 12:00:00"),
        )
        .await;
    assert_eq!(p.ablegen(&anna, &reise, &foto).await, StatusCode::CREATED);
    for _ in 0..50 {
        let n =
            initiative_api::services::aufnahme::runde(&p.state.pool, p.state.storage.as_ref(), 500)
                .await
                .unwrap();
        if n == 0 {
            break;
        }
    }
    let aufgenommen: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("select aufgenommen_at from attachments where id = $1")
            .bind(Uuid::parse_str(&foto).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(
        aufgenommen.map(|z| z.to_rfc3339()),
        Some("2023-05-01T10:00:00+00:00".to_string()),
        "EXIF ohne Versatz gilt als deutsche Zeit"
    );
    assert_eq!(
        p.namen(
            &anna,
            &format!(
                "{}&von=2023-01-01T00:00:00Z&bis=2024-01-01T00:00:00Z",
                q(&k)
            )
        )
        .await,
        vec![format!("Original {k}.jpg")]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn andere_instanz_bleibt_getrennt() {
    let p = probe!();
    let k = kurz();
    let alice = p.konto(&format!("ialice{k}"), None).await;
    let hier = p.sammlung(&alice, "Hier").await;
    let bild = p.bild(&alice, &format!("Laterne {k}.png")).await;
    assert_eq!(p.ablegen(&alice, &hier, &bild).await, StatusCode::CREATED);

    let slug = format!("d{k}");
    p.state
        .instanzen
        .anlegen(&slug, "Instanz B", alice.id.parse().unwrap(), None)
        .await
        .expect("anlegen");
    let dora = p.konto(&format!("dora{k}"), Some(&slug)).await;
    let dort = p.sammlung(&dora, "Dort").await;
    let fremd = p.bild(&dora, &format!("Laterne {k} B.png")).await;
    assert_eq!(p.ablegen(&dora, &dort, &fremd).await, StatusCode::CREATED);

    assert_eq!(
        p.namen(&alice, &q(&format!("laterne {k}"))).await,
        vec![format!("Laterne {k}.png")]
    );
    assert_eq!(
        p.namen(&dora, &q(&format!("laterne {k}"))).await,
        vec![format!("Laterne {k} B.png")]
    );
    // Alice mit einem Token für B: dort hat sie nichts.
    let (s, r) = p
        .senden(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(&slug),
            Some(json!({ "username": format!("ialice{k}"), "password": PASSWORT })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let alice_b = Konto {
        token: r["accessToken"].as_str().unwrap().to_string(),
        id: r["user"]["id"].as_str().unwrap().to_string(),
    };
    assert!(p
        .namen(&alice_b, &q(&format!("laterne {k}")))
        .await
        .is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn verschluesselte_dateien_nur_ueber_die_blinde_suche() {
    let p = probe!();
    let k = kurz();
    let eva = p.konto(&format!("eva{k}"), None).await;
    let finn = p.konto(&format!("finn{k}"), None).await;
    let tresor = p.sammlung(&eva, &format!("Tresor {k}")).await;
    p.teilen_mit(&eva, &tresor, &finn).await;
    let fremde = p.sammlung(&eva, &format!("Nur Eva {k}")).await;

    // Was das Gerät hochlädt: Geheimtext unter neutralem Namen.
    let geheim = p
        .hochladen(
            &eva,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            b"geheimtext",
        )
        .await;
    assert_eq!(p.ablegen(&eva, &tresor, &geheim).await, StatusCode::CREATED);
    let zweit = p
        .hochladen(
            &eva,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            b"noch ein geheimtext",
        )
        .await;
    assert_eq!(p.ablegen(&eva, &fremde, &zweit).await, StatusCode::CREATED);

    // Die Sammlung ist verschlüsselt; der echte Name „Geheimplan Lettland“
    // liegt nur als HMAC-Token mit dem Suchschlüssel der Epoche beim Server.
    let schluessel = b"suchschluessel-der-epoche-eins!!";
    for (sammlung, anhang) in [(&tresor, &geheim), (&fremde, &zweit)] {
        let sid = Uuid::parse_str(sammlung).unwrap();
        let aid = Uuid::parse_str(anhang).unwrap();
        sqlx::query("insert into e2e_sammlungen (collection_id, an, epoche) values ($1, true, 1)")
            .bind(sid)
            .execute(&p.state.pool)
            .await
            .unwrap();
        sqlx::query(
            "insert into e2e_dateien (wurzel_id, zustand)
             select wurzel_id, 'verschluesselt' from attachments where id = $1",
        )
        .bind(aid)
        .execute(&p.state.pool)
        .await
        .unwrap();
        let token: Vec<String> = suche_token::token("Geheimplan Lettland")
            .iter()
            .map(|t| blind(schluessel, t))
            .collect();
        sqlx::query(
            "insert into e2e_datei_suchindex (collection_id, wurzel_id, token)
             select $1, a.wurzel_id, t from attachments a, unnest($3::text[]) t where a.id = $2",
        )
        .bind(sid)
        .bind(aid)
        .bind(&token)
        .execute(&p.state.pool)
        .await
        .unwrap();
    }

    // Klartext: der Server kennt den Namen nicht – auch „verschluesselt“
    // findet nichts; der Name der Sammlung schon (den kennt er).
    assert!(p.namen(&finn, &q("geheimplan")).await.is_empty());
    assert!(p.namen(&finn, &q("verschluesselt")).await.is_empty());
    let seite = p.suche(&finn, &q(&format!("tresor {k}"))).await;
    assert_eq!(seite["items"].as_array().unwrap().len(), 1);
    assert_eq!(seite["items"][0]["verschluesselt"], true);
    assert_eq!(seite["verschluesselt"], 1, "{seite}");

    // Blind: ganzes Wort, Wortanfang, Wortteil – und UND.
    let suchen = |text: &'static str, wer: Konto| {
        let anfrage = blinde_anfrage(schluessel, text);
        let p = &p;
        async move {
            let (s, r) = p
                .rufen("POST", "/api/v1/dateien/suche", &wer, Some(anfrage))
                .await;
            assert_eq!(s, StatusCode::OK, "{text}: {r}");
            r
        }
    };
    let ganz = suchen("Geheimplan", finn.clone()).await;
    assert_eq!(ganz["items"].as_array().unwrap().len(), 1, "{ganz}");
    assert_eq!(ganz["items"][0]["attachment"]["id"], geheim.as_str());
    assert_eq!(ganz["items"][0]["punkte"], 30);
    let anfang = suchen("geheim", finn.clone()).await;
    assert_eq!(anfang["items"][0]["punkte"], 20);
    let teil = suchen("ettla", finn.clone()).await;
    assert_eq!(teil["items"][0]["punkte"], 10);
    assert_eq!(
        suchen("lettland geheimplan", finn.clone()).await["items"][0]["punkte"],
        60
    );
    assert!(suchen("geheimplan paris", finn.clone()).await["items"]
        .as_array()
        .unwrap()
        .is_empty());
    // Dieselben Token in einer Sammlung, die Finn nicht sieht: nichts davon.
    assert_eq!(
        suchen("geheimplan", eva.clone()).await["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    // Der Artfilter lässt Verschlüsseltes durch (die Art kennt nur das Gerät).
    let mut mit_art = blinde_anfrage(schluessel, "geheimplan");
    mit_art["arten"] = json!("image");
    let (s, r) = p
        .rufen("POST", "/api/v1/dateien/suche", &finn, Some(mit_art))
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["items"].as_array().unwrap().len(), 1);
    // Begriff im Klartext gehört nicht in die blinde Anfrage.
    let mut falsch = blinde_anfrage(schluessel, "geheimplan");
    falsch["q"] = json!("geheimplan");
    let (s, _) = p
        .rufen("POST", "/api/v1/dateien/suche", &finn, Some(falsch))
        .await;
    assert!(s.is_client_error());
}

#[tokio::test(flavor = "multi_thread")]
async fn von_der_suche_ausnehmen() {
    let p = probe!();
    let k = kurz();
    let gina = p.konto(&format!("gina{k}"), None).await;
    let hans = p.konto(&format!("hans{k}"), None).await;
    // Ginas Sammlung, in die auch Hans etwas legen darf.
    let gemischt = p.sammlung(&gina, &format!("Gemischt {k}")).await;
    let (s, r) = p
        .rufen(
            "POST",
            &format!("/api/v1/collections/{gemischt}/grants"),
            &gina,
            Some(json!({ "userId": hans.id, "level": "edit" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    let von_gina = p.bild(&gina, &format!("Kerze {k} Gina.png")).await;
    let von_hans = p.bild(&hans, &format!("Kerze {k} Hans.png")).await;
    assert_eq!(
        p.ablegen(&gina, &gemischt, &von_gina).await,
        StatusCode::CREATED
    );
    assert_eq!(
        p.ablegen(&hans, &gemischt, &von_hans).await,
        StatusCode::CREATED
    );
    let beide = vec![format!("Kerze {k} Gina.png"), format!("Kerze {k} Hans.png")];
    assert_eq!(p.namen(&hans, &q(&format!("kerze {k}"))).await, beide);

    // Einzeln: nur die Besitzerin kann, und dann findet es niemand mehr.
    let (s, r) = p
        .rufen(
            "PUT",
            "/api/v1/dateien/suche/aus",
            &hans,
            Some(json!({ "ids": [von_gina], "aus": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["geaendert"], 0);
    assert_eq!(r["fremd"], 1);
    assert_eq!(p.namen(&gina, &q(&format!("kerze {k}"))).await, beide);
    let (s, r) = p
        .rufen(
            "PUT",
            "/api/v1/dateien/suche/aus",
            &gina,
            Some(json!({ "ids": [von_gina], "aus": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["geaendert"], 1);
    for wer in [&gina, &hans] {
        assert_eq!(
            p.namen(wer, &q(&format!("kerze {k}"))).await,
            vec![format!("Kerze {k} Hans.png")]
        );
    }
    // Ansehen bleibt, wie es war.
    let (_, liste) = p
        .rufen(
            "GET",
            &format!("/api/v1/collections/{gemischt}/items"),
            &hans,
            None,
        )
        .await;
    assert_eq!(liste["items"].as_array().unwrap().len(), 2);
    let (_, stand) = p
        .rufen(
            "GET",
            &format!("/api/v1/dateien/suche/aus?ids={von_gina},{von_hans}"),
            &gina,
            None,
        )
        .await;
    assert_eq!(stand["ausgenommen"], json!([von_gina]));
    assert_eq!(stand["eigene"], json!([von_gina]));
    // Zurück.
    let (s, _) = p
        .rufen(
            "PUT",
            "/api/v1/dateien/suche/aus",
            &gina,
            Some(json!({ "ids": [von_gina], "aus": false })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p.namen(&hans, &q(&format!("kerze {k}"))).await, beide);

    // Über die Sammlung: nur wem sie gehört, und nur für die eigenen Dateien.
    let (s, _) = p
        .rufen(
            "PUT",
            &format!("/api/v1/collections/{gemischt}/suche-aus"),
            &hans,
            Some(json!({ "aus": true })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, r) = p
        .rufen(
            "PUT",
            &format!("/api/v1/collections/{gemischt}/suche-aus"),
            &gina,
            Some(json!({ "aus": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    for wer in [&gina, &hans] {
        assert_eq!(
            p.namen(wer, &q(&format!("kerze {k}"))).await,
            vec![format!("Kerze {k} Hans.png")],
            "Hans' Datei in Ginas Sammlung bleibt auffindbar"
        );
    }
    let (_, stand) = p
        .rufen(
            "GET",
            &format!("/api/v1/collections/{gemischt}/suche-aus"),
            &gina,
            None,
        )
        .await;
    assert_eq!(
        stand,
        json!({ "aus": true, "kontext": false, "darf": true })
    );
    let (_, stand) = p
        .rufen(
            "GET",
            &format!("/api/v1/dateien/suche/aus?ids={von_gina}"),
            &gina,
            None,
        )
        .await;
    assert_eq!(stand["ueberSammlung"], json!([von_gina]));
    // Die SQL-Regel für spätere Stufen sagt dasselbe.
    let durchsuchbar: Vec<bool> = sqlx::query_scalar(
        "select durchsuchbar(x) from unnest($1::uuid[]) with ordinality as t(x, n) order by n",
    )
    .bind(vec![
        Uuid::parse_str(&von_gina).unwrap(),
        Uuid::parse_str(&von_hans).unwrap(),
    ])
    .fetch_all(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(durchsuchbar, vec![false, true]);
    let (s, _) = p
        .rufen(
            "PUT",
            &format!("/api/v1/collections/{gemischt}/suche-aus"),
            &gina,
            Some(json!({ "aus": false })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p.namen(&gina, &q(&format!("kerze {k}"))).await, beide);

    // Der zweite Schalter: Kontextsuche aus – die normale Suche findet weiter.
    let (s, _) = p
        .rufen(
            "PUT",
            "/api/v1/dateien/suche/aus",
            &gina,
            Some(json!({ "ids": [von_gina], "kontext": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p.namen(&hans, &q(&format!("kerze {k}"))).await, beide);
    let inhalt: Vec<bool> = sqlx::query_scalar(
        "select inhalt_durchsuchbar(x) from unnest($1::uuid[]) with ordinality as t(x, n) order by n",
    )
    .bind(vec![
        Uuid::parse_str(&von_gina).unwrap(),
        Uuid::parse_str(&von_hans).unwrap(),
    ])
    .fetch_all(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(inhalt, vec![false, true]);
    let (_, stand) = p
        .rufen(
            "GET",
            &format!("/api/v1/dateien/suche/aus?ids={von_gina}"),
            &gina,
            None,
        )
        .await;
    assert_eq!(stand["kontextAus"], json!([von_gina]));
    assert_eq!(stand["ausgenommen"], json!([]));
    // Über die Sammlung, nur Kontext: Hans' Datei bleibt erschliessbar.
    let (s, r) = p
        .rufen(
            "PUT",
            &format!("/api/v1/collections/{gemischt}/suche-aus"),
            &gina,
            Some(json!({ "kontext": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r, json!({ "aus": false, "kontext": true, "darf": true }));
    assert_eq!(p.namen(&hans, &q(&format!("kerze {k}"))).await, beide);

    // Häkchen beim Hochladen.
    let (s, upload) = p
        .rufen(
            "POST",
            "/api/v1/media/uploads",
            &hans,
            Some(json!({ "kind": "image", "mime": "image/png", "size": 10, "fileName": "x.png" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{upload}");
    let neu = p.bild(&hans, &format!("Kerze {k} Neu.png")).await;
    let (s, r) = p
        .rufen(
            "POST",
            &format!("/api/v1/media/uploads/{neu}/complete"),
            &hans,
            Some(json!({ "sucheAus": true, "kontextAus": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(p.ablegen(&hans, &gemischt, &neu).await, StatusCode::CREATED);
    assert_eq!(p.namen(&hans, &q(&format!("kerze {k}"))).await, beide);
    let (_, stand) = p
        .rufen(
            "GET",
            &format!("/api/v1/dateien/suche/aus?ids={neu}"),
            &hans,
            None,
        )
        .await;
    assert_eq!(stand["ausgenommen"], json!([neu]));
    assert_eq!(stand["kontextAus"], json!([neu]));
}
