//! Inhaltssuche in Ende-zu-Ende verschlüsselten Dateien (Migration 0123):
//! Aufträge für Geräte, Ansprüche, Fortsetzen, Übernahme, blinde Suche,
//! Zugriff auf die undurchsichtigen Stücke – und dass sie verschwinden,
//! sobald sie es müssen.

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

    /// Schlüssel einrichten (mit erfundenen, aber gültigen öffentlichen Schlüsseln).
    async fn schluessel(&self, k: &Konto, saat: u8) -> Value {
        let (status, body) = self
            .call(
                "PUT",
                "/e2e/konto",
                &k.token,
                Some(json!({
                    "ecdhPublic": spki(saat),
                    "ecdsaPublic": spki(saat.wrapping_add(100)),
                    "sicherung": "c2ljaGVydW5n",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn chat(&self, a: &Konto, andere: &[&Konto]) -> String {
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
}

fn spki(saat: u8) -> String {
    let mut roh = [saat.max(1); 32];
    roh[0] = 1;
    let geheim = p256::SecretKey::from_slice(&roh).unwrap();
    let der = geheim.public_key().to_public_key_der().unwrap();
    URL_SAFE_NO_PAD.encode(der.as_bytes())
}

async fn aufbauen() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "6");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/inhalt-geraet-{}", Uuid::now_v7().simple()),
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

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
}

impl Probe {
    /// Hochladen in zwei Schritten (Anlegen, Daten); gibt die Kennung zurück.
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
                &k.token,
                Some(json!({"kind": kind, "mime": mime, "size": bytes.len(), "fileName": name})),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----e2egrenze";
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
        let (status, body) = self
            .call(
                "POST",
                &format!("/media/uploads/{kennung}/complete"),
                &k.token,
                Some(json!({})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        kennung
    }
}

fn paeckchen(fuer: &[&Konto]) -> Value {
    json!(fuer
        .iter()
        .map(|k| json!({"userId": k.id, "verpackt": "AQIDBA", "signatur": "c2ln"}))
        .collect::<Vec<_>>())
}

impl Probe {
    async fn sammlung(&self, k: &Konto, name: &str) -> String {
        let (status, body) = self
            .call(
                "POST",
                "/collections",
                &k.token,
                Some(json!({"name": name})),
            )
            .await;
        assert!(status.is_success(), "{status} {body}");
        body["id"].as_str().unwrap().to_string()
    }

    async fn freigeben(&self, k: &Konto, sammlung: &str, an: &Konto) -> String {
        let (status, body) = self
            .call(
                "POST",
                &format!("/collections/{sammlung}/grants"),
                &k.token,
                Some(json!({"userId": an.id, "level": "view"})),
            )
            .await;
        assert!(status.is_success(), "{status} {body}");
        body["id"].as_str().unwrap().to_string()
    }
}

fn blind(schluessel: &[u8], token: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(schluessel).unwrap();
    mac.update(token.as_bytes());
    hex::encode(&mac.finalize().into_bytes()[..16])
}

const TEXT: &str = "text,bild";
const BLOB: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4v";

/// Ein blinder Satz, auf den Block aufgefüllt.
fn frage(token: &str) -> Value {
    let mut saetze = vec![json!({"b": 0, "w": token, "p": "0".repeat(32), "f": [token]})];
    while saetze.len() < 16 {
        saetze
            .push(json!({"b": 0, "w": "f".repeat(32), "p": "f".repeat(32), "f": ["f".repeat(32)]}));
    }
    json!({"begriffe": 1, "laengster": 0, "blind": saetze})
}

impl Probe {
    /// Noch ein Gerät desselben Kontos.
    async fn geraet(&self, k: &Konto, name: &str) -> Konto {
        let request = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/login")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({"username": name, "password": "richtigespasswort"}))
                    .unwrap(),
            ))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        assert!(response.status().is_success());
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: k.id,
        }
    }

    async fn e2e_sammlung(&self, k: &Konto, fuer: &[&Konto]) -> String {
        let s = self.sammlung(k, "Geheimes").await;
        for a in fuer {
            self.freigeben(k, &s, a).await;
        }
        let mut alle = vec![k];
        alle.extend(fuer);
        let (status, body) = self
            .call(
                "PUT",
                &format!("/collections/{s}/e2e"),
                &k.token,
                Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&alle)}})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        s
    }

    async fn geheim_hochladen(&self, k: &Konto, sammlung: &str) -> String {
        let id = self
            .hochladen(
                k,
                "file",
                "application/octet-stream",
                "verschluesselt.bin",
                b"\x09GEHEIM",
            )
            .await;
        let (status, body) = self
            .call(
                "POST",
                &format!("/collections/{sammlung}/items"),
                &k.token,
                Some(json!({"attachmentId": id})),
            )
            .await;
        assert!(status.is_success(), "{body}");
        let (status, body) = self
            .call(
                "POST",
                &format!("/e2e/dateien/{id}/anmelden"),
                &k.token,
                Some(json!({"schluessel": paeckchen(&[k]),
                    "sammlungen": [{"collectionId": sammlung, "epoche": 1, "verpackt": "QUJD"}]})),
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
        id
    }

    async fn anspruch(&self, k: &Konto, stufen: &str) -> Value {
        let stufen: Vec<&str> = stufen.split(',').collect();
        let (status, body) = self
            .call(
                "POST",
                "/inhalt/geraet/anspruch",
                &k.token,
                Some(json!({"stufen": stufen})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn stueck(&self, k: &Konto, w: &str, nr: i32, ort: &str, token: &str) -> StatusCode {
        self.call(
            "PUT",
            &format!("/inhalt/geraet/{w}/text/{nr}"),
            &k.token,
            Some(json!({"blob": BLOB, "token": [{"ortId": ort, "epoche": 1, "token": [token]}]})),
        )
        .await
        .0
    }

    async fn fertig(&self, k: &Konto, w: &str, gesamt: i32) -> (StatusCode, Value) {
        self.call(
            "POST",
            &format!("/inhalt/geraet/{w}/text/fertig"),
            &k.token,
            Some(json!({"gesamt": gesamt, "ohne": ["bild", "ton"]})),
        )
        .await
    }

    /// Ganz erfassen: ein Stück mit einem Token.
    async fn erfassen(&self, k: &Konto, w: &str, ort: &str, token: &str) {
        let a = self.anspruch(k, TEXT).await;
        assert_eq!(a["wurzelId"], json!(w), "{a}");
        assert_eq!(
            self.stueck(k, w, 0, ort, token).await,
            StatusCode::NO_CONTENT
        );
        let (status, body) = self.fertig(k, w, 1).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["fehlend"], json!([]));
    }

    async fn gefunden(&self, k: &Konto, token: &str) -> Vec<String> {
        let (status, body) = self
            .call("POST", "/dateien/suche", &k.token, Some(frage(token)))
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["wurzelId"].as_str().unwrap().to_string())
            .collect()
    }

    /// Wie viele Dateien der Abgleich nennt und wie viele Stücke es gibt.
    async fn geheim(&self, k: &Konto, w: &str) -> (usize, usize) {
        let (status, liste) = self.call("GET", "/inhalt/geheim", &k.token, None).await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        let (status, blobs) = self
            .call(
                "POST",
                "/inhalt/geheim/blobs",
                &k.token,
                Some(json!({"wurzeln": [w]})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{blobs}");
        (
            liste["items"].as_array().unwrap().len(),
            blobs.as_array().unwrap().len(),
        )
    }

    async fn reste(&self, w: &str) -> (i64, i64, i64) {
        sqlx::query_as(
            "select (select count(*) from inhalt_auftraege where wurzel_id = $1),
                    (select count(*) from inhalt_stuecke where wurzel_id = $1),
                    (select count(*) from e2e_inhalt_token where wurzel_id = $1)",
        )
        .bind(Uuid::parse_str(w).unwrap())
        .fetch_one(&self.state.pool)
        .await
        .unwrap()
    }

    async fn sql(&self, text: &str, w: &str) {
        sqlx::query(text)
            .bind(Uuid::parse_str(w).unwrap())
            .execute(&self.state.pool)
            .await
            .unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn erfassen_fortsetzen_finden_und_zugriff() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("iga{n}")).await;
    let a2 = p.geraet(&a, &format!("iga{n}")).await;
    let b = p.konto(&format!("igb{n}")).await;
    let c = p.konto(&format!("igc{n}")).await;
    for (i, k) in [&a, &b, &c].into_iter().enumerate() {
        p.schluessel(k, 31 + i as u8).await;
    }
    let s = p.sammlung(&a, "Geheimes").await;
    let recht = p.freigeben(&a, &s, &b).await;
    let (status, body) = p
        .call(
            "PUT",
            &format!("/collections/{s}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let w = p.geheim_hochladen(&a, &s).await;
    let wort = blind(b"schluessel", "w:rechnung");

    // Zuständig ist das Gerät, das hochgeladen hat – kein anderes, kein Fremder.
    for k in [&a2, &b, &c] {
        assert_eq!(p.anspruch(k, TEXT).await, Value::Null);
    }
    let auftrag = p.anspruch(&a, TEXT).await;
    assert_eq!(auftrag["wurzelId"], json!(w));
    assert_eq!(auftrag["stuecke"], json!([]));
    assert_eq!(
        auftrag["orte"],
        json!([{"ortId": s, "art": "sammlung", "epoche": 1}])
    );
    // Klartextfelder nimmt der Server nicht an.
    for feld in ["text", "vektor", "name"] {
        let mut rumpf = json!({"blob": BLOB, "token": []});
        rumpf[feld] = json!("geheim");
        let (status, _) = p
            .call(
                "PUT",
                &format!("/inhalt/geraet/{w}/text/0"),
                &a.token,
                Some(rumpf),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{feld}");
    }
    // Nur blinde Token, und nur vom Gerät mit dem Anspruch.
    assert_eq!(
        p.stueck(&a, &w, 0, &s, "rechnung").await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(p.stueck(&a2, &w, 0, &s, &wort).await, StatusCode::CONFLICT);
    assert_eq!(p.stueck(&b, &w, 0, &s, &wort).await, StatusCode::CONFLICT);
    assert_eq!(p.stueck(&a, &w, 0, &s, &wort).await, StatusCode::NO_CONTENT);
    // Zweimal dasselbe Stück bleibt eines.
    assert_eq!(p.stueck(&a, &w, 0, &s, &wort).await, StatusCode::NO_CONTENT);

    // Ausgeschaltet und wieder da: Weiter geht es beim fehlenden Stück.
    p.sql(
        "update inhalt_auftraege set lease_bis = now() - interval '1 minute' where wurzel_id = $1",
        &w,
    )
    .await;
    assert_eq!(p.stueck(&a, &w, 1, &s, &wort).await, StatusCode::CONFLICT);
    let wieder = p.anspruch(&a, TEXT).await;
    assert_eq!(wieder["stuecke"], json!([0]));
    let (_, body) = p.fertig(&a, &w, 2).await;
    assert_eq!(body["fehlend"], json!([1]));
    let anderes = blind(b"schluessel", "w:mahnung");
    // Ein Ort, an dem die Datei nicht liegt, zählt nicht.
    assert_eq!(
        p.stueck(&a, &w, 1, &Uuid::now_v7().to_string(), &anderes)
            .await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(p.reste(&w).await, (3, 2, 1));
    assert_eq!(
        p.stueck(&a, &w, 1, &s, &anderes).await,
        StatusCode::NO_CONTENT
    );
    let (_, body) = p.fertig(&a, &w, 2).await;
    assert_eq!(body["fehlend"], json!([]));
    assert_eq!(p.anspruch(&a, "text,bild,ton").await, Value::Null);
    let (_, stand) = p
        .call(
            "GET",
            "/inhalt/geraet/stand?stufen=text,bild",
            &a.token,
            None,
        )
        .await;
    assert_eq!(stand, json!({"gesamt": 1, "fertig": 1, "hier": 0}));

    // Noch einmal erfassen: nur die Besitzerin, und dann von vorn.
    let noch = || Some(json!({"stufen": ["text"]}));
    p.call("POST", "/inhalt/geraet/neu", &b.token, noch()).await;
    assert_eq!(p.reste(&w).await, (3, 2, 2));
    p.call("POST", "/inhalt/geraet/neu", &a.token, noch()).await;
    assert_eq!(p.reste(&w).await, (3, 0, 0));
    p.anspruch(&a, "text").await;
    p.stueck(&a, &w, 0, &s, &wort).await;
    p.stueck(&a, &w, 1, &s, &anderes).await;
    assert_eq!(p.fertig(&a, &w, 2).await.1["fehlend"], json!([]));

    // Finden und Abgleichen: wer die Datei öffnen darf, sonst niemand.
    for k in [&a, &a2, &b] {
        assert_eq!(p.gefunden(k, &wort).await, vec![w.clone()]);
        assert_eq!(p.geheim(k, &w).await, (1, 2));
    }
    assert!(p.gefunden(&c, &wort).await.is_empty());
    assert_eq!(p.geheim(&c, &w).await, (0, 0));
    assert!(p.gefunden(&b, &"a".repeat(32)).await.is_empty());

    // Zugriff weg: keine Treffer, keine Stücke mehr.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/collections/{s}/grants/{recht}"),
            &a.token,
            None,
        )
        .await;
    assert!(status.is_success(), "{status}");
    assert!(p.gefunden(&b, &wort).await.is_empty());
    assert_eq!(p.geheim(&b, &w).await, (0, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn uebernahme_nach_sieben_tagen_oder_abmelden() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let name = format!("igu{n}");
    let a = p.konto(&name).await;
    p.schluessel(&a, 41).await;
    let a2 = p.geraet(&a, &name).await;
    let a3 = p.geraet(&a, &name).await;
    let s = p.e2e_sammlung(&a, &[]).await;
    let w = p.geheim_hochladen(&a, &s).await;
    let wort = blind(b"schluessel", "w:rechnung");
    p.anspruch(&a, "text").await;
    assert_eq!(p.stueck(&a, &w, 0, &s, &wort).await, StatusCode::NO_CONTENT);
    // Sechs Tage still: noch nicht. Sieben: das andere Gerät macht weiter.
    for (tage, darf) in [(6, false), (8, true)] {
        p.sql(
            &format!(
                "update inhalt_auftraege set lease_bis = null,
                        fortschritt_at = now() - interval '{tage} days' where wurzel_id = $1"
            ),
            &w,
        )
        .await;
        let auftrag = p.anspruch(&a2, "text").await;
        assert_eq!(auftrag.is_object(), darf, "{tage} Tage: {auftrag}");
        if darf {
            assert_eq!(auftrag["stuecke"], json!([0]));
        }
    }
    // Das alte Gerät ist nicht mehr zuständig.
    assert_eq!(p.stueck(&a, &w, 1, &s, &wort).await, StatusCode::CONFLICT);
    // Abgemeldet: Das nächste darf sofort (sobald der Anspruch frei ist).
    let (_, body) = p
        .call(
            "POST",
            &format!("/inhalt/geraet/{w}/text/freigeben"),
            &a2.token,
            Some(json!({})),
        )
        .await;
    assert_eq!(body, Value::Null);
    assert_eq!(p.anspruch(&a3, "text").await, Value::Null);
    sqlx::query(
        "delete from refresh_tokens where coalesce(sitzung_id, id) in
           (select geraet_id from inhalt_auftraege where wurzel_id = $1 and stufe = 'text')",
    )
    .bind(Uuid::parse_str(&w).unwrap())
    .execute(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(p.anspruch(&a3, "text").await["wurzelId"], json!(w));
}

#[tokio::test(flavor = "multi_thread")]
async fn ausnehmen_verschieben_tresor_und_loeschen_raeumen_auf() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("igr{n}")).await;
    p.schluessel(&a, 51).await;
    let s = p.e2e_sammlung(&a, &[]).await;
    let s2 = p.e2e_sammlung(&a, &[]).await;
    let w = p.geheim_hochladen(&a, &s).await;
    let wort = blind(b"schluessel", "w:rechnung");
    let kontext = |an: bool| json!({"ids": [w], "kontext": an});

    // Während des Erfassens ausgenommen: Das nächste Stück wird abgelehnt.
    p.anspruch(&a, TEXT).await;
    assert_eq!(p.stueck(&a, &w, 0, &s, &wort).await, StatusCode::NO_CONTENT);
    p.call("PUT", "/dateien/suche/aus", &a.token, Some(kontext(true)))
        .await;
    assert_eq!(p.reste(&w).await, (3, 0, 0));
    assert_eq!(p.stueck(&a, &w, 1, &s, &wort).await, StatusCode::CONFLICT);
    assert_eq!(p.anspruch(&a, TEXT).await, Value::Null);
    // Zurückgenommen: von vorn.
    p.call("PUT", "/dateien/suche/aus", &a.token, Some(kontext(false)))
        .await;
    p.erfassen(&a, &w, &s, &wort).await;
    assert_eq!(p.gefunden(&a, &wort).await, vec![w.clone()]);

    // „Meine Dateien in dieser Sammlung“.
    p.call(
        "PUT",
        &format!("/collections/{s}/suche-aus"),
        &a.token,
        Some(json!({"kontext": true})),
    )
    .await;
    assert_eq!(p.reste(&w).await, (3, 0, 0));
    p.call(
        "PUT",
        &format!("/collections/{s}/suche-aus"),
        &a.token,
        Some(json!({"kontext": false})),
    )
    .await;
    p.erfassen(&a, &w, &s, &wort).await;

    // Noch eine verschlüsselte Sammlung: Token dafür reicht ein Gerät nach.
    let (status, eintrag) = p
        .call(
            "POST",
            &format!("/collections/{s2}/items"),
            &a.token,
            Some(json!({"attachmentId": w})),
        )
        .await;
    assert!(status.is_success(), "{eintrag}");
    sqlx::query(
        "insert into e2e_sammlung_dateien (collection_id, wurzel_id, epoche, verpackt)
         values ($1, $2, 1, 'QUJD') on conflict do nothing",
    )
    .bind(Uuid::parse_str(&s2).unwrap())
    .bind(Uuid::parse_str(&w).unwrap())
    .execute(&p.state.pool)
    .await
    .unwrap();
    let (_, nach) = p
        .call("GET", "/inhalt/geraet/nachtrag", &a.token, None)
        .await;
    assert_eq!(nach.as_array().unwrap().len(), 1, "{nach}");
    assert_eq!(nach[0]["ort"]["ortId"], json!(s2));
    assert_eq!(nach[0]["blob"], json!(BLOB));
    let zweites = blind(b"schluessel 2", "w:rechnung");
    let (status, _) = p
        .call(
            "POST",
            "/inhalt/geraet/nachtrag",
            &a.token,
            Some(
                json!([{"wurzelId": w, "stufe": "text", "stueck": 0, "nr": nach[0]["nr"],
                         "token": {"ortId": s2, "epoche": 1, "token": [zweites]}}]),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(p.gefunden(&a, &zweites).await, vec![w.clone()]);
    let (_, nach) = p
        .call("GET", "/inhalt/geraet/nachtrag", &a.token, None)
        .await;
    assert_eq!(nach, json!([]));

    // Aus der einen Sammlung genommen: nur deren Token gehen.
    sqlx::query("update collection_items set deleted_at = now() where collection_id = $1")
        .bind(Uuid::parse_str(&s).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(p.reste(&w).await, (3, 1, 1));
    assert!(p.gefunden(&a, &wort).await.is_empty());
    assert_eq!(p.gefunden(&a, &zweites).await, vec![w.clone()]);

    // Der Schlüssel der Datei gilt nicht mehr.
    p.sql(
        "update e2e_dateien set zustand = 'ausstehend' where wurzel_id = $1",
        &w,
    )
    .await;
    assert_eq!(p.reste(&w).await, (3, 0, 0));
    p.sql(
        "update e2e_dateien set zustand = 'verschluesselt' where wurzel_id = $1",
        &w,
    )
    .await;
    p.erfassen(&a, &w, &s2, &zweites).await;

    // In den Tresor – und gelöscht.
    p.sql("update attachments set im_tresor = true where id = $1", &w)
        .await;
    assert_eq!(p.reste(&w).await, (0, 0, 0));
    assert_eq!(p.anspruch(&a, TEXT).await, Value::Null);
    let w2 = p.geheim_hochladen(&a, &s2).await;
    p.erfassen(&a, &w2, &s2, &zweites).await;
    p.sql("delete from attachments where id = $1", &w2).await;
    assert_eq!(p.reste(&w2).await, (0, 0, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn im_chat_und_einmal_ansehen() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("igx{n}")).await;
    let b = p.konto(&format!("igy{n}")).await;
    let chat = p.chat(&a, &[&b]).await;
    let mut ids = Vec::new();
    for _ in 0..2 {
        let w = p
            .hochladen(
                &a,
                "file",
                "application/octet-stream",
                "verschluesselt.bin",
                b"\x09GEHEIM",
            )
            .await;
        // Noch nirgends abgelegt: nichts zu tun.
        assert_eq!(p.anspruch(&a, TEXT).await, Value::Null);
        ids.push(w);
        let w = ids.last().unwrap();
        let (status, m) = p
            .call(
                "POST",
                &format!("/conversations/{chat}/messages"),
                &a.token,
                Some(json!({"attachmentIds": [w]})),
            )
            .await;
        assert!(status.is_success(), "{m}");
        let m = m["message"]["id"]
            .as_str()
            .or(m["id"].as_str())
            .unwrap()
            .to_string();
        // Wie eine Ende-zu-Ende verschlüsselte Nachricht (Epoche 3).
        p.sql(
            "update messages set metadata = metadata || '{\"e2e\": {\"c\": \"x\", \"e\": 3}}'
              where id = $1",
            &m,
        )
        .await;
        let auftrag = p.anspruch(&a, TEXT).await;
        assert_eq!(
            auftrag["orte"],
            json!([{"ortId": chat, "art": "chat", "epoche": 3}])
        );
        let wort = blind(b"chat", "w:rechnung");
        let (status, _) = p
            .call(
                "PUT",
                &format!("/inhalt/geraet/{w}/text/0"),
                &a.token,
                Some(json!({"blob": BLOB,
                             "token": [{"ortId": chat, "epoche": 3, "token": [wort]}]})),
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(p.fertig(&a, w, 1).await.1["fehlend"], json!([]));
        assert_eq!(p.gefunden(&b, &wort).await, vec![w.clone()]);
        assert_eq!(p.geheim(&b, w).await, (1, 1));
        if ids.len() == 1 {
            // Zum einmaligen Ansehen: nie im Index.
            p.sql(
                "update messages set metadata = metadata || '{\"einmalAnsehen\": true}'
                  where id = $1",
                &m,
            )
            .await;
            assert_eq!(p.reste(w).await, (0, 0, 0));
        } else {
            let (status, _) = p
                .call("DELETE", &format!("/messages/{m}"), &a.token, None)
                .await;
            assert!(status.is_success());
            assert_eq!(p.reste(w).await.2, 0);
            assert_eq!(p.geheim(&b, w).await, (0, 0));
        }
    }
}
