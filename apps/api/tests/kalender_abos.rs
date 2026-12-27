//! Abonnierte öffentliche Kalender: anlegen nur mit lesbarem Kalender,
//! Rechte (Admins, Terminverwaltung), SSRF-Schutz auch nach Umleitungen,
//! bedingter Abruf (304), Grenzen (Grösse, Anzahl, 5000 Termine), „für mich
//! ausblenden“, nur ausdrückliche Erinnerungen und nichts im eigenen ICS-Abo.

use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use chrono::{Duration, Utc};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
use initiative_api::services::kalender_abos;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

struct Probe {
    router: Router,
    state: AppState,
    push: Mitschnitt,
}

impl Drop for Probe {
    fn drop(&mut self) {
        let vorrat = self.state.pool.clone();
        tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(vorrat.close()));
    }
}

struct Konto {
    token: String,
    id: Uuid,
}

impl Probe {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        wer: &Konto,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {}", wer.token));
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
        let text = String::from_utf8_lossy(&bytes).to_string();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::String(text)),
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
        assert_eq!(response.status(), StatusCode::CREATED);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        }
    }

    async fn termine(&self, wer: &Konto) -> Vec<Value> {
        let von = (Utc::now() - Duration::days(40)).to_rfc3339();
        let bis = (Utc::now() + Duration::days(400)).to_rfc3339();
        let (status, liste) = self
            .call(
                "GET",
                &format!(
                    "/kalender-abos/termine?from={}&to={}",
                    urlencoding::encode(&von),
                    urlencoding::encode(&bis)
                ),
                wer,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"].as_array().unwrap().clone()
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
    std::env::set_var("DATABASE_POOL_MAX", "12");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/kalenderabos-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    let push = state.push.mitschneiden();
    Some(Probe {
        router: app::build(state.clone()),
        state,
        push,
    })
}

/* ---------- Der Testserver ---------------------------------------------------- */

#[derive(Default)]
struct Server {
    /// Zweite Fassung des Kalenders (anderer ETag, ein Termin mehr).
    neu: AtomicBool,
    abrufe: AtomicUsize,
    /// Was als `If-None-Match` ankam.
    bedingt: Mutex<Vec<String>>,
}

fn kalender(neu: bool) -> String {
    let jahr = Utc::now().format("%Y").to_string().parse::<i32>().unwrap() + 1;
    let mut zeilen = vec![
        "BEGIN:VCALENDAR".to_string(),
        "VERSION:2.0".into(),
        "X-WR-CALNAME:Feiertage Bayern".into(),
        "BEGIN:VEVENT".into(),
        "UID:neujahr".into(),
        format!("DTSTART;VALUE=DATE:{jahr}0101"),
        "SUMMARY:Neujahr".into(),
        "END:VEVENT".into(),
        "BEGIN:VEVENT".into(),
        "UID:dreikoenig".into(),
        format!("DTSTART;VALUE=DATE:{jahr}0106"),
        "SUMMARY:Heilige Drei Könige".into(),
        "END:VEVENT".into(),
    ];
    if neu {
        zeilen.extend([
            "BEGIN:VEVENT".to_string(),
            "UID:mai".into(),
            format!("DTSTART;VALUE=DATE:{jahr}0501"),
            "SUMMARY:Tag der Arbeit".into(),
            "END:VEVENT".into(),
        ]);
    }
    zeilen.push("END:VCALENDAR".into());
    zeilen.join("\r\n")
}

fn viele() -> String {
    let mut ics = String::from("BEGIN:VCALENDAR\r\n");
    let tag = (Utc::now() + Duration::days(30))
        .format("%Y%m%d")
        .to_string();
    for i in 0..6000 {
        ics.push_str(&format!(
            "BEGIN:VEVENT\r\nUID:spiel{i}\r\nDTSTART:{tag}T{:02}{:02}{:02}Z\r\nSUMMARY:Spiel {i}\r\nEND:VEVENT\r\n",
            i / 3600,
            (i / 60) % 60,
            i % 60
        ));
    }
    ics.push_str("END:VCALENDAR\r\n");
    ics
}

fn antwort(status: &str, kopf: &str, rumpf: &[u8]) -> Vec<u8> {
    let mut a = format!(
        "HTTP/1.1 {status}\r\n{kopf}Content-Length: {}\r\nConnection: close\r\n\r\n",
        rumpf.len()
    )
    .into_bytes();
    a.extend_from_slice(rumpf);
    a
}

async fn testserver(server: Arc<Server>) -> u16 {
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = lauscher.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((mut leitung, _)) = lauscher.accept().await else {
                break;
            };
            let server = server.clone();
            tokio::spawn(async move {
                let mut puffer = vec![0u8; 8192];
                let gelesen = leitung.read(&mut puffer).await.unwrap_or(0);
                let anfrage = String::from_utf8_lossy(&puffer[..gelesen]).to_string();
                let pfad = anfrage.split_whitespace().nth(1).unwrap_or("/").to_string();
                let etag_kam = anfrage.lines().find_map(|z| {
                    z.to_ascii_lowercase()
                        .starts_with("if-none-match:")
                        .then(|| z[14..].trim().to_string())
                });
                let antwort: Vec<u8> = match pfad.as_str() {
                    "/feiertage.ics" => {
                        server.abrufe.fetch_add(1, Ordering::SeqCst);
                        let neu = server.neu.load(Ordering::SeqCst);
                        let etag = if neu { "\"v2\"" } else { "\"v1\"" };
                        if let Some(kam) = etag_kam {
                            server.bedingt.lock().unwrap().push(kam.clone());
                            if kam == etag {
                                antwort("304 Not Modified", &format!("ETag: {etag}\r\n"), b"")
                            } else {
                                antwort(
                                    "200 OK",
                                    &format!("Content-Type: text/calendar\r\nETag: {etag}\r\n"),
                                    kalender(neu).as_bytes(),
                                )
                            }
                        } else {
                            antwort(
                                "200 OK",
                                &format!("Content-Type: text/calendar\r\nETag: {etag}\r\n"),
                                kalender(neu).as_bytes(),
                            )
                        }
                    }
                    "/viele.ics" => antwort(
                        "200 OK",
                        "Content-Type: text/calendar\r\n",
                        viele().as_bytes(),
                    ),
                    "/kein-ics" => antwort(
                        "200 OK",
                        "Content-Type: text/html\r\n",
                        b"<html>Hallo</html>",
                    ),
                    "/gross.ics" => {
                        // Angekündigt grösser als 5 MB: wird gar nicht gelesen.
                        let kopf = "HTTP/1.1 200 OK\r\nContent-Type: text/calendar\r\nContent-Length: 6000000\r\nConnection: close\r\n\r\nBEGIN:VCALENDAR\r\n";
                        kopf.as_bytes().to_vec()
                    }
                    "/umleitung-lokal" => antwort(
                        "302 Found",
                        &format!("Location: https://127.0.0.1:{port}/feiertage.ics\r\n"),
                        b"",
                    ),
                    "/umleitung-http" => antwort(
                        "302 Found",
                        "Location: http://example.org/feiertage.ics\r\n",
                        b"",
                    ),
                    "/umleitung-gut" => antwort(
                        "302 Found",
                        &format!("Location: http://abo.test:{port}/feiertage.ics\r\n"),
                        b"",
                    ),
                    _ => antwort("404 Not Found", "", b""),
                };
                let _ = leitung.write_all(&antwort).await;
                let _ = leitung.shutdown().await;
            });
        }
    });
    port
}

