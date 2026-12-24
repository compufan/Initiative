//! Inhaltssuche, Stufen 1 bis 3 (`services::inhalt`, Migrationen 0117, 0119,
//! 0121) – gegen einen nachgeahmten Inhaltsdienst auf einem freien lokalen Port.
//!
//! Geprüft: Text aus PDF/Text wird erfasst und über Volltext (Wortstamm) und
//! Bedeutung gefunden, Art-Wörter filtern („pdf …“), Orte aus GPS („Fotos
//! München“), nur Dateien, die die Person öffnen darf, ausgenommene Dateien
//! verschwinden aus dem Index (und kommen zurück), verschlüsselte Dateien
//! sieht der Dienst nie, ohne Schalter bleibt alles wie bisher, die Box
//! wartet auf die Erfassung, und der Stand für die Verwaltung stimmt.
//! Stufe 2: Fotos und Videos nach dem, was zu sehen ist, mit der Stelle im
//! Video; ein abgebrochenes Video macht am nächsten Abschnitt weiter; der
//! Zugang für ffmpeg liefert Bereiche und verschwindet danach.
//! Stufe 3: Gesprochenes mit Ausschnitt und Stelle, in Abschnitten, die einen
//! Abbruch überstehen; Grenze je Aufnahme; Verschlüsseltes, Tresor und
//! Ausgenommenes hört der Dienst nie.

use std::sync::{Arc, Mutex};

