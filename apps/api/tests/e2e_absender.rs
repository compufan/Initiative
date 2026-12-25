//! Ende-zu-Ende-Verschlüsselung, Stufe 6: Unterschrift je Absender.
//!
//! Der Server prüft nur das Format der Unterschrift (`e2e.i`, `e2e.s`),
//! veröffentlicht die Signaturschlüssel der Absender eines Chats (nur für
//! dessen Mitglieder, samt früherer Schlüssel) und unterschreibt, was die Bots
//! verschlüsseln, mit deren eigenem Schlüssel – nachprüfbar mit dem
//! öffentlichen Teil, wie es die Geräte tun.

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
        format!("./.data/e2e-absender-{}", Uuid::now_v7().simple()),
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

fn signierer(saat: u8) -> p256::ecdsa::SigningKey {
    let mut roh = [saat.max(1); 32];
    roh[0] = 2;
    p256::ecdsa::SigningKey::from_slice(&roh).unwrap()
}

fn oeffentlich(s: &p256::ecdsa::SigningKey) -> String {
    URL_SAFE_NO_PAD.encode(s.verifying_key().to_public_key_der().unwrap().as_bytes())
}

fn echt(ecdsa_public: &str, text: &str, signatur: &str) -> bool {
    use p256::ecdsa::signature::Verifier;
    use p256::pkcs8::DecodePublicKey;
    let schluessel = p256::ecdsa::VerifyingKey::from_public_key_der(
        &URL_SAFE_NO_PAD.decode(ecdsa_public).unwrap(),
    )
    .unwrap();
    let Ok(sig) = p256::ecdsa::Signature::from_slice(&URL_SAFE_NO_PAD.decode(signatur).unwrap())
    else {
        return false;
    };
    schluessel.verify(text.as_bytes(), &sig).is_ok()
}

