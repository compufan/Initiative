//! Gemeinsam bearbeitete Dokumente: Rechte, Ablage in Reihenfolge,
//! Zusammenfassen, Grenzen – über REST und die Leitung `/ws/dok/{id}`.
//!
//! Der Server versteht Yjs nicht; die Tests schicken deshalb beliebige Bytes
//! als „Änderungen“ und prüfen, dass sie unverändert, vollständig und in der
//! Reihenfolge ihres Eintreffens wiederkommen.

use std::net::SocketAddr;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::services::dokumente as dok;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

struct Probe {
    router: Router,
    state: AppState,
    adresse: SocketAddr,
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

async fn probe() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "8");
    std::env::set_var("RATE_LIMIT", "false");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/dokumente-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    let router = app::build(state.clone());
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let adresse = lauscher.local_addr().unwrap();
    let dienst = router.clone();
    tokio::spawn(async move {
        axum::serve(lauscher, dienst).await.unwrap();
    });
    Some(Probe {
        router,
        state,
        adresse,
    })
}

macro_rules! probe {
    () => {
        match probe().await {
            Some(p) => p,
            None => {
                eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
                return;
            }
        }
    };
}

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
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
            .uri(format!("/api/v1{uri}"))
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
        let name = format!("{name}{}", kurz());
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

    async fn gruppe(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &a.token,
                Some(json!({
                    "type": "group",
                    "title": "Runde",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn dokument(&self, wer: &Konto, chat: &str) -> String {
        let (status, d) = self
            .call(
                "POST",
                "/dokumente",
                &wer.token,
                Some(json!({ "titel": "Packliste Zeltlager", "conversationId": chat })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{d}");
        d["id"].as_str().unwrap().to_string()
    }
}

/* ---------- Ein winziger WebSocket-Client ---------- */

struct Ws {
    s: TcpStream,
}

impl Ws {
    async fn verbinden(adresse: SocketAddr, pfad: &str) -> Ws {
        let mut s = TcpStream::connect(adresse).await.unwrap();
        let anfrage = format!(
            "GET {pfad} HTTP/1.1\r\nHost: {adresse}\r\nUpgrade: websocket\r\n\
             Connection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        s.write_all(anfrage.as_bytes()).await.unwrap();
        let mut kopf = Vec::new();
        let mut byte = [0u8; 1];
        while !kopf.ends_with(b"\r\n\r\n") {
            s.read_exact(&mut byte).await.unwrap();
            kopf.push(byte[0]);
        }
        let kopf = String::from_utf8_lossy(&kopf);
        assert!(kopf.starts_with("HTTP/1.1 101"), "{kopf}");
        Ws { s }
    }

    async fn senden(&mut self, opcode: u8, daten: &[u8]) {
        let mut paket = vec![0x80 | opcode];
        let maske = [7u8, 1, 2, 9];
        match daten.len() {
            n if n < 126 => paket.push(0x80 | n as u8),
            n if n < 65536 => {
                paket.push(0x80 | 126);
                paket.extend_from_slice(&(n as u16).to_be_bytes());
            }
            n => {
                paket.push(0x80 | 127);
                paket.extend_from_slice(&(n as u64).to_be_bytes());
            }
        }
        paket.extend_from_slice(&maske);
        paket.extend(daten.iter().enumerate().map(|(i, b)| b ^ maske[i % 4]));
        // Schlägt fehl, wenn der Server schon geschlossen hat – das prüfen die
        // Tests über `lesen`.
        let _ = self.s.write_all(&paket).await;
    }

    async fn binaer(&mut self, daten: &[u8]) {
        self.senden(0x2, daten).await;
    }

    /// Nächstes Datenpaket (Pings werden übersprungen): (Opcode, Nutzlast).
    async fn lesen(&mut self) -> (u8, Vec<u8>) {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let mut anfang = [0u8; 2];
                if self.s.read_exact(&mut anfang).await.is_err() {
                    return (0xff, Vec::new());
                }
                let opcode = anfang[0] & 0x0f;
                let laenge = match anfang[1] & 0x7f {
                    126 => {
                        let mut z = [0u8; 2];
                        self.s.read_exact(&mut z).await.unwrap();
                        u16::from_be_bytes(z) as usize
                    }
                    127 => {
                        let mut z = [0u8; 8];
                        self.s.read_exact(&mut z).await.unwrap();
                        u64::from_be_bytes(z) as usize
                    }
                    k => k as usize,
                };
                let mut nutzlast = vec![0u8; laenge];
                self.s.read_exact(&mut nutzlast).await.unwrap();
                if opcode == 0x9 || opcode == 0xA {
                    continue;
                }
                return (opcode, nutzlast);
            }
        })
        .await
        .expect("kein Paket vom Server")
    }

    async fn schlusscode(&mut self) -> u16 {
        loop {
            let (op, n) = self.lesen().await;
            if op == 0x8 {
                return u16::from_be_bytes([n[0], n[1]]);
            }
            if op == 0xff {
                return 0;
            }
        }
    }

    /// Start (Text) und Laden (Binär) lesen.
    async fn start(&mut self) -> (Value, Vec<Vec<u8>>) {
        let (op, text) = self.lesen().await;
        assert_eq!(
            op,
            0x1,
            "erst der Start: {}",
            String::from_utf8_lossy(&text)
        );
        let start: Value = serde_json::from_slice(&text).unwrap();
        let (op, laden) = self.lesen().await;
        assert_eq!(op, 0x2);
        assert_eq!(laden[0], 0x00);
        (start, dok::entpacken(&laden[1..]).unwrap())
    }
}

fn aenderung(daten: &[u8]) -> Vec<u8> {
    let mut p = vec![0x01];
    p.extend_from_slice(daten);
    p
}

fn pfad(id: &str, token: &str) -> String {
    format!("/ws/dok/{id}?token={token}")
}

/* ---------- Tests ---------- */

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn fremde_sehen_nichts_und_verbinden_nicht() {
    let probe = probe!();
    let anna = probe.konto("anna").await;
    let ben = probe.konto("ben").await;
    let fremd = probe.konto("fremd").await;
    let chat = probe.gruppe(&anna, &[&ben]).await;
    let id = probe.dokument(&anna, &chat).await;

    // Karte im Chat, mit Titel im Text (für die Suche).
    let (_, nachrichten) = probe
        .call(
            "GET",
            &format!("/conversations/{chat}/messages?limit=20"),
            &ben.token,
            None,
        )
        .await;
    let karte = nachrichten["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["type"] == "dokument")
        .expect("Karte");
    assert_eq!(karte["metadata"]["dokumentId"], id.as_str());

    // REST: Mitglied ja, Fremde nein (404, nicht 403).
    let (status, d) = probe
        .call("GET", &format!("/dokumente/{id}"), &ben.token, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(d["darfSchreiben"], true);
    assert_eq!(d["darfVerwalten"], false);
    for pfad in [
        format!("/dokumente/{id}"),
        format!("/dokumente/{id}/stand"),
        format!("/dokumente/{id}/versionen"),
    ] {
        let (status, _) = probe.call("GET", &pfad, &fremd.token, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{pfad}");
    }
    let (status, _) = probe
        .call(
            "PATCH",
            &format!("/dokumente/{id}"),
            &fremd.token,
            Some(json!({ "titel": "x" })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Suche über alle: Fremde finden es nicht, Mitglieder schon – auch mit Wortteil.
    let (_, l) = probe
        .call("GET", "/dokumente?q=zeltl", &fremd.token, None)
        .await;
    assert_eq!(l["items"].as_array().unwrap().len(), 0);
    let (_, l) = probe
        .call("GET", "/dokumente?q=zeltl", &ben.token, None)
        .await;
    assert_eq!(l["items"][0]["id"], id.as_str());

    // Die Liste rechnet den Zugang je Chat nur einmal – Sperre und
    // Urheberschaft gelten trotzdem je Dokument.
    let zweites = probe.dokument(&anna, &chat).await;
    let (status, _) = probe
        .call(
            "PATCH",
            &format!("/dokumente/{zweites}"),
            &anna.token,
            Some(json!({ "gesperrt": true })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, l) = probe
        .call(
            "GET",
            &format!("/dokumente?conversationId={chat}"),
            &ben.token,
            None,
        )
        .await;
    let items = l["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    for d in items {
        let gesperrt = d["id"] == zweites.as_str();
        assert_eq!(d["gesperrt"], gesperrt);
        assert_eq!(d["darfSchreiben"], !gesperrt, "{d}");
        assert_eq!(d["darfVerwalten"], false);
    }
    let (_, l) = probe
        .call(
            "GET",
            &format!("/dokumente?conversationId={chat}"),
            &anna.token,
            None,
        )
        .await;
    assert!(l["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|d| d["darfVerwalten"] == true));

    // Leitung: Fremde fliegen mit 4403 raus, ohne ein Byte Inhalt.
    let mut ws = Ws::verbinden(probe.adresse, &pfad(&id, &fremd.token)).await;
    assert_eq!(ws.schlusscode().await, 4403);
    // Ohne Anmeldung: 4401.
    let mut ws = Ws::verbinden(probe.adresse, &format!("/ws/dok/{id}")).await;
    assert_eq!(ws.schlusscode().await, 4401);

    // Eine Karte von Hand anlegen geht nicht.
    let (status, _) = probe
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &ben.token,
            Some(json!({ "type": "dokument", "body": "x" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = probe
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &ben.token,
            Some(json!({ "type": "text", "body": "x", "metadata": { "dokumentId": id } })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Wer austritt, verliert den Zugang.
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", ben.id),
            &ben.token,
            None,
        )
        .await;
    assert!(status.is_success(), "{status}");
    let (status, _) = probe
        .call("GET", &format!("/dokumente/{id}"), &ben.token, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn aenderungen_werden_weitergereicht_und_in_reihenfolge_geladen() {
    let probe = probe!();
    let anna = probe.konto("anna").await;
    let ben = probe.konto("ben").await;
    let chat = probe.gruppe(&anna, &[&ben]).await;
    let id = probe.dokument(&anna, &chat).await;

    let mut a = Ws::verbinden(probe.adresse, &pfad(&id, &anna.token)).await;
    let (start, teile) = a.start().await;
    assert_eq!(start["darfSchreiben"], true);
    assert_eq!(start["darfVerwalten"], true);
    assert_eq!(start["seq"], 0);
    assert!(teile.is_empty());
    let mut b = Ws::verbinden(probe.adresse, &pfad(&id, &ben.token)).await;
    b.start().await;

    // A schreibt; A bekommt Quittungen, B die Änderungen mit Nummer.
    for (i, daten) in [b"eins".as_slice(), b"zwei", b"drei"].iter().enumerate() {
        a.binaer(&aenderung(daten)).await;
        let (op, q) = a.lesen().await;
        assert_eq!((op, q[0]), (0x2, 0x04));
        assert_eq!(
            u64::from_be_bytes(q[1..9].try_into().unwrap()),
            i as u64 + 1
        );
        let (op, w) = b.lesen().await;
        assert_eq!((op, w[0]), (0x2, 0x01));
        assert_eq!(
            u64::from_be_bytes(w[1..9].try_into().unwrap()),
            i as u64 + 1
        );
        assert_eq!(&w[9..], *daten);
    }
    // Anwesenheit wird nur weitergereicht, nicht gespeichert.
    b.binaer(&[0x02, 42, 43]).await;
    let (_, w) = a.lesen().await;
    assert_eq!(w, vec![0x02, 42, 43]);

    // Wer später kommt, bekommt alles – in derselben Reihenfolge.
    let mut c = Ws::verbinden(probe.adresse, &pfad(&id, &ben.token)).await;
    let (start, teile) = c.start().await;
    assert_eq!(start["seq"], 3);
    assert_eq!(
        teile,
        vec![b"eins".to_vec(), b"zwei".to_vec(), b"drei".to_vec()]
    );

    // Textauszug für die Suche: landet in der Karte und in der Dokumentsuche.
    a.senden(
        0x1,
        json!({ "typ": "auszug", "text": "Schlafsack Isomatte Taschenlampe" })
            .to_string()
            .as_bytes(),
    )
    .await;
    let mut gefunden = false;
    for _ in 0..50 {
        let (_, l) = probe
            .call("GET", "/dokumente?q=isomat", &ben.token, None)
            .await;
        if l["items"].as_array().is_some_and(|i| !i.is_empty()) {
            gefunden = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(gefunden, "Auszug wird gesucht");
    // Und die gewöhnliche Nachrichtensuche findet die Karte über Wortteile.
    let (_, d) = probe
        .call("GET", &format!("/dokumente/{id}"), &ben.token, None)
        .await;
    let karte = d["messageId"].as_str().unwrap().to_string();
    let (status, treffer) = probe
        .call("GET", "/search/messages?q=taschenl", &ben.token, None)
        .await;
    assert_eq!(status, StatusCode::OK, "{treffer}");
    assert!(treffer.to_string().contains(&karte), "{treffer}");

    // Gesperrt: alle neu verbinden (4000), danach nur lesen; Ändern schliesst 4403.
    let (status, d) = probe
        .call(
            "PATCH",
            &format!("/dokumente/{id}"),
            &ben.token,
            Some(json!({ "gesperrt": true })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{d}");
    let (status, _) = probe
        .call(
            "PATCH",
            &format!("/dokumente/{id}"),
            &anna.token,
            Some(json!({ "gesperrt": true })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(b.schlusscode().await, 4000);
    let mut b = Ws::verbinden(probe.adresse, &pfad(&id, &ben.token)).await;
    let (start, _) = b.start().await;
    assert_eq!(start["darfSchreiben"], false);
    assert_eq!(start["gesperrt"], true);
    b.binaer(&aenderung(b"heimlich")).await;
    assert_eq!(b.schlusscode().await, 4403);
    let (status, _) = probe
        .call(
            "PATCH",
            &format!("/dokumente/{id}"),
            &ben.token,
            Some(json!({ "titel": "Neu" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (teile, _) = dok::stand_laden(&probe.state.pool, id.parse().unwrap())
        .await
        .unwrap();
    assert_eq!(teile.len(), 3, "nichts Heimliches gespeichert");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn zusammenfassen_ist_atomar_und_versionen_halten_den_stand() {
    let probe = probe!();
    let anna = probe.konto("anna").await;
    let ben = probe.konto("ben").await;
    let chat = probe.gruppe(&anna, &[&ben]).await;
    let id: Uuid = probe.dokument(&anna, &chat).await.parse().unwrap();
    let pool = &probe.state.pool;

    for i in 0..5u8 {
        dok::anhaengen(pool, id, anna.id, &[i]).await.unwrap();
    }
    // Veraltete oder unmögliche Grenzen ändern nichts.
    assert!(!dok::kompaktieren(pool, id, 9, b"S").await.unwrap());
    assert!(!dok::kompaktieren(pool, id, 0, b"S").await.unwrap());
    assert!(dok::kompaktieren(pool, id, 3, b"STAND").await.unwrap());
    let (teile, letzte) = dok::stand_laden(pool, id).await.unwrap();
    assert_eq!(letzte, 5);
    assert_eq!(teile, vec![b"STAND".to_vec(), vec![3], vec![4]]);
    assert!(
        !dok::kompaktieren(pool, id, 3, b"ALT").await.unwrap(),
        "nicht zurück"
    );

    // Version: der Stand von jetzt, verpackt.
    let version = dok::version_anlegen(pool, id, anna.id, "Erste")
        .await
        .unwrap();
    let (status, liste) = probe
        .call(
            "GET",
            &format!("/dokumente/{id}/versionen"),
            &anna.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(liste["items"][0]["id"], version.to_string());

    // Gleichzeitig anhängen und zusammenfassen: Am Ende ist jede Nummer
    // genau einmal da – entweder im Stand (≤ stand_seq) oder als Änderung.
    let mut aufgaben = Vec::new();
    for i in 0..40u8 {
        let pool = pool.clone();
        let von = anna.id;
        aufgaben.push(tokio::spawn(async move {
            if i % 5 == 0 {
                let (_, letzte) = dok::stand_laden(&pool, id).await.unwrap();
                let _ = dok::kompaktieren(&pool, id, letzte, b"Z").await;
            } else {
                dok::anhaengen(&pool, id, von, &[i]).await.unwrap();
            }
        }));
    }
    for a in aufgaben {
        a.await.unwrap();
    }
    let (stand_seq, letzte_seq, groesse): (i64, i64, i64) =
        sqlx::query_as("select stand_seq, letzte_seq, groesse from dokumente where id = $1")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap();
    let seqs: Vec<i64> = sqlx::query_scalar(
        "select seq from dokument_aenderungen where dokument_id = $1 order by seq",
    )
    .bind(id)
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(letzte_seq, 5 + 32);
    assert_eq!(seqs, ((stand_seq + 1)..=letzte_seq).collect::<Vec<_>>());
    let summe: i64 = sqlx::query_scalar(
        "select coalesce(length(stand), 0) + coalesce((select sum(length(daten)) from dokument_aenderungen where dokument_id = $1), 0)
           from dokumente where id = $1",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(groesse, summe, "Grösse stimmt nach dem Zusammenfassen");

    // Eine Version lässt sich laden und ist unabhängig vom Zusammenfassen.
    let request = Request::builder()
        .uri(format!("/api/v1/dokumente/{id}/versionen/{version}"))
        .header("authorization", format!("Bearer {}", anna.token))
        .body(Body::empty())
        .unwrap();
    let response = probe.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        dok::entpacken(&bytes).unwrap(),
        vec![b"STAND".to_vec(), vec![3], vec![4]]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn grenzen_fuer_groesse_und_tempo() {
    let probe = probe!();
    let anna = probe.konto("anna").await;
    let ben = probe.konto("ben").await;
    let chat = probe.gruppe(&anna, &[&ben]).await;
    let id_text = probe.dokument(&anna, &chat).await;
    let id: Uuid = id_text.parse().unwrap();
    let pool = &probe.state.pool;

    // Eine einzelne zu grosse Änderung.
    let gross = vec![0u8; dok::AENDERUNG_MAX_BYTES + 1];
    assert!(dok::anhaengen(pool, id, anna.id, &gross).await.is_err());
    // Das ganze Dokument voll.
    sqlx::query("update dokumente set groesse = $2 where id = $1")
        .bind(id)
        .bind(dok::DOK_MAX_BYTES - 10)
        .execute(pool)
        .await
        .unwrap();
    assert!(dok::anhaengen(pool, id, anna.id, &[0u8; 20]).await.is_err());
    let mut ws = Ws::verbinden(probe.adresse, &pfad(&id_text, &anna.token)).await;
    ws.start().await;
    ws.binaer(&aenderung(&[1u8; 20])).await;
    assert_eq!(ws.schlusscode().await, 4413);
    sqlx::query("update dokumente set groesse = 0 where id = $1")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();

    // Zu schnell: nach dem Vorrat (300) ist Schluss mit 4429.
    let mut ws = Ws::verbinden(probe.adresse, &pfad(&id_text, &anna.token)).await;
    ws.start().await;
    let mut code = 0;
    for _ in 0..600 {
        ws.binaer(&aenderung(b"x")).await;
    }
    for _ in 0..700 {
        let (op, n) = ws.lesen().await;
        if op == 0x8 {
            code = u16::from_be_bytes([n[0], n[1]]);
            break;
        }
        if op == 0xff {
            break;
        }
    }
    assert_eq!(code, 4429);

    // Gelöscht: Inhalt weg, Leitung zu.
    let mut ws = Ws::verbinden(probe.adresse, &pfad(&id_text, &anna.token)).await;
    ws.start().await;
    let (status, _) = probe
        .call("DELETE", &format!("/dokumente/{id}"), &anna.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(ws.schlusscode().await, 4410);
    let (status, _) = probe
        .call("GET", &format!("/dokumente/{id}"), &anna.token, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn dokumente_in_sammlungen_folgen_deren_rechten() {
    let probe = probe!();
    let anna = probe.konto("anna").await;
    let ben = probe.konto("ben").await;
    let (status, sammlung) = probe
        .call(
            "POST",
            "/collections",
            &anna.token,
            Some(json!({ "name": "Verein" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{sammlung}");
    let sammlung = sammlung["id"].as_str().unwrap().to_string();
    let (status, d) = probe
        .call(
            "POST",
            "/dokumente",
            &anna.token,
            Some(json!({ "titel": "Satzung", "collectionId": sammlung })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{d}");
    let id = d["id"].as_str().unwrap().to_string();
    assert!(d["messageId"].is_null());

    // Ohne Recht: nichts.
    let (status, _) = probe
        .call("GET", &format!("/dokumente/{id}"), &ben.token, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let mut ws = Ws::verbinden(probe.adresse, &pfad(&id, &ben.token)).await;
    assert_eq!(ws.schlusscode().await, 4403);
    let (status, _) = probe
        .call(
            "POST",
            "/dokumente",
            &ben.token,
            Some(json!({ "titel": "x", "collectionId": sammlung })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Ansehen: lesen ja, schreiben nein.
    let (status, g) = probe
        .call(
            "POST",
            &format!("/collections/{sammlung}/grants"),
            &anna.token,
            Some(json!({ "userId": ben.id, "level": "view" })),
        )
        .await;
    assert!(status.is_success(), "{g}");
    let (_, d) = probe
        .call("GET", &format!("/dokumente/{id}"), &ben.token, None)
        .await;
    assert_eq!(d["darfSchreiben"], false);
    let mut ws = Ws::verbinden(probe.adresse, &pfad(&id, &ben.token)).await;
    let (start, _) = ws.start().await;
    assert_eq!(start["darfSchreiben"], false);
    ws.binaer(&aenderung(b"x")).await;
    assert_eq!(ws.schlusscode().await, 4403);
    let (status, _) = probe
        .call(
            "POST",
            &format!("/dokumente/{id}/versionen"),
            &ben.token,
            Some(json!({})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (_, l) = probe
        .call(
            "GET",
            &format!("/dokumente?collectionId={sammlung}"),
            &ben.token,
            None,
        )
        .await;
    assert_eq!(l["items"].as_array().unwrap().len(), 1);

    // Ändern: schreiben ja, sperren nein.
    let (status, _) = probe
        .call(
            "POST",
            &format!("/collections/{sammlung}/grants"),
            &anna.token,
            Some(json!({ "userId": ben.id, "level": "edit" })),
        )
        .await;
    assert!(status.is_success());
    let (_, d) = probe
        .call("GET", &format!("/dokumente/{id}"), &ben.token, None)
        .await;
    assert_eq!(d["darfSchreiben"], true);
    assert_eq!(d["darfVerwalten"], false);
    let (status, _) = probe
        .call("DELETE", &format!("/dokumente/{id}"), &ben.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn abgemeldetes_geraet_fliegt_sofort_aus_der_leitung() {
    let probe = probe!();
    let anna = probe.konto("anna").await;
    let ben = probe.konto("ben").await;
    let chat = probe.gruppe(&anna, &[&ben]).await;
    let id = probe.dokument(&anna, &chat).await;

    let mut ws = Ws::verbinden(probe.adresse, &pfad(&id, &ben.token)).await;
    let (start, _) = ws.start().await;
    assert_eq!(start["darfSchreiben"], true);

    // „Gerät abmelden“ (hier das eigene): Die Dokument-Leitung schliesst
    // sofort mit 4401, nicht erst beim nächsten Neuverbinden.
    let (_, liste) = probe.call("GET", "/auth/sitzungen", &ben.token, None).await;
    let sitzung = liste["items"][0]["id"]
        .as_str()
        .expect("Sitzung")
        .to_string();
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/auth/sitzungen/{sitzung}"),
            &ben.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let code = tokio::time::timeout(std::time::Duration::from_secs(5), ws.schlusscode())
        .await
        .expect("Leitung bleibt offen");
    assert_eq!(code, 4401);
}
