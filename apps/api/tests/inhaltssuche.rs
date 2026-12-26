//! Inhaltssuche, Stufen 1 bis 4 (`services::inhalt`, Migrationen 0117, 0119,
//! 0121, 0122) – gegen einen nachgeahmten Inhaltsdienst auf einem freien lokalen Port.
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
//! Stufe 4: Ohne Einwilligung bleibt kein Gesicht gespeichert; Bestätigen,
//! Ablehnen (bleibt), Widerruf; Löschen, Ausnehmen, Verschlüsseln und Tresor
//! nehmen die Gesichtsdaten mit; private Gruppen sieht nur eine Person;
//! Markierungen von Hand; Personen in der Suche; Wechsel des Modells.

use std::sync::atomic::{AtomicBool, Ordering};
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
/// Hat der nachgeahmte Dienst das Handschrift-Modell?
static HANDSCHRIFT: AtomicBool = AtomicBool::new(false);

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

/// Gesichter zum Nachahmen: „GESICHTER anna bert“ – jedes Wort ein Gesicht,
/// nebeneinander, dasselbe Wort immer dieselbe Person. Je Modell andere Achsen.
fn gesichter(text: &str, modell: &str, bilder: bool) -> Vec<Value> {
    text.split("GESICHTER ")
        .nth(1)
        .unwrap_or("")
        .split_whitespace()
        .enumerate()
        .map(|(i, wort)| {
            let mut v = vec![0f32; if modell == "sface" { 128 } else { 512 }];
            let achse = ["anna", "bert", "cora", "oma"]
                .iter()
                .position(|n| *n == wort)
                .unwrap_or(9);
            v[achse] = 1.0;
            let mut g = json!({ "kasten": [0.05 + 0.2 * i as f32, 0.1, 0.1, 0.2] });
            if bilder {
                g["bild"] = json!("QQ==");
            } else {
                g["vektor"] = json!(v);
            }
            g
        })
        .collect()
}

