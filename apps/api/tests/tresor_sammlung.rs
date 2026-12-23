//! Der Tresor (Migration 0116): eine feste, immer verschlüsselte Sammlung je
//! Person. Geprüft wird, was der Server zusagt – nur Verschlüsseltes hinein,
//! nichts heraus, nie in einer Suche, „Meine Uploads“ oder bei anderen, das
//! Schloss ohne Kontopäckchen, die Zahl der Versuche, Sperren, Löschen und
//! die Grenze der Verwaltung samt Protokoll.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use http_body_util::BodyExt;
use p256::pkcs8::EncodePublicKey;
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

impl Drop for Probe {
    fn drop(&mut self) {
        let vorrat = self.state.pool.clone();
        tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(vorrat.close()));
    }
}

#[derive(Clone)]
struct Konto {
    token: String,
    id: Uuid,
}

const SALZ: &str = "c2FsenNhbHpzYWx6c2FsenNhbHo";
const HUELLE: &str = "aHVlbGxlLWdlaGVpbQ";

impl Probe {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        k: &Konto,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {}", k.token));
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

    async fn konto(&self, name: &str, saat: u8) -> Konto {
        let request = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/register")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "username": name, "displayName": name, "password": "richtigespasswort",
                }))
                .unwrap(),
            ))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        let k = Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        };
        let (s, b) = self
            .call(
                "PUT",
                "/e2e/konto",
                &k,
                Some(json!({
                    "ecdhPublic": spki(saat), "ecdsaPublic": spki(saat.wrapping_add(100)),
                    "sicherung": "c2ljaGVydW5n",
                })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{b}");
        k
    }

    async fn hochladen(
        &self,
        k: &Konto,
        kind: &str,
        mime: &str,
        name: &str,
        bytes: &[u8],
    ) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/media/uploads",
                k,
                Some(json!({"kind": kind, "mime": mime, "size": bytes.len(), "fileName": name})),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----tresorgrenze";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n")
                .as_bytes(),
        );
        body.extend_from_slice(format!("Content-Type: {mime}\r\n\r\n").as_bytes());
        body.extend_from_slice(bytes);
        body.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", k.token))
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

    async fn geheim(&self, k: &Konto, groesse: usize) -> String {
        self.hochladen(
            k,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            &vec![7u8; groesse],
        )
        .await
    }

    async fn roh(&self, k: &Konto, uri: &str) -> StatusCode {
        let request = Request::builder()
            .method("GET")
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {}", k.token))
            .body(Body::empty())
            .unwrap();
        self.router.clone().oneshot(request).await.unwrap().status()
    }

    /// Tresor ohne Schloss einrichten, gibt die Kennung der Sammlung zurück.
    async fn einrichten(&self, k: &Konto) -> String {
        let (s, stand) = self.call("GET", "/tresor-sammlung", k, None).await;
        assert_eq!(s, StatusCode::OK, "{stand}");
        assert_eq!(stand["eingerichtet"], false);
        let (s, stand) = self
            .call(
                "POST",
                "/tresor-sammlung/einrichten",
                k,
                Some(json!({ "konto": { "verpackt": "AQIDBA", "signatur": "c2ln" } })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{stand}");
        assert_eq!(stand["eingerichtet"], true);
        assert_eq!(stand["schloss"], false);
        stand["collectionId"].as_str().unwrap().to_string()
    }

    /// Verschlüsselt in den Tresor legen und anmelden (nur das Sammlungspäckchen).
    async fn ablegen(&self, k: &Konto, tresor: &str, anhang: &str) -> (StatusCode, Value) {
        let (s, b) = self
            .call(
                "POST",
                &format!("/collections/{tresor}/items"),
                k,
                Some(json!({ "attachmentId": anhang })),
            )
            .await;
        if s != StatusCode::CREATED {
            return (s, b);
        }
        let item = b["id"].as_str().unwrap().to_string();
        let (s, b) = self
            .call(
                "POST",
                &format!("/e2e/dateien/{anhang}/anmelden"),
                k,
                Some(json!({
                    "schluessel": [],
                    "sammlungen": [{ "collectionId": tresor, "epoche": 1, "verpackt": "cGFlY2tjaGVu" }],
                })),
            )
            .await;
        assert_eq!(s, StatusCode::NO_CONTENT, "{b}");
        (StatusCode::CREATED, json!({ "id": item }))
    }

    async fn zahl(&self, sql: &str, id: Uuid) -> i64 {
        sqlx::query_scalar(sql)
            .bind(id)
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }
}

fn spki(saat: u8) -> String {
    let mut roh = [saat.max(1); 32];
    roh[0] = 1;
    let geheim = p256::SecretKey::from_slice(&roh).unwrap();
    let der = geheim.public_key().to_public_key_der().unwrap();
    URL_SAFE_NO_PAD.encode(der.as_bytes())
}

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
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
    std::env::set_var("DATABASE_POOL_MAX", "6");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/tresor-s-{}", Uuid::now_v7().simple()),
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

fn eintraege(b: &Value) -> Vec<String> {
    b["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["attachment"]["id"].as_str().unwrap().to_string())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn nur_verschluesseltes_hinein_nichts_heraus() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("tanna{k}"), 3).await;
    let ben = p.konto(&format!("tben{k}"), 4).await;
    let tresor = p.einrichten(&anna).await;

    // Die Sammlung steht in der Liste, als Tresor, nur für Anna.
    let (_, liste) = p.call("GET", "/collections", &anna, None).await;
    let eintrag = liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == tresor.as_str())
        .cloned();
    assert_eq!(eintrag.unwrap()["art"], "tresor");
    let (_, liste) = p.call("GET", "/collections", &ben, None).await;
    assert!(!liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["id"] == tresor.as_str()));

    // Klartext nimmt der Tresor nicht an.
    let foto = p
        .hochladen(&anna, "file", "text/plain", "geheim.txt", b"klartext")
        .await;
    let (s, b) = p
        .call(
            "POST",
            &format!("/collections/{tresor}/items"),
            &anna,
            Some(json!({ "attachmentId": foto })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");

    // Verschlüsselt: ja – aber ohne Kontopäckchen und ohne blinde Token.
    let datei = p.geheim(&anna, 64).await;
    let (s, _) = p
        .call(
            "POST",
            &format!("/collections/{tresor}/items"),
            &anna,
            Some(json!({ "attachmentId": datei })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let (s, b) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{datei}/anmelden"),
            &anna,
            Some(json!({
                "schluessel": [{ "userId": anna.id, "verpackt": "AQIDBA", "signatur": "c2ln" }],
                "sammlungen": [{ "collectionId": tresor, "epoche": 1, "verpackt": "cGFlY2tjaGVu" }],
            })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "Kontopäckchen: {b}");
    let (s, b) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{datei}/anmelden"),
            &anna,
            Some(json!({
                "schluessel": [],
                "sammlungen": [{ "collectionId": tresor, "epoche": 1, "verpackt": "cGFlY2tjaGVu",
                                 "suchindex": ["0123456789abcdef0123456789abcdef"] }],
            })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "Suchindex: {b}");
    let (s, b) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{datei}/anmelden"),
            &anna,
            Some(json!({
                "schluessel": [],
                "sammlungen": [{ "collectionId": tresor, "epoche": 1, "verpackt": "cGFlY2tjaGVu" }],
            })),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "{b}");
    let (s, inhalt) = p
        .call("GET", &format!("/collections/{tresor}/items"), &anna, None)
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(eintraege(&inhalt), vec![datei.clone()]);
    assert_eq!(
        p.roh(&anna, &format!("/media/{datei}/bytes")).await,
        StatusCode::OK
    );

    // Ben sieht nichts davon – weder Sammlung noch Datei.
    let (s, _) = p
        .call("GET", &format!("/collections/{tresor}/items"), &ben, None)
        .await;
    assert!(
        s == StatusCode::FORBIDDEN || s == StatusCode::NOT_FOUND,
        "{s}"
    );
    assert_ne!(
        p.roh(&ben, &format!("/media/{datei}/bytes")).await,
        StatusCode::OK
    );

    // Nichts heraus: andere Sammlung, Chat, Rechte, Weiterreichen der Datei.
    let (s, andere) = p
        .call(
            "POST",
            "/collections",
            &anna,
            Some(json!({ "name": "Normal" })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    let andere = andere["id"].as_str().unwrap().to_string();
    let (s, b) = p
        .call(
            "POST",
            &format!("/collections/{andere}/items"),
            &anna,
            Some(json!({ "attachmentId": datei })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");
    let (s, chat) = p
        .call(
            "POST",
            "/conversations",
            &anna,
            Some(json!({ "type": "group", "title": "Runde", "memberIds": [ben.id] })),
        )
        .await;
    assert!(s.is_success(), "{chat}");
    let chat = chat["id"].as_str().unwrap();
    let (s, b) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &anna,
            Some(json!({ "type": "file", "attachmentIds": [datei] })),
        )
        .await;
    assert!(!s.is_success(), "In den Chat: {s} {b}");
    let item: Uuid =
        sqlx::query_scalar("select id from collection_items where attachment_id = $1::uuid")
            .bind(&datei)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    let (s, _) = p
        .call(
            "POST",
            &format!("/collections/items/{item}/grants"),
            &anna,
            Some(json!({ "userId": ben.id, "level": "view" })),
        )
        .await;
    assert!(!s.is_success(), "Recht am Eintrag: {s}");
    let (s, _) = p
        .call(
            "POST",
            &format!("/collections/{tresor}/grants"),
            &anna,
            Some(json!({ "userId": ben.id, "level": "view" })),
        )
        .await;
    assert!(!s.is_success(), "Recht an der Sammlung: {s}");
    let (s, _) = p
        .call(
            "PATCH",
            &format!("/collections/{tresor}/items/{item}"),
            &anna,
            Some(json!({ "collectionId": andere })),
        )
        .await;
    assert!(!s.is_success(), "Verschieben: {s}");
    // Jeder Weg in der Datenbank, nicht nur die Routen.
    let kopie = sqlx::query(
        "insert into attachments (id, uploader_id, kind, mime, size, file_name, storage_key, status, quelle_id)
         values ($1, $2, 'file', 'application/octet-stream', 1, 'x', 'x', 'ready', $3::uuid)",
    )
    .bind(Uuid::now_v7())
    .bind(anna.id)
    .bind(&datei)
    .execute(&p.state.pool)
    .await;
    assert!(kopie.is_err(), "Fassung mit quelle_id");

    // Weder „Meine Uploads“ noch irgendeine Suche.
    let eigene: Uuid = sqlx::query_scalar(
        "select id from collections where art = 'eigene' and created_by = $1 and deleted_at is null",
    )
    .bind(anna.id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    let (_, uploads) = p
        .call("GET", &format!("/collections/{eigene}/items"), &anna, None)
        .await;
    assert!(!eintraege(&uploads).contains(&datei), "{uploads}");
    let (s, treffer) = p
        .call("GET", "/dateien/suche?q=verschluesselt", &anna, None)
        .await;
    assert_eq!(s, StatusCode::OK, "{treffer}");
    assert!(!treffer.to_string().contains(&datei), "{treffer}");
    let (s, treffer) = p.call("GET", "/dateien/suche?q=tresor", &anna, None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!treffer.to_string().contains(&datei), "{treffer}");
    let (durchsuchbar, inhalt_durchsuchbar): (bool, bool) = sqlx::query_as(
        "select datei_durchsuchbar(wurzel_id, besitzer_id), datei_inhalt_durchsuchbar(wurzel_id, besitzer_id)
           from attachments where id = $1::uuid",
    )
    .bind(&datei)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert!(!durchsuchbar && !inhalt_durchsuchbar);
    let (_, schluessel) = p.call("GET", "/e2e/sammlung-schluessel", &anna, None).await;
    assert!(!schluessel.to_string().contains(&tresor), "{schluessel}");
    assert_eq!(
        p.zahl(
            "select count(*) from e2e_datei_suchindex where collection_id = $1",
            tresor.parse().unwrap()
        )
        .await,
        0
    );

    // Herausnehmen löscht die Datei ganz – sie liegt ja sonst nirgends.
    let (s, _) = p
        .call(
            "DELETE",
            &format!("/collections/{tresor}/items/{item}"),
            &anna,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(
        p.zahl(
            "select count(*) from attachments where id = $1",
            datei.parse().unwrap()
        )
        .await,
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn schloss_ohne_kontopaeckchen_und_gezaehlte_versuche() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("sanna{k}"), 5).await;
    let tresor = p.einrichten(&anna).await;
    let sammlung: Uuid = tresor.parse().unwrap();
    assert_eq!(
        p.zahl(
            "select count(*) from e2e_sammlung_schluessel where collection_id = $1",
            sammlung
        )
        .await,
        1
    );

    // Zu wenige Runden, Schloss UND Kontopäckchen: beides nicht.
    let (s, _) = p
        .call(
            "PUT",
            "/tresor-sammlung/schloss",
            &anna,
            Some(json!({ "passwort": { "salz": SALZ, "iterationen": 1000, "huelle": HUELLE } })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = p
        .call(
            "PUT",
            "/tresor-sammlung/schloss",
            &anna,
            Some(json!({
                "konto": { "verpackt": "AQIDBA", "signatur": "c2ln" },
                "passwort": { "salz": SALZ, "iterationen": 600000, "huelle": HUELLE },
            })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, stand) = p
        .call(
            "PUT",
            "/tresor-sammlung/schloss",
            &anna,
            Some(json!({
                "passwort": { "salz": SALZ, "iterationen": 600000, "huelle": HUELLE },
                "wiederherstellung": { "huelle": "d2gtaHVlbGxl" },
                "passkeys": [{ "credentialId": "Y3JlZA", "prfSalz": SALZ, "huelle": "cGstaHVlbGxl", "name": "Laptop" }],
            })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{stand}");
    assert_eq!(stand["schloss"], true);
    assert_eq!(stand["passkeys"].as_array().unwrap().len(), 1);
    assert!(
        !stand.to_string().contains(HUELLE),
        "Der Stand verrät keine Hülle"
    );
    // Mit Schloss liegt der Schlüssel nicht mehr beim Konto – und kommt auch
    // über keinen anderen Weg dorthin zurück.
    assert_eq!(
        p.zahl(
            "select count(*) from e2e_sammlung_schluessel where collection_id = $1",
            sammlung
        )
        .await,
        0
    );
    let (s, _) = p
        .call(
            "POST",
            &format!("/collections/{tresor}/e2e/schluessel"),
            &anna,
            Some(json!([{ "userId": anna.id, "epoche": 1, "verpackt": "AQIDBA", "signatur": "c2ln" }])),
        )
        .await;
    assert!(!s.is_success(), "Nachreichen: {s}");
    assert_eq!(
        p.zahl(
            "select count(*) from e2e_sammlung_schluessel where collection_id = $1",
            sammlung
        )
        .await,
        0
    );

    // Versuche: fünf Hüllen je Minute, dann ist Schluss.
    for _ in 0..5 {
        let (s, h) = p
            .call(
                "POST",
                "/tresor-sammlung/oeffnen",
                &anna,
                Some(json!({ "art": "passwort" })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{h}");
        assert_eq!(h["huelle"], HUELLE);
        assert_eq!(h["iterationen"], 600000);
    }
    let (s, _) = p
        .call(
            "POST",
            "/tresor-sammlung/oeffnen",
            &anna,
            Some(json!({ "art": "passkey", "credentialId": "Y3JlZA" })),
        )
        .await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
    sqlx::query("update tresor_abrufe set zeit = zeit - interval '2 minutes' where user_id = $1")
        .bind(anna.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let (s, h) = p
        .call(
            "POST",
            "/tresor-sammlung/oeffnen",
            &anna,
            Some(json!({ "art": "passkey", "credentialId": "Y3JlZA" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{h}");
    assert_eq!(h["prfSalz"], SALZ);

    // Schloss wieder ab: Der Schlüssel liegt wieder beim Konto.
    let (s, stand) = p
        .call(
            "PUT",
            "/tresor-sammlung/schloss",
            &anna,
            Some(json!({
                "konto": { "verpackt": "AQIDBA", "signatur": "c2ln" },
                "passwortEntfernen": true,
            })),
        )
        .await;
    assert_eq!(
        s,
        StatusCode::BAD_REQUEST,
        "Passkey hält das Schloss noch: {stand}"
    );
    let (s, stand) = p
        .call(
            "PUT",
            "/tresor-sammlung/schloss",
            &anna,
            Some(json!({
                "konto": { "verpackt": "AQIDBA", "signatur": "c2ln" },
                "passwortEntfernen": true,
                "passkeysEntfernen": ["Y3JlZA"],
            })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{stand}");
    assert_eq!(stand["schloss"], false);
    assert_eq!(stand["wiederherstellung"], false);
    assert_eq!(
        p.zahl(
            "select count(*) from e2e_sammlung_schluessel where collection_id = $1",
            sammlung
        )
        .await,
        1
    );

    // Automatische Sperre: 1 bis 60 Minuten.
    let (s, _) = p
        .call(
            "PUT",
            "/tresor-sammlung/einstellungen",
            &anna,
            Some(json!({ "autoSperreMin": 0 })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, stand) = p
        .call(
            "PUT",
            "/tresor-sammlung/einstellungen",
            &anna,
            Some(json!({ "autoSperreMin": 12 })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(stand["autoSperreMin"], 12);
}

#[tokio::test(flavor = "multi_thread")]
async fn verwaltung_sperrt_loescht_begrenzt_mit_protokoll() {
    let p = probe!();
    let k = kurz();
    let anna = p.konto(&format!("vanna{k}"), 6).await;
    let chef = p.konto(&format!("vchef{k}"), 7).await;
    let tresor = p.einrichten(&anna).await;
    let datei = p.geheim(&anna, 100).await;
    assert_eq!(
        p.ablegen(&anna, &tresor, &datei).await.0,
        StatusCode::CREATED
    );

    // Nur Admins.
    let (s, _) = p.call("GET", "/admin/tresore", &anna, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    sqlx::query("update users set is_admin = true where id = $1")
        .bind(chef.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let (s, liste) = p.call("GET", "/admin/tresore", &chef, None).await;
    assert_eq!(s, StatusCode::OK, "{liste}");
    let zeile = liste["tresore"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["userId"] == anna.id.to_string())
        .cloned()
        .unwrap();
    assert_eq!(zeile["belegtBytes"], 100);
    assert!(
        !liste.to_string().contains("verschluesselt.bin"),
        "keine Dateinamen"
    );

    // Sperren nur mit Begründung; danach weder hinein noch heraus.
    let (s, _) = p
        .call(
            "POST",
            &format!("/admin/tresore/{}/sperren", anna.id),
            &chef,
            Some(json!({ "grund": "" })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = p
        .call(
            "POST",
            &format!("/admin/tresore/{}/sperren", anna.id),
            &chef,
            Some(json!({ "grund": "Hinweis auf Rechtsverstoß" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_ne!(
        p.roh(&anna, &format!("/media/{datei}/bytes")).await,
        StatusCode::OK
    );
    let neu = p.geheim(&anna, 10).await;
    let (s, _) = p
        .call(
            "POST",
            &format!("/collections/{tresor}/items"),
            &anna,
            Some(json!({ "attachmentId": neu })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, stand) = p.call("GET", "/tresor-sammlung", &anna, None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(stand["gesperrt"]["grund"], "Hinweis auf Rechtsverstoß");
    let (s, _) = p
        .call(
            "POST",
            &format!("/admin/tresore/{}/entsperren", anna.id),
            &chef,
            Some(json!({ "grund": "Geprüft, unbegründet" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        p.roh(&anna, &format!("/media/{datei}/bytes")).await,
        StatusCode::OK
    );

    // Grenze: 150 Bytes – 100 liegen schon, 60 passen nicht mehr.
    let (s, _) = p
        .call(
            "PUT",
            "/admin/tresore/grenze",
            &chef,
            Some(json!({ "hoechstensBytes": 150 })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let gross = p.geheim(&anna, 60).await;
    let (s, b) = p
        .call(
            "POST",
            &format!("/collections/{tresor}/items"),
            &anna,
            Some(json!({ "attachmentId": gross })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{b}");
    assert!(b.to_string().contains("voll"), "{b}");
    let (_, stand) = p.call("GET", "/tresor-sammlung", &anna, None).await;
    assert_eq!(stand["hoechstensBytes"], 150);
    assert_eq!(stand["belegtBytes"], 100);
    let (s, _) = p
        .call(
            "PUT",
            "/admin/tresore/grenze",
            &chef,
            Some(json!({ "hoechstensBytes": null })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);

    // Löschen: alles weg, die Bytes in den Müll, Anna kann neu einrichten.
    let schluessel: String =
        sqlx::query_scalar("select storage_key from attachments where id = $1::uuid")
            .bind(&datei)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    let (s, _) = p
        .call(
            "POST",
            &format!("/admin/tresore/{}/loeschen", anna.id),
            &chef,
            Some(json!({ "grund": "Behördliche Anordnung" })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        p.zahl(
            "select count(*) from attachments where besitzer_id = $1 and im_tresor",
            anna.id
        )
        .await,
        0
    );
    let im_muell: bool =
        sqlx::query_scalar("select exists (select 1 from storage_muell where storage_key = $1)")
            .bind(&schluessel)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(im_muell);
    let (_, stand) = p.call("GET", "/tresor-sammlung", &anna, None).await;
    assert_eq!(stand["eingerichtet"], false);
    assert_eq!(
        p.zahl(
            "select count(*) from tresor_protokoll where user_id = $1",
            anna.id
        )
        .await,
        3,
        "gesperrt, entsperrt, gelöscht"
    );
    let gruende: Vec<String> =
        sqlx::query_scalar("select grund from tresor_protokoll where user_id = $1 order by zeit")
            .bind(anna.id)
            .fetch_all(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(gruende[2], "Behördliche Anordnung");
    p.einrichten(&anna).await;
}
