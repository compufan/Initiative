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

    // Die Mitteilung trägt den Geheimtext, nie Klartext.
    let vorschau = initiative_api::services::verschluesselung::push_vorschau(
        &json!({"e2e": {"e": 1, "c": "QUJD"}}),
        Some(a.id),
    )
    .unwrap();
    assert_eq!(vorschau, format!("e2e1:1:{}:QUJD", a.id));
}