use axum::body::{Body, Bytes};
use axum::extract::Query;
use axum::http::{Request, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::services::inhalt;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

const PASSWORT: &str = "richtigespasswort";

/// Was der nachgeahmte Dienst zu Videos gesehen hat.
#[derive(Default)]
struct Videos {
    abschnitte: Vec<i64>,
    /// Ab diesem Abschnitt (ms) einmal scheitern.
    scheitern_bei: Option<i64>,
    zugang: String,
    /// Gesprochenes: Beginn und mitgegebene Sprache je Abschnitt.
    gehoert: Vec<(i64, String)>,
    ton_scheitern_bei: Option<i64>,
}

struct Probe {
    videos: Arc<Mutex<Videos>>,
    router: Router,
    state: AppState,
    gesehen: Arc<Mutex<Vec<String>>>,
}

#[derive(Clone)]
struct Konto {
    token: String,
    id: String,
}

/// Bedeutung zum Nachahmen: Wörter einer Gruppe zeigen in dieselbe Richtung.
fn vektor(text: &str) -> Vec<f32> {
    const GRUPPEN: &[&[&str]] = &[
        &["auto", "fahrzeug", "fahrzeugschein", "kombi", "wagen"],
        &["urlaub", "strand", "meer"],
    ];
    let mut v = vec![0f32; 384];
    for wort in text.to_lowercase().split(|z: char| !z.is_alphanumeric()) {
        if wort.is_empty() {
            continue;
        }
        let stelle = GRUPPEN
            .iter()
            .position(|g| g.contains(&wort))
            .unwrap_or_else(|| 10 + wort.bytes().map(usize::from).sum::<usize>() % 370);
        v[stelle] += 1.0;
    }
    let laenge = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
    v.into_iter().map(|x| x / laenge).collect()
}

/// „Bilder“ zum Nachahmen: Jedes Wort der Datei bzw. Anfrage ist eine Achse.
fn sicht(text: &str) -> Vec<f32> {
    let mut v = vec![0f32; 768];
    for wort in text.to_lowercase().split(|z: char| !z.is_alphanumeric()) {
        for (i, w) in ["hut", "hund", "torte"].iter().enumerate() {
            if *w == wort {
                v[i] = 0.1;
            }
        }
    }
    v[767] = 0.99;
    v
}

type Frage = std::collections::HashMap<String, String>;

async fn attrappe(gesehen: Arc<Mutex<Vec<String>>>, videos: Arc<Mutex<Videos>>) -> String {
    let (info_videos, gesehen_bild) = (videos.clone(), gesehen.clone());
    let (ton, gesehen_ton) = (videos.clone(), gesehen.clone());
    let dienst = Router::new()
        // Eine „Aufnahme“ ist Text: `DAUER <ms>`, dann Zeilen `<ms> <Satz>`.
        .route(
            "/ton",
            post(move |Query(q): Query<Frage>| {
                let (ton, gesehen) = (ton.clone(), gesehen_ton.clone());
                async move {
                    let von: i64 = q["von"].parse().unwrap();
                    let bis: i64 = q["bis"].parse().unwrap();
                    let text = reqwest::Client::builder()
                        .no_proxy()
                        .build()
                        .unwrap()
                        .get(format!("http://127.0.0.1:{}{}", q["port"], q["pfad"]))
                        .send()
                        .await
                        .unwrap()
                        .text()
                        .await
                        .unwrap();
                    gesehen.lock().unwrap().push(text.clone());
                    let mut zeilen = text.lines();
                    let Some(dauer) = zeilen
                        .next()
                        .and_then(|z| z.strip_prefix("DAUER "))
                        .and_then(|z| z.parse::<i64>().ok())
                    else {
                        return Ok(Json(json!({ "modell": "Tonattrappe", "stuecke": [],
                            "sprache": "", "bisMs": bis, "ende": true, "ohneTon": true })));
                    };
                    let mut t = ton.lock().unwrap();
                    t.gehoert.push((von, q["sprache"].clone()));
                    if t.ton_scheitern_bei == Some(von) {
                        t.ton_scheitern_bei = None;
                        return Err(StatusCode::INTERNAL_SERVER_ERROR);
                    }
                    let ende = dauer <= bis;
                    let bis = if ende { bis } else { bis - 5000 };
                    let stuecke: Vec<Value> = zeilen
                        .filter_map(|z| z.split_once(' '))
                        .map(|(ms, satz)| (ms.parse::<i64>().unwrap(), satz))
                        .filter(|(ms, _)| (von..bis).contains(ms))
                        .map(|(ms, satz)| json!({ "von": ms, "bis": ms + 20_000, "text": satz }))
                        .collect();
                    Ok(Json(json!({ "modell": "Tonattrappe", "stuecke": stuecke,
                                    "sprache": "auto", "bisMs": bis, "ende": ende })))
                }
            }),
        )
        .route(
            "/bild",
            post(move |body: Bytes| {
                let gesehen = gesehen_bild.clone();
                async move {
                    let text = String::from_utf8_lossy(&body).to_string();
                    gesehen.lock().unwrap().push(text.clone());
                    // „SCHILD …“ steht als Text im Bild.
                    let schild = text.split("SCHILD ").nth(1).unwrap_or("").to_string();
                    Json(json!({ "modell": "Bildattrappe", "dim": 768,
                                 "vektor": sicht(&text), "text": schild }))
                }
            }),
        )
        .route(
            "/video/info",
            post(move |Query(q): Query<Frage>| {
                let videos = info_videos.clone();
                async move {
                    let zugang = format!("http://127.0.0.1:{}{}", q["port"], q["pfad"]);
                    videos.lock().unwrap().zugang = zugang.clone();
                    // Wie ffmpeg: ein Stück aus der Mitte.
                    let a = reqwest::Client::builder()
                        .no_proxy()
                        .build()
                        .unwrap()
                        .get(&zugang)
                        .header("range", "bytes=4-7")
                        .send()
                        .await
                        .unwrap();
                    assert_eq!(a.status().as_u16(), 206);
                    let teil = a.bytes().await.unwrap();
                    // „FILM“, oder „DAUER 9000“ im Test für Gesprochenes.
                    assert!([b"FILM", b"R 90"].contains(&teil.as_ref().try_into().unwrap()));
                    Json(json!({ "dauerMs": 130_000, "lat": 48.137, "lon": 11.575 }))
                }
            }),
        )
        .route(
            "/video/bilder",
            post(move |Query(q): Query<Frage>| {
                let videos = videos.clone();
                async move {
                    let von: i64 = q["von"].parse().unwrap();
                    let bis: i64 = q["bis"].parse().unwrap();
                    let mut v = videos.lock().unwrap();
                    v.abschnitte.push(von);
                    if v.scheitern_bei == Some(von) {
                        v.scheitern_bei = None;
                        return Err(StatusCode::INTERNAL_SERVER_ERROR);
                    }
                    // Ab 65 s ist ein Hund zu sehen, ab 125 s eine Torte.
                    let bilder: Vec<Value> = [(0, ""), (65_000, "hund"), (125_000, "torte")]
                        .into_iter()
                        .filter(|(ms, _)| (von..bis).contains(ms))
                        .map(|(ms, was)| json!({ "ms": ms, "vektor": sicht(was) }))
                        .collect();
                    Ok(Json(
                        json!({ "modell": "Bildattrappe", "dim": 768, "bilder": bilder }),
                    ))
                }
            }),
        )
        .route(
            "/extrahieren",
            post(move |body: Bytes| {
                let gesehen = gesehen.clone();
                async move {
                    let text = String::from_utf8_lossy(&body).to_string();
                    gesehen.lock().unwrap().push(text.clone());
                    Json(json!({ "stuecke": [{ "von": 1, "bis": 1, "text": text }],
                                 "seiten": 1, "ocr": false }))
                }
            }),
        )
        .route(
            "/einbetten",
            post(|Json(rumpf): Json<Value>| async move {
                let bild = rumpf["stufe"] == "bild";
                let vektoren: Vec<Vec<f32>> = rumpf["texte"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| {
                        let t = t.as_str().unwrap();
                        if !bild {
                            return vektor(t);
                        }
                        // Ohne „irgendein Foto“ (die letzte Achse).
                        let mut v = sicht(t);
                        v[767] = 0.0;
                        v.iter().map(|x| x * 9.0).collect()
                    })
                    .collect();
                Json(json!({ "modell": "Attrappe", "dim": 384, "vektoren": vektoren }))
            }),
        )
        .route(
            "/ort",
            get(
                |Query(q): Query<std::collections::HashMap<String, f64>>| async move {
                    if (q["lat"] - 48.137).abs() < 0.5 {
                        Json(json!({ "name": "Munich", "land": "DE",
                                 "woerter": ["munich", "muenchen", "monaco di baviera"] }))
                    } else {
                        Json(json!({}))
                    }
                },
            ),
        )
        .route(
            "/status",
            get(|| async {
                Json(json!({ "ramMb": 42, "textModell": "Attrappe", "modelle": [], "heif": true }))
            }),
        );
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let adresse = lauscher.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(lauscher, dienst).await.unwrap() });
    format!("http://{adresse}")
}