impl Probe {
    async fn senden(
        &self,
        chat: &str,
        k: &Konto,
        e2e: Value,
        client_id: Option<&str>,
    ) -> (StatusCode, Value) {
        let mut body = json!({"type": "text", "metadata": {"e2e": e2e}});
        if let Some(c) = client_id {
            body["clientId"] = json!(c);
        }
        self.call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &k.token,
            Some(body),
        )
        .await
    }

    async fn mit_signatur(&self, k: &Konto, saat: u8, sig: &p256::ecdsa::SigningKey) {
        let (status, body) = self
            .call(
                "PUT",
                "/e2e/konto",
                &k.token,
                Some(json!({ "ecdhPublic": spki(saat), "ecdsaPublic": oeffentlich(sig), "passwort": "richtigespasswort" })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }
}

fn paeckchen(fuer: &[&Konto]) -> Value {
    json!(fuer
        .iter()
        .map(|k| json!({"userId": k.id, "verpackt": "AQIDBA", "signatur": "c2ln"}))
        .collect::<Vec<_>>())
}

#[tokio::test(flavor = "multi_thread")]
async fn unterschriften_schluessel_und_bots() {
    use initiative_api::services::verschluesselung as dienst;
    use initiative_api::services::verschluesselung::bots as eb;
    use p256::ecdsa::signature::Signer;
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("sa{n}")).await;
    let b = p.konto(&format!("sb{n}")).await;
    let fremd = p.konto(&format!("sf{n}")).await;
    let sig_a = signierer(11);
    let sig_b = signierer(12);
    p.mit_signatur(&a, 31, &sig_a).await;
    p.mit_signatur(&b, 32, &sig_b).await;
    p.mit_signatur(&fremd, 33, &signierer(13)).await;
    let chat = p.chat(&a, &[&b]).await;
    let chat_id = Uuid::parse_str(&chat).unwrap();
    let (status, bot) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &a.token,
            Some(json!({ "name": "Wächter", "regeln": {
                "version": 1,
                "regeln": [{ "id": "r1", "ausloeser": { "art": "nachricht", "muster": "hallo" },
                             "aktionen": [{ "id": "a1", "art": "senden", "text": "Servus" }] }],
                "wortfilter": [{ "muster": "brokkoli", "aktion": "ersetzen", "ersatz": "Gemüse" }]
            } })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{bot}");
    let bot_id = Uuid::parse_str(bot["id"].as_str().unwrap()).unwrap();
    let (_, stand) = p
        .call("GET", &format!("/conversations/{chat}/e2e"), &a.token, None)
        .await;
    let bot_pub = stand["bots"][0]["ecdhPublic"].as_str().unwrap().to_string();
    let k: [u8; 32] = std::array::from_fn(|i| i as u8 + 3);
    let (status, body) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b]),
                "bots": [{"botId": bot_id, "verpackt": eb::verpacken(&bot_pub, &k, "chat").unwrap()}]}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // Format: Unterschrift nur mit Kennung, genau 64 Bytes, kein „b“ vom Gerät.
    let c = eb::nachricht_zu(
        &k,
        chat_id,
        1,
        Some(b.id),
        &json!({"body": "x", "meta": {}}),
    );
    let s_gut =
        URL_SAFE_NO_PAD.encode(Signer::<p256::ecdsa::Signature>::sign(&sig_b, b"egal").to_bytes());
    for falsch in [
        json!({"e": 1, "c": c, "s": s_gut}),
        json!({"e": 1, "c": c, "i": "k1"}),
        json!({"e": 1, "c": c, "i": "k1", "s": "zu-kurz"}),
        json!({"e": 1, "c": c, "i": "k|1", "s": s_gut}),
        json!({"e": 1, "c": c, "i": "k1", "s": s_gut, "b": bot_id}),
    ] {
        let (status, body) = p.senden(&chat, &b, falsch.clone(), None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{falsch} → {body}");
    }

    // Unterschriebene Nachricht von b: liegt so beim Server, `signiertSeit` gesetzt.
    let signiert_vorher: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("select signiert_seit from e2e_konten where user_id = $1")
            .bind(b.id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(signiert_vorher.is_none());
    let i = Uuid::now_v7().to_string();
    let text = dienst::absender_text(chat_id, 1, Some(b.id), None, &i, &c);
    let s: p256::ecdsa::Signature = sig_b.sign(text.as_bytes());
    let s = URL_SAFE_NO_PAD.encode(s.to_bytes());
    let (status, m) = p
        .senden(&chat, &b, json!({"e": 1, "c": c, "i": i, "s": s}), Some(&i))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{m}");
    assert_eq!(m["metadata"]["e2e"]["s"], json!(s));
    assert_eq!(m["metadata"]["e2e"]["i"], json!(i));
    let signiert: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("select signiert_seit from e2e_konten where user_id = $1")
            .bind(b.id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(signiert.is_some());
    // Mitteilung: Kennung, Unterschrift und (leerer) Bot hängen hinten an –
    // die ersten vier Teile bleiben, wie ältere Service Worker sie lesen.
    let push = dienst::push_vorschau(&m["metadata"], Some(b.id)).unwrap();
    assert_eq!(push, format!("e2e1:1:{}:{c}:{i}:{s}:", b.id));

    // Bearbeiten darf die Kennung nicht austauschen.
    let id = m["id"].as_str().unwrap();
    let (status, _) = p
        .call(
            "PUT",
            &format!("/messages/{id}/e2e"),
            &b.token,
            Some(json!({"e2e": {"e": 1, "c": c, "i": "andere", "s": s}})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Schlüssel der Absender: nur für Mitglieder, nur für Menschen und Bots dieses Chats.
    let uri = format!(
        "/conversations/{chat}/e2e/absender?ids={},{},{},{}",
        a.id, b.id, fremd.id, bot_id
    );
    let (status, _) = p.call("GET", &uri, &fremd.token, None).await;
    assert!(
        status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
        "{status}"
    );
    let (status, absender) = p.call("GET", &uri, &a.token, None).await;
    assert_eq!(status, StatusCode::OK, "{absender}");
    let personen = absender["personen"].as_array().unwrap();
    assert_eq!(personen.len(), 2, "{absender}");
    assert!(personen.iter().all(|x| x["userId"] != json!(fremd.id)));
    let von_b = personen
        .iter()
        .find(|x| x["userId"] == json!(b.id))
        .unwrap();
    assert_eq!(von_b["ecdsaPublic"], json!(oeffentlich(&sig_b)));
    assert!(von_b["signiertSeit"].is_string());
    assert!(echt(von_b["ecdsaPublic"].as_str().unwrap(), &text, &s));
    let bot_sig = absender["bots"][0]["ecdsaPublic"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(absender["bots"][0]["botId"], json!(bot_id));
    assert_eq!(absender["bots"][0]["erstellerId"], json!(a.id));

    // Neuer Schlüssel für b: Der alte bleibt abrufbar (ältere Nachrichten).
    let sig_b2 = signierer(22);
    p.mit_signatur(&b, 42, &sig_b2).await;
    let (_, absender) = p.call("GET", &uri, &a.token, None).await;
    let von_b: Vec<&Value> = absender["personen"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|x| x["userId"] == json!(b.id))
        .collect();
    assert_eq!(von_b.len(), 2, "{absender}");
    assert_eq!(von_b[0]["ecdsaPublic"], json!(oeffentlich(&sig_b2)));
    assert!(von_b[0]["bis"].is_null());
    assert_eq!(von_b[1]["ecdsaPublic"], json!(oeffentlich(&sig_b)));
    assert!(von_b[1]["bis"].is_string());

    // Wortfilter: Der Bot schreibt um und unterschreibt selbst, Kennung bleibt.
    let c = eb::nachricht_zu(
        &k,
        chat_id,
        1,
        Some(a.id),
        &json!({"body": "Brokkoli!", "meta": {}}),
    );
    let i = Uuid::now_v7().to_string();
    let s: p256::ecdsa::Signature =
        sig_a.sign(dienst::absender_text(chat_id, 1, Some(a.id), None, &i, &c).as_bytes());
    let (status, m) = p
        .senden(
            &chat,
            &a,
            json!({"e": 1, "c": c, "i": i, "s": URL_SAFE_NO_PAD.encode(s.to_bytes())}),
            Some(&i),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{m}");
    let e2e = &m["metadata"]["e2e"];
    assert_eq!(e2e["b"], json!(bot_id));
    assert_eq!(e2e["i"], json!(i));
    let gefiltert = dienst::absender_text(
        chat_id,
        1,
        Some(a.id),
        Some(bot_id),
        &i,
        e2e["c"].as_str().unwrap(),
    );
    assert!(echt(&bot_sig, &gefiltert, e2e["s"].as_str().unwrap()));
    // … nicht als a: dessen Schlüssel passt nicht.
    assert!(!echt(
        &oeffentlich(&sig_a),
        &gefiltert,
        e2e["s"].as_str().unwrap()
    ));

    // Die Antwort des Bots ist mit seinem Schlüssel unterschrieben.
    let c = eb::nachricht_zu(
        &k,
        chat_id,
        1,
        Some(a.id),
        &json!({"body": "hallo", "meta": {}}),
    );
    let i = Uuid::now_v7().to_string();
    let s: p256::ecdsa::Signature =
        sig_a.sign(dienst::absender_text(chat_id, 1, Some(a.id), None, &i, &c).as_bytes());
    let (status, _) = p
        .senden(
            &chat,
            &a,
            json!({"e": 1, "c": c, "i": i, "s": URL_SAFE_NO_PAD.encode(s.to_bytes())}),
            Some(&i),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let mut antwort: Option<Value> = None;
    for _ in 0..60 {
        antwort = sqlx::query_scalar(
            "select metadata from messages where conversation_id = $1 and bot_id is not null",
        )
        .bind(chat_id)
        .fetch_optional(&p.state.pool)
        .await
        .unwrap();
        if antwort.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let meta = antwort.expect("Der Bot hat geantwortet");
    let e2e = &meta["e2e"];
    assert_eq!(e2e["b"], json!(bot_id));
    let text = dienst::absender_text(
        chat_id,
        1,
        None,
        Some(bot_id),
        e2e["i"].as_str().unwrap(),
        e2e["c"].as_str().unwrap(),
    );
    assert!(echt(&bot_sig, &text, e2e["s"].as_str().unwrap()));
    // Die Mitteilung nennt den Bot.
    let push = dienst::push_vorschau(&meta, None).unwrap();
    assert!(push.ends_with(&format!(":{bot_id}")), "{push}");
}

/// Standort, Live-Standort, Kontaktkarte und Sticker gehen in einem
/// verschlüsselten Chat nur im Geheimtext; der aktuelle Signaturschlüssel kommt
/// mit dem ECDH-Schlüssel, damit das Gerät den Fingerabdruck selbst rechnet.
#[tokio::test(flavor = "multi_thread")]
async fn standort_kontakt_sticker_nur_verschluesselt() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ka{n}")).await;
    let b = p.konto(&format!("kb{n}")).await;
    let sig_a = signierer(21);
    p.mit_signatur(&a, 41, &sig_a).await;
    p.mit_signatur(&b, 42, &signierer(22)).await;
    let chat = p.chat(&a, &[&b]).await;
    let (status, body) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b]), "bots": []}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let schicken = |body: Value| {
        let p = &p;
        let a = &a;
        let chat = chat.clone();
        async move {
            p.call(
                "POST",
                &format!("/conversations/{chat}/messages"),
                &a.token,
                Some(body),
            )
            .await
        }
    };
    let e2e = |c: &str| json!({"e": 1, "c": c});

    // Klartext wird abgelehnt – ohne Geheimtext mit `e2e_an` (das Gerät
    // verschlüsselt dann), daneben als Fehler.
    for klar in [
        json!({"type": "location", "metadata": {"standort": {"lat": 48.1, "lon": 11.5}}}),
        json!({"type": "contact", "metadata": {"kontakt": {"userId": b.id}}}),
    ] {
        let (status, body) = schicken(klar.clone()).await;
        assert_eq!(status, StatusCode::CONFLICT, "{klar} → {body}");
        assert_eq!(body["error"]["code"], "e2e_an", "{body}");
    }
    let (status, body) = schicken(json!({"type": "location", "metadata": {
        "standort": {"lat": 48.1, "lon": 11.5}, "e2e": e2e("QUJD")}}))
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let (status, body) = schicken(json!({"type": "contact", "metadata": {
        "kontakt": {"userId": b.id}, "e2e": e2e("QUJD")}}))
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");

    // Verschlüsselt: angenommen, beim Server nur Geheimtext (und „live“).
    let (status, ort) =
        schicken(json!({"type": "location", "metadata": {"e2e": e2e("T1JU")}})).await;
    assert_eq!(status, StatusCode::CREATED, "{ort}");
    assert!(ort["metadata"].get("standort").is_none(), "{ort}");
    let (status, karte) =
        schicken(json!({"type": "contact", "metadata": {"e2e": e2e("S0FSVEU")}})).await;
    assert_eq!(status, StatusCode::CREATED, "{karte}");
    assert!(karte["metadata"].get("kontakt").is_none(), "{karte}");
    let (status, st) =
        schicken(json!({"type": "sticker", "metadata": {"e2e": e2e("U1RJQ0s")}})).await;
    assert_eq!(status, StatusCode::CREATED, "{st}");

    // Live: nur die Dauer im Klartext, das Ende setzt der Server.
    let (status, body) = schicken(json!({"type": "location", "metadata": {
        "standort": {"live": {"minuten": 15}, "lat": 1.0, "lon": 2.0}, "e2e": e2e("TElWRQ")}}))
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let i = Uuid::now_v7().to_string();
    let (status, live) = schicken(json!({"type": "location", "clientId": i, "metadata": {
        "standort": {"live": {"minuten": 15}}, "e2e": {"e": 1, "c": "TElWRQ"}}}))
    .await;
    assert_eq!(status, StatusCode::CREATED, "{live}");
    assert!(
        live["metadata"]["standort"]["live"]["bis"].is_string(),
        "{live}"
    );
    assert!(live["metadata"]["standort"].get("lat").is_none(), "{live}");
    let id = live["id"].as_str().unwrap();

    // Nachführen: ein Punkt im Klartext geht nicht, ein neuer Geheimtext schon.
    let (status, body) = p
        .call(
            "PUT",
            &format!("/messages/{id}/standort"),
            &a.token,
            Some(json!({"lat": 48.2, "lon": 11.6})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let (status, body) = p
        .call(
            "PUT",
            &format!("/messages/{id}/standort"),
            &a.token,
            Some(json!({"e2e": {"e": 7, "c": "TkVV"}})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "e2e_epoche", "{body}");
    let (status, neu) = p
        .call(
            "PUT",
            &format!("/messages/{id}/standort"),
            &a.token,
            Some(json!({"e2e": {"e": 1, "c": "TkVV"}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{neu}");
    assert_eq!(neu["metadata"]["e2e"]["c"], "TkVV", "{neu}");
    assert!(neu["metadata"]["standort"].get("lat").is_none(), "{neu}");

    // GIF: welches, sieht der Server nur im Klartext-Chat.
    let gif = json!({
        "id": "xT9IgG50Fb7Mi0prBC", "titel": "Winken", "breite": 200, "hoehe": 150,
        "quelle": "giphy",
        "mp4": "https://media1.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w.mp4?cid=abc&ct=g",
    });
    let (status, body) = schicken(json!({"type": "gif", "metadata": {"gif": gif}})).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "e2e_an", "{body}");
    let (status, body) =
        schicken(json!({"type": "gif", "metadata": {"gif": gif, "e2e": e2e("R0lG")}})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let (status, body) = schicken(json!({"type": "gif", "metadata": {"e2e": e2e("R0lG")}})).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert!(body["metadata"].get("gif").is_none(), "{body}");

    // Weiterleiten in den verschlüsselten Chat: keine Klartext-Kopie vom
    // Server, auch ohne Text (GIF, Sticker, Anhänge) – das Gerät
    // verschlüsselt neu. In einen Klartext-Chat geht es wie gehabt.
    let klar = p.chat(&a, &[&b]).await;
    let klar2 = p.chat(&a, &[&b]).await;
    let (status, quelle) = p
        .call(
            "POST",
            &format!("/conversations/{klar}/messages"),
            &a.token,
            Some(json!({"type": "gif", "metadata": {"gif": gif}})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{quelle}");
    let quelle = quelle["id"].as_str().unwrap();
    for ziele in [json!([chat]), json!([klar2, chat])] {
        let (status, body) = p
            .call(
                "POST",
                &format!("/messages/{quelle}/weiterleiten"),
                &a.token,
                Some(json!({"conversationIds": ziele})),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");
        assert_eq!(body["error"]["code"], "e2e_weiterleiten", "{body}");
    }
    let (status, body) = p
        .call(
            "POST",
            &format!("/messages/{quelle}/weiterleiten"),
            &a.token,
            Some(json!({"conversationIds": [klar2]})),
        )
        .await;
    assert!(status.is_success(), "{status} {body}");

    // Absender: der aktuelle Schlüssel mit ECDH-Teil.
    let (status, abs) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/e2e/absender?ids={}", a.id),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{abs}");
    assert_eq!(abs["personen"][0]["ecdhPublic"], spki(41), "{abs}");
    assert_eq!(
        abs["personen"][0]["ecdsaPublic"],
        oeffentlich(&sig_a),
        "{abs}"
    );
}