async fn attrappe(gesehen: Arc<Mutex<Vec<String>>>, videos: Arc<Mutex<Videos>>) -> String {
    let (info_videos, gesehen_bild) = (videos.clone(), gesehen.clone());
    let (ton, gesehen_ton) = (videos.clone(), gesehen.clone());
    let dienst = Router::new()
        .route(
            "/gesichter",
            post(|Query(q): Query<Frage>, body: Bytes| async move {
                let text = String::from_utf8_lossy(&body).to_string();
                Json(json!({ "gesichter":
                    gesichter(&text, &q["modell"], q.contains_key("bilder")) }))
            }),
        )
        // Im Film ist ab 65 s Anna zu sehen.
        .route(
            "/video/gesichter",
            post(|Query(q): Query<Frage>| async move {
                let bilder: Vec<Value> = q["stellen"]
                    .split(',')
                    .map(|ms| ms.parse::<i64>().unwrap())
                    .map(|ms| {
                        let wer = if ms == 65_000 { "GESICHTER anna" } else { "" };
                        json!({ "ms": ms, "gesichter": gesichter(wer, &q["modell"], false) })
                    })
                    .collect();
                Json(json!({ "bilder": bilder }))
            }),
        )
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
                    // „KLEIN …“ sieht man nur im Ausschnitt rechts in der Mitte.
                    let (ganz, klein) = text.split_once("KLEIN ").unwrap_or((&text, ""));
                    let teile: Vec<Vec<f32>> = (0..9)
                        .map(|i| {
                            let mut v = sicht(if i == 5 { klein } else { "" });
                            v[..3].iter_mut().for_each(|x| *x *= 2.0);
                            v
                        })
                        .collect();
                    Json(json!({ "modell": "Bildattrappe", "dim": 768, "vektor": sicht(ganz),
                                 "ausschnitte": teile, "text": schild,
                                 "handschrift": HANDSCHRIFT.load(Ordering::SeqCst) }))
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
                                 "seiten": 1, "ocr": text.contains("GESCANNT"),
                                 "handschrift": HANDSCHRIFT.load(Ordering::SeqCst) }))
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
            "/wo",
            post(|Json(a): Json<Value>| async move {
                // Der Dienst holt sich die Datei selbst.
                let url = format!("http://127.0.0.1:{}{}", a["port"], a["pfad"].as_str().unwrap());
                let ohne = reqwest::Client::builder().no_proxy().build().unwrap();
                assert!(ohne.get(&url).send().await.unwrap().status().is_success());
                assert!(a["ms"].is_null() || a["bekannt"].is_null());
                let zeilen = if a["text"] == true {
                    json!([{ "text": "ZUFAHRT", "kasten": [0.1, 0.1, 0.5, 0.1] },
                           { "text": "Haus 7", "kasten": [0.1, 0.5, 0.5, 0.1] }])
                } else {
                    json!([])
                };
                let kasten = if a["vektor"].is_null() { Value::Null } else { json!([0.6, 0.4, 0.25, 0.25]) };
                Json(json!({ "kasten": kasten, "ganz": false, "zeilen": zeilen }))
            }),
        )
        .route(
            "/status",
            get(|| async {
                Json(json!({ "ramMb": 42, "textModell": "Attrappe", "modelle": [], "heif": true, "ausschnitte": true, "lesart": 2,
                             "handschrift": HANDSCHRIFT.load(Ordering::SeqCst) }))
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
    let p = Probe {
        router: app::build(state.clone()),
        state,
        gesehen,
        videos,
    };
    p.saubere_gesichter().await;
    Some(p)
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
    // Personen: ohne eine Einwilligung gibt es dort nichts zu tun.
    assert_eq!(stand.stufen[3].erfasst + stand.stufen[3].offen, 0);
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

/// Kleine Dinge zählen über den Ausschnitt, ältere Fotos bekommen ihn
/// nachträglich, und der Betrachter erfährt, wo der Treffer steckt.
#[tokio::test(flavor = "multi_thread")]
async fn ausschnitte_und_fundstellen() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("frida{k}")).await;
    let bert = p.konto(&format!("georg{k}")).await;
    let ordner = p.sammlung(&anna, &format!("Funde {k}")).await;
    let hof = p
        .hochladen(&anna, "image", "image/png", "hof.png", b"ein hof KLEIN hut")
        .await;
    let gross = p
        .hochladen(&anna, "image", "image/png", "gross.png", b"ein hut")
        .await;
    let schild = p
        .hochladen(
            &anna,
            "image",
            "image/png",
            "tor.png",
            b"nichts SCHILD Zufahrt verboten",
        )
        .await;
    let film = p
        .hochladen(&anna, "video", "video/mp4", "fest.mp4", b"\0\0\0\0FILM....")
        .await;
    let pdf = p
        .hochladen(
            &anna,
            "file",
            "application/pdf",
            "akte.pdf",
            b"%PDF-1.4 Rechnungen fuer die Waschmaschine",
        )
        .await;
    for a in [&hof, &gross, &schild, &film, &pdf] {
        p.ablegen(&anna, &ordner, a).await;
    }
    p.erfassen().await;
    assert_eq!(
        p.namen(&anna, "Hut", true).await,
        vec!["gross.png", "hof.png"]
    );

    let wo = |wer: String, id: String, q: &'static str, mehr: &'static str| {
        let p = &p;
        async move {
            let q = q.replace(' ', "%20");
            let pfad = format!("/api/v1/dateien/{id}/fundstellen?q={q}{mehr}");
            p.senden("GET", &pfad, Some(&wer), None).await
        }
    };
    // Grob aus dem Index, genau vom Dienst.
    let (s, f) = wo(anna.token.clone(), hof.clone(), "Foto Hut", "").await;
    assert_eq!(s, StatusCode::OK, "{f}");
    assert_eq!(f["kasten"], json!([0.5, 0.25, 0.5, 0.5]));
    assert_eq!((&f["ganz"], &f["genauer"]), (&json!(false), &json!(true)));
    let (s, f) = wo(anna.token.clone(), hof.clone(), "Hut", "&genau=true").await;
    assert_eq!(s, StatusCode::OK, "{f}");
    assert_eq!(f["kasten"][3], 0.25);
    let (_, f) = wo(anna.token.clone(), gross.clone(), "Hut", "").await;
    assert_eq!((&f["ganz"], &f["kasten"]), (&json!(true), &Value::Null));
    // Was nicht passt, wird auch nicht behauptet.
    let (_, f) = wo(anna.token.clone(), hof.clone(), "Torte", "&genau=true").await;
    assert_eq!((&f["ganz"], &f["kasten"]), (&json!(false), &Value::Null));
    // Text im Foto: die Zeile mit dem Wort, über den Stamm.
    let (_, f) = wo(anna.token.clone(), schild.clone(), "Zufahrten", "").await;
    assert_eq!(f["genauer"], true);
    let (_, f) = wo(anna.token.clone(), schild, "Zufahrten", "&genau=true").await;
    assert_eq!(f["rahmen"].as_array().unwrap().len(), 1, "{f}");
    assert_eq!(f["kasten"], Value::Null);
    // Video: der Augenblick, und wo darin.
    let (_, f) = wo(anna.token.clone(), film.clone(), "Hund", "").await;
    assert_eq!(f["stellen"][0]["von"], 65_000, "{f}");
    assert_eq!(f["stellen"][0]["art"], "bild");
    let (_, f) = wo(anna.token.clone(), film, "Hund", "&genau=true&ms=65000").await;
    assert_eq!(f["kasten"][0], 0.6);
    // Dokument: Seite und Wortlaut.
    let (_, f) = wo(anna.token.clone(), pdf.clone(), "Rechnung", "").await;
    assert_eq!(
        (&f["stellen"][0]["art"], &f["stellen"][0]["von"]),
        (&json!("seite"), &json!(1))
    );
    let zitat = f["stellen"][0]["zitat"].as_str().unwrap();
    assert!(zitat.contains("\u{2}Rechnungen\u{3}"), "{zitat}");
    // Nur, wer die Datei öffnen darf; ausgenommen heisst auch hier nichts.
    assert_eq!(
        wo(bert.token.clone(), pdf.clone(), "Rechnung", "").await.0,
        StatusCode::NOT_FOUND
    );
    let (s, _) = p
        .senden(
            "PUT",
            "/api/v1/dateien/suche/aus",
            Some(&anna.token),
            Some(json!({ "ids": [pdf], "kontext": true })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (_, f) = wo(anna.token.clone(), pdf, "Rechnung", "").await;
    assert_eq!(f["stellen"], json!([]));

    // Schon die Trefferliste zeigt, wo – aber nur, wenn es nicht das ganze
    // Bild ist.
    let treffer = |seite: &Value, name: &str| {
        seite["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["attachment"]["fileName"] == name)
            .cloned()
            .unwrap_or(Value::Null)
    };
    let seite = p.suche(&anna, "Hut", true).await;
    assert_eq!(
        treffer(&seite, "hof.png")["kaesten"],
        json!([[0.5, 0.25, 0.5, 0.5]])
    );
    assert_eq!(treffer(&seite, "gross.png")["kaesten"], Value::Null);

    // Stand vor den Ausschnitten: bleibt auffindbar und kommt einmal nach.
    let id = Uuid::parse_str(&gross).unwrap();
    sqlx::query("delete from inhalt_stuecke where wurzel_id = $1 and stueck >= 10")
        .bind(id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    assert!(inhalt::ausschnitte_nachholen(&p.state).await.unwrap() >= 1);
    let seite = p.suche(&anna, "Hut", true).await;
    assert_eq!(seite["items"].as_array().unwrap().len(), 2);
    p.erfassen().await;
    let teile: i64 = sqlx::query_scalar(
        "select count(*) from inhalt_stuecke where wurzel_id = $1 and stueck >= 10",
    )
    .bind(id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(teile, 9);
    assert_eq!(inhalt::ausschnitte_nachholen(&p.state).await.unwrap(), 0);
}

/// Was vor dem Handschrift-Modell gelesen wurde, kommt genau einmal nach:
/// Fotos und PDF, nicht Textdateien – und erst, wenn der Dienst es kann.
#[tokio::test(flavor = "multi_thread")]
async fn handschrift_wird_nachgeholt() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("hanna{k}")).await;
    let mut ids = Vec::new();
    for (art, mime, name) in [
        ("image", "image/png", "zettel.png"),
        ("file", "application/pdf", "scan.pdf"),
        ("file", "text/plain", "notiz.txt"),
    ] {
        let bytes = format!("%PDF-1.4 {name} {k} SCHILD Einkauf");
        let id = p.hochladen(&anna, art, mime, name, bytes.as_bytes()).await;
        ids.push(Uuid::parse_str(&id).unwrap());
    }
    let offen = || async {
        sqlx::query_scalar::<_, Uuid>(
            "select wurzel_id from inhalt_auftraege
              where wurzel_id = any($1) and zustand = 'offen' order by 1",
        )
        .bind(&ids)
        .fetch_all(&p.state.pool)
        .await
        .unwrap()
    };
    HANDSCHRIFT.store(false, Ordering::SeqCst);
    p.erfassen().await;
    assert!(offen().await.is_empty());
    // Der Dienst hat das Modell noch nicht: nichts wird vorgemerkt.
    assert_eq!(inhalt::handschrift_nachholen(&p.state).await.unwrap(), 0);

    HANDSCHRIFT.store(true, Ordering::SeqCst);
    assert!(inhalt::handschrift_nachholen(&p.state).await.unwrap() >= 2);
    let mut soll = ids[..2].to_vec();
    soll.sort();
    assert_eq!(offen().await, soll);
    p.erfassen().await;
    assert!(offen().await.is_empty());
    assert_eq!(inhalt::handschrift_nachholen(&p.state).await.unwrap(), 0);
    HANDSCHRIFT.store(false, Ordering::SeqCst);
}

/// Was in Fotos und Scans steht, trägt Lesefehler: Die Suche verzeiht sie –
/// dort, nicht in getipptem Text, und nicht für Fremde.
#[tokio::test(flavor = "multi_thread")]
async fn lesefehler_in_fotos_und_scans() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("lena{k}")).await;
    let ben = p.konto(&format!("lars{k}")).await;
    let sammlung = p.sammlung(&anna, "Zettel").await;
    for (art, mime, name, text) in [
        (
            "image",
            "image/png",
            "zettel.png",
            "SCHILD (1) Dussedorf urarnalihey",
        ),
        ("file", "application/pdf", "scan.pdf", "GESCANNT Disseldorf"),
        (
            "file",
            "text/plain",
            "notiz.txt",
            "Getippt steht hier Disseldorf neben vielem anderen: Milch Honig Butter Apfel Birne",
        ),
        ("image", "image/png", "anders.png", "SCHILD Oberndorf"),
        ("image", "image/png", "genau.png", "SCHILD Hotel Düsseldorf"),
    ] {
        let id = p
            .hochladen(&anna, art, mime, name, format!("{k} {text}").as_bytes())
            .await;
        p.ablegen(&anna, &sammlung, &id).await;
    }
    p.erfassen().await;
    assert_eq!(
        p.namen(&anna, "Düsseldorf", true).await,
        ["genau.png", "scan.pdf", "zettel.png"]
    );
    // Genau Gelesenes steht vorn.
    let r = p.suche(&anna, "Düsseldorf", true).await;
    assert_eq!(r["items"][0]["attachment"]["fileName"], "genau.png");
    assert!(p.namen(&ben, "Düsseldorf", true).await.is_empty());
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

const FOTO_ZWEI: &[u8] = b"strand GESICHTER anna bert";

impl Probe {
    /// Alles Biometrische zu dieser Datei bzw. diesem Konto (oder allen).
    async fn zahl(&self, sql: &str, id: Option<&str>) -> i64 {
        sqlx::query_scalar(sql)
            .bind(id.map(|i| Uuid::parse_str(i).unwrap()))
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }

    async fn gesichtsdaten(&self, datei: &str) -> i64 {
        self.zahl(
            "select (select count(*) from gesicht_funde where wurzel_id = $1)
                  + (select count(*) from gesicht_vorlagen where wurzel_id = $1)",
            Some(datei),
        )
        .await
    }

    async fn ruf(&self, methode: &str, pfad: &str, wer: &Konto, rumpf: Option<Value>) -> Value {
        let (s, r) = self
            .senden(methode, &format!("/api/v1{pfad}"), Some(&wer.token), rumpf)
            .await;
        assert!(s.is_success(), "{methode} {pfad}: {s} {r}");
        r
    }

    async fn status(
        &self,
        methode: &str,
        pfad: &str,
        wer: &Konto,
        rumpf: Option<Value>,
    ) -> StatusCode {
        self.senden(methode, &format!("/api/v1{pfad}"), Some(&wer.token), rumpf)
            .await
            .0
    }

    async fn foto_zeigen(&self, wer: &Konto, foto: &[u8], kasten: &str) -> (StatusCode, Value) {
        let anfrage = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/gesichter/ich/foto{kasten}"))
            .header("authorization", format!("Bearer {}", wer.token))
            .body(Body::from(foto.to_vec()))
            .unwrap();
        let antwort = self.router.clone().oneshot(anfrage).await.unwrap();
        let status = antwort.status();
        let roh = antwort.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&roh).unwrap_or(Value::Null))
    }

    /// Vorgemerkte Vorlagen rechnen (auch die der Nebenaufgabe abwarten).
    async fn nachholen(&self) {
        for _ in 0..50 {
            inhalt::gesicht::vorlagen_nachholen(&self.state)
                .await
                .unwrap();
            if self
                .zahl(
                    "select count(*) from gesicht_vorlagen where vektor is null and $1::uuid is null",
                    None,
                )
                .await
                == 0
            {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("Vorlagen werden nicht fertig");
    }

    async fn personen(&self, wer: &Konto, datei: &str) -> Value {
        self.ruf("GET", &format!("/dateien/{datei}/personen"), wer, None)
            .await
    }

    async fn saubere_gesichter(&self) {
        for sql in [
            "delete from gesicht_personen",
            "delete from inhalt_auftraege where stufe = 'gesicht'",
            "update gesicht_einstellungen set modell = 'sface', private_gruppen = false",
        ] {
            sqlx::query(sql).execute(&self.state.pool).await.unwrap();
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn personen_nur_mit_einwilligung() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let (n_anna, n_bert) = (format!("anna{k}"), format!("bert{k}"));
    // Die Dateien gehören jemand anderem: Die Namenssuche kennt auch Besitzer.
    let wirt = p.konto(&format!("wirt{k}")).await;
    let anna = p.konto(&n_anna).await;
    let bert = p.konto(&n_bert).await;
    let fremd = p.konto(&format!("fremd{k}")).await;
    let ordner = p.sammlung(&wirt, &format!("Leute {k}")).await;
    let mut ids = Vec::new();
    for (name, inhalt) in [
        ("beide.png", FOTO_ZWEI),
        ("anna.png", b"hut GESICHTER anna".as_slice()),
        ("leer.png", b"torte".as_slice()),
        ("weg.png", b"GESICHTER anna".as_slice()),
    ] {
        let id = p.hochladen(&wirt, "image", "image/png", name, inhalt).await;
        p.ablegen(&wirt, &ordner, &id).await;
        ids.push(id);
    }
    let film = p
        .hochladen(&wirt, "video", "video/mp4", "film.mp4", b"\0\0\0\0FILM....")
        .await;
    p.ablegen(&wirt, &ordner, &film).await;
    let [beide, solo, leer, weg] = <[String; 4]>::try_from(ids).unwrap();
    for wer in [&anna, &bert] {
        p.ruf(
            "POST",
            &format!("/collections/{ordner}/grants"),
            &wirt,
            Some(json!({ "userId": wer.id, "level": "view" })),
        )
        .await;
    }

    // Vorgabe aus: keine Stufe, keine Auswahl, nichts gespeichert.
    p.erfassen().await;
    assert_eq!(p.gesichtsdaten(&beide).await, 0);
    let auftraege = "select count(*) from inhalt_auftraege
                      where stufe = 'gesicht' and ($1::uuid is null or wurzel_id = $1)";
    assert_eq!(p.zahl(auftraege, None).await, 0);
    let (s, _) = p.foto_zeigen(&anna, FOTO_ZWEI, "").await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let gesichter_pfad = format!("/dateien/{beide}/gesichter");
    assert_eq!(
        p.status("GET", &gesichter_pfad, &anna, None).await,
        StatusCode::FORBIDDEN
    );

    // Einwilligen, ein Foto zeigen, das eigene Gesicht wählen.
    p.ruf("PUT", "/gesichter/ich", &anna, Some(json!({ "an": true })))
        .await;
    let (s, r) = p.foto_zeigen(&anna, FOTO_ZWEI, "").await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["gesichter"].as_array().unwrap().len(), 2);
    assert_eq!(r["gesichter"][0]["bild"], "QQ==");
    assert!(r["gesichter"][0].get("vektor").is_none());
    assert_eq!(
        p.ruf("GET", "/gesichter/ich", &anna, None).await["vorlagen"],
        0
    );
    let (s, r) = p
        .foto_zeigen(&anna, FOTO_ZWEI, "?kasten=0.05,0.1,0.1,0.2")
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    p.erfassen().await;

    // Anna steht überall, wo sie ist – Berts Gesicht hinterlässt nichts.
    let hier = p.personen(&bert, &beide).await;
    assert_eq!(hier["funde"].as_array().unwrap().len(), 1, "{hier}");
    assert_eq!(hier["funde"][0]["name"], n_anna.as_str());
    assert_eq!(hier["funde"][0]["zustand"], "vorschlag");
    assert_eq!(hier["funde"][0]["meins"], false);
    assert_eq!(
        p.zahl(
            "select count(*) from gesicht_vorlagen where $1::uuid is null",
            None
        )
        .await,
        1
    );
    let im_film = p.personen(&anna, &film).await;
    assert_eq!(im_film["funde"][0]["stelleMs"], 65_000);
    let anzahl = "select gesichter::bigint from inhalt_auftraege
                   where stufe = 'gesicht' and wurzel_id = $1";
    assert_eq!(p.zahl(anzahl, Some(&beide)).await, 2);
    assert_eq!(p.zahl(anzahl, Some(&leer)).await, 0);

    // Suche: Person, Person + Inhalt, beide Personen zusammen; nie für Fremde.
    let alle = vec!["anna.png", "beide.png", "film.mp4", "weg.png"];
    assert_eq!(p.namen(&bert, &n_anna, true).await, alle);
    assert_eq!(
        p.namen(&bert, &format!("{n_anna} mit Hut"), true).await,
        vec!["anna.png"]
    );
    // Bert ist (noch) nirgends erkannt: Die Antwort sagt, wen sie kennt.
    let seite = p
        .suche(&anna, &format!("{n_anna} und {n_bert}"), true)
        .await;
    assert_eq!(seite["inhalt"]["personen"], json!([n_anna]));
    assert_eq!(
        p.namen(&anna, &format!("{n_anna} in München"), true).await,
        vec!["film.mp4"]
    );
    assert!(p.namen(&fremd, &n_anna, true).await.is_empty());
    assert_eq!(
        p.status("GET", &format!("/dateien/{beide}/personen"), &fremd, None)
            .await,
        StatusCode::NOT_FOUND
    );

    // Entscheiden darf nur Anna selbst – andere höchstens mit ihrer Erlaubnis.
    let fund = hier["funde"][0]["id"].as_str().unwrap().to_string();
    let entscheiden = format!("/gesichter/funde/{fund}");
    assert_eq!(
        p.status("PUT", &entscheiden, &bert, Some(json!({ "ja": true })))
            .await,
        StatusCode::FORBIDDEN
    );
    p.ruf("PUT", &entscheiden, &anna, Some(json!({ "ja": true })))
        .await;
    p.nachholen().await;
    let ich = p.ruf("GET", "/gesichter/ich", &anna, None).await;
    assert_eq!(
        (&ich["vorlagen"], &ich["bestaetigt"]),
        (&json!(2), &json!(1))
    );
    // Ein Nein bleibt, auch wenn alles noch einmal verglichen wird.
    let solo_fund = p.personen(&anna, &solo).await["funde"][0]["id"].clone();
    p.ruf(
        "PUT",
        &format!("/gesichter/funde/{}", solo_fund.as_str().unwrap()),
        &anna,
        Some(json!({ "ja": false })),
    )
    .await;
    // Bert kommt dazu und nimmt sich aus dem gemeinsamen Foto: Alles mit
    // Gesichtern wird noch einmal verglichen, das leere Foto nicht.
    p.ruf("PUT", "/gesichter/ich", &bert, Some(json!({ "an": true })))
        .await;
    let anna_kasten = json!({ "kasten": [0.05, 0.1, 0.1, 0.2] });
    assert_eq!(
        p.status("POST", &gesichter_pfad, &bert, Some(anna_kasten))
            .await,
        StatusCode::CONFLICT
    );
    let bert_kasten = json!({ "kasten": [0.25, 0.1, 0.1, 0.2] });
    p.ruf("POST", &gesichter_pfad, &bert, Some(bert_kasten))
        .await;
    p.nachholen().await;
    let offen = "select count(*) from inhalt_auftraege
                  where stufe = 'gesicht' and wurzel_id = $1 and zustand = 'offen'";
    assert_eq!(p.zahl(offen, Some(&beide)).await, 1);
    assert_eq!(p.zahl(offen, Some(&leer)).await, 0);
    p.erfassen().await;
    assert!(p.personen(&anna, &solo).await["funde"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        p.namen(&anna, &format!("{n_anna} und {n_bert}"), true)
            .await,
        vec!["beide.png"]
    );
    let stand = inhalt::stand(&p.state).await.unwrap();
    let stand = serde_json::to_value(&stand).unwrap();
    assert_eq!(stand["gesichter"]["zugestimmt"], 2);
    assert_eq!(stand["stufen"][3]["aktiv"], true, "{}", stand["stufen"][3]);

    // Der Export nennt alles.
    let export = p.ruf("GET", "/users/me/export", &anna, None).await;
    let teil = &export["personenAufFotos"];
    assert!(teil["einwilligung"]["seit"].is_string(), "{teil}");
    assert_eq!(teil["vorlagen"].as_array().unwrap().len(), 2);
    assert!(teil["funde"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["datei"] == "beide.png"));

    // Löschen, Ausnehmen, Verschlüsseln, Tresor: Die Gesichtsdaten gehen mit –
    // jeweils in derselben Transaktion.
    assert!(p.gesichtsdaten(&weg).await > 0);
    let id = |i: &str| Uuid::parse_str(i).unwrap();
    for (sql, datei) in [
        (
            "update attachments set im_tresor = true where id = $1",
            &weg,
        ),
        (
            "insert into e2e_dateien (wurzel_id, zustand) values ($1, 'verschluesselt')",
            &weg,
        ),
        ("delete from attachments where id = $1", &weg),
        (
            "update attachments set im_tresor = true where id = $1",
            &beide,
        ),
    ] {
        let mut tx = p.state.pool.begin().await.unwrap();
        sqlx::query("delete from collection_items where attachment_id = $1")
            .bind(id(datei))
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(sql)
            .bind(id(datei))
            .execute(&mut *tx)
            .await
            .unwrap();
        let rest: i64 = sqlx::query_scalar(
            "select (select count(*) from gesicht_funde where wurzel_id = $1)
                  + (select count(*) from gesicht_vorlagen where wurzel_id = $1)
                  + (select count(*) from inhalt_auftraege where wurzel_id = $1 and stufe = 'gesicht')",
        )
        .bind(id(datei))
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(rest, 0, "{sql}");
        tx.rollback().await.unwrap();
    }
    let aus = |pfad: &'static str, rumpf: Value| p.status("PUT", pfad, &wirt, Some(rumpf));
    let ausnehmen = json!({ "ids": [weg], "kontext": true });
    assert_eq!(aus("/dateien/suche/aus", ausnehmen).await, StatusCode::OK);
    assert_eq!(p.gesichtsdaten(&weg).await, 0);

    // Während jemand löscht, schreibt niemand Gesichtsdaten (und wartet nicht).
    let mut sperre = p.state.pool.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock_shared(gesicht_schloss())")
        .execute(&mut *sperre)
        .await
        .unwrap();
    assert_eq!(
        p.status("PUT", &entscheiden, &anna, Some(json!({ "ja": true })))
            .await,
        StatusCode::CONFLICT
    );
    sperre.rollback().await.unwrap();

    // Widerruf: alles von Anna weg, Berts Daten bleiben.
    p.ruf("PUT", "/gesichter/ich", &anna, Some(json!({ "an": false })))
        .await;
    let von = "select (select count(*) from gesicht_personen where user_id = $1)
                    + (select count(*) from gesicht_vorlagen v
                        where not exists (select 1 from gesicht_personen p where p.id = v.person_id))";
    assert_eq!(p.zahl(von, Some(&anna.id)).await, 0);
    assert_eq!(p.zahl(von, Some(&bert.id)).await, 1);
    assert!(p.namen(&bert, &n_anna, true).await.is_empty());
    let hier = p.personen(&anna, &beide).await;
    assert_eq!(hier["funde"].as_array().unwrap().len(), 1);
    assert_eq!(hier["funde"][0]["userId"], bert.id.as_str());

    // Konto gelöscht: Berts Gesichtsdaten auch.
    sqlx::query("delete from users where id = $1")
        .bind(id(&bert.id))
        .execute(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(
        p.zahl(
            "select count(*) from gesicht_vorlagen where $1::uuid is null",
            None
        )
        .await,
        0
    );
}

/// „Andere dürfen mich zuordnen“: eigene Einwilligung, nur ein Vorschlag, und
/// eine Vorlage erst mit dem Ja der Person selbst.
#[tokio::test(flavor = "multi_thread")]
async fn andere_ordnen_nur_mit_erlaubnis_und_nur_als_vorschlag_zu() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let n_anna = format!("anna{k}");
    let anna = p.konto(&n_anna).await;
    let bert = p.konto(&format!("bert{k}")).await;
    // Berts eigene Sammlung: Anna darf das Foto nicht öffnen.
    let foto = p
        .hochladen(&bert, "image", "image/png", "fest.png", FOTO_ZWEI)
        .await;
    let ordner = p.sammlung(&bert, &format!("Fest {k}")).await;
    p.ablegen(&bert, &ordner, &foto).await;
    let pfad = format!("/dateien/{foto}/gesichter");
    let links = json!({ "kasten": [0.05, 0.1, 0.1, 0.2], "userId": anna.id });
    let rechts = json!({ "kasten": [0.25, 0.1, 0.1, 0.2], "userId": anna.id });
    let vorlagen = "select count(*) from gesicht_vorlagen where $1::uuid is null";

    // Die zweite Einwilligung gibt es nur mit der ersten …
    let erlauben = json!({ "durchAndere": true });
    assert_eq!(
        p.status("PUT", "/gesichter/ich", &anna, Some(erlauben.clone()))
            .await,
        StatusCode::FORBIDDEN
    );
    let ich = p
        .ruf("PUT", "/gesichter/ich", &anna, Some(json!({ "an": true })))
        .await;
    assert_eq!(ich["durchAndere"], false);
    // … und die erste allein erlaubt anderen nichts.
    assert_eq!(p.personen(&bert, &foto).await["zuordenbar"], json!([]));
    for (methode, rumpf) in [("GET", None), ("POST", Some(links.clone()))] {
        assert_eq!(
            p.status(methode, &pfad, &bert, rumpf).await,
            StatusCode::FORBIDDEN
        );
    }

    let ich = p
        .ruf("PUT", "/gesichter/ich", &anna, Some(erlauben.clone()))
        .await;
    assert_eq!(ich["durchAndere"], true);
    let hier = p.personen(&bert, &foto).await;
    assert_eq!(hier["zuordenbar"][0]["name"], n_anna.as_str());
    assert_eq!(hier["gesichter"], true);
    assert_eq!(p.personen(&bert, &foto).await["zugestimmt"], false);
    p.ruf("GET", &pfad, &bert, None).await;
    p.ruf("POST", &pfad, &bert, Some(links.clone())).await;
    p.nachholen().await;

    // Ein Vorschlag: gefunden wird sie, eine Vorlage gibt es nicht.
    let fund = p.personen(&bert, &foto).await["funde"][0].clone();
    assert_eq!(fund["zustand"], "vorschlag");
    assert_eq!(
        (&fund["vonMir"], &fund["meins"]),
        (&json!(true), &json!(false))
    );
    assert_eq!(p.zahl(vorlagen, None).await, 0);
    assert_eq!(p.namen(&bert, &n_anna, true).await, vec!["fest.png"]);

    // Anna sieht, wer es war – aber nichts über die fremde Datei, und
    // bestätigen kann sie nur, was sie sieht.
    let meine = p.ruf("GET", "/gesichter/ich/funde", &anna, None).await;
    let mein = &meine["items"][0];
    assert!(mein["attachment"].is_null(), "{mein}");
    assert_eq!(mein["von"], format!("bert{k}").as_str());
    let entscheiden = format!("/gesichter/funde/{}", mein["id"].as_str().unwrap());
    assert_eq!(
        p.status("PUT", &entscheiden, &anna, Some(json!({ "ja": true })))
            .await,
        StatusCode::NOT_FOUND
    );
    // Ein Nein geht, und dabei bleibt es für dieses Gesicht.
    p.ruf("PUT", &entscheiden, &anna, Some(json!({ "ja": false })))
        .await;
    assert_eq!(
        p.status("POST", &pfad, &bert, Some(links)).await,
        StatusCode::FORBIDDEN
    );

    // Das andere Gesicht; das Vergleichen des Servers räumt es nicht weg.
    p.ruf("POST", &pfad, &bert, Some(rechts.clone())).await;
    let (s, r) = p
        .foto_zeigen(&bert, FOTO_ZWEI, "?kasten=0.05,0.1,0.1,0.2")
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{r}");
    p.ruf("PUT", "/gesichter/ich", &bert, Some(json!({ "an": true })))
        .await;
    let (s, r) = p
        .foto_zeigen(&bert, FOTO_ZWEI, "?kasten=0.05,0.1,0.1,0.2")
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    p.erfassen().await;
    let von_anna = |hier: &Value| {
        hier["funde"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["userId"] == anna.id.as_str())
            .cloned()
    };
    let fund = von_anna(&p.personen(&bert, &foto).await).expect("bleibt stehen");

    // Bert nimmt es zurück, ordnet neu zu; Anna darf das Foto jetzt sehen und
    // bestätigt – erst jetzt entsteht ihre Vorlage.
    let fpfad = format!("/gesichter/funde/{}", fund["id"].as_str().unwrap());
    assert_eq!(
        p.status("DELETE", &fpfad, &anna, None).await,
        StatusCode::NOT_FOUND
    );
    p.ruf("DELETE", &fpfad, &bert, None).await;
    assert!(von_anna(&p.personen(&bert, &foto).await).is_none());
    p.ruf("POST", &pfad, &bert, Some(rechts.clone())).await;
    p.ruf(
        "POST",
        &format!("/collections/{ordner}/grants"),
        &bert,
        Some(json!({ "userId": anna.id, "level": "view" })),
    )
    .await;
    let vorher = p.zahl(vorlagen, None).await;
    let fund = von_anna(&p.personen(&anna, &foto).await).unwrap();
    let entscheiden = format!("/gesichter/funde/{}", fund["id"].as_str().unwrap());
    p.ruf("PUT", &entscheiden, &anna, Some(json!({ "ja": true })))
        .await;
    p.nachholen().await;
    assert_eq!(p.zahl(vorlagen, None).await, vorher + 1);
    assert_eq!(
        p.status("POST", &pfad, &bert, Some(rechts)).await,
        StatusCode::CONFLICT
    );

    // Ausschalten nimmt Unbestätigtes mit, Bestätigtes bleibt.
    let zweites = p
        .hochladen(&bert, "image", "image/png", "zwei.png", FOTO_ZWEI)
        .await;
    p.ruf(
        "POST",
        &format!("/dateien/{zweites}/gesichter"),
        &bert,
        Some(json!({ "kasten": [0.25, 0.1, 0.1, 0.2], "userId": anna.id })),
    )
    .await;
    p.ruf(
        "PUT",
        "/gesichter/ich",
        &anna,
        Some(json!({ "durchAndere": false })),
    )
    .await;
    assert!(von_anna(&p.personen(&bert, &zweites).await).is_none());
    assert!(von_anna(&p.personen(&bert, &foto).await).is_some());
}

/// Was der Server über jemand anderen vermutet, beurteilt, wer das Bild sieht:
/// Nein geht immer (und zurück), Ja nur mit Erlaubnis – eine Vorlage entsteht nie.
#[tokio::test(flavor = "multi_thread")]
async fn vermutungen_ueber_andere_beurteilen() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let n_anna = format!("antje{k}");
    let anna = p.konto(&n_anna).await;
    let bert = p.konto(&format!("bernd{k}")).await;
    let cora = p.konto(&format!("cora{k}")).await;
    p.ruf("PUT", "/gesichter/ich", &anna, Some(json!({ "an": true })))
        .await;
    let (s, r) = p
        .foto_zeigen(&anna, b"GESICHTER anna", "?kasten=0.05,0.1,0.1,0.2")
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let foto = p
        .hochladen(&bert, "image", "image/png", "fest.png", FOTO_ZWEI)
        .await;
    let ordner = p.sammlung(&bert, &format!("Fest {k}")).await;
    p.ablegen(&bert, &ordner, &foto).await;
    p.erfassen().await;
    let zahl = "select count(*) from gesicht_vorlagen where $1::uuid is null";
    let vorlagen = p.zahl(zahl, None).await;

    let von_anna = |hier: Value| {
        hier["funde"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["userId"] == anna.id.as_str())
            .cloned()
    };
    let fund = von_anna(p.personen(&bert, &foto).await).expect("vermutet");
    assert_eq!(
        (&fund["beurteilbar"], &fund["zustimmbar"]),
        (&json!(true), &json!(false))
    );
    let pfad = format!("/gesichter/funde/{}", fund["id"].as_str().unwrap());
    let ja = Some(json!({ "ja": true }));
    let nein = Some(json!({ "ja": false }));
    // Wer das Bild nicht sieht, erfährt nichts und sagt nichts.
    assert_eq!(
        p.status("PUT", &pfad, &cora, nein.clone()).await,
        StatusCode::NOT_FOUND
    );
    // „Stimmt“ nur mit der zweiten Einwilligung.
    assert_eq!(
        p.status("PUT", &pfad, &bert, ja.clone()).await,
        StatusCode::FORBIDDEN
    );

    // Nein: weg aus der Suche, auch nach erneutem Vergleichen – und zurück.
    assert_eq!(p.namen(&bert, &n_anna, true).await, vec!["fest.png"]);
    p.ruf("PUT", &pfad, &bert, nein).await;
    p.erfassen().await;
    assert!(p.namen(&bert, &n_anna, true).await.is_empty());
    let hier = von_anna(p.personen(&bert, &foto).await).unwrap();
    assert_eq!(hier["vonMirAbgelehnt"], true);
    assert_eq!(
        p.status("DELETE", &pfad, &cora, None).await,
        StatusCode::NOT_FOUND
    );
    p.ruf("DELETE", &pfad, &bert, None).await;
    assert_eq!(p.namen(&bert, &n_anna, true).await, vec!["fest.png"]);

    // Ja mit Erlaubnis: ein Vorschlag mit Namen, keine Vorlage.
    p.ruf(
        "PUT",
        "/gesichter/ich",
        &anna,
        Some(json!({ "durchAndere": true })),
    )
    .await;
    p.ruf("PUT", &pfad, &bert, ja).await;
    p.nachholen().await;
    let hier = von_anna(p.personen(&bert, &foto).await).unwrap();
    assert_eq!(
        (&hier["zustand"], &hier["vonMir"]),
        (&json!("vorschlag"), &json!(true))
    );
    assert_eq!(p.zahl(zahl, None).await, vorlagen);
}

/// Die Suche in EINER Sammlung: samt Untersammlungen, mit Inhalt und Personen,
/// und nie mehr, als man sehen darf.
#[tokio::test(flavor = "multi_thread")]
async fn suche_in_einer_sammlung() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let anna = p.konto(&format!("ada{k}")).await;
    let bert = p.konto(&format!("bodo{k}")).await;
    let fest = p.sammlung(&anna, &format!("Sommer{k}")).await;
    let andere = p.sammlung(&anna, &format!("Winter{k}")).await;
    let unter = p
        .ruf(
            "POST",
            "/collections",
            &anna,
            Some(json!({ "name": "Unten", "parentId": fest })),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    for (name, ordner) in [("eins", &fest), ("zwei", &andere), ("drei", &unter)] {
        let datei = p
            .hochladen(
                &anna,
                "image",
                "image/png",
                &format!("{name}{k}.png"),
                b"strand hut",
            )
            .await;
        p.ablegen(&anna, ordner, &datei).await;
    }
    p.erfassen().await;
    let in_sammlung = |wer: &Konto, text: String| {
        let (token, fest) = (wer.token.clone(), fest.clone());
        let p = &p;
        async move {
            let pfad = format!(
                "/api/v1/dateien/suche?q={}&inhalt=true&sammlung={fest}",
                urlencoding::encode(&text)
            );
            let (s, r) = p.senden("GET", &pfad, Some(&token), None).await;
            assert_eq!(s, StatusCode::OK, "{r}");
            let mut n: Vec<String> = r["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t["attachment"]["fileName"].as_str().unwrap().to_string())
                .collect();
            n.sort();
            (n, r)
        }
    };
    let beide = vec![format!("drei{k}.png"), format!("eins{k}.png")];
    assert_eq!(in_sammlung(&anna, k.clone()).await.0, beide);
    // Der Name der offenen Sammlung trifft nicht einfach alles darin.
    assert!(in_sammlung(&anna, format!("Sommer{k}")).await.0.is_empty());
    let (n, r) = in_sammlung(&anna, "hut".into()).await;
    assert_eq!(n, beide, "{r}");
    assert_eq!(r["inhalt"]["bilderGefragt"], true);
    assert_eq!(r["inhalt"]["bilder"], true);
    assert!(in_sammlung(&bert, k.clone()).await.0.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn markierungen_private_gruppen_und_modellwechsel() {
    let _allein = NACHEINANDER.lock().await;
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[24..].to_string();
    let n_bert = format!("berta{k}");
    let anna = p.konto(&format!("annika{k}")).await;
    let bert = p.konto(&n_bert).await;
    let ordner = p.sammlung(&anna, &format!("Fest {k}")).await;
    let foto = p
        .hochladen(
            &anna,
            "image",
            "image/png",
            "fest.png",
            b"GESICHTER anna oma",
        )
        .await;
    let oma = p
        .hochladen(&anna, "image", "image/png", "oma.png", b"GESICHTER oma")
        .await;
    for a in [&foto, &oma] {
        p.ablegen(&anna, &ordner, a).await;
    }
    p.erfassen().await;

    // Von Hand: Mitglied und freier Name, ohne jede Biometrie.
    let pfad = format!("/dateien/{foto}/personen");
    p.ruf("POST", &pfad, &anna, Some(json!({ "userId": bert.id })))
        .await;
    p.ruf(
        "POST",
        &pfad,
        &anna,
        Some(json!({ "name": format!("Tante Käthe{k}") })),
    )
    .await;
    assert_eq!(p.namen(&anna, &n_bert, true).await, vec!["fest.png"]);
    assert_eq!(
        p.namen(&anna, &format!("Fotos von Tante Käthe{k}"), true)
            .await,
        vec!["fest.png"]
    );
    // Bert darf die Datei nicht öffnen, sich aber austragen – und dabei bleibt es.
    assert_eq!(
        p.status("GET", &pfad, &bert, None).await,
        StatusCode::NOT_FOUND
    );
    let meine = p.ruf("GET", "/gesichter/markierungen", &bert, None).await;
    assert!(meine["items"][0]["fileName"].is_null(), "{meine}");
    let eintrag = format!(
        "/dateien/personen/{}",
        meine["items"][0]["id"].as_str().unwrap()
    );
    p.ruf("DELETE", &eintrag, &bert, None).await;
    assert!(p.namen(&anna, &n_bert, true).await.is_empty());
    assert_eq!(
        p.status("POST", &pfad, &anna, Some(json!({ "userId": bert.id })))
            .await,
        StatusCode::FORBIDDEN
    );

    // Private Gruppen: erst, wenn der Admin sie erlaubt.
    let gesicht = json!({ "kasten": [0.25, 0.1, 0.1, 0.2], "name": format!("Oma{k}") });
    let gpfad = format!("/dateien/{foto}/gesichter");
    assert_eq!(
        p.status("POST", &gpfad, &anna, Some(gesicht.clone())).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status(
            "PUT",
            "/admin/gesichter",
            &anna,
            Some(json!({ "privateGruppen": true }))
        )
        .await,
        StatusCode::FORBIDDEN
    );
    let admin = p.konto(&format!("chefin{k}")).await;
    for sql in [
        "update users set is_admin = true where id = $1",
        "insert into konten.globale_admins (konto_id) values ($1)",
    ] {
        sqlx::query(sql)
            .bind(Uuid::parse_str(&admin.id).unwrap())
            .execute(&p.state.pool)
            .await
            .unwrap();
    }
    p.ruf(
        "PUT",
        "/admin/gesichter",
        &admin,
        Some(json!({ "privateGruppen": true })),
    )
    .await;
    p.ruf("POST", &gpfad, &anna, Some(gesicht)).await;
    p.nachholen().await;
    p.erfassen().await;
    let hier = p.personen(&anna, &oma).await;
    assert_eq!(hier["funde"][0]["privat"], true, "{hier}");
    assert_eq!(
        p.namen(&anna, &format!("Oma{k}"), true).await,
        vec!["fest.png", "oma.png"]
    );
    // Auch wer die Sammlung sieht, erfährt nichts von Annas Gruppe.
    p.ruf(
        "POST",
        &format!("/collections/{ordner}/grants"),
        &anna,
        Some(json!({ "userId": bert.id, "level": "view" })),
    )
    .await;
    assert!(p.personen(&bert, &oma).await["funde"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(p.namen(&bert, &format!("Oma{k}"), true).await.is_empty());

    // Anderes Modell: nur mit bestätigter Lizenz; alte Vektoren sind weg, das
    // bestätigte Foto wird neu beschrieben, Vermutungen kommen neu.
    let modell = |m: &str, l: bool| json!({ "modell": m, "lizenzBestaetigt": l });
    let mpfad = "/admin/gesichter/modell";
    assert_eq!(
        p.status("PUT", mpfad, &anna, Some(modell("buffalo_l", true)))
            .await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        p.status("PUT", mpfad, &admin, Some(modell("buffalo_l", false)))
            .await,
        StatusCode::BAD_REQUEST
    );
    p.ruf("PUT", mpfad, &admin, Some(modell("buffalo_l", true)))
        .await;
    p.nachholen().await;
    let alt = "select count(*) from gesicht_vorlagen
                where $1::uuid is null and (modell <> 'buffalo_l' or length(vektor) <> 2048)";
    assert_eq!(p.zahl(alt, None).await, 0);
    p.erfassen().await;
    assert_eq!(
        p.personen(&anna, &oma).await["funde"][0]["zustand"],
        "vorschlag"
    );
    let bestaetigt = "select count(*) from gesicht_einstellungen where lizenz_von = $1";
    assert_eq!(p.zahl(bestaetigt, Some(&admin.id)).await, 1);

    // Abgeschaltet: alle privaten Gruppen sofort weg.
    p.ruf(
        "PUT",
        "/admin/gesichter",
        &admin,
        Some(json!({ "privateGruppen": false })),
    )
    .await;
    assert_eq!(
        p.zahl(
            "select count(*) from gesicht_personen where $1::uuid is null",
            None
        )
        .await,
        0
    );
    assert_eq!(
        p.zahl(
            "select count(*) from gesicht_vorlagen where $1::uuid is null",
            None
        )
        .await,
        0
    );
}