impl Probe {
    async fn senden(
        &self,
        methode: &str,
        pfad: &str,
        token: Option<&str>,
        rumpf: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut anfrage = Request::builder().method(methode).uri(pfad);
        if let Some(token) = token {
            anfrage = anfrage.header("authorization", format!("Bearer {token}"));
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

    async fn konto(&self, name: &str) -> Konto {
        let (status, rumpf) = self
            .senden(
                "POST",
                "/api/v1/auth/register",
                None,
                Some(json!({
                    "username": name, "displayName": name, "password": PASSWORT,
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
            .senden(
                "POST",
                "/api/v1/media/uploads",
                Some(&wer.token),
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

    async fn sammlung(&self, wer: &Konto, name: &str) -> String {
        let (s, c) = self
            .senden(
                "POST",
                "/api/v1/collections",
                Some(&wer.token),
                Some(json!({ "name": name })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{c}");
        c["id"].as_str().unwrap().to_string()
    }

    async fn ablegen(&self, wer: &Konto, sammlung: &str, anhang: &str) {
        let (s, r) = self
            .senden(
                "POST",
                &format!("/api/v1/collections/{sammlung}/items"),
                Some(&wer.token),
                Some(json!({ "attachmentId": anhang })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{r}");
    }

    async fn suche(&self, wer: &Konto, text: &str, mit_inhalt: bool) -> Value {
        let pfad = format!(
            "/api/v1/dateien/suche?q={}{}",
            urlencoding::encode(text),
            if mit_inhalt { "&inhalt=true" } else { "" }
        );
        let (s, r) = self.senden("GET", &pfad, Some(&wer.token), None).await;
        assert_eq!(s, StatusCode::OK, "{text}: {r}");
        r
    }

    async fn namen(&self, wer: &Konto, text: &str, mit_inhalt: bool) -> Vec<String> {
        let mut n: Vec<String> = self.suche(wer, text, mit_inhalt).await["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                t["attachment"]["fileName"]
                    .as_str()
                    .unwrap_or("?")
                    .to_string()
            })
            .collect();
        n.sort();
        n
    }

    async fn erfassen(&self) {
        inhalt::anlegen(&self.state.pool, true).await.unwrap();
        while inhalt::runde(&self.state, true, 50).await.unwrap() > 0 {}
    }

    async fn zustand(&self, anhang: &str) -> Option<String> {
        sqlx::query_scalar(
            "select j.zustand from inhalt_auftraege j join attachments a
                on j.wurzel_id = coalesce(a.wurzel_id, a.id)
             where a.id = $1 and j.stufe = 'text'",
        )
        .bind(Uuid::parse_str(anhang).unwrap())
        .fetch_optional(&self.state.pool)
        .await
        .unwrap()
    }
}

/// Eine Datenbank, eine Auftragsliste: Die Tests laufen nacheinander.
static NACHEINANDER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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
    let gesehen = Arc::new(Mutex::new(Vec::new()));
    let mut config = Config::from_env().expect("config");
    let videos = Arc::new(Mutex::new(Videos::default()));
    config.inhalt_url = attrappe(gesehen.clone(), videos.clone()).await;
    config.inhalt_kalt_pause_s = 0;
    config.local_storage_dir = format!("./.data/inhaltssuche-{}", Uuid::now_v7().simple());
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
        gesehen,
        videos,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn inhalte_erfassen_finden_und_nur_was_man_oeffnen_darf() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("anna{k}")).await;
    let bert = p.konto(&format!("bert{k}")).await;
    let ordner = p.sammlung(&anna, &format!("Papiere {k}")).await;

    let pdf = p
        .hochladen(
            &anna,
            "file",
            "application/pdf",
            "scan-0815.pdf",
            format!("%PDF-1.4 Rechnungen fuer die Reparatur der Waschmaschine {k}").as_bytes(),
        )
        .await;
    let txt = p
        .hochladen(
            &anna,
            "file",
            "text/plain",
            "notiz.txt",
            format!("Waschmaschine {k} Notiz").as_bytes(),
        )
        .await;
    let schein = p
        .hochladen(
            &anna,
            "file",
            "text/plain",
            "dokument-17.txt",
            "Fahrzeugschein für den Kombi".as_bytes(),
        )
        .await;
    let foto = p
        .hochladen(
            &anna,
            "image",
            "image/jpeg",
            "IMG_0001.jpg",
            &inhalt::gps::jpeg_mit_ort(48.137, 11.575),
        )
        .await;
    let geheim = p
        .hochladen(
            &anna,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            format!("GEHEIM {k}").as_bytes(),
        )
        .await;
    for a in [&pdf, &txt, &schein, &foto, &geheim] {
        p.ablegen(&anna, &ordner, a).await;
    }

    // Vor dem Erfassen: Die neue Datei darf noch nicht auf die Box.
    let wartet = |id: &str| {
        sqlx::query_scalar::<_, bool>("select inhalt_wartet($1)")
            .bind(Uuid::parse_str(id).unwrap())
            .fetch_one(&p.state.pool)
    };
    inhalt::anlegen(&p.state.pool, true).await.unwrap();
    assert!(wartet(&pdf).await.unwrap());
    p.erfassen().await;
    assert!(!wartet(&pdf).await.unwrap());
    assert_eq!(p.zustand(&pdf).await.as_deref(), Some("fertig"));
    assert_eq!(p.zustand(&foto).await.as_deref(), Some("fertig"));
    // Verschlüsselt: wartet auf ein Gerät, der Dienst hat sie nie gesehen.
    assert_eq!(p.zustand(&geheim).await.as_deref(), Some("geraet"));
    assert!(!p
        .gesehen
        .lock()
        .unwrap()
        .iter()
        .any(|t| t.contains("GEHEIM")));

    // Volltext mit Wortstamm („Rechnung“ ↔ „Rechnungen“), nur mit Schalter.
    assert_eq!(
        p.namen(&anna, "Rechnung", true).await,
        vec!["scan-0815.pdf"]
    );
    assert!(p.namen(&anna, "Rechnung", false).await.is_empty());
    // Art-Wort: „pdf“ filtert, die Textnotiz mit demselben Wort fällt weg.
    let beide = p.namen(&anna, &format!("waschmaschine {k}"), true).await;
    assert_eq!(beide, vec!["notiz.txt", "scan-0815.pdf"]);
    assert_eq!(
        p.namen(&anna, &format!("pdf waschmaschine {k}"), true)
            .await,
        vec!["scan-0815.pdf"]
    );
    // Bedeutung: „Auto“ steht nirgends, „Fahrzeugschein“ schon.
    let seite = p.suche(&anna, "Auto", true).await;
    assert_eq!(seite["inhalt"]["bedeutung"], true);
    assert!(p
        .namen(&anna, "Auto", true)
        .await
        .contains(&"dokument-17.txt".to_string()));
    // Ort aus GPS, mit Art-Wort.
    let seite = p.suche(&anna, "Fotos aus München", true).await;
    assert_eq!(seite["inhalt"]["orte"], json!(["Munich"]));
    assert_eq!(
        p.namen(&anna, "Fotos aus München", true).await,
        vec!["IMG_0001.jpg"]
    );

    // Bert sieht Annas Sammlung nicht – also auch keinen Inhalt daraus.
    assert!(p.namen(&bert, "Rechnung", true).await.is_empty());
    assert!(p.namen(&bert, "München", true).await.is_empty());
    let (s, r) = p
        .senden(
            "POST",
            &format!("/api/v1/collections/{ordner}/grants"),
            Some(&anna.token),
            Some(json!({ "userId": bert.id, "level": "view" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    assert_eq!(
        p.namen(&bert, "Rechnung", true).await,
        vec!["scan-0815.pdf"]
    );

    // Von der Kontextsuche ausgenommen: Index weg, für alle, auch Anna; der
    // Name bleibt (normale Suche) auffindbar.
    let (s, r) = p
        .senden(
            "PUT",
            "/api/v1/dateien/suche/aus",
            Some(&anna.token),
            Some(json!({ "ids": [pdf], "kontext": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(p.zustand(&pdf).await.as_deref(), Some("ausgenommen"));
    let reste: i64 = sqlx::query_scalar(
        "select count(*) from inhalt_stuecke s join attachments a
            on s.wurzel_id = coalesce(a.wurzel_id, a.id) where a.id = $1",
    )
    .bind(Uuid::parse_str(&pdf).unwrap())
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(reste, 0);
    assert!(p.namen(&anna, "Rechnung", true).await.is_empty());
    assert!(p.namen(&bert, "Rechnung", true).await.is_empty());
    assert_eq!(
        p.namen(&anna, "scan-0815", true).await,
        vec!["scan-0815.pdf"]
    );
    // Zurückgenommen: wird neu erfasst.
    let (s, _) = p
        .senden(
            "PUT",
            "/api/v1/dateien/suche/aus",
            Some(&anna.token),
            Some(json!({ "ids": [pdf], "kontext": false })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    inhalt::abgleichen(&p.state.pool).await.unwrap();
    p.erfassen().await;
    assert_eq!(
        p.namen(&anna, "Rechnung", true).await,
        vec!["scan-0815.pdf"]
    );

    // Stand für die Verwaltung.
    let stand = inhalt::stand(&p.state).await.unwrap();
    assert!(stand.erreichbar);
    assert_eq!(stand.ram_mb, Some(42));
    assert!(stand.stufen[0].erfasst >= 4, "{:?}", stand.stufen[0]);
    assert!(stand.stufen[0].verschluesselt >= 1);
    assert_eq!(stand.stufen[0].modell.as_deref(), Some("Attrappe"));
    assert!(stand.stufen[1].aktiv && stand.stufen[1].erfasst >= 1);
    assert_eq!(stand.stufen[1].modell.as_deref(), Some("Bildattrappe"));
    assert!(stand.stufen[2].aktiv);
    assert!(stand.stufen[2]
        .hinweis
        .as_deref()
        .unwrap()
        .contains("ersten 3 Stunden"));
    assert!(!stand.stufen[3].aktiv);
}

#[tokio::test(flavor = "multi_thread")]
async fn fotos_und_videos_nach_dem_was_zu_sehen_ist() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("clara{k}")).await;
    let bert = p.konto(&format!("dirk{k}")).await;
    let ordner = p.sammlung(&anna, &format!("Album {k}")).await;
    let hut = p
        .hochladen(&anna, "image", "image/png", "a.png", b"ein hut")
        .await;
    let schild = p
        .hochladen(
            &anna,
            "image",
            "image/png",
            "b.png",
            b"nichts SCHILD Zufahrt verboten",
        )
        .await;
    let film = p
        .hochladen(&anna, "video", "video/mp4", "c.mp4", b"\0\0\0\0FILM....")
        .await;
    for a in [&hut, &schild, &film] {
        p.ablegen(&anna, &ordner, a).await;
    }
    // Der zweite Abschnitt scheitert einmal: Der erste bleibt gespeichert.
    p.videos.lock().unwrap().scheitern_bei = Some(60_000);
    p.erfassen().await;
    let film_id = Uuid::parse_str(&film).unwrap();
    let (zustand, stand): (String, i32) = sqlx::query_as(
        "select zustand, stand_ms from inhalt_auftraege where wurzel_id = $1 and stufe = 'bild'",
    )
    .bind(film_id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!((zustand.as_str(), stand), ("offen", 60_000));
    sqlx::query("update inhalt_auftraege set naechster_at = null where wurzel_id = $1")
        .bind(film_id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    p.erfassen().await;
    assert_eq!(
        p.videos.lock().unwrap().abschnitte,
        vec![0, 60_000, 60_000, 120_000]
    );
    // Der Zugang für ffmpeg ist wieder zu.
    let zugang = p.videos.lock().unwrap().zugang.clone();
    let zu = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(zugang)
        .send()
        .await;
    assert!(zu.is_err());

    // Zu sehen – nur mit Schalter, nur was passt, Art-Wörter wirken.
    assert_eq!(p.namen(&anna, "Hut", true).await, vec!["a.png"]);
    assert!(p.namen(&anna, "Hut", false).await.is_empty());
    assert_eq!(p.namen(&anna, "Foto Hut", true).await, vec!["a.png"]);
    assert!(p.namen(&anna, "Video Hut", true).await.is_empty());
    // Text im Foto, über den Wortstamm.
    assert_eq!(p.namen(&anna, "Zufahrten", true).await, vec!["b.png"]);
    // Videos mit der Stelle.
    for (wort, ms) in [("Hund", 65_000), ("Video mit Torte", 125_000)] {
        let seite = p.suche(&anna, wort, true).await;
        assert_eq!(seite["inhalt"]["bilder"], true);
        assert_eq!(seite["items"].as_array().unwrap().len(), 1, "{wort}");
        assert_eq!(seite["items"][0]["attachment"]["fileName"], "c.mp4");
        assert_eq!(seite["items"][0]["stelleMs"], ms, "{wort}");
    }
    assert_eq!(
        p.namen(&anna, "Videos aus München", true).await,
        vec!["c.mp4"]
    );
    // Wer die Sammlung nicht sieht, findet nichts davon.
    assert!(p.namen(&bert, "Hut", true).await.is_empty());
    assert!(p.namen(&bert, "Hund", true).await.is_empty());

    let reste = |id: &str| {
        sqlx::query_scalar::<_, i64>(
            "select (select count(*) from inhalt_stuecke where wurzel_id = $1)
                  + (select count(*) from inhalt_orte where wurzel_id = $1)",
        )
        .bind(Uuid::parse_str(id).unwrap())
        .fetch_one(&p.state.pool)
    };
    assert_eq!(reste(&film).await.unwrap(), 4);
    // Ausgenommen: alles weg, und zurückgenommen wieder von vorn erfasst.
    let aus = |an: bool| {
        p.senden(
            "PUT",
            "/api/v1/dateien/suche/aus",
            Some(&anna.token),
            Some(json!({ "ids": [film], "kontext": an })),
        )
    };
    assert_eq!(aus(true).await.0, StatusCode::OK);
    assert_eq!(reste(&film).await.unwrap(), 0);
    assert!(p.namen(&anna, "Hund", true).await.is_empty());
    assert_eq!(aus(false).await.0, StatusCode::OK);
    inhalt::abgleichen(&p.state.pool).await.unwrap();
    p.erfassen().await;
    assert_eq!(p.namen(&anna, "Hund", true).await, vec!["c.mp4"]);

    // Nachträglich verschlüsselt: Der Klartext-Index verschwindet.
    sqlx::query("insert into e2e_dateien (wurzel_id, zustand) values ($1, 'verschluesselt')")
        .bind(Uuid::parse_str(&hut).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    inhalt::abgleichen(&p.state.pool).await.unwrap();
    assert_eq!(reste(&hut).await.unwrap(), 0);
    assert!(p.namen(&anna, "Hut", true).await.is_empty());
}

/// HEIC vom iPhone: Ort und Datum aus dem Behälter, und was eine ältere
/// Fassung als „nicht lesbar“ abgelegt hat, kommt von selbst noch einmal dran.
#[tokio::test(flavor = "multi_thread")]
async fn heic_wird_erfasst_und_altes_nachgeholt() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("heike{k}")).await;
    let ordner = p.sammlung(&anna, &format!("iPhone {k}")).await;
    let jpeg = inhalt::gps::jpeg_mit_ort(48.137, 11.575);
    // Der TIFF-Block ohne JPEG-Hülle; dazu ein Wort für die Attrappe.
    let mut heic = initiative_api::services::heif::heic_mit_exif(&jpeg[12..jpeg.len() - 2]);
    heic.extend_from_slice(b"ein hut");
    let foto = p
        .hochladen(&anna, "image", "image/heic", "iphone.heic", &heic)
        .await;
    p.ablegen(&anna, &ordner, &foto).await;
    let id = Uuid::parse_str(&foto).unwrap();
    // Stand vor dieser Fassung.
    p.erfassen().await;
    sqlx::query("delete from inhalt_stuecke where wurzel_id = $1")
        .bind(id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    sqlx::query(
        "update inhalt_auftraege set zustand = 'nicht_lesbar' where wurzel_id = $1 and stufe = 'bild'",
    )
    .bind(id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    assert!(p.namen(&anna, "Hut", true).await.is_empty());

    assert_eq!(inhalt::heif_nachholen(&p.state).await.unwrap(), 1);
    p.erfassen().await;
    assert_eq!(p.namen(&anna, "Hut", true).await, vec!["iphone.heic"]);
    assert_eq!(
        p.namen(&anna, "Fotos aus München", true).await,
        vec!["iphone.heic"]
    );
    assert_eq!(inhalt::heif_nachholen(&p.state).await.unwrap(), 0);
    // Kaputte melden sich als Fehler und kommen nicht in Schleife wieder.
    sqlx::query("update inhalt_auftraege set zustand = 'fehler' where wurzel_id = $1")
        .bind(id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(inhalt::heif_nachholen(&p.state).await.unwrap(), 0);
}

/// Gesprochenes: Sprachnachricht, Tonspur im Video und eine lange Aufnahme.
#[tokio::test(flavor = "multi_thread")]
async fn gesprochenes_mit_ausschnitt_und_stelle() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("tonja{k}")).await;
    let bert = p.konto(&format!("udo{k}")).await;
    let ordner = p.sammlung(&anna, &format!("Aufnahmen {k}")).await;
    let satz = "Also ich finde ja dass wir am Samstag alle zusammen die Kaffeemaschine reparieren sollten denn sie tropft";
    let nachricht = p
        .hochladen(
            &anna,
            "audio",
            "audio/webm",
            "nachricht.webm",
            format!("DAUER 40000\n1000 Hallo.\n10000 {satz}").as_bytes(),
        )
        .await;
    // Elf Minuten: mehr als eine Runde, und mittendrin ein Fehler.
    let lang = p
        .hochladen(
            &anna,
            "file",
            "audio/mpeg",
            "sitzung.mp3",
            b"DAUER 660000\n5000 Wir beginnen mit dem Protokoll von gestern\n\
              117000 Unser neues Fahrzeug steht\n640000 Zum Schluss danke ich der Kassenwartin",
        )
        .await;
    let film = p
        .hochladen(
            &anna,
            "file",
            "video/quicktime",
            "film.mov",
            b"DAUER 9000\n3000 Schaut mal die Lokomotive kommt",
        )
        .await;
    let geheim = p
        .hochladen(
            &anna,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            b"DAUER 9000\n0 TONGEHEIM",
        )
        .await;
    let tresor = p
        .hochladen(
            &anna,
            "audio",
            "audio/ogg",
            "t.ogg",
            b"DAUER 9000\n0 TONTRESOR",
        )
        .await;
    for a in [&nachricht, &lang, &film, &geheim] {
        p.ablegen(&anna, &ordner, a).await;
    }
    sqlx::query("update attachments set im_tresor = true where id = $1")
        .bind(Uuid::parse_str(&tresor).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    let auftrag = |id: &str| {
        sqlx::query_as::<_, (String, i32, Option<String>, bool)>(
            "select zustand, stand_ms, sprache, gekuerzt from inhalt_auftraege
              where wurzel_id = $1 and stufe = 'ton'",
        )
        .bind(Uuid::parse_str(id).unwrap())
        .fetch_optional(&p.state.pool)
    };
    p.videos.lock().unwrap().ton_scheitern_bei = Some(115_000);
    p.erfassen().await;
    // Der erste Abschnitt ist gespeichert, der Rest offen.
    let (zustand, stand, sprache, _) = auftrag(&lang).await.unwrap().unwrap();
    assert_eq!((zustand.as_str(), stand), ("offen", 115_000));
    assert_eq!(sprache.as_deref(), Some("auto"));
    sqlx::query("update inhalt_auftraege set naechster_at = null")
        .execute(&p.state.pool)
        .await
        .unwrap();
    p.videos.lock().unwrap().gehoert.clear();
    p.erfassen().await;
    let auto = |ms: i64| (ms, "auto".to_string());
    assert_eq!(
        p.videos.lock().unwrap().gehoert,
        vec![115_000, 230_000, 345_000, 460_000, 575_000]
            .into_iter()
            .map(auto)
            .collect::<Vec<_>>(),
        "geht am Abbruch weiter, mit der erkannten Sprache"
    );
    for id in [&nachricht, &lang, &film] {
        assert_eq!(auftrag(id).await.unwrap().unwrap().0, "fertig");
    }

    // Wortstamm, mit Ausschnitt und Stelle im Stück (nicht dessen Anfang).
    let seite = p.suche(&anna, "Kaffeemaschinen", true).await;
    let t = &seite["items"][0];
    assert_eq!(seite["items"].as_array().unwrap().len(), 1, "{seite}");
    assert_eq!(t["attachment"]["fileName"], "nachricht.webm");
    let zitat = t["zitat"].as_str().unwrap();
    assert!(zitat.contains("die Kaffeemaschine reparieren"), "{zitat}");
    let ms = t["stelleMs"].as_i64().unwrap();
    assert!((18_000..22_000).contains(&ms), "{ms}");
    let seite = p.suche(&anna, "Kassenwartin", true).await;
    assert_eq!(seite["items"][0]["attachment"]["fileName"], "sitzung.mp3");
    assert!(seite["items"][0]["stelleMs"].as_i64().unwrap() >= 640_000);
    assert_eq!(p.namen(&anna, "Lokomotive", true).await, vec!["film.mov"]);
    // Nach Bedeutung: „Auto“ sagt niemand, „Fahrzeug“ schon.
    let seite = p.suche(&anna, "Auto", true).await;
    let t = seite["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["attachment"]["fileName"] == "sitzung.mp3")
        .expect("nach Bedeutung gefunden");
    assert_eq!(t["stelleMs"], 117_000);
    assert_eq!(t["zitat"], "Unser neues Fahrzeug steht");
    // Ohne Schalter und für Fremde: nichts, auch kein Ausschnitt.
    assert!(p.namen(&anna, "Kaffeemaschine", false).await.is_empty());
    let fremd = p.suche(&bert, "Kaffeemaschine", true).await;
    assert!(fremd["items"].as_array().unwrap().is_empty());
    assert!(!fremd.to_string().contains("reparieren"));
    // Verschlüsseltes und der Tresor kamen nie beim Dienst an.
    assert!(!p.gesehen.lock().unwrap().iter().any(|t| t.contains("TON")));

    // Ausgenommen: weg; zurückgenommen: von vorn, ohne die alte Sprache.
    let reste = |id: &str| {
        sqlx::query_scalar::<_, i64>("select count(*) from inhalt_stuecke where wurzel_id = $1")
            .bind(Uuid::parse_str(id).unwrap())
            .fetch_one(&p.state.pool)
    };
    let aus = |an: bool| {
        p.senden(
            "PUT",
            "/api/v1/dateien/suche/aus",
            Some(&anna.token),
            Some(json!({ "ids": [nachricht], "kontext": an })),
        )
    };
    assert!(reste(&nachricht).await.unwrap() >= 2);
    assert_eq!(aus(true).await.0, StatusCode::OK);
    assert_eq!(reste(&nachricht).await.unwrap(), 0);
    assert!(p.namen(&anna, "Kaffeemaschine", true).await.is_empty());
    assert_eq!(aus(false).await.0, StatusCode::OK);
    inhalt::abgleichen(&p.state.pool).await.unwrap();
    p.videos.lock().unwrap().gehoert.clear();
    p.erfassen().await;
    assert_eq!(p.videos.lock().unwrap().gehoert, vec![(0, String::new())]);
    assert_eq!(
        p.namen(&anna, "Kaffeemaschine", true).await,
        vec!["nachricht.webm"]
    );

    // Nachträglich verschlüsselt: Mitschrift weg.
    sqlx::query("insert into e2e_dateien (wurzel_id, zustand) values ($1, 'verschluesselt')")
        .bind(Uuid::parse_str(&film).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    inhalt::abgleichen(&p.state.pool).await.unwrap();
    assert_eq!(reste(&film).await.unwrap(), 0);
    assert!(p.namen(&anna, "Lokomotive", true).await.is_empty());

    // Über der Grenze: Der Anfang zählt, und die Verwaltung sagt es.
    let endlos = p
        .hochladen(
            &anna,
            "audio",
            "audio/mpeg",
            "endlos.mp3",
            b"DAUER 999999999\n1000 Der Dampfkessel ist schon warm heute",
        )
        .await;
    p.ablegen(&anna, &ordner, &endlos).await;
    p.erfassen().await;
    let (zustand, stand, _, gekuerzt) = auftrag(&endlos).await.unwrap().unwrap();
    assert_eq!((zustand.as_str(), gekuerzt), ("fertig", true));
    assert!(i64::from(stand) <= inhalt::ton::HOECHSTENS_MS);
    assert_eq!(
        p.namen(&anna, "Dampfkessel", true).await,
        vec!["endlos.mp3"]
    );
    let stand = inhalt::stand(&p.state).await.unwrap();
    let hinweis = stand.stufen[2].hinweis.clone().unwrap();
    assert!(hinweis.contains("fehlt der Rest"), "{hinweis}");
}