#[tokio::test(flavor = "multi_thread")]
async fn abonnieren_abrufen_grenzen_und_schutz() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let server = Arc::new(Server::default());
    let port = testserver(server.clone()).await;
    initiative_api::services::messages::linkvorschau::testname_eintragen(
        "abo.test",
        IpAddr::V4(Ipv4Addr::LOCALHOST),
    );
    let n = Uuid::now_v7().simple().to_string()[20..].to_string();
    let anna = p.konto(&format!("ka{n}")).await;
    let bodo = p.konto(&format!("kb{n}")).await;
    let cleo = p.konto(&format!("kc{n}")).await;
    let fremd = p.konto(&format!("kf{n}")).await;
    let (_, chat) = p
        .call(
            "POST",
            "/conversations",
            &anna,
            Some(json!({ "type": "group", "title": "Verein", "memberIds": [bodo.id, cleo.id] })),
        )
        .await;
    let chat = chat["id"].as_str().unwrap().to_string();
    let basis = format!("/conversations/{chat}/kalender-abos");
    let url = |pfad: &str| format!("http://abo.test:{port}{pfad}");

    // ---- Nur Admins (und die Terminverwaltung) ---------------------------------
    let (status, _) = p
        .call(
            "POST",
            &basis,
            &bodo,
            Some(json!({ "url": url("/feiertage.ics") })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p.call("GET", &basis, &fremd, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // ---- SSRF und Unlesbares: abgelehnt, nichts gespeichert ---------------------
    for (adresse, erwartet) in [
        ("http://example.org/feiertage.ics".to_string(), "https"),
        ("ftp://example.org/feiertage.ics".to_string(), "https"),
        (
            format!("https://127.0.0.1:{port}/feiertage.ics"),
            "nicht erlaubt",
        ),
        (
            "https://169.254.169.254/latest/meta-data".to_string(),
            "nicht erlaubt",
        ),
        ("https://[::1]/x.ics".to_string(), "nicht erlaubt"),
        (
            format!("https://localhost:{port}/feiertage.ics"),
            "internes Netz",
        ),
        (url("/umleitung-lokal"), "nicht erlaubt"),
        (url("/umleitung-http"), "https"),
        (url("/kein-ics"), "kein Kalender"),
        (url("/gross.ics"), "5 MB"),
        (url("/gibtsnicht.ics"), "nicht erreichbar"),
    ] {
        let (status, fehler) = p
            .call("POST", &basis, &anna, Some(json!({ "url": adresse })))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{adresse}: {fehler}");
        assert!(fehler.to_string().contains(erwartet), "{adresse}: {fehler}");
    }
    let zeilen: i64 =
        sqlx::query_scalar("select count(*) from kalender_abos where conversation_id = $1")
            .bind(Uuid::parse_str(&chat).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(zeilen, 0);

    // ---- Anlegen: über eine erlaubte Umleitung, Name aus dem Kalender -------------
    let (status, abo) = p
        .call(
            "POST",
            &basis,
            &anna,
            Some(json!({ "url": url("/umleitung-gut"), "farbe": "#f97316" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{abo}");
    assert_eq!(abo["name"], "Feiertage Bayern");
    assert_eq!(abo["anzahl"], 2);
    assert_eq!(abo["farbe"], "#f97316");
    let abo_id = abo["id"].as_str().unwrap().to_string();
    let (status, _) = p
        .call(
            "POST",
            &basis,
            &anna,
            Some(json!({ "url": url("/umleitung-gut") })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        p.call(
            "POST",
            &basis,
            &anna,
            Some(json!({ "url": url("/feiertage.ics"), "farbe": "rot" }))
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );

    // Die Adresse sehen nur, die pflegen dürfen.
    let (_, liste) = p.call("GET", &basis, &bodo, None).await;
    assert_eq!(liste["darfVerwalten"], false);
    assert_eq!(liste["abos"][0]["url"], Value::Null);
    let (_, liste) = p.call("GET", &basis, &anna, None).await;
    assert_eq!(liste["abos"][0]["url"], url("/umleitung-gut"));

    // ---- Termine als eigene Ebene, ganztägig mit Tag ------------------------------
    let termine = p.termine(&bodo).await;
    let titel: Vec<&str> = termine
        .iter()
        .map(|t| t["titel"].as_str().unwrap())
        .collect();
    assert_eq!(titel, vec!["Neujahr", "Heilige Drei Könige"]);
    assert_eq!(termine[0]["ganztags"], true);
    assert!(termine[0]["tag"].as_str().unwrap().ends_with("-01-01"));
    assert!(termine[0]["bisTag"].as_str().unwrap().ends_with("-01-02"));
    assert_eq!(termine[0]["farbe"], "#f97316");
    assert!(p.termine(&fremd).await.is_empty());
    let von = urlencoding::encode(&Utc::now().to_rfc3339()).to_string();
    let (status, _) = p
        .call(
            "GET",
            &format!("/kalender-abos/termine?from={von}&to={von}&conversationId={chat}"),
            &fremd,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Für mich ausblenden – die anderen sehen weiter.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/kalender-abos/{abo_id}/ausblenden"),
            &bodo,
            Some(json!({ "ausgeblendet": true })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(p.termine(&bodo).await.is_empty());
    // Die Ebene bleibt in der Übersicht – zum Wiedereinblenden, ohne Adresse.
    let (status, ebenen) = p.call("GET", "/kalender-abos", &bodo, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ebenen["items"][0]["ausgeblendet"], true);
    assert_eq!(ebenen["items"][0]["url"], Value::Null);
    let (_, ebenen) = p.call("GET", "/kalender-abos", &fremd, None).await;
    assert_eq!(ebenen["items"], json!([]));
    assert_eq!(p.termine(&cleo).await.len(), 2);
    p.call(
        "PUT",
        &format!("/kalender-abos/{abo_id}/ausblenden"),
        &bodo,
        Some(json!({ "ausgeblendet": false })),
    )
    .await;

    // ---- Bedingter Abruf: unverändert (304), dann neu ----------------------------
    let row = kalender_abos::abo_laden(&p.state.pool, Uuid::parse_str(&abo_id).unwrap())
        .await
        .unwrap()
        .unwrap();
    let vorher = server.abrufe.load(Ordering::SeqCst);
    let ergebnis = kalender_abos::aktualisieren(&p.state, &row).await.unwrap();
    assert!(
        matches!(ergebnis, kalender_abos::Ergebnis::Unveraendert),
        "{ergebnis:?}"
    );
    assert_eq!(server.abrufe.load(Ordering::SeqCst), vorher + 1);
    assert_eq!(server.bedingt.lock().unwrap().last().unwrap(), "\"v1\"");
    server.neu.store(true, Ordering::SeqCst);
    let ergebnis = kalender_abos::aktualisieren(&p.state, &row).await.unwrap();
    assert!(
        matches!(
            ergebnis,
            kalender_abos::Ergebnis::Gespeichert { anzahl: 3, .. }
        ),
        "{ergebnis:?}"
    );
    assert_eq!(p.termine(&cleo).await.len(), 3);
    // Neu abrufen von Hand: höchstens einmal je Minute (kein zweiter Abruf).
    let vorher = server.abrufe.load(Ordering::SeqCst);
    let (status, _) = p
        .call(
            "POST",
            &format!("/kalender-abos/{abo_id}/aktualisieren"),
            &anna,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(server.abrufe.load(Ordering::SeqCst), vorher);
    // Abrufen schickt keine Mitteilung.
    assert!(p.push.lock().unwrap().is_empty());

    // ---- Terminverwaltung darf, 5000 Termine je Kalender, höchstens 10 Kalender --------
    let (_, aemter) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/aemter"),
            &anna,
            Some(json!({ "vorlage": "termine" })),
        )
        .await;
    let amt = aemter["aemter"][0]["id"].as_str().unwrap().to_string();
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/aemter/{amt}/inhaber/{}", bodo.id),
            &anna,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, viele) = p
        .call(
            "POST",
            &basis,
            &bodo,
            Some(json!({ "url": url("/viele.ics"), "name": "Spielplan" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{viele}");
    assert_eq!(viele["anzahl"], 5000);
    assert_eq!(viele["name"], "Spielplan");
    let (_, liste) = p.call("GET", &basis, &bodo, None).await;
    assert_eq!(liste["darfVerwalten"], true);
    for i in 0..8 {
        sqlx::query(
            "insert into kalender_abos (id, conversation_id, url, name) values ($1, $2, $3, 'x')",
        )
        .bind(Uuid::now_v7())
        .bind(Uuid::parse_str(&chat).unwrap())
        .bind(format!("https://example.org/{i}.ics"))
        .execute(&p.state.pool)
        .await
        .unwrap();
    }
    let (status, _) = p
        .call(
            "POST",
            &basis,
            &anna,
            Some(json!({ "url": url("/feiertage.ics") })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/kalender-abos/{}", viele["id"].as_str().unwrap()),
            &cleo,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/kalender-abos/{}", viele["id"].as_str().unwrap()),
            &bodo,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // ---- Erinnerung nur ausdrücklich, genau einmal ------------------------------------
    let termin = p.termine(&cleo).await[0].clone();
    let erinnern = format!("/kalender-abos/{abo_id}/erinnerung");
    let (status, _) = p
        .call(
            "PUT",
            &erinnern,
            &cleo,
            Some(json!({ "uid": termin["uid"], "beginn": termin["beginn"], "minuten": 60 })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = p
        .call(
            "PUT",
            &erinnern,
            &cleo,
            Some(json!({ "uid": "gibtsnicht", "beginn": termin["beginn"], "minuten": 60 })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = p
        .call(
            "PUT",
            &erinnern,
            &fremd,
            Some(json!({ "uid": termin["uid"], "beginn": termin["beginn"], "minuten": 60 })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(p.termine(&cleo).await[0]["erinnerungMinuten"], 60);
    sqlx::query("update kalender_abo_erinnerungen set erinnern_at = now() - interval '1 minute'")
        .execute(&p.state.pool)
        .await
        .unwrap();
    sqlx::query("update kalender_abos set naechster_abruf = now() + interval '1 day'")
        .execute(&p.state.pool)
        .await
        .unwrap();
    let bilanz = kalender_abos::durchgang(&p.state).await.unwrap();
    assert_eq!(bilanz.erinnert, 1);
    assert_eq!(
        kalender_abos::durchgang(&p.state).await.unwrap().erinnert,
        0
    );
    let pushes: Vec<(Uuid, String)> = p
        .push
        .lock()
        .unwrap()
        .iter()
        .map(|(wer, inhalt)| (*wer, inhalt.body.clone()))
        .collect();
    assert_eq!(pushes.len(), 1, "{pushes:?}");
    assert_eq!(pushes[0].0, cleo.id);
    assert!(pushes[0].1.contains("Neujahr"), "{pushes:?}");

    // ---- Nicht im eigenen ICS-Abo ---------------------------------------------------
    let token: String = sqlx::query_scalar("select calendar_token from users where id = $1")
        .bind(cleo.id)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    let (status, feed) = p
        .call("GET", &format!("/calendar/{token}/feed.ics"), &cleo, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!feed.to_string().contains("Neujahr"));

    // ---- Wer die Gruppe verlässt, sieht nichts mehr und wird nicht erinnert --------------
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", cleo.id),
            &cleo,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(p.termine(&cleo).await.is_empty());
    let uebrig: i64 =
        sqlx::query_scalar("select count(*) from kalender_abo_erinnerungen where user_id = $1")
            .bind(cleo.id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(uebrig, 0);
}

/// Persönliche Kalender: Nur die Person selbst sieht, ändert und löscht sie.
#[tokio::test(flavor = "multi_thread")]
async fn eigener_kalender_bleibt_privat() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let port = testserver(Arc::new(Server::default())).await;
    initiative_api::services::messages::linkvorschau::testname_eintragen(
        "abo.test",
        IpAddr::V4(Ipv4Addr::LOCALHOST),
    );
    let n = Uuid::now_v7().simple().to_string()[20..].to_string();
    let anna = p.konto(&format!("ea{n}")).await;
    let bodo = p.konto(&format!("eb{n}")).await;
    // Auch eine gemeinsame Gruppe verrät nichts.
    p.call(
        "POST",
        "/conversations",
        &anna,
        Some(json!({ "type": "group", "title": "Verein", "memberIds": [bodo.id] })),
    )
    .await;
    let url = format!("http://abo.test:{port}/feiertage.ics");
    let anlegen = json!({ "url": url, "name": "Privat" });

    let (status, abo) = p
        .call("POST", "/kalender-abos", &anna, Some(anlegen.clone()))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{abo}");
    assert_eq!(abo["conversationId"], Value::Null);
    assert_eq!(abo["anzahl"], 2);
    let id = abo["id"].as_str().unwrap().to_string();
    let (status, _) = p
        .call("POST", "/kalender-abos", &anna, Some(anlegen.clone()))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    // Derselbe Kalender bei jemand anderem ist ein eigenes Abo.
    let (status, seins) = p.call("POST", "/kalender-abos", &bodo, Some(anlegen)).await;
    assert_eq!(status, StatusCode::CREATED);
    p.call(
        "DELETE",
        &format!("/kalender-abos/{}", seins["id"].as_str().unwrap()),
        &bodo,
        None,
    )
    .await;

    assert_eq!(p.termine(&anna).await.len(), 2);
    assert!(p.termine(&bodo).await.is_empty());
    let (_, liste) = p.call("GET", "/kalender-abos/eigene", &anna, None).await;
    assert_eq!(liste["abos"][0]["url"], url);
    for pfad in ["/kalender-abos/eigene", "/kalender-abos"] {
        let (_, liste) = p.call("GET", pfad, &bodo, None).await;
        assert!(!liste.to_string().contains("Privat"), "{pfad}: {liste}");
    }
    // Die Datenauskunft nennt ihn der Person selbst.
    let (_, auskunft) = p.call("GET", "/users/me/export", &anna, None).await;
    assert_eq!(auskunft["meineAnderenKalender"][0]["adresse"], url);
    let termin = p.termine(&anna).await[0].clone();
    let erinnern = json!({ "uid": termin["uid"], "beginn": termin["beginn"], "minuten": 60 });
    for (methode, pfad, rumpf) in [
        ("PATCH", "", Some(json!({ "name": "Meins" }))),
        ("DELETE", "", None),
        ("POST", "/aktualisieren", None),
        ("PUT", "/ausblenden", Some(json!({ "ausgeblendet": true }))),
        ("PUT", "/erinnerung", Some(erinnern.clone())),
    ] {
        let (status, _) = p
            .call(methode, &format!("/kalender-abos/{id}{pfad}"), &bodo, rumpf)
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{methode} {pfad}");
    }

    // ---- Erinnerung: kommt an, führt in den Kalender ------------------------------
    let (status, _) = p
        .call(
            "PUT",
            &format!("/kalender-abos/{id}/erinnerung"),
            &anna,
            Some(erinnern),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let abo_id = Uuid::parse_str(&id).unwrap();
    sqlx::query(
        "update kalender_abo_erinnerungen set erinnern_at = now() - interval '1 minute'
          where abo_id = $1",
    )
    .bind(abo_id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    kalender_abos::durchgang(&p.state).await.unwrap();
    {
        let pushes = p.push.lock().unwrap();
        let (_, inhalt) = pushes.iter().find(|(wer, _)| *wer == anna.id).unwrap();
        assert_eq!(inhalt.url, "/kalender");
        assert!(!pushes.iter().any(|(wer, _)| *wer == bodo.id));
    }

    // Stündlich statt alle sechs Stunden.
    let row = kalender_abos::abo_laden(&p.state.pool, abo_id)
        .await
        .unwrap()
        .unwrap();
    kalender_abos::aktualisieren(&p.state, &row).await.unwrap();
    let bald: bool = sqlx::query_scalar(
        "select naechster_abruf between now() + interval '50 minutes'
                                    and now() + interval '70 minutes'
           from kalender_abos where id = $1",
    )
    .bind(abo_id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert!(bald);

    let (status, _) = p
        .call("DELETE", &format!("/kalender-abos/{id}"), &anna, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(p.termine(&anna).await.is_empty());
}
