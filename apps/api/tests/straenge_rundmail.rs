//! Antwortstränge und Rundmails.
//!
//! Stränge:
//! * Antworten nur im Strang fehlen im Verlauf, in der Vorschau und im
//!   Ungelesen-Zähler des Chats; die Wurzel trägt die Zusammenfassung.
//! * Ungelesen zählt je Strang für die, die folgen; Mitteilungen gehen an
//!   Folgende und Erwähnte – „Nicht mehr folgen“ wirkt, eine Erwähnung trotzdem.
//! * Zugriff wie im Chat, samt Verlaufsgrenze; nur in Gruppen; genau einmal.
//! * Verschlüsselter Chat: auch im Strang nur Geheimtext.
//!
//! Rundmails:
//! * Nur Admins der Gruppe und Server-Admins; nur bestätigte Adressen; je Chat
//!   und für alle abbestellbar; höchstens drei je Tag; der Link in der Mail
//!   bestellt erst nach Bestätigung ab; verschlüsselte Chats nur mit
//!   ausdrücklicher Bestätigung.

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
use initiative_api::services::messages::{load_message, strang};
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
    async fn roh(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Vec<u8>) {
        let mut builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"));
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        let request = match body {
            Some(body) => builder
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let antwort = self.router.clone().oneshot(request).await.unwrap();
        let status = antwort.status();
        let bytes = antwort.into_body().collect().await.unwrap().to_bytes();
        (status, bytes.to_vec())
    }

    async fn call(
        &self,
        method: &str,
        uri: &str,
        k: &Konto,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (status, bytes) = self.roh(method, uri, Some(&k.token), body).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn konto(&self) -> Konto {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("sr{}", &kennung[kennung.len() - 10..]);
        let (status, bytes) = self
            .roh(
                "POST",
                "/auth/register",
                None,
                Some(json!({ "username": name, "displayName": name, "password": "richtigespasswort" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        }
    }

    /// Eine bestätigte Adresse – wie nach dem Klick auf den Bestätigungslink.
    async fn adresse(&self, k: &Konto) -> String {
        let adresse = format!("{}@beispiel.de", k.id.simple());
        sqlx::query("update users set email = $2, email_bestaetigt_at = now() where id = $1")
            .bind(k.id)
            .bind(&adresse)
            .execute(&self.state.pool)
            .await
            .unwrap();
        adresse
    }

    async fn gruppe(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                a,
                Some(json!({
                    "type": "group",
                    "title": "Kegelclub",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn senden(&self, k: &Konto, chat: &str, body: Value) -> (StatusCode, Value) {
        self.call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            k,
            Some(body),
        )
        .await
    }

    async fn text(&self, k: &Konto, chat: &str, text: &str) -> Value {
        let (status, m) = self
            .senden(k, chat, json!({ "type": "text", "body": text }))
            .await;
        assert_eq!(status, StatusCode::CREATED, "{m}");
        m
    }

    async fn verlauf(&self, k: &Konto, chat: &str) -> Vec<Value> {
        let (status, body) = self
            .call("GET", &format!("/conversations/{chat}/messages"), k, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["items"].as_array().unwrap().clone()
    }

    async fn chatliste_eintrag(&self, k: &Konto, chat: &str) -> Value {
        let (status, body) = self.call("GET", "/conversations", k, None).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == json!(chat))
            .cloned()
            .expect("Chat in der Liste")
    }

    async fn stand(&self, k: &Konto, chat: &str, wurzel: &str) -> Value {
        let (status, body) = self
            .call("GET", &format!("/conversations/{chat}/straenge"), k, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["wurzelId"] == json!(wurzel))
            .cloned()
            .unwrap_or(Value::Null)
    }

    /// Wer zu dieser Strang-Antwort eine Mitteilung bekäme.
    async fn mitteilung_an(&self, nachricht: &Value, alle: &[&Konto]) -> Vec<Uuid> {
        let id: Uuid = nachricht["id"].as_str().unwrap().parse().unwrap();
        let dto = load_message(&self.state, id, alle[0].id)
            .await
            .unwrap()
            .unwrap();
        let ids: Vec<Uuid> = alle.iter().map(|k| k.id).collect();
        let mut ziele = strang::mitteilung_an(&self.state.pool, &dto, &ids)
            .await
            .unwrap();
        ziele.sort();
        ziele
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
    std::env::set_var("DATABASE_POOL_MAX", "4");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("MAIL_MODUS", "senke");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/straenge-{}", Uuid::now_v7().simple()),
    );
    let config = Config {
        rate_limit: false,
        ..Config::from_env().expect("config")
    };
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

fn sortiert(mut ids: Vec<Uuid>) -> Vec<Uuid> {
    ids.sort();
    ids
}

#[tokio::test(flavor = "multi_thread")]
async fn straenge_sichtbarkeit_ungelesen_und_mitteilungen() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let a = p.konto().await;
    let b = p.konto().await;
    let c = p.konto().await;
    let d = p.konto().await;
    let fremd = p.konto().await;
    let alle = [&a, &b, &c, &d];
    let chat = p.gruppe(&a, &[&b, &c, &d]).await;

    let wurzel = p.text(&a, &chat, "Wer bringt was zum Grillen mit?").await;
    let wurzel_id = wurzel["id"].as_str().unwrap().to_string();
    let ungelesen_vorher = p.chatliste_eintrag(&c, &chat).await["unreadCount"].clone();

    // b antwortet im Strang – zweimal mit demselben Schlüssel: genau eine Antwort.
    let schluessel = Uuid::now_v7().to_string();
    let auftrag = json!({ "type": "text", "body": "Ich bringe Würstchen", "strangId": wurzel_id, "clientId": schluessel });
    let (status, antwort) = p.senden(&b, &chat, auftrag.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{antwort}");
    assert_eq!(antwort["strangId"], json!(wurzel_id));
    assert_eq!(antwort["nurImStrang"], json!(true));
    let (status, nochmal) = p.senden(&b, &chat, auftrag).await;
    assert_eq!(status, StatusCode::CREATED, "{nochmal}");
    assert_eq!(
        nochmal["id"], antwort["id"],
        "Wiederholung liefert dieselbe Nachricht"
    );

    // Nicht im Verlauf, nicht in der Vorschau, nicht im Ungelesen-Zähler.
    let verlauf = p.verlauf(&c, &chat).await;
    assert!(
        verlauf.iter().all(|m| m["id"] != antwort["id"]),
        "Antwort steht nicht im Verlauf"
    );
    let w = verlauf
        .iter()
        .find(|m| m["id"] == json!(wurzel_id))
        .unwrap();
    assert_eq!(w["strang"]["antworten"], json!(1), "{w}");
    assert_eq!(w["strang"]["teilnehmer"], json!([b.id]), "{w}");
    let eintrag = p.chatliste_eintrag(&c, &chat).await;
    assert_eq!(eintrag["lastMessage"]["id"], json!(wurzel_id), "{eintrag}");
    assert_eq!(
        eintrag["unreadCount"], ungelesen_vorher,
        "die Antwort zählt nicht: {eintrag}"
    );

    // Der Strang selbst: Wurzel und Antwort, für jedes Mitglied.
    let (status, s) = p
        .call("GET", &format!("/messages/{wurzel_id}/strang"), &c, None)
        .await;
    assert_eq!(status, StatusCode::OK, "{s}");
    assert_eq!(s["wurzel"]["id"], json!(wurzel_id));
    assert_eq!(s["items"].as_array().unwrap().len(), 1);
    assert_eq!(s["folgt"], json!(false), "Lesen heisst nicht folgen");
    // Auch über die Kennung einer Antwort findet man den Strang.
    let antwort_id = antwort["id"].as_str().unwrap();
    let (status, s2) = p
        .call("GET", &format!("/messages/{antwort_id}/strang"), &d, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s2["wurzelId"], json!(wurzel_id));
    // Wer nicht im Chat ist, erfährt nichts.
    let (status, _) = p
        .call(
            "GET",
            &format!("/messages/{wurzel_id}/strang"),
            &fremd,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = p
        .senden(
            &fremd,
            &chat,
            json!({ "type": "text", "body": "x", "strangId": wurzel_id }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Ungelesen je Strang: a (Verfasser der Wurzel) folgt, b hat selbst geschrieben.
    assert_eq!(p.stand(&a, &chat, &wurzel_id).await["ungelesen"], json!(1));
    assert_eq!(p.stand(&a, &chat, &wurzel_id).await["folgt"], json!(true));
    assert_eq!(p.stand(&b, &chat, &wurzel_id).await["ungelesen"], json!(0));
    assert_eq!(
        p.stand(&c, &chat, &wurzel_id).await,
        Value::Null,
        "c hat keinen Stand"
    );

    // Mitteilung zu b's Antwort: nur a (folgt), nicht b selbst, nicht c/d.
    assert_eq!(p.mitteilung_an(&antwort, &alle).await, vec![a.id]);

    // c antwortet und erwähnt d: Mitteilung an a, b und d; d folgt nun.
    let (status, mit_d) = p
        .senden(
            &c,
            &chat,
            json!({ "type": "text", "body": "Und @d den Grill?", "strangId": wurzel_id,
                    "metadata": { "mentions": [d.id] } }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{mit_d}");
    assert_eq!(
        p.mitteilung_an(&mit_d, &alle).await,
        sortiert(vec![a.id, b.id, d.id])
    );
    assert_eq!(p.stand(&d, &chat, &wurzel_id).await["folgt"], json!(true));

    // a folgt nicht mehr: keine Mitteilung – ausser er wird erwähnt.
    let (status, st) = p
        .call(
            "PUT",
            &format!("/messages/{wurzel_id}/strang/folgen"),
            &a,
            Some(json!({ "folgen": false })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{st}");
    assert_eq!(st["folgt"], json!(false));
    assert_eq!(
        st["ungelesen"],
        json!(0),
        "wer nicht folgt, hat nichts Ungelesenes"
    );
    let ohne_a = p.text_im_strang(&b, &chat, &wurzel_id, "Passt!").await;
    assert_eq!(
        p.mitteilung_an(&ohne_a, &alle).await,
        sortiert(vec![c.id, d.id])
    );
    let (_, mit_a) = p
        .senden(
            &b,
            &chat,
            json!({ "type": "text", "body": "@a kommst du?", "strangId": wurzel_id,
                    "metadata": { "mentions": [a.id] } }),
        )
        .await;
    assert!(p.mitteilung_an(&mit_a, &alle).await.contains(&a.id));
    assert_eq!(
        p.stand(&a, &chat, &wurzel_id).await["folgt"],
        json!(false),
        "Erwähnung macht nicht wieder zum Folgenden"
    );

    // „Auch im Chat senden“: im Verlauf (mit Strang-Kennung) und ungelesen im Chat.
    let (status, beides) = p
        .senden(
            &d,
            &chat,
            json!({ "type": "text", "body": "Grill kommt mit", "strangId": wurzel_id, "auchImChat": true }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{beides}");
    assert!(beides.get("nurImStrang").is_none(), "{beides}");
    let verlauf = p.verlauf(&c, &chat).await;
    assert!(verlauf
        .iter()
        .any(|m| m["id"] == beides["id"] && m["strangId"] == json!(wurzel_id)));
    let w = verlauf
        .iter()
        .find(|m| m["id"] == json!(wurzel_id))
        .unwrap();
    assert_eq!(w["strang"]["antworten"], json!(5), "{w}");
    assert_eq!(w["strang"]["teilnehmer"][0], json!(d.id), "zuletzt d: {w}");
    assert_eq!(
        p.chatliste_eintrag(&c, &chat).await["unreadCount"],
        json!(ungelesen_vorher.as_i64().unwrap() + 1)
    );

    // Gelesen melden: nur vorwärts, nur Antworten dieses Strangs.
    assert_eq!(p.stand(&c, &chat, &wurzel_id).await["ungelesen"], json!(3));
    let (status, st) = p
        .call(
            "PUT",
            &format!("/messages/{wurzel_id}/strang/gelesen"),
            &c,
            Some(json!({ "messageId": beides["id"] })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{st}");
    assert_eq!(st["ungelesen"], json!(0));
    let (status, _) = p
        .call(
            "PUT",
            &format!("/messages/{wurzel_id}/strang/gelesen"),
            &c,
            Some(json!({ "messageId": wurzel_id })),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "die Wurzel ist keine Antwort im Strang"
    );

    // Eine Antwort auf eine Strang-Antwort (Zitat) ohne strangId: bleibt im Strang.
    let (status, zitat) = p
        .senden(
            &a,
            &chat,
            json!({ "type": "text", "body": "Ja!", "replyToId": mit_a["id"] }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{zitat}");
    assert_eq!(zitat["strangId"], json!(wurzel_id), "{zitat}");
    assert_eq!(zitat["nurImStrang"], json!(true));
    // Strang im Strang gibt es nicht: die Wurzel bleibt dieselbe.
    let (_, tiefer) = p
        .senden(
            &a,
            &chat,
            json!({ "type": "text", "body": "tiefer", "strangId": zitat["id"] }),
        )
        .await;
    assert_eq!(tiefer["strangId"], json!(wurzel_id), "{tiefer}");

    // Löschen einer Antwort zählt an der Wurzel herunter.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/messages/{}", tiefer["id"].as_str().unwrap()),
            &a,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, s) = p
        .call("GET", &format!("/messages/{wurzel_id}/strang"), &b, None)
        .await;
    assert_eq!(
        s["wurzel"]["strang"]["antworten"],
        json!(6),
        "{}",
        s["wurzel"]
    );

    // Verlaufsgrenze: wer erst nach der Wurzel dazukam, sieht sie nicht – und
    // kann darunter nicht antworten; Antworten nach seiner Grenze sieht er.
    sqlx::query("update conversation_members set sieht_ab = now() where conversation_id = $1::uuid and user_id = $2")
        .bind(&chat)
        .bind(c.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let (status, _) = p
        .senden(
            &c,
            &chat,
            json!({ "type": "text", "body": "x", "strangId": wurzel_id }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let spaeter = p
        .text_im_strang(&b, &chat, &wurzel_id, "Noch jemand?")
        .await;
    let (status, s) = p
        .call("GET", &format!("/messages/{wurzel_id}/strang"), &c, None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(s["wurzel"].is_null(), "{s}");
    let ids: Vec<&Value> = s["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| &m["id"])
        .collect();
    assert_eq!(ids, vec![&spaeter["id"]], "nur, was nach der Grenze kam");

    // Nur in Gruppen.
    let (status, direkt) = p
        .call(
            "POST",
            "/conversations",
            &a,
            Some(json!({ "type": "direct", "memberIds": [b.id] })),
        )
        .await;
    assert!(status.is_success(), "{direkt}");
    let direkt = direkt["id"].as_str().unwrap().to_string();
    let w = p.text(&a, &direkt, "Hallo").await;
    let (status, _) = p
        .senden(
            &b,
            &direkt,
            json!({ "type": "text", "body": "x", "strangId": w["id"] }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

impl Probe {
    async fn text_im_strang(&self, k: &Konto, chat: &str, wurzel: &str, text: &str) -> Value {
        let (status, m) = self
            .senden(
                k,
                chat,
                json!({ "type": "text", "body": text, "strangId": wurzel }),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{m}");
        m
    }

    async fn verschluesseln(&self, a: &Konto, andere: &[&Konto], chat: &str) {
        for (i, k) in std::iter::once(a).chain(andere.iter().copied()).enumerate() {
            let sig = signierer(30 + i as u8);
            let (status, body) = self
                .call(
                    "PUT",
                    "/e2e/konto",
                    k,
                    Some(json!({ "ecdhPublic": spki(50 + i as u8), "ecdsaPublic": oeffentlich(&sig) })),
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{body}");
        }
        let paeckchen: Vec<Value> = std::iter::once(a)
            .chain(andere.iter().copied())
            .map(|k| json!({"userId": k.id, "verpackt": "AQIDBA", "signatur": "c2ln"}))
            .collect();
        let (status, body) = self
            .call(
                "PUT",
                &format!("/conversations/{chat}/e2e"),
                a,
                Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen, "bots": []}})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }
}

fn spki(saat: u8) -> String {
    let mut roh = [saat.max(1); 32];
    roh[0] = 1;
    let geheim = p256::SecretKey::from_slice(&roh).unwrap();
    URL_SAFE_NO_PAD.encode(geheim.public_key().to_public_key_der().unwrap().as_bytes())
}

fn signierer(saat: u8) -> p256::ecdsa::SigningKey {
    let mut roh = [saat.max(1); 32];
    roh[0] = 2;
    p256::ecdsa::SigningKey::from_slice(&roh).unwrap()
}

fn oeffentlich(s: &p256::ecdsa::SigningKey) -> String {
    URL_SAFE_NO_PAD.encode(s.verifying_key().to_public_key_der().unwrap().as_bytes())
}

#[tokio::test(flavor = "multi_thread")]
async fn im_verschluesselten_chat_auch_im_strang_nur_geheimtext() {
    let Some(p) = aufbauen().await else { return };
    let a = p.konto().await;
    let b = p.konto().await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.verschluesseln(&a, &[&b], &chat).await;

    let e2e = |c: &str| json!({ "e": 1, "c": c });
    let (status, wurzel) = p
        .senden(
            &a,
            &chat,
            json!({ "type": "text", "metadata": { "e2e": e2e("V1VSWkVM") } }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{wurzel}");
    let wurzel_id = wurzel["id"].as_str().unwrap();

    // Klartext im Strang: abgelehnt wie im Chat (das Gerät verschlüsselt dann).
    let (status, body) = p
        .senden(
            &b,
            &chat,
            json!({ "type": "text", "body": "geheim", "strangId": wurzel_id }),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "e2e_an", "{body}");
    // Geheimtext UND Klartext: abgelehnt.
    let (status, _) = p
        .senden(
            &b,
            &chat,
            json!({ "type": "text", "body": "geheim", "strangId": wurzel_id, "metadata": { "e2e": e2e("R0VI") } }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Nur Geheimtext: angenommen, beim Server kein Text.
    let (status, antwort) = p
        .senden(
            &b,
            &chat,
            json!({ "type": "text", "strangId": wurzel_id, "metadata": { "e2e": e2e("R0VIRUlN") } }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{antwort}");
    assert!(antwort["body"].is_null());
    assert_eq!(antwort["nurImStrang"], json!(true));
    let klartexte: i64 = sqlx::query_scalar(
        "select count(*) from messages where strang_id = $1::uuid and body is not null",
    )
    .bind(wurzel_id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(klartexte, 0, "kein Klartext im Strang");

    // Rundmail im verschlüsselten Chat: nur mit Bestätigung, nie als Nachricht.
    p.adresse(&b).await;
    let auftrag = json!({ "betreff": "Hinweis", "text": "Treffen am Freitag" });
    let (status, body) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/rundmails"),
            &a,
            Some(auftrag.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], "e2e_klartext");
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/rundmails"),
            &a,
            Some(json!({ "betreff": "Hinweis", "text": "x", "klartextBestaetigt": true, "alsNachricht": true })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, eintrag) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/rundmails"),
            &a,
            Some(json!({ "betreff": "Hinweis", "text": "x", "klartextBestaetigt": true })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{eintrag}");
    assert_eq!(eintrag["klartextBestaetigt"], json!(true));
    assert_eq!(eintrag["empfaenger"], json!(1));
}

#[tokio::test(flavor = "multi_thread")]
async fn rundmail_rechte_abmeldung_bremse_und_link() {
    let Some(p) = aufbauen().await else { return };
    let a = p.konto().await;
    let b = p.konto().await;
    let c = p.konto().await;
    let ohne = p.konto().await;
    let server_admin = p.konto().await;
    sqlx::query("update users set is_admin = true where id = $1")
        .bind(server_admin.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let chat = p.gruppe(&a, &[&b, &c, &ohne, &server_admin]).await;
    let adresse_b = p.adresse(&b).await;
    let adresse_c = p.adresse(&c).await;
    let adresse_a = p.adresse(&a).await;

    let pfad = format!("/conversations/{chat}/rundmails");
    let auftrag = json!({ "betreff": "Jahreshauptversammlung", "text": "Am 3. März um 19 Uhr\nim Vereinsheim." });

    // Mitglieder dürfen nicht – weder senden noch das Protokoll sehen.
    let (status, _) = p.call("POST", &pfad, &b, Some(auftrag.clone())).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p.call("GET", &pfad, &b, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Server-Admins schon (auch ohne Rolle in der Gruppe).
    let (status, vorschau) = p
        .call(
            "POST",
            &format!("{pfad}/vorschau"),
            &server_admin,
            Some(auftrag.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{vorschau}");

    // Vorschau des Gruppen-Admins: zwei Empfänger (b, c – nicht er selbst,
    // nicht ohne bestätigte Adresse), Betreff, Text mit Zeilen, Abmeldelink.
    let (status, vorschau) = p
        .call(
            "POST",
            &format!("{pfad}/vorschau"),
            &a,
            Some(auftrag.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{vorschau}");
    assert_eq!(vorschau["empfaenger"], json!(2));
    assert_eq!(vorschau["betreff"], json!("📣 Jahreshauptversammlung"));
    assert!(vorschau["html"]
        .as_str()
        .unwrap()
        .contains("19 Uhr<br>im Vereinsheim"));
    assert!(vorschau["text"]
        .as_str()
        .unwrap()
        .contains("rundmail/abbestellen"));
    assert_eq!(vorschau["verbleibend"], json!(3));
    // Leere Eingaben: Feldfehler.
    let (status, _) = p
        .call(
            "POST",
            &format!("{pfad}/vorschau"),
            &a,
            Some(json!({ "betreff": " ", "text": "x" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Senden, auch als angeheftete Nachricht. Ein Neuversuch verschickt nichts zweimal.
    let erste_id = Uuid::now_v7();
    let mut mit_id = auftrag.clone();
    mit_id["id"] = json!(erste_id);
    mit_id["alsNachricht"] = json!(true);
    let (status, erste) = p.call("POST", &pfad, &a, Some(mit_id.clone())).await;
    assert_eq!(status, StatusCode::CREATED, "{erste}");
    assert_eq!(erste["empfaenger"], json!(2));
    let (status, wieder) = p.call("POST", &pfad, &a, Some(mit_id)).await;
    assert_eq!(status, StatusCode::OK, "{wieder}");
    assert_eq!(wieder["id"], erste["id"]);
    let (_, angeheftet) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/angeheftet"),
            &b,
            None,
        )
        .await;
    assert_eq!(
        angeheftet["items"][0]["id"], erste["messageId"],
        "{angeheftet}"
    );

    initiative_api::mail::dienst::durchgang(&p.state)
        .await
        .unwrap();
    let mails_b = initiative_api::mail::senke_abholen(&adresse_b);
    assert_eq!(mails_b.len(), 1);
    assert_eq!(mails_b[0].vorlage, "rundmail");
    assert_eq!(mails_b[0].betreff, "📣 Jahreshauptversammlung");
    assert!(
        initiative_api::mail::senke_abholen(&adresse_a).is_empty(),
        "nicht an den Absender"
    );
    let text = &mails_b[0].text;
    let token = text
        .split("abbestellen?t=")
        .nth(1)
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap()
        .to_string();

    // Der Link: GET ändert nichts (Vorabruf durch Mailprogramme), POST bestellt ab.
    let (status, seite) = p
        .roh(
            "GET",
            &format!("/rundmail/abbestellen?t={token}"),
            None,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&seite).contains("Kegelclub"));
    let (_, abo) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/rundmail-abo"),
            &b,
            None,
        )
        .await;
    assert_eq!(abo["an"], json!(true));
    let (status, _) = p
        .roh(
            "POST",
            &format!("/rundmail/abbestellen?t={token}"),
            None,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, abo) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/rundmail-abo"),
            &b,
            None,
        )
        .await;
    assert_eq!(abo["an"], json!(false));
    // Ein verfälschter Link tut nichts.
    let (status, _) = p
        .roh(
            "POST",
            "/rundmail/abbestellen?t=kaputt.kaputt.kaputt",
            None,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Auch ein Zugriffstoken ist kein Abmeldelink.
    let (status, _) = p
        .roh(
            "POST",
            &format!("/rundmail/abbestellen?t={}", c.token),
            None,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // c bestellt für alle Gruppen ab (Einstellungen → E-Mails).
    let (status, body) = p
        .call(
            "PATCH",
            "/users/me",
            &c,
            Some(json!({ "settings": { "mail": { "rundmails": false } } })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, zweite) = p.call("POST", &pfad, &a, Some(auftrag.clone())).await;
    assert_eq!(status, StatusCode::CREATED, "{zweite}");
    assert_eq!(
        zweite["empfaenger"],
        json!(0),
        "b je Chat, c für alle abbestellt"
    );
    initiative_api::mail::dienst::durchgang(&p.state)
        .await
        .unwrap();
    assert_eq!(initiative_api::mail::senke_abholen(&adresse_b).len(), 1);
    assert_eq!(initiative_api::mail::senke_abholen(&adresse_c).len(), 1);

    // b bestellt in der App wieder; die dritte geht, die vierte bremst.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/rundmail-abo"),
            &b,
            Some(json!({ "an": true })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, dritte) = p.call("POST", &pfad, &a, Some(auftrag.clone())).await;
    assert_eq!(status, StatusCode::CREATED, "{dritte}");
    assert_eq!(dritte["empfaenger"], json!(1));
    let (status, _) = p.call("POST", &pfad, &a, Some(auftrag.clone())).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);

    // Das Protokoll für die Admins: drei Einträge, neueste zuerst.
    let (status, uebersicht) = p.call("GET", &pfad, &a, None).await;
    assert_eq!(status, StatusCode::OK, "{uebersicht}");
    assert_eq!(uebersicht["protokoll"].as_array().unwrap().len(), 3);
    assert_eq!(uebersicht["protokoll"][0]["id"], dritte["id"]);
    assert_eq!(uebersicht["verbleibend"], json!(0));

    // Nur in Gruppen.
    let (_, direkt) = p
        .call(
            "POST",
            "/conversations",
            &a,
            Some(json!({ "type": "direct", "memberIds": [b.id] })),
        )
        .await;
    let direkt = direkt["id"].as_str().unwrap();
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{direkt}/rundmails"),
            &a,
            Some(auftrag),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test(flavor = "multi_thread")]
async fn bots_hoeren_im_strang_und_antworten_dort() {
    let Some(p) = aufbauen().await else { return };
    let a = p.konto().await;
    let b = p.konto().await;
    let chat = p.gruppe(&a, &[&b]).await;
    let (status, bot) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &a,
            Some(
                json!({ "name": "Echo", "regeln": { "version": 1, "regeln": [{
                    "id": "r1",
                    "ausloeser": { "art": "nachricht", "muster": "hallo" },
                    "aktionen": [{ "id": "a1", "art": "senden", "text": "zurück aus {strang}" }]
                }]}}),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{bot}");

    let wurzel = p.text(&a, &chat, "Thema").await;
    let wurzel_id = wurzel["id"].as_str().unwrap().to_string();
    p.text_im_strang(&b, &chat, &wurzel_id, "hallo").await;

    // Der Bot läuft im Hintergrund: warten, bis seine Antwort im Strang steht.
    let mut antwort = Value::Null;
    for _ in 0..100 {
        let (_, s) = p
            .call("GET", &format!("/messages/{wurzel_id}/strang"), &a, None)
            .await;
        if let Some(m) = s["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["metadata"]["bot"].is_object())
        {
            antwort = m.clone();
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(antwort["nurImStrang"], json!(true), "{antwort}");
    assert_eq!(antwort["strangId"], json!(wurzel_id));
    assert_eq!(
        antwort["body"],
        json!(format!("zurück aus {wurzel_id}")),
        "das Ereignis kennt den Strang"
    );
    let verlauf = p.verlauf(&a, &chat).await;
    assert!(
        verlauf.iter().all(|m| !m["metadata"]["bot"].is_object()),
        "die Bot-Antwort steht nicht im Verlauf"
    );
}
