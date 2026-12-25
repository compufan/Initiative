//! Ende-zu-Ende-Verschlüsselung: was der Server verwaltet und prüft.
//!
//! Der Server rechnet nie mit geheimen Schlüsseln – die Tests legen deshalb
//! undurchsichtige Blobs ab und prüfen nur, wer was ablegen und abholen darf,
//! wann ein Chat neue Schlüssel braucht und dass im Speicher kein Klartext
//! steht.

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
                    // Nur beim Ersetzen nötig.
                    "passwort": "richtigespasswort",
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
        format!("./.data/e2e-{}", Uuid::now_v7().simple()),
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

#[tokio::test(flavor = "multi_thread")]
async fn kontoschluessel_sicherung_und_geraete() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ea{n}")).await;
    let b = p.konto(&format!("eb{n}")).await;
    let fremd = p.konto(&format!("ef{n}")).await;

    // Ohne Schlüssel: nichts.
    let (status, body) = p.call("GET", "/e2e/konto", &a.token, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.is_null());

    // Kaputte Schlüssel lehnt der Server ab.
    let (status, _) = p
        .call(
            "PUT",
            "/e2e/konto",
            &a.token,
            Some(json!({"ecdhPublic": "abc", "ecdsaPublic": spki(3)})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let konto = p.schluessel(&a, 7).await;
    assert_eq!(konto["fingerabdruck"].as_str().unwrap().len(), 64);
    // Dieselben noch einmal: geht. Andere: nur mit dem Passwort.
    p.schluessel(&a, 7).await;
    for (passwort, erwartet) in [
        (Value::Null, StatusCode::BAD_REQUEST),
        (json!("falschespasswort"), StatusCode::UNAUTHORIZED),
    ] {
        let neu = json!({
            "ecdhPublic": spki(8), "ecdsaPublic": spki(108), "passwort": passwort,
        });
        let (status, _) = p.call("PUT", "/e2e/konto", &a.token, Some(neu)).await;
        assert_eq!(status, erwartet);
    }
    let (_, eigen) = p.call("GET", "/e2e/konto", &a.token, None).await;
    assert_eq!(eigen["hatSicherung"], json!(true));
    let (_, s) = p.call("GET", "/e2e/konto/sicherung", &a.token, None).await;
    assert_eq!(s["sicherung"], json!("c2ljaGVydW5n"));
    // Die Sicherung gibt es nur für einen selbst.
    let (_, s) = p.call("GET", "/e2e/konto/sicherung", &b.token, None).await;
    assert!(s["sicherung"].is_null());

    // Öffentliche Schlüssel: nur von Menschen, mit denen man einen Chat teilt.
    p.schluessel(&b, 9).await;
    let uri = format!("/e2e/schluessel?ids={},{}", a.id, b.id);
    let (_, liste) = p.call("GET", &uri, &fremd.token, None).await;
    assert_eq!(liste.as_array().unwrap().len(), 0);
    p.chat(&a, &[&b]).await;
    let (_, liste) = p.call("GET", &uri, &b.token, None).await;
    assert_eq!(liste.as_array().unwrap().len(), 2);

    // Ein neues Gerät fragt an, das alte antwortet; ein Fremder sieht nichts.
    let (status, anfrage) = p
        .call(
            "POST",
            "/e2e/geraete/anfragen",
            &a.token,
            Some(json!({"oeffentlich": spki(11), "geraet": "Telefon"})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{anfrage}");
    let id = anfrage["id"].as_str().unwrap();
    let (_, offen) = p
        .call("GET", "/e2e/geraete/anfragen", &fremd.token, None)
        .await;
    assert_eq!(offen.as_array().unwrap().len(), 0);
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/geraete/anfragen/{id}/antwort"),
            &fremd.token,
            Some(json!({"verpackt": "AQID"})),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, offen) = p.call("GET", "/e2e/geraete/anfragen", &a.token, None).await;
    assert_eq!(offen.as_array().unwrap().len(), 1);
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/geraete/anfragen/{id}/antwort"),
            &a.token,
            Some(json!({"verpackt": "AQID"})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, stand) = p
        .call(
            "GET",
            &format!("/e2e/geraete/anfragen/{id}"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(stand["antwort"], json!("AQID"));

    // Schlüsselwechsel: neues `geaendertAt`.
    let vorher = konto["geaendertAt"].clone();
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    let neu = p.schluessel(&a, 8).await;
    assert_ne!(neu["geaendertAt"], vorher);
    assert_ne!(neu["fingerabdruck"], konto["fingerabdruck"]);
}

fn paeckchen(fuer: &[&Konto]) -> Value {
    json!(fuer
        .iter()
        .map(|k| json!({"userId": k.id, "verpackt": "AQIDBA", "signatur": "c2ln"}))
        .collect::<Vec<_>>())
}

impl Probe {
    async fn e2e(&self, k: &Konto, chat: &str) -> Value {
        let (status, body) = self
            .call("GET", &format!("/conversations/{chat}/e2e"), &k.token, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn geheim_senden(&self, k: &Konto, chat: &str, epoche: i64) -> (StatusCode, Value) {
        self.call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &k.token,
            Some(json!({
                "type": "text",
                "metadata": {"e2e": {"e": epoche, "c": "R2VoZWltZXNfQ2lwaGVy"}},
            })),
        )
        .await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn verschluesselter_chat_epochen_und_rechte() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ca{n}")).await;
    let b = p.konto(&format!("cb{n}")).await;
    let c = p.konto(&format!("cc{n}")).await;
    let ohne = p.konto(&format!("co{n}")).await;
    p.schluessel(&a, 21).await;
    p.schluessel(&b, 22).await;
    p.schluessel(&c, 23).await;
    let chat = p.chat(&a, &[&b, &ohne]).await;

    // Ein einfaches Mitglied darf in der Gruppe nicht einschalten.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &b.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Ohne Päckchen für alle mit Schlüsseln geht es nicht.
    let (status, body) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a])}})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    let (status, stand) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{stand}");
    assert_eq!(stand["an"], json!(true));
    assert_eq!(stand["epoche"], json!(1));
    assert_eq!(stand["ohneSchluessel"], json!([ohne.id]));
    // Jeder sieht nur seine eigenen Päckchen.
    let sicht_b = p.e2e(&b, &chat).await;
    assert_eq!(sicht_b["schluessel"].as_array().unwrap().len(), 1);
    assert_eq!(sicht_b["schluessel"][0]["userId"], json!(b.id));

    // Klartext wird abgelehnt, Geheimtext angenommen – und so gespeichert.
    let (status, body) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            Some(json!({"type": "text", "body": "Wir gehen geheim aus"})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], json!("e2e_an"));
    let (status, nachricht) = p.geheim_senden(&a, &chat, 1).await;
    assert_eq!(status, StatusCode::CREATED, "{nachricht}");
    let id: Uuid = nachricht["id"].as_str().unwrap().parse().unwrap();
    let (body, meta): (Option<String>, Value) =
        sqlx::query_as("select body, metadata from messages where id = $1")
            .bind(id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(body.is_none());
    assert_eq!(meta["e2e"]["c"], json!("R2VoZWltZXNfQ2lwaGVy"));
    // Eine falsche Epoche: abgelehnt.
    let (status, body) = p.geheim_senden(&a, &chat, 2).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], json!("e2e_epoche"));
    // Vom Server weiterleiten geht nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/messages/{id}/weiterleiten"),
            &a.token,
            Some(json!({"conversationIds": [chat]})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Geplantes Senden gibt es hier nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/geplant"),
            &a.token,
            Some(json!({"type": "text", "body": "später", "sendenUm": "2099-01-01T10:00:00Z"})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // b geht: neue Epoche nötig, b verliert seine Päckchen.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", b.id),
            &b.token,
            None,
        )
        .await;
    assert!(status.is_success(), "{status}");
    let stand = p.e2e(&a, &chat).await;
    assert_eq!(stand["neuNoetig"], json!(true));
    let (status, _) = p.geheim_senden(&a, &chat, 1).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let reste: i64 =
        sqlx::query_scalar("select count(*) from e2e_chat_schluessel where user_id = $1")
            .bind(b.id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(reste, 0);
    // Eine neue Epoche für b gibt es nicht – er ist kein Mitglied mehr.
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/e2e/epochen"),
            &a.token,
            Some(json!({"epoche": 2, "schluessel": paeckchen(&[&a, &b])})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, stand) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/e2e/epochen"),
            &a.token,
            Some(json!({"epoche": 2, "schluessel": paeckchen(&[&a])})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{stand}");
    assert_eq!(stand["neuNoetig"], json!(false));
    let (status, _) = p.geheim_senden(&a, &chat, 2).await;
    assert_eq!(status, StatusCode::CREATED);

    // c kommt dazu (sieht ab jetzt): neue Epoche, die alten fehlen ihm nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/members"),
            &a.token,
            Some(json!({"memberIds": [c.id]})),
        )
        .await;
    assert!(status.is_success());
    let stand = p.e2e(&a, &chat).await;
    assert_eq!(stand["neuNoetig"], json!(true));
    let fehlend = stand["fehlend"].as_array().unwrap();
    assert!(
        fehlend.iter().all(|f| f["userId"] != json!(c.id)),
        "{fehlend:?}"
    );
    // c kann sich auch nicht selbst alte Schlüssel zuspielen lassen.
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/e2e/schluessel"),
            &a.token,
            Some(json!({"schluessel": [{"userId": c.id, "epoche": 2, "verpackt": "AQID", "signatur": "c2ln"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/e2e/epochen"),
            &a.token,
            Some(json!({"epoche": 3, "schluessel": paeckchen(&[&a, &c])})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(p.e2e(&c, &chat).await["schluessel"][0]["epoche"], json!(3));

    // Gibt die Verwaltung den Verlauf frei, fehlen c die alten Epochen –
    // und jedes Mitglied mit der Epoche darf sie nachreichen.
    sqlx::query("update conversation_members set sieht_ab = null where conversation_id = $1 and user_id = $2")
        .bind(Uuid::parse_str(&chat).unwrap())
        .bind(c.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let stand = p.e2e(&a, &chat).await;
    let fuer_c: Vec<i64> = stand["fehlend"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f["userId"] == json!(c.id))
        .map(|f| f["epoche"].as_i64().unwrap())
        .collect();
    assert_eq!(fuer_c, vec![2, 1]);
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/e2e/schluessel"),
            &a.token,
            Some(json!({"schluessel": [{"userId": c.id, "epoche": 2, "verpackt": "AQID", "signatur": "c2ln"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // Abschalten nur bestätigt; danach wieder Klartext, Geheimtext nicht mehr.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": false})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": false, "bestaetigt": true})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, body) = p.geheim_senden(&a, &chat, 3).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], json!("e2e_aus"));
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            Some(json!({"type": "text", "body": "wieder offen"})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    // Die alte verschlüsselte Nachricht bleibt verschlüsselt.
    let meta: Value = sqlx::query_scalar("select metadata from messages where id = $1")
        .bind(id)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert!(meta.get("e2e").is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn bearbeiten_und_mitteilung() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ba{n}")).await;
    let b = p.konto(&format!("bb{n}")).await;
    p.schluessel(&a, 31).await;
    p.schluessel(&b, 32).await;
    let chat = p.chat(&a, &[&b]).await;
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, nachricht) = p.geheim_senden(&a, &chat, 1).await;
    let id = nachricht["id"].as_str().unwrap();
    assert!(nachricht["body"].is_null());
    // b darf nicht, a schon.
    let neu = json!({"e2e": {"e": 1, "c": "TmV1ZXJfVGV4dA"}});
    let (status, _) = p
        .call(
            "PUT",
            &format!("/messages/{id}/e2e"),
            &b.token,
            Some(neu.clone()),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, body) = p
        .call("PUT", &format!("/messages/{id}/e2e"), &a.token, Some(neu))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["metadata"]["e2e"]["c"], json!("TmV1ZXJfVGV4dA"));
    assert!(body["editedAt"].is_string());
    let (_, verlauf) = p
        .call(
            "GET",
            &format!("/messages/{id}/bearbeitungen"),
            &a.token,
            None,
        )
        .await;
    assert!(
        verlauf.to_string().contains("R2VoZWltZXNfQ2lwaGVy"),
        "{verlauf}"
    );
    // Über den Klartext-Weg bekommt die verschlüsselte Nachricht keinen
    // Text: Er stünde sonst neben dem Geheimtext beim Server.
    let (status, body) = p
        .call(
            "PATCH",
            &format!("/messages/{id}"),
            &a.token,
            Some(json!({"body": "Klartext daneben"})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    let gespeichert: Option<String> =
        sqlx::query_scalar("select body from messages where id = $1::uuid")
            .bind(id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(gespeichert, None);

    // Die Mitteilung trägt den Geheimtext, nie Klartext.
    let vorschau = initiative_api::services::verschluesselung::push_vorschau(
        &json!({"e2e": {"e": 1, "c": "QUJD"}}),
        Some(a.id),
    )
    .unwrap();
    assert_eq!(vorschau, format!("e2e1:1:{}:QUJD", a.id));
}

/// HMAC wie auf dem Gerät (`blindToken`): SHA-256, die ersten 16 Bytes hex.
fn blind(schluessel: &[u8], token: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(schluessel).unwrap();
    mac.update(token.as_bytes());
    hex::encode(&mac.finalize().into_bytes()[..16])
}

fn index(schluessel: &[u8], text: &str) -> Vec<String> {
    initiative_api::suche_token::token(text)
        .iter()
        .map(|t| blind(schluessel, t))
        .collect()
}

fn saetze(schluessel: &[&[u8]], q: &str) -> Value {
    let mut liste = Vec::new();
    for s in schluessel {
        for (b, begriff) in initiative_api::suche_token::anfrage(q).iter().enumerate() {
            let anfang: String = begriff.wort.chars().take(24).collect();
            liste.push(json!({
                "b": b,
                "w": blind(s, &format!("w:{}", begriff.wort)),
                "p": blind(s, &format!("p:{anfang}")),
                "f": begriff.pflicht.iter().map(|t| blind(s, t)).collect::<Vec<_>>(),
            }));
        }
    }
    // Auffüllen mit Lockvögeln auf ein Vielfaches von 16 (wie das Gerät).
    let mut i = 0u32;
    while liste.is_empty() || liste.len() % 16 != 0 {
        let lock = blind(b"lockvogel", &format!("{i}"));
        liste.push(json!({"b": 0, "w": lock, "p": lock, "f": [lock]}));
        i += 1;
    }
    json!(liste)
}

impl Probe {
    async fn geheim_mit_index(
        &self,
        k: &Konto,
        chat: &str,
        epoche: i64,
        idx: Vec<String>,
    ) -> String {
        let (status, body) = self
            .call(
                "POST",
                &format!("/conversations/{chat}/messages"),
                &k.token,
                Some(json!({
                    "type": "text",
                    "metadata": {"e2e": {"e": epoche, "c": "R2VoZWlt"}},
                    "suchindex": idx,
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        body["id"].as_str().unwrap().to_string()
    }

    /// Die blinde Suche – ohne Klartext, nur Zahl der Begriffe und der längste.
    async fn suche(&self, k: &Konto, q: &str, blind: Value, extra: Value) -> Vec<String> {
        let begriffe = initiative_api::suche_token::anfrage(q);
        let laengster = begriffe
            .iter()
            .enumerate()
            .max_by_key(|(_, b)| b.wort.chars().count())
            .map(|(i, _)| i)
            .unwrap();
        let mut body = json!({"begriffe": begriffe.len(), "laengster": laengster, "blind": blind});
        for (k2, v) in extra.as_object().unwrap() {
            body[k2] = v.clone();
        }
        let (status, antwort) = self
            .call("POST", "/search/messages", &k.token, Some(body))
            .await;
        assert_eq!(status, StatusCode::OK, "{antwort}");
        antwort["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["id"].as_str().unwrap().to_string())
            .collect()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn blinde_suche_wortteile_rang_und_zugriff() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("sa{n}")).await;
    let b = p.konto(&format!("sb{n}")).await;
    let fremd = p.konto(&format!("sf{n}")).await;
    p.schluessel(&a, 41).await;
    p.schluessel(&b, 42).await;
    p.schluessel(&fremd, 43).await;
    let geheim = p.chat(&a, &[&b]).await;
    let offen = p.chat(&a, &[&b]).await;
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{geheim}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let k1: &[u8] = b"suchschluessel-epoche-1-aaaaaaaa";
    let gehen = p
        .geheim_mit_index(&a, &geheim, 1, index(k1, "Wir gehen morgen"))
        .await;
    let geheimnis = p
        .geheim_mit_index(&b, &geheim, 1, index(k1, "Das bleibt geheim"))
        .await;
    let ausgehen = p
        .geheim_mit_index(&a, &geheim, 1, index(k1, "Ausgehen?"))
        .await;
    let _anders = p
        .geheim_mit_index(&a, &geheim, 1, index(k1, "Fahrrad"))
        .await;
    // Klartext im offenen Chat – kommt in dieselbe Liste.
    let (_, klar) = p
        .call(
            "POST",
            &format!("/conversations/{offen}/messages"),
            &a.token,
            Some(json!({"type": "text", "body": "geh schon mal vor"})),
        )
        .await;
    let klar = klar["id"].as_str().unwrap().to_string();

    // Gespeichert ist kein Klartext, nur HMAC.
    let roh: Vec<String> =
        sqlx::query_scalar("select token from e2e_suchindex where message_id = $1")
            .bind(Uuid::parse_str(&gehen).unwrap())
            .fetch_all(&p.state.pool)
            .await
            .unwrap();
    assert!(!roh.is_empty() && roh.iter().all(|t| t.len() == 32 && !t.contains("geh")));

    // „geh“: Wortanfang (2: gehen, geheim) vor Wortteil (1: ausgehen). Der
    // Klartext-Treffer kommt aus der eigenen GET-Anfrage, nicht aus dieser.
    let treffer = p.suche(&a, "geh", saetze(&[k1], "geh"), json!({})).await;
    assert_eq!(treffer.len(), 3, "{treffer:?}");
    assert!(treffer[0..2].contains(&gehen) && treffer[0..2].contains(&geheimnis));
    assert_eq!(treffer[2], ausgehen);
    let (_, klar_seite) = p
        .call("GET", "/search/messages?q=geh", &a.token, None)
        .await;
    assert_eq!(klar_seite["items"][0]["id"], json!(klar));
    assert_eq!(klar_seite["punkte"][0], json!(3));
    // Filter wie beim Klartext: Absender, Chat.
    let von_b = p
        .suche(&a, "geh", saetze(&[k1], "geh"), json!({"senderId": b.id}))
        .await;
    assert_eq!(von_b, vec![geheimnis.clone()]);
    let nur_chat = p
        .suche(
            &a,
            "geh",
            saetze(&[k1], "geh"),
            json!({"conversationId": geheim, "sortierung": "alt"}),
        )
        .await;
    assert_eq!(
        nur_chat,
        vec![gehen.clone(), geheimnis.clone(), ausgehen.clone()]
    );
    // Zwei Begriffe: beide müssen treffen.
    let beide = p
        .suche(&a, "geh morg", saetze(&[k1], "geh morg"), json!({}))
        .await;
    assert_eq!(beide, vec![gehen.clone()]);
    // Falscher Schlüssel: nichts.
    let falsch = p
        .suche(
            &a,
            "geh",
            saetze(&[b"anderer-schluessel".as_slice()], "geh"),
            json!({}),
        )
        .await;
    assert!(falsch.is_empty(), "{falsch:?}");
    // Wer nicht Mitglied ist, findet auch mit dem richtigen Schlüssel nichts.
    let draussen = p
        .suche(&fremd, "geh", saetze(&[k1], "geh"), json!({}))
        .await;
    assert!(draussen.is_empty(), "{draussen:?}");
    // Für sich gelöscht → nicht mehr gefunden.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/messages/{ausgehen}?scope=me"),
            &a.token,
            None,
        )
        .await;
    assert!(status.is_success());
    let danach = p.suche(&a, "geh", saetze(&[k1], "geh"), json!({})).await;
    assert!(!danach.contains(&ausgehen));
    // Kaputte Sätze lehnt der Server ab.
    let (status, _) = p
        .call(
            "POST",
            "/search/messages",
            &a.token,
            Some(json!({"begriffe": 1, "laengster": 0, "blind": [{"b": 5, "w": "x", "p": "y", "f": []}]})),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Der Klartext darf NIE mit den HMAC zusammen kommen …
    let mut mit_q =
        json!({"q": "geh", "begriffe": 1, "laengster": 0, "blind": saetze(&[k1], "geh")});
    let (status, _) = p
        .call("POST", "/search/messages", &a.token, Some(mit_q.clone()))
        .await;
    // Unbekanntes Feld `q`: Axum lehnt den Körper als unverarbeitbar ab.
    assert!(
        status.is_client_error() && status != StatusCode::NOT_FOUND,
        "{status}"
    );
    // … und ohne Auffüllen auf 16 lehnt der Server ab.
    mit_q = json!({"begriffe": 1, "laengster": 0,
                   "blind": [saetze(&[k1], "geh")[0].clone()]});
    let (status, _) = p
        .call("POST", "/search/messages", &a.token, Some(mit_q))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Messen: viele Chats und Epochen – wie teuer wird die Anfrage?
    let mut viele: Vec<Vec<u8>> = Vec::new();
    for i in 0..300u32 {
        viele.push(format!("schluessel-{i}-xxxxxxxxxxxxxxxxxxxxxxx").into_bytes());
    }
    let mut alle: Vec<&[u8]> = viele.iter().map(|v| v.as_slice()).collect();
    alle.push(k1);
    let start = std::time::Instant::now();
    let gross = p
        .suche(&a, "geh morg", saetze(&alle, "geh morg"), json!({}))
        .await;
    let dauer = start.elapsed();
    eprintln!("blinde Suche mit {} Schlüsseln: {:?}", alle.len(), dauer);
    assert_eq!(gross, vec![gehen.clone()]);
    assert!(dauer < std::time::Duration::from_secs(5));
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
        kennung
    }

    async fn roh(&self, k: &Konto, uri: &str) -> (StatusCode, Vec<u8>) {
        let request = Request::builder()
            .method("GET")
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {}", k.token))
            .body(Body::empty())
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, bytes.to_vec())
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn dateien_nur_verschluesselt_und_ein_objekt() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("da{n}")).await;
    let b = p.konto(&format!("db{n}")).await;
    let fremd = p.konto(&format!("df{n}")).await;
    p.schluessel(&a, 51).await;
    p.schluessel(&b, 52).await;
    let chat = p.chat(&a, &[&b]).await;
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    // Ein Klartext-Bild nimmt der verschlüsselte Chat nicht.
    let klar = p
        .hochladen(&a, "file", "text/plain", "notiz.txt", b"streng geheim")
        .await;
    let (status, body) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            Some(json!({"type": "file", "attachmentIds": [klar],
                        "metadata": {"e2e": {"e": 1, "c": "R2VoZWlt"}}})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], json!("e2e_anhang"));

    // Undurchsichtig (Geheimtext) – angenommen, so gespeichert, für b lesbar.
    let geheim: Vec<u8> = (0..300u32).map(|i| (i * 7 % 251) as u8).collect();
    let id = p
        .hochladen(
            &a,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            &geheim,
        )
        .await;
    // Ohne Geheimtext (Bildunterschrift im Klartext o. Ä.) geht es nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            Some(json!({"type": "file", "attachmentIds": [id]})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, nachricht) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            Some(json!({"type": "image", "attachmentIds": [id],
                        "metadata": {"e2e": {"e": 1, "c": "R2VoZWlt"}}})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{nachricht}");
    let url = nachricht["attachments"][0]["url"]
        .as_str()
        .unwrap()
        .to_string();
    let pfad = &url[url.find("/api/v1").map(|i| i + 7).unwrap_or(0)..];
    let pfad = pfad.split('?').next().unwrap();
    let (status, bytes) = p.roh(&b, pfad).await;
    assert!(status.is_success() || status.is_redirection(), "{status}");
    if status.is_success() {
        assert_eq!(bytes, geheim, "der Server liefert genau den Geheimtext");
    }
    let (status, _) = p.roh(&fremd, pfad).await;
    assert!(
        status.is_client_error(),
        "Fremde bekommen auch den Geheimtext nicht"
    );
    // Genau ein Objekt mit dieser Datei.
    let objekte: i64 = sqlx::query_scalar(
        "select count(distinct storage_key) from attachments
          where id = $1 or quelle_id = $1",
    )
    .bind(Uuid::parse_str(&id).unwrap())
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(objekte, 1);
}

/// Stufe 5: Ein Bot im verschlüsselten Chat liest mit seinem eigenen
/// Schlüssel, antwortet verschlüsselt (mit blindem Suchindex), filtert
/// Wörter auch im Geheimtext, gibt nichts nach außen – und wer ihn entfernt,
/// erzwingt eine neue Epoche.
#[tokio::test(flavor = "multi_thread")]
async fn bot_im_verschluesselten_chat() {
    use initiative_api::services::verschluesselung::bots as eb;
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ba{n}")).await;
    let b = p.konto(&format!("bb{n}")).await;
    p.schluessel(&a, 61).await;
    p.schluessel(&b, 62).await;
    let chat = p.chat(&a, &[&b]).await;
    let chat_id = Uuid::parse_str(&chat).unwrap();
    let regeln = json!({
        "version": 1,
        "regeln": [
            { "id": "r1", "ausloeser": { "art": "nachricht", "muster": "hallo" },
              "aktionen": [{ "id": "a1", "art": "senden", "text": "Hallo zurück, gehen wir?" }] },
        ],
        "wortfilter": [{ "muster": "brokkoli", "aktion": "ersetzen", "ersatz": "Gemüse" }]
    });
    let (status, bot) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &a.token,
            Some(json!({ "name": "Echo", "regeln": regeln })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{bot}");
    // Ein Webhook-Schritt (an der Freigabe vorbei, wie in tests/bots.rs).
    let mut mit_webhook = regeln.clone();
    mit_webhook["regeln"].as_array_mut().unwrap().push(json!(
        { "id": "r2", "ausloeser": { "art": "nachricht", "muster": "melde" },
          "aktionen": [{ "id": "a1", "art": "http", "url": "https://example.org/x", "text": "{text}" }] }
    ));
    sqlx::query("update bots set regeln = $2 where id = $1")
        .bind(Uuid::parse_str(bot["id"].as_str().unwrap()).unwrap())
        .bind(&mit_webhook)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let bot_id = bot["id"].as_str().unwrap().to_string();

    // Stand: Der Bot hat einen öffentlichen Schlüssel.
    let stand = p.e2e(&a, &chat).await;
    let bot_pub = stand["bots"][0]["ecdhPublic"].as_str().unwrap().to_string();

    // Einschalten ohne Päckchen für den Bot: abgelehnt.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let k: [u8; 32] = std::array::from_fn(|i| i as u8 + 7);
    let fuer_bot = eb::verpacken(&bot_pub, &k, "chat").unwrap();
    let (status, body) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(
                json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b]),
                        "bots": [{"botId": bot_id, "verpackt": fuer_bot}]}}),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // b schreibt verschlüsselt „hallo“ – der Bot antwortet verschlüsselt.
    let c = eb::nachricht_zu(
        &k,
        chat_id,
        1,
        Some(b.id),
        &json!({"body": "hallo Bot", "meta": {}}),
    );
    let (status, m) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &b.token,
            Some(json!({"type": "text", "metadata": {"e2e": {"e": 1, "c": c}}})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{m}");
    let mut antwort = None;
    for _ in 0..60 {
        let zeile: Option<(Option<String>, Value)> = sqlx::query_as(
            "select body, metadata from messages where conversation_id = $1 and bot_id is not null",
        )
        .bind(chat_id)
        .fetch_optional(&p.state.pool)
        .await
        .unwrap();
        if zeile.is_some() {
            antwort = zeile;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let (body, meta) = antwort.expect("Der Bot hat geantwortet");
    assert!(body.is_none(), "Bot-Antwort im Klartext gespeichert");
    let inhalt = eb::nachricht_auf(&k, chat_id, 1, None, meta["e2e"]["c"].as_str().unwrap())
        .expect("Bot-Antwort lässt sich mit dem Chat-Schlüssel öffnen");
    assert_eq!(inhalt["body"], json!("Hallo zurück, gehen wir?"));
    // Blinder Index der Bot-Antwort: „geh“ (Wortanfang) ist darin.
    let treffer: i64 = sqlx::query_scalar(
        "select count(*) from e2e_suchindex s join messages m on m.id = s.message_id
          where m.conversation_id = $1 and m.bot_id is not null and s.token = any($2)",
    )
    .bind(chat_id)
    .bind(eb::blinde_token(&k, "gehen"))
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert!(treffer > 0);

    // Wortfilter im Geheimtext: umgeschrieben und neu verschlüsselt.
    let c = eb::nachricht_zu(
        &k,
        chat_id,
        1,
        Some(b.id),
        &json!({"body": "Ich mag Brokkoli", "meta": {}}),
    );
    let (status, m) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &b.token,
            Some(json!({"type": "text", "metadata": {"e2e": {"e": 1, "c": c}}})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{m}");
    assert_eq!(m["metadata"]["botFilter"]["art"], json!("ersetzt"));
    let neu = eb::nachricht_auf(
        &k,
        chat_id,
        1,
        Some(b.id),
        m["metadata"]["e2e"]["c"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(neu["body"], json!("Ich mag Gemüse"));
    let roh: i64 = sqlx::query_scalar(
        "select count(*) from messages where conversation_id = $1
           and (body ilike '%brokkoli%' or metadata::text ilike '%brokkoli%')",
    )
    .bind(chat_id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(roh, 0);

    // Nach außen: Der Webhook-Schritt scheitert im verschlüsselten Chat.
    let c = eb::nachricht_zu(
        &k,
        chat_id,
        1,
        Some(b.id),
        &json!({"body": "melde das", "meta": {}}),
    );
    p.call(
        "POST",
        &format!("/conversations/{chat}/messages"),
        &b.token,
        Some(json!({"type": "text", "metadata": {"e2e": {"e": 1, "c": c}}})),
    )
    .await;
    let mut gesperrt = false;
    for _ in 0..60 {
        let meldungen: Vec<Option<String>> =
            sqlx::query_scalar("select meldung from bot_laeufe where bot_id = $1")
                .bind(Uuid::parse_str(&bot_id).unwrap())
                .fetch_all(&p.state.pool)
                .await
                .unwrap();
        if meldungen.iter().flatten().any(|m| m.contains("nach außen")) {
            gesperrt = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(gesperrt, "Webhook im verschlüsselten Chat nicht gesperrt");

    // Bot entfernen → neue Epoche nötig, seine Päckchen sind weg.
    sqlx::query("update bots set aktiv = false where id = $1")
        .bind(Uuid::parse_str(&bot_id).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    let stand = p.e2e(&a, &chat).await;
    assert_eq!(stand["neuNoetig"], json!(true));
    assert_eq!(stand["bots"], json!([]));
    let rest: i64 = sqlx::query_scalar(
        "select count(*) from e2e_bot_chat_schluessel where conversation_id = $1",
    )
    .bind(chat_id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(rest, 0);
}
