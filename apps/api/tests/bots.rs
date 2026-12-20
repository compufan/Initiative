//! Bots: Auslöser, Vorlagen, Zeitplan genau einmal, Webhook, Kaskadenschutz,
//! Bremse und Abschalten, Freigabeliste und SSRF, Wortfilter (atomar), Rechte,
//! Bot-Hinweis.
//!
//! Läuft gegen eine echte Datenbank (`TEST_DATABASE_URL`); ohne wird
//! übersprungen.

use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
use initiative_api::services::bots;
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
    id: String,
}

impl Probe {
    async fn roh(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut b = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"));
        if let Some(t) = token {
            b = b.header("authorization", format!("Bearer {t}"));
        }
        let req = match body {
            Some(v) => b
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&v).unwrap()))
                .unwrap(),
            None => b.body(Body::empty()).unwrap(),
        };
        let res = self.router.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn call(
        &self,
        method: &str,
        uri: &str,
        wer: &Konto,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        self.roh(method, uri, Some(&wer.token), body).await
    }

    async fn konto(&self, name: &str) -> Konto {
        let (status, body) = self
            .roh(
                "POST",
                "/auth/register",
                None,
                Some(json!({ "username": name, "displayName": name, "password": "richtigespasswort" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        Konto {
            token: body["accessToken"].as_str().unwrap().into(),
            id: body["user"]["id"].as_str().unwrap().into(),
        }
    }

    async fn gruppe(&self, von: &Konto, andere: &[&Konto]) -> String {
        let ids: Vec<&str> = andere.iter().map(|k| k.id.as_str()).collect();
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                von,
                Some(json!({ "type": "group", "title": "Runde", "memberIds": ids })),
            )
            .await;
        assert!(status.is_success(), "{chat}");
        chat["id"].as_str().unwrap().into()
    }

    async fn direkt(&self, von: &Konto, mit: &Konto) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                von,
                Some(json!({ "type": "direct", "memberIds": [mit.id] })),
            )
            .await;
        assert!(status.is_success(), "{chat}");
        chat["id"].as_str().unwrap().into()
    }

    async fn senden(&self, von: &Konto, chat: &str, text: &str) -> (StatusCode, Value) {
        self.call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            von,
            Some(json!({ "type": "text", "body": text })),
        )
        .await
    }

    async fn bot(&self, von: &Konto, chat: &str, name: &str, regeln: Value) -> Value {
        let (status, bot) = self
            .call(
                "POST",
                &format!("/conversations/{chat}/bots"),
                von,
                Some(json!({ "name": name, "regeln": regeln })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{bot}");
        bot
    }

    async fn nachrichten(&self, wer: &Konto, chat: &str) -> Vec<Value> {
        let (status, liste) = self
            .call("GET", &format!("/conversations/{chat}/messages"), wer, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"].as_array().unwrap().clone()
    }

    fn bot_texte(liste: &[Value]) -> Vec<String> {
        liste
            .iter()
            .filter(|m| m["metadata"]["bot"].is_object() && m["type"] == "text")
            .map(|m| m["body"].as_str().unwrap_or("").to_string())
            .collect()
    }

    /// Wartet, bis `wie_viele` Bot-Texte im Chat stehen (die Bots laufen im
    /// Hintergrund), und gibt sie zurück.
    async fn warte_bot(&self, wer: &Konto, chat: &str, wie_viele: usize) -> Vec<String> {
        for _ in 0..60 {
            let texte = Self::bot_texte(&self.nachrichten(wer, chat).await);
            if texte.len() >= wie_viele {
                return texte;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Self::bot_texte(&self.nachrichten(wer, chat).await)
    }

    async fn ruhe(&self) {
        tokio::time::sleep(Duration::from_millis(700)).await;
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
    std::env::set_var("DATABASE_POOL_MAX", "6");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("RATE_LIMIT", "false");
    std::env::set_var("MAIL_MODUS", "senke");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/bots-{}", Uuid::now_v7().simple()),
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

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
}

fn vorlagen() -> Vec<Value> {
    let pfad = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/shared/src/bots/vorlagen.json"
    );
    serde_json::from_str(&std::fs::read_to_string(pfad).unwrap()).unwrap()
}

fn vorlage(schluessel: &str) -> Value {
    vorlagen()
        .into_iter()
        .find(|v| v["schluessel"] == schluessel)
        .unwrap()["regeln"]
        .clone()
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

#[tokio::test(flavor = "multi_thread")]
async fn alle_vorlagen_lassen_sich_anlegen() {
    let p = probe!();
    let a = p.konto(&format!("bva{}", kurz())).await;
    let b = p.konto(&format!("bvb{}", kurz())).await;
    for (i, v) in vorlagen().iter().enumerate() {
        // „Daten abrufen“ braucht eine Freigabe (BOT_HTTP_FREIGABE) – die
        // Wetter-Vorlage prüft daten_abrufen_freigabe_ssrf_und_json.
        if v["regeln"].to_string().contains("\"abrufen\"") {
            continue;
        }
        let chat = p.gruppe(&a, &[&b]).await;
        let bot = p
            .bot(&a, &chat, v["name"].as_str().unwrap(), v["regeln"].clone())
            .await;
        assert_eq!(bot["aktiv"], true, "Vorlage {i}");
        assert!(bot["webhookUrl"]
            .as_str()
            .unwrap()
            .contains("/api/v1/bot-webhook/"));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn befehle_und_bot_hinweis() {
    let p = probe!();
    let a = p.konto(&format!("bwa{}", kurz())).await;
    let b = p.konto(&format!("bwb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.bot(&a, &chat, "Zufall", vorlage("befehle")).await;

    let (status, _) = p.senden(&b, &chat, "/Würfeln").await;
    assert_eq!(status, StatusCode::CREATED);
    let texte = p.warte_bot(&a, &chat, 1).await;
    assert_eq!(texte.len(), 1, "{texte:?}");
    assert!(
        texte[0].starts_with("🎲 ") && texte[0].contains(" würfelt eine "),
        "{texte:?}"
    );
    let zahl: u32 = texte[0]
        .trim_end_matches('.')
        .rsplit(' ')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=6).contains(&zahl));

    // Die Bot-Nachricht: kein Absender, Hinweis-Feld mit Name und Kennung.
    let liste = p.nachrichten(&a, &chat).await;
    let m = liste
        .iter()
        .find(|m| m["metadata"]["bot"].is_object())
        .unwrap();
    assert!(m["senderId"].is_null(), "{m}");
    assert_eq!(m["metadata"]["bot"]["name"], "Zufall");

    // Push: Titel mit Hinweis – ausser für die, die ihn abgeschaltet haben.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let titel: Vec<String> = p
        .push
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, n)| n.message_id.map(|i| i.to_string()) == m["id"].as_str().map(String::from))
        .map(|(_, n)| n.title.clone())
        .collect();
    assert!(
        titel.iter().all(|t| t.starts_with("🤖 Bot: Zufall")),
        "{titel:?}"
    );

    let (status, _) = p
        .call(
            "PATCH",
            "/users/me",
            &a,
            Some(json!({ "settings": { "botHinweis": false } })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    p.senden(&b, &chat, "/essen").await;
    let texte = p.warte_bot(&a, &chat, 2).await;
    assert!(
        texte.iter().any(|t| t.starts_with("🍽️ Wie wär's mit ")),
        "{texte:?}"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    let fuer_a: Vec<String> = p
        .push
        .lock()
        .unwrap()
        .iter()
        .filter(|(id, n)| id.to_string() == a.id && n.body.contains("Wie wär"))
        .map(|(_, n)| n.title.clone())
        .collect();
    assert!(fuer_a.iter().all(|t| !t.contains("🤖")), "{fuer_a:?}");

    // /wer-zahlt wählt ein Mitglied.
    p.senden(&b, &chat, "/wer-zahlt").await;
    let texte = p.warte_bot(&a, &chat, 3).await;
    assert!(
        texte.iter().any(|t| t.starts_with("💸 Heute zahlt: ")),
        "{texte:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn begruessung_neuer_mitglieder_und_abschied() {
    let p = probe!();
    let a = p.konto(&format!("bga{}", kurz())).await;
    let b = p.konto(&format!("bgb{}", kurz())).await;
    let neu_name = format!("bgc{}", kurz());
    let c = p.konto(&neu_name).await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.bot(&a, &chat, "Begrüßung", vorlage("begruessung")).await;
    let mut ereignisse = vorlage("ereignisse");
    ereignisse["regeln"] = json!([ereignisse["regeln"][2].clone()]);
    p.bot(&a, &chat, "Abschied", ereignisse).await;

    let (status, body) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/members"),
            &a,
            Some(json!({ "memberIds": [c.id] })),
        )
        .await;
    assert!(status.is_success(), "{body}");
    let texte = p.warte_bot(&a, &chat, 1).await;
    assert!(
        texte[0].starts_with(&format!("Willkommen, {neu_name}!")),
        "{texte:?}"
    );

    let (status, body) = p
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", c.id),
            &c,
            None,
        )
        .await;
    assert!(status.is_success(), "{body}");
    let texte = p.warte_bot(&a, &chat, 2).await;
    assert!(
        texte
            .iter()
            .any(|t| t == &format!("👋 {neu_name} hat die Gruppe verlassen.")),
        "{texte:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn wortfilter_ersetzt_und_blockiert_atomar() {
    let p = probe!();
    let a = p.konto(&format!("bfa{}", kurz())).await;
    let b = p.konto(&format!("bfb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.bot(
        &a,
        &chat,
        "Filter",
        json!({
            "version": 1,
            "regeln": [],
            "wortfilter": [
                { "muster": "brokkoli", "aktion": "ersetzen", "ersatz": "Gemüse" },
                { "muster": "geheimwort", "aktion": "blockieren" },
                { "muster": "werbung*", "aktion": "markieren" }
            ],
            "schimpfwoerter": { "aktion": "ersetzen" }
        }),
    )
    .await;

    let (status, m) = p.senden(&b, &chat, "Ich mag BROKKOLI, du Arschloch").await;
    assert_eq!(status, StatusCode::CREATED, "{m}");
    assert_eq!(m["body"], "Ich mag Gemüse, du *********");
    assert_eq!(m["metadata"]["botFilter"]["art"], "ersetzt");
    // Der ursprüngliche Text steht nirgends in der Datenbank.
    let roh: i64 = sqlx::query_scalar(
        "select count(*) from messages where body ilike '%brokkoli%' and conversation_id = $1",
    )
    .bind(Uuid::parse_str(&chat).unwrap())
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(roh, 0);

    // Blockiert: keine Nachricht, der Wiederholungsschlüssel bleibt frei.
    let (status, fehler) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &b,
            Some(json!({ "type": "text", "body": "das GEHEIMWORT", "clientId": "c-block-1" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{fehler}");
    let (status, ok) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &b,
            Some(json!({ "type": "text", "body": "harmlos", "clientId": "c-block-1" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(ok["body"], "harmlos");

    let (_, m) = p.senden(&b, &chat, "Werbungen hier").await;
    assert_eq!(m["body"], "Werbungen hier");
    assert_eq!(m["metadata"]["botFilter"]["art"], "markiert");

    // Bearbeiten läuft ebenso durch den Filter.
    let (_, m) = p.senden(&b, &chat, "Salat").await;
    let (status, bearbeitet) = p
        .call(
            "PATCH",
            &format!("/messages/{}", m["id"].as_str().unwrap()),
            &b,
            Some(json!({ "body": "Salat mit Brokkoli" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{bearbeitet}");
    assert_eq!(bearbeitet["body"], "Salat mit Gemüse");

    // Das Protokoll hält die Filterläufe fest.
    let bots_liste = p
        .call("GET", &format!("/conversations/{chat}/bots"), &a, None)
        .await
        .1;
    let id = bots_liste[0]["id"].as_str().unwrap();
    let (_, laeufe) = p.call("GET", &format!("/bots/{id}/laeufe"), &a, None).await;
    assert!(laeufe
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["meldung"].as_str().unwrap_or("").contains("ersetzt")));
}

#[tokio::test(flavor = "multi_thread")]
async fn rechte_in_gruppe_und_einzelchat() {
    let p = probe!();
    let a = p.konto(&format!("bra{}", kurz())).await;
    let b = p.konto(&format!("brb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &b,
            Some(json!({ "name": "x", "regeln": vorlage("eigener") })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let bot = p.bot(&a, &chat, "Hallo", vorlage("eigener")).await;
    let (_, liste) = p
        .call("GET", &format!("/conversations/{chat}/bots"), &b, None)
        .await;
    assert_eq!(liste[0]["name"], "Hallo");
    assert!(
        liste[0].get("regeln").is_none() && liste[0].get("webhookUrl").is_none(),
        "{liste}"
    );
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/bots/{}", bot["id"].as_str().unwrap()),
            &b,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Fremde sehen gar nichts.
    let c = p.konto(&format!("brc{}", kurz())).await;
    let (status, _) = p
        .call("GET", &format!("/conversations/{chat}/bots"), &c, None)
        .await;
    assert_ne!(status, StatusCode::OK);

    // Im Einzelchat dürfen beide.
    let direkt = p.direkt(&a, &b).await;
    p.bot(&b, &direkt, "Hallo", vorlage("eigener")).await;

    // Ungültiges wird abgelehnt: Grenzen und unbekannte Zeitzone.
    let mut kaputt = vorlage("training");
    kaputt["regeln"][0]["ausloeser"]["zeitzone"] = json!("Mars/Olympus");
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &a,
            Some(json!({ "name": "x", "regeln": kaputt })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test(flavor = "multi_thread")]
async fn zeitplan_feuert_genau_einmal() {
    let p = probe!();
    let a = p.konto(&format!("bza{}", kurz())).await;
    let b = p.konto(&format!("bzb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let bot = p.bot(&a, &chat, "Training", vorlage("training")).await;
    let bot_id = Uuid::parse_str(bot["id"].as_str().unwrap()).unwrap();
    let naechster: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("select naechster from bot_zeitplan where bot_id = $1")
            .bind(bot_id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(naechster > chrono::Utc::now());
    sqlx::query(
        "update bot_zeitplan set naechster = now() - interval '1 minute' where bot_id = $1",
    )
    .bind(bot_id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    // Zwei Durchgänge gleichzeitig – wie zwei Instanzen.
    let (x, y) = tokio::join!(
        bots::dienst::durchgang(&p.state),
        bots::dienst::durchgang(&p.state)
    );
    x.unwrap();
    y.unwrap();
    bots::dienst::durchgang(&p.state).await.unwrap();
    let texte = Probe::bot_texte(&p.nachrichten(&a, &chat).await);
    assert_eq!(
        texte,
        vec!["Jeden Montag: Wer ist beim Training? 🏃".to_string()]
    );
    let neu: chrono::DateTime<chrono::Utc> =
        sqlx::query_scalar("select naechster from bot_zeitplan where bot_id = $1")
            .bind(bot_id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(neu > chrono::Utc::now());
}

#[tokio::test(flavor = "multi_thread")]
async fn abstimmung_wird_angelegt_und_ergebnis_angesagt() {
    let p = probe!();
    let a = p.konto(&format!("bua{}", kurz())).await;
    let b = p.konto(&format!("bub{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let bot = p.bot(&a, &chat, "Abstimmung", vorlage("abstimmung")).await;
    let bot_id = Uuid::parse_str(bot["id"].as_str().unwrap()).unwrap();
    sqlx::query(
        "update bot_zeitplan set naechster = now() - interval '1 second' where bot_id = $1",
    )
    .bind(bot_id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    bots::dienst::durchgang(&p.state).await.unwrap();
    let liste = p.nachrichten(&b, &chat).await;
    let karte = liste
        .iter()
        .find(|m| m["type"] == "poll")
        .expect("Umfragekarte");
    assert!(karte["senderId"].is_null());
    assert_eq!(karte["metadata"]["bot"]["name"], "Abstimmung");
    let umfrage = karte["poll"].clone();
    assert_eq!(umfrage["question"], "Was machen wir am Wochenende?");
    let option = umfrage["options"][1]["id"].as_str().unwrap();
    let (status, body) = p
        .call(
            "POST",
            &format!("/polls/{}/vote", umfrage["id"].as_str().unwrap()),
            &b,
            Some(json!({ "votes": [{ "optionId": option }] })),
        )
        .await;
    assert!(status.is_success(), "{body}");
    let (status, body) = p
        .call(
            "POST",
            &format!("/polls/{}/close", umfrage["id"].as_str().unwrap()),
            &a,
            None,
        )
        .await;
    assert!(status.is_success(), "{body}");
    bots::dienst::durchgang(&p.state).await.unwrap();
    bots::dienst::durchgang(&p.state).await.unwrap();
    let texte = Probe::bot_texte(&p.nachrichten(&a, &chat).await);
    assert_eq!(texte.len(), 1, "{texte:?}");
    assert!(
        texte[0].contains("Wandern: 1") && texte[0].ends_with("Vorne: Wandern"),
        "{texte:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn webhook_mit_und_ohne_geheimnis() {
    let p = probe!();
    let a = p.konto(&format!("bha{}", kurz())).await;
    let zweit = p.konto(&format!("bhaz{}", kurz())).await;
    let chat = p.gruppe(&a, &[&zweit]).await;
    let bot = p.bot(&a, &chat, "Meldungen", vorlage("webhook")).await;
    let url = bot["webhookUrl"].as_str().unwrap();
    let pfad = url.split("/api/v1").nth(1).unwrap().to_string();

    let (status, _) = p
        .roh(
            "POST",
            &pfad,
            None,
            Some(json!({ "titel": "Server", "text": "down {wert:x}" })),
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let texte = Probe::bot_texte(&p.nachrichten(&a, &chat).await);
    assert_eq!(texte, vec!["📣 Server: down {wert:x}".to_string()]);

    let falsch = format!(
        "/bot-webhook/{}/{}",
        bot["id"].as_str().unwrap(),
        "0".repeat(64)
    );
    let (status, _) = p
        .roh("POST", &falsch, None, Some(json!({ "titel": "x" })))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Neu erzeugen macht die alte Adresse ungültig.
    let (_, neu) = p
        .call(
            "POST",
            &format!("/bots/{}/webhook", bot["id"].as_str().unwrap()),
            &a,
            None,
        )
        .await;
    assert_ne!(neu["webhookUrl"], bot["webhookUrl"]);
    let (status, _) = p.roh("POST", &pfad, None, Some(json!({}))).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread")]
async fn keine_kaskade_aus_bot_nachrichten() {
    let p = probe!();
    let a = p.konto(&format!("bka{}", kurz())).await;
    let zweit = p.konto(&format!("bkaz{}", kurz())).await;
    let chat = p.gruppe(&a, &[&zweit]).await;
    p.bot(
        &a,
        &chat,
        "Echo",
        json!({ "version": 1, "regeln": [{
            "id": "r1",
            "ausloeser": { "art": "nachricht", "muster": "hallo" },
            "aktionen": [{ "id": "a1", "art": "senden", "text": "hallo zurück" }]
        }]}),
    )
    .await;
    p.bot(
        &a,
        &chat,
        "Echo2",
        json!({ "version": 1, "regeln": [{
            "id": "r1",
            "ausloeser": { "art": "nachricht", "muster": "zurück" },
            "aktionen": [{ "id": "a1", "art": "senden", "text": "hallo nochmal" }]
        }]}),
    )
    .await;
    p.senden(&a, &chat, "hallo").await;
    p.warte_bot(&a, &chat, 1).await;
    p.ruhe().await;
    let texte = Probe::bot_texte(&p.nachrichten(&a, &chat).await);
    assert_eq!(texte, vec!["hallo zurück".to_string()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn bremse_und_abschalten_nach_fehlern() {
    let p = probe!();
    let a = p.konto(&format!("bba{}", kurz())).await;
    let zweit = p.konto(&format!("bbaz{}", kurz())).await;
    let chat = p.gruppe(&a, &[&zweit]).await;
    let senden: Vec<Value> = (1..=5)
        .map(|i| json!({ "id": format!("a{i}"), "art": "senden", "text": format!("{i}") }))
        .collect();
    let bot = p
        .bot(
            &a,
            &chat,
            "Laut",
            json!({ "version": 1, "regeln": [{
            "id": "r1", "ausloeser": { "art": "befehl", "befehl": "laut" }, "aktionen": senden }]}),
        )
        .await;
    for runde in 1..=5 {
        p.senden(&a, &chat, "/laut").await;
        p.warte_bot(&a, &chat, (runde * 5).min(20)).await;
    }
    p.ruhe().await;
    let texte = Probe::bot_texte(&p.nachrichten(&a, &chat).await);
    assert_eq!(texte.len(), 20, "Bremse bei 20 je Minute");
    let (_, laeufe) = p
        .call(
            "GET",
            &format!("/bots/{}/laeufe", bot["id"].as_str().unwrap()),
            &a,
            None,
        )
        .await;
    assert!(
        laeufe
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["meldung"].as_str().unwrap_or("").contains("Bremse")),
        "{laeufe}"
    );

    // Fünf Fehler in Folge (am Speichern vorbei eingeschleust: ein nicht
    // freigegebenes Ziel) schalten den Bot ab.
    let kaputt = p.bot(&a, &chat, "Kaputt", vorlage("eigener")).await;
    let id = Uuid::parse_str(kaputt["id"].as_str().unwrap()).unwrap();
    sqlx::query(
        r#"update bots set regeln = '{"version":1,"regeln":[{"id":"r1","ausloeser":{"art":"befehl","befehl":"kaputt"},"aktionen":[{"id":"a1","art":"http","url":"https://nicht-freigegeben.example/x"}]}]}', arten = '{befehl}' where id = $1"#,
    )
    .bind(id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    for _ in 0..5 {
        p.senden(&a, &chat, "/kaputt").await;
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    p.ruhe().await;
    let (aktiv, grund): (bool, Option<String>) =
        sqlx::query_as("select aktiv, pausiert_grund from bots where id = $1")
            .bind(id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(!aktiv);
    assert!(grund.unwrap().contains("nicht freigegeben"));
    // Wieder einschalten setzt zurück.
    let (_, wieder) = p
        .call(
            "PATCH",
            &format!("/bots/{id}"),
            &a,
            Some(json!({ "aktiv": true })),
        )
        .await;
    assert_eq!(wieder["aktiv"], true);
    assert_eq!(wieder["fehlerInFolge"], 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn freigabeliste_und_ssrf() {
    let p = probe!();
    let a = p.konto(&format!("bsa{}", kurz())).await;
    let zweit = p.konto(&format!("bsaz{}", kurz())).await;
    let chat = p.gruppe(&a, &[&zweit]).await;
    let regeln = |url: &str| {
        json!({ "version": 1, "regeln": [{
            "id": "r1", "ausloeser": { "art": "befehl", "befehl": "ruf" },
            "aktionen": [{ "id": "a1", "art": "http", "url": url, "text": "hi" }] }]})
    };
    // Ohne Freigabe: nicht einmal speichern.
    std::env::remove_var("BOT_HTTP_FREIGABE");
    let (status, body) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &a,
            Some(json!({ "name": "Ruf", "regeln": regeln("https://localhost/x") })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    // Freigegeben, aber intern: Der SSRF-Schutz greift trotzdem.
    std::env::set_var("BOT_HTTP_FREIGABE", "localhost, 127.0.0.1");
    let bot = p
        .bot(&a, &chat, "Ruf", regeln("http://127.0.0.1:9/x"))
        .await;
    p.senden(&a, &chat, "/ruf").await;
    p.ruhe().await;
    let (_, laeufe) = p
        .call(
            "GET",
            &format!("/bots/{}/laeufe", bot["id"].as_str().unwrap()),
            &a,
            None,
        )
        .await;
    let meldung = laeufe[0]["meldung"].as_str().unwrap_or("").to_string();
    assert_eq!(laeufe[0]["ergebnis"], "fehler", "{laeufe}");
    assert!(meldung.contains("intern"), "{meldung}");
    std::env::remove_var("BOT_HTTP_FREIGABE");
}

#[tokio::test(flavor = "multi_thread")]
async fn fragebogen_anmeldeliste_und_probelauf() {
    let p = probe!();
    let a = p.konto(&format!("bqa{}", kurz())).await;
    let b_name = format!("bqb{}", kurz());
    let b = p.konto(&b_name).await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.bot(&a, &chat, "Fragebogen", vorlage("fragebogen")).await;
    p.senden(&b, &chat, "/anmelden").await;
    p.warte_bot(&a, &chat, 1).await;
    p.senden(&b, &chat, "Berta Beispiel").await;
    p.warte_bot(&a, &chat, 2).await;
    p.senden(&b, &chat, "Kuchen").await;
    let texte = p.warte_bot(&a, &chat, 3).await;
    assert_eq!(
        texte.last().unwrap(),
        "📋 Notiert: Berta Beispiel bringt Kuchen mit.",
        "{texte:?}"
    );

    let liste_chat = p.gruppe(&a, &[&b]).await;
    p.bot(&a, &liste_chat, "Liste", vorlage("anmeldeliste"))
        .await;
    p.senden(&a, &liste_chat, "/dabei").await;
    p.warte_bot(&a, &liste_chat, 1).await;
    p.senden(&b, &liste_chat, "/dabei").await;
    let texte = p.warte_bot(&a, &liste_chat, 2).await;
    assert!(
        texte[1].contains("(2)") && texte[1].contains(&format!("2. {b_name}")),
        "{texte:?}"
    );

    // Probelauf: zeigt, was käme, und sendet nichts.
    let vorher = p.nachrichten(&a, &liste_chat).await.len();
    let (status, ergebnis) = p
        .call("POST", &format!("/conversations/{liste_chat}/bots/testen"), &a,
              Some(json!({ "name": "Probe", "regeln": vorlage("befehle"), "regelId": "r1", "text": "/würfeln" })))
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert!(ergebnis["nachrichten"][0]
        .as_str()
        .unwrap()
        .contains("würfelt eine"));
    p.ruhe().await;
    assert_eq!(p.nachrichten(&a, &liste_chat).await.len(), vorher);
}

#[tokio::test(flavor = "multi_thread")]
async fn spam_schaltet_langsamen_modus_ein() {
    let p = probe!();
    let a = p.konto(&format!("bla{}", kurz())).await;
    let b = p.konto(&format!("blb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let mut regeln = vorlage("moderation");
    regeln["regeln"][0]["ausloeser"] = json!({ "art": "spam", "anzahl": 3, "sekunden": 30 });
    p.bot(&a, &chat, "Moderation", regeln).await;
    for i in 0..3 {
        let (status, _) = p.senden(&b, &chat, &format!("nachricht {i}")).await;
        assert_eq!(status, StatusCode::CREATED);
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    p.warte_bot(&a, &chat, 1).await;
    let (status, _) = p.senden(&b, &chat, "noch eine").await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    // Admins sind ausgenommen.
    let (status, _) = p.senden(&a, &chat, "Admin darf").await;
    assert_eq!(status, StatusCode::CREATED);
}

#[tokio::test(flavor = "multi_thread")]
async fn geburtstag_nur_fuer_kontakte() {
    let p = probe!();
    let a = p.konto(&format!("bya{}", kurz())).await;
    let b = p.konto(&format!("byb{}", kurz())).await;
    let fremd = p.konto(&format!("byc{}", kurz())).await;
    p.gruppe(&a, &[&b]).await;
    let (status, ich) = p
        .call(
            "PATCH",
            "/users/me",
            &a,
            Some(json!({ "geburtstag": "05-17" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ich}");
    assert_eq!(ich["geburtstag"], "05-17");
    let (status, _) = p
        .call(
            "PATCH",
            "/users/me",
            &a,
            Some(json!({ "geburtstag": "02-30" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (_, sicht_b) = p.call("GET", &format!("/users/{}", a.id), &b, None).await;
    assert_eq!(sicht_b["geburtstag"], "05-17");
    let (_, sicht_fremd) = p
        .call("GET", &format!("/users/{}", a.id), &fremd, None)
        .await;
    assert!(sicht_fremd.get("geburtstag").is_none(), "{sicht_fremd}");
}

/// Stufe 2: Ein verzweigter Graph aus dem Knoten-Editor – „wenn die
/// Nachricht X enthält, dann A, sonst B“ –, `ende` hält den Zweig an, der
/// Probelauf liefert den Pfad, ein Kreis ohne Warten wird abgelehnt, und die
/// Bot-„Antwort“ trägt das Zitat auch im Echtzeit-Ereignis.
#[tokio::test(flavor = "multi_thread")]
async fn verzweigung_ende_pfad_und_zitat() {
    let p = probe!();
    let a = p.konto(&format!("bva{}", kurz())).await;
    let b = p.konto(&format!("bvb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let regeln = json!({ "version": 1, "regeln": [{
        "id": "r1",
        "ausloeser": { "art": "befehl", "befehl": "frage" },
        "lagen": { "ausloeser": { "x": 0, "y": 0 } },
        "aktionen": [
            { "id": "v", "art": "verzweigen", "lage": { "x": 0, "y": 140 },
              "bedingung": { "art": "nachricht", "muster": "pizza" },
              "dann": "a", "sonst": "b" },
            { "id": "a", "art": "antworten", "text": "A: Pizza!", "ende": true,
              "lage": { "x": -140, "y": 280 } },
            { "id": "b", "art": "senden", "text": "B: keine Pizza", "lage": { "x": 140, "y": 280 } }
        ]
    }]});
    let bot = p.bot(&a, &chat, "Weiche", regeln.clone()).await;
    assert_eq!(bot["regeln"]["regeln"][0]["aktionen"][0]["lage"]["y"], 140);

    let b_uuid = Uuid::parse_str(&b.id).unwrap();
    let (_, mut ausgang, _) = p.state.hub.register(b_uuid);
    p.senden(&a, &chat, "/frage Pizza bitte").await;
    let texte = p.warte_bot(&a, &chat, 1).await;
    assert_eq!(texte, vec!["A: Pizza!".to_string()], "nur der Dann-Zweig");
    p.ruhe().await;
    let mut zitat = None;
    while let Ok(rahmen) = ausgang.empfang.try_recv() {
        let v: Value = serde_json::from_str(&rahmen).unwrap();
        if v["type"] == "message.new" && v["payload"]["message"]["metadata"]["bot"].is_object() {
            zitat = Some(v["payload"]["message"]["replyTo"].clone());
        }
    }
    let zitat = zitat.expect("Ereignis der Bot-Antwort");
    assert_eq!(
        zitat["body"], "/frage Pizza bitte",
        "Zitat im Ereignis: {zitat}"
    );

    p.senden(&a, &chat, "/frage Salat").await;
    let texte = p.warte_bot(&a, &chat, 2).await;
    assert_eq!(texte.len(), 2, "{texte:?}");
    assert!(texte.contains(&"B: keine Pizza".to_string()), "{texte:?}");

    // Probelauf: der Pfad für die Hervorhebung im Editor.
    let (status, ergebnis) = p
        .call("POST", &format!("/conversations/{chat}/bots/testen"), &a,
              Some(json!({ "name": "Probe", "regeln": regeln, "regelId": "r1", "text": "/frage salat" })))
        .await;
    assert_eq!(status, StatusCode::OK, "{ergebnis}");
    assert_eq!(ergebnis["pfad"], json!(["v", "b"]));

    // Ein Kreis ohne „Warten“ wird nicht gespeichert.
    let schleife = json!({ "version": 1, "regeln": [{
        "id": "r1", "ausloeser": { "art": "befehl", "befehl": "kreis" },
        "aktionen": [
            { "id": "x", "art": "senden", "text": "x" },
            { "id": "y", "art": "senden", "text": "y", "weiter": "x" }
        ]
    }]});
    let (status, fehler) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &a,
            Some(json!({ "name": "Kreis", "regeln": schleife })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{fehler}");
    assert!(fehler.to_string().contains("Endlosschleife"), "{fehler}");
}

/// „Termin naht“ sagt auch das nächste Vorkommen eines Serientermins an –
/// genau einmal.
#[tokio::test(flavor = "multi_thread")]
async fn termin_naht_bei_serienterminen() {
    let p = probe!();
    let a = p.konto(&format!("bsa{}", kurz())).await;
    let b = p.konto(&format!("bsb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.bot(
        &a,
        &chat,
        "Vorwarnung",
        json!({ "version": 1, "regeln": [{
            "id": "r1", "ausloeser": { "art": "termin_naht", "minuten": 60 },
            "aktionen": [{ "id": "a1", "art": "senden", "text": "Gleich: {termin.titel}" }]
        }]}),
    )
    .await;
    // Täglich, begonnen vor einer Woche, eine halbe Stunde nach jetzt.
    sqlx::query(
        "insert into calendar_events (id, conversation_id, created_by, title, starts_at, ends_at, rrule)
         values ($1, $2, $3, 'Stammtisch', now() - interval '7 days' + interval '30 minutes',
                 now() - interval '7 days' + interval '90 minutes', 'FREQ=DAILY')",
    )
    .bind(Uuid::now_v7())
    .bind(Uuid::parse_str(&chat).unwrap())
    .bind(Uuid::parse_str(&a.id).unwrap())
    .execute(&p.state.pool)
    .await
    .unwrap();
    bots::dienst::durchgang(&p.state).await.unwrap();
    bots::dienst::durchgang(&p.state).await.unwrap();
    let texte = Probe::bot_texte(&p.nachrichten(&a, &chat).await);
    assert_eq!(texte, vec!["Gleich: Stammtisch".to_string()]);
}

/// Bot-Aktion „E-Mail senden“: nur Mitglieder mit bestätigter Adresse,
/// „E-Mails von Bots“ abgeschaltet wird respektiert, Bremse je Empfänger und
/// je Bot und Tag, eingereiht in der Transaktion des Laufs (Warteschlange).
#[tokio::test(flavor = "multi_thread")]
async fn bot_mail_nur_an_bestaetigte_mitglieder_und_gebremst() {
    let p = probe!();
    let a = p.konto(&format!("bma{}", kurz())).await;
    let b = p.konto(&format!("bmb{}", kurz())).await;
    let c = p.konto(&format!("bmc{}", kurz())).await;
    let d = p.konto(&format!("bmd{}", kurz())).await;
    let fremd = p.konto(&format!("bmf{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b, &c, &d]).await;
    let adresse = |k: &Konto| format!("{}@beispiel.test", &k.id[k.id.len() - 12..]);
    // a, b, fremd bestätigt; c unbestätigt; d bestätigt, aber Bot-Mails aus.
    for (k, bestaetigt) in [
        (&a, true),
        (&b, true),
        (&c, false),
        (&d, true),
        (&fremd, true),
    ] {
        sqlx::query(
            "update users set email = $2,
                    email_bestaetigt_at = case when $3 then now() end
              where id = $1",
        )
        .bind(Uuid::parse_str(&k.id).unwrap())
        .bind(adresse(k))
        .bind(bestaetigt)
        .execute(&p.state.pool)
        .await
        .unwrap();
    }
    sqlx::query(
        "update users set settings = jsonb_set(settings, '{mail}', '{\"bots\": false}') where id = $1",
    )
    .bind(Uuid::parse_str(&d.id).unwrap())
    .execute(&p.state.pool)
    .await
    .unwrap();

    // Freie Adressen gibt es nicht: ein fremdes Konto in `mitglieder` fällt
    // heraus, weil es kein Mitglied ist.
    let bot = p
        .bot(
            &a,
            &chat,
            "Post",
            json!({ "version": 1, "regeln": [{
                "id": "r1", "ausloeser": { "art": "befehl", "befehl": "post" },
                "aktionen": [{ "id": "m", "art": "email", "an": "alle",
                               "betreff": "Hallo aus {chat}", "text": "Neuigkeiten von {name}" }]
            }, {
                "id": "r2", "ausloeser": { "art": "befehl", "befehl": "fremd" },
                "aktionen": [{ "id": "m", "art": "email", "an": "mitglieder",
                               "mitglieder": [fremd.id, b.id],
                               "betreff": "Nur B", "text": "x" }]
            }]}),
        )
        .await;
    let bot_id = Uuid::parse_str(bot["id"].as_str().unwrap()).unwrap();
    let ausgang = |an: String| {
        let pool = p.state.pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>(
                "select count(*) from mail_ausgang where empfaenger = $1 and vorlage = 'bot_nachricht'",
            )
            .bind(an)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };

    p.senden(&a, &chat, "/post").await;
    p.ruhe().await;
    assert_eq!(ausgang(adresse(&a)).await, 1);
    assert_eq!(ausgang(adresse(&b)).await, 1);
    assert_eq!(ausgang(adresse(&c)).await, 0, "unbestätigt: ausgelassen");
    assert_eq!(ausgang(adresse(&d)).await, 0, "Bot-Mails abgeschaltet");
    let werte: Value = sqlx::query_scalar(
        "select werte from mail_ausgang where empfaenger = $1 and vorlage = 'bot_nachricht'",
    )
    .bind(adresse(&b))
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(werte["betreff"], "Hallo aus Runde");
    assert_eq!(werte["bot"], "Post");

    p.senden(&a, &chat, "/fremd").await;
    p.ruhe().await;
    assert_eq!(ausgang(adresse(&fremd)).await, 0, "kein Mitglied: nie");
    assert_eq!(ausgang(adresse(&b)).await, 2);

    // Bremse je Empfänger: höchstens 3 am Tag (b hat 2, bekommt noch eine).
    p.senden(&a, &chat, "/post").await;
    p.ruhe().await;
    p.senden(&a, &chat, "/post").await;
    p.ruhe().await;
    assert_eq!(ausgang(adresse(&b)).await, 3, "3 je Empfänger und Tag");
    assert_eq!(ausgang(adresse(&a)).await, 3);

    // Bremse je Bot: höchstens 10 am Tag – künstlich aufgefüllt.
    sqlx::query(
        "insert into bot_mails (id, bot_id, user_id)
         select gen_random_uuid(), $1, $2 from generate_series(1, 10)",
    )
    .bind(bot_id)
    .bind(Uuid::parse_str(&fremd.id).unwrap())
    .execute(&p.state.pool)
    .await
    .unwrap();
    let vorher: i64 = sqlx::query_scalar("select count(*) from bot_mails where bot_id = $1")
        .bind(bot_id)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    sqlx::query("delete from bot_mails where user_id = $1 and bot_id = $2 and created_at < now()")
        .bind(Uuid::parse_str(&b.id).unwrap())
        .bind(bot_id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    p.senden(&a, &chat, "/post").await;
    p.ruhe().await;
    assert_eq!(
        ausgang(adresse(&b)).await,
        3,
        "Bot-Grenze erreicht: nichts mehr"
    );
    assert!(vorher >= 10);
}

/// Das Beispiel aus dem Wunsch als Regel mit Verbindungen, echt gesendet:
/// parallel (A, B), Zusammenfluss UND (Folge A), seriell (Folge B → C),
/// Auffächern (C → Folge C und D) – und eine Verzögerung, die später
/// fortgesetzt wird.
#[tokio::test(flavor = "multi_thread")]
async fn ablauf_mit_verbindungen_und_verzoegerung() {
    let p = probe!();
    let a = p.konto(&format!("fla{}", kurz())).await;
    let b = p.konto(&format!("flb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let bed = |id: &str, m: &str| {
        json!({ "id": id, "art": "verzweigen",
        "bedingung": { "art": "vergleich", "quelle": "args", "op": "enthaelt", "wert": m } })
    };
    let folge = |id: &str| json!({ "id": id, "art": "senden", "text": format!("Folge {id}") });
    let regeln = json!({ "version": 1, "regeln": [{
        "id": "bsp",
        "ausloeser": { "art": "befehl", "befehl": "x" },
        "aktionen": [bed("A", "a"), bed("B", "b"), folge("FA"), folge("FB"), bed("C", "c"),
                     folge("FC"), folge("FD")],
        "kanten": [
            { "von": "@start", "nach": "A" }, { "von": "@start", "nach": "B" },
            { "von": "A", "nach": "FA", "ausgang": "dann" },
            { "von": "B", "nach": "FA", "ausgang": "dann" },
            { "von": "B", "nach": "FB", "ausgang": "dann" },
            { "von": "FB", "nach": "C" },
            { "von": "C", "nach": "FC", "ausgang": "dann" },
            { "von": "C", "nach": "FD", "ausgang": "dann" }
        ]
    }, {
        "id": "spaeter",
        "ausloeser": { "art": "befehl", "befehl": "spaeter" },
        "aktionen": [
            { "id": "s1", "art": "senden", "text": "gleich" },
            { "id": "d", "art": "verzoegern", "dauer": 1, "einheit": "minuten" },
            { "id": "s2", "art": "senden", "text": "später: {args}" }
        ],
        "kanten": [
            { "von": "@start", "nach": "s1" }, { "von": "s1", "nach": "d" },
            { "von": "d", "nach": "s2" }
        ]
    }]});
    p.bot(&a, &chat, "Fluss", regeln.clone()).await;

    let probe = |text: &'static str| {
        let regeln = regeln.clone();
        let chat = chat.clone();
        let p = &p;
        let a = &a;
        async move {
            let (status, e) = p
                .call(
                    "POST",
                    &format!("/conversations/{chat}/bots/testen"),
                    a,
                    Some(json!({ "name": "P", "regeln": regeln, "regelId": "bsp", "text": text })),
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{e}");
            let mut n: Vec<String> = e["nachrichten"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| m.as_str().unwrap().replace("Folge ", ""))
                .collect();
            n.sort();
            n
        }
    };
    assert_eq!(probe("/x a b").await, ["FA", "FB"]);
    assert_eq!(probe("/x a b c").await, ["FA", "FB", "FC", "FD"]);
    assert_eq!(probe("/x b").await, ["FB"]);
    assert!(probe("/x a").await.is_empty());
    assert_eq!(probe("/x b c").await, ["FB", "FC", "FD"]);
    assert!(probe("/x c").await.is_empty(), "C nur nach Folge B");

    // Echt: Folge A und B.
    p.senden(&a, &chat, "/x a b").await;
    let texte = p.warte_bot(&a, &chat, 2).await;
    assert_eq!(texte, ["Folge FA", "Folge FB"], "{texte:?}");

    // Verzögerung: erst „gleich“, nach Fälligkeit „später: …“.
    p.senden(&a, &chat, "/spaeter Kuchen").await;
    let texte = p.warte_bot(&a, &chat, 3).await;
    assert_eq!(texte.len(), 3, "{texte:?}");
    p.ruhe().await;
    assert_eq!(
        p.warte_bot(&a, &chat, 3).await.len(),
        3,
        "noch nicht fällig"
    );
    sqlx::query("update bot_auftraege set faellig = now() where knoten_id = 'nach:d'")
        .execute(&p.state.pool)
        .await
        .unwrap();
    bots::dienst::durchgang(&p.state).await.unwrap();
    let texte = p.warte_bot(&a, &chat, 4).await;
    assert_eq!(
        texte.last().map(String::as_str),
        Some("später: Kuchen"),
        "{texte:?}"
    );
}

/// Einen Bot in einen anderen Chat kopieren: nur wer in beiden verwalten
/// darf; ohne Zustand, mit neuem Webhook-Geheimnis.
#[tokio::test(flavor = "multi_thread")]
async fn bot_in_anderen_chat_kopieren() {
    let p = probe!();
    let a = p.konto(&format!("kpa{}", kurz())).await;
    let b = p.konto(&format!("kpb{}", kurz())).await;
    let eins = p.gruppe(&a, &[&b]).await;
    let zwei = p.gruppe(&a, &[&b]).await;
    let regeln = json!({ "version": 1, "regeln": [{
        "id": "r", "ausloeser": { "art": "befehl", "befehl": "hi" },
        "aktionen": [{ "id": "a1", "art": "zaehlen", "name": "z" },
                     { "id": "a2", "art": "senden", "text": "{ergebnis}" }]
    }], "wortfilter": [{ "muster": "doof", "aktion": "ersetzen", "ersatz": "nett" }] });
    let bot = p.bot(&a, &eins, "Zähler", regeln).await;
    p.senden(&a, &eins, "/hi").await;
    assert_eq!(p.warte_bot(&a, &eins, 1).await, ["1"]);

    let id = bot["id"].as_str().unwrap();
    // b ist nur Mitglied – darf weder hier noch dort verwalten.
    let (status, _) = p
        .call(
            "POST",
            &format!("/bots/{id}/kopieren"),
            &b,
            Some(json!({ "zielConversationId": zwei })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, kopie) = p
        .call(
            "POST",
            &format!("/bots/{id}/kopieren"),
            &a,
            Some(json!({ "zielConversationId": zwei })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{kopie}");
    assert_ne!(kopie["id"], bot["id"]);
    assert_eq!(kopie["name"], "Zähler");
    assert_eq!(kopie["regeln"]["wortfilter"][0]["ersatz"], "nett");
    assert!(kopie["aktiv"].as_bool().unwrap());
    // Zustand nicht mitkopiert: der Zähler beginnt neu.
    p.senden(&a, &zwei, "/hi").await;
    assert_eq!(p.warte_bot(&a, &zwei, 1).await, ["1"]);
    // Ein Chat, in dem a nicht Mitglied ist: verboten.
    let c = p.konto(&format!("kpc{}", kurz())).await;
    let fremd = p.gruppe(&c, &[&b]).await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/bots/{id}/kopieren"),
            &a,
            Some(json!({ "zielConversationId": fremd })),
        )
        .await;
    assert!(
        status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
        "{status}"
    );
}

/* ---------- Bots freier: Knöpfe, Schleifen, Rechnen, Abrufen, Teilabläufe --- */

/// Ein Regelwerk mit einer Regel (Ablauf mit Verbindungen, nacheinander).
fn fluss(befehl: &str, aktionen: Value) -> Value {
    let liste = aktionen.as_array().unwrap();
    let mut kanten = vec![json!({ "von": "@start", "nach": liste[0]["id"] })];
    for paar in liste.windows(2) {
        kanten.push(json!({ "von": paar[0]["id"], "nach": paar[1]["id"] }));
    }
    json!({ "version": 1, "regeln": [{ "id": "r1", "ausloeser": { "art": "befehl", "befehl": befehl },
        "aktionen": aktionen, "kanten": kanten }] })
}

async fn probelauf(p: &Probe, wer: &Konto, chat: &str, regeln: Value, text: &str) -> Value {
    let (status, e) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots/testen"),
            wer,
            Some(json!({ "regeln": regeln, "regelId": "r1", "text": text })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{e}");
    e
}

#[tokio::test(flavor = "multi_thread")]
async fn knoepfe_rechte_einmal_und_antwort() {
    let p = probe!();
    let a = p.konto(&format!("bka{}", kurz())).await;
    let b_name = format!("bkb{}", kurz());
    let b = p.konto(&b_name).await;
    let fremd = p.konto(&format!("bkf{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.bot(&a, &chat, "Quiz", json!({ "version": 1, "regeln": [
        { "id": "r1", "ausloeser": { "art": "befehl", "befehl": "quiz" },
          "aktionen": [{ "id": "a1", "art": "knoepfe", "text": "2+2?", "knoepfe": ["3", "4"], "einmal": true }] },
        { "id": "r2", "ausloeser": { "art": "knopf", "knopf": "4" },
          "aktionen": [{ "id": "a1", "art": "senden", "text": "Richtig, {name}: {knopf}" }] },
        { "id": "r3", "ausloeser": { "art": "befehl", "befehl": "laune" },
          "aktionen": [
            { "id": "k", "art": "knoepfe", "text": "Wie geht's?", "knoepfe": ["Gut", "Schlecht"] },
            { "id": "w", "art": "warten", "frage": "Tipp einen Knopf", "variable": "laune", "sekunden": 600 },
            { "id": "s", "art": "senden", "text": "Laune: {wert:laune}" }],
          "kanten": [{ "von": "@start", "nach": "k" }, { "von": "k", "nach": "w" }, { "von": "w", "nach": "s" }] }
    ]})).await;
    p.senden(&a, &chat, "/quiz").await;
    p.warte_bot(&a, &chat, 1).await;
    let liste = p.nachrichten(&a, &chat).await;
    let frage = liste
        .iter()
        .find(|m| m["metadata"]["botKnoepfe"].is_object())
        .expect("Nachricht mit Knöpfen");
    assert_eq!(
        frage["metadata"]["botKnoepfe"]["knoepfe"],
        json!(["3", "4"])
    );
    let url = format!("/messages/{}/bot-knopf", frage["id"].as_str().unwrap());
    // Wer nicht im Chat ist, sieht die Nachricht nicht.
    let (status, _) = p
        .call("POST", &url, &fremd, Some(json!({ "knopf": 1 })))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = p.call("POST", &url, &b, Some(json!({ "knopf": 7 }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, body) = p.call("POST", &url, &b, Some(json!({ "knopf": 1 }))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["knopf"], "4");
    let texte = p.warte_bot(&a, &chat, 2).await;
    assert!(
        texte.contains(&format!("Richtig, {b_name}: 4")),
        "{texte:?}"
    );
    // Nur einmal je Person.
    let (status, _) = p.call("POST", &url, &b, Some(json!({ "knopf": 0 }))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = p.call("POST", &url, &a, Some(json!({ "knopf": 0 }))).await;
    assert_eq!(status, StatusCode::OK);

    // Ein Knopf beantwortet ein offenes „Fragen und warten“.
    p.senden(&a, &chat, "/laune").await;
    let texte = p.warte_bot(&a, &chat, 5).await;
    assert!(texte.iter().any(|t| t == "Tipp einen Knopf"), "{texte:?}");
    let liste = p.nachrichten(&a, &chat).await;
    let laune = liste
        .iter()
        .find(|m| m["body"] == "Wie geht's?")
        .expect("Knöpfe");
    let url = format!("/messages/{}/bot-knopf", laune["id"].as_str().unwrap());
    let (status, _) = p.call("POST", &url, &a, Some(json!({ "knopf": 0 }))).await;
    assert_eq!(status, StatusCode::OK);
    let texte = p.warte_bot(&a, &chat, 6).await;
    assert!(texte.contains(&"Laune: Gut".to_string()), "{texte:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn schleifen_rechnen_text_und_grenzen() {
    let p = probe!();
    let a_name = format!("bsla{}", kurz());
    let a = p.konto(&a_name).await;
    let b_name = format!("bslb{}", kurz());
    let b = p.konto(&b_name).await;
    let chat = p.gruppe(&a, &[&b]).await;

    // Mitglieder einsammeln, einmal senden; rechnen mit Komma.
    let regeln = json!({ "version": 1, "regeln": [{ "id": "r1",
        "ausloeser": { "art": "befehl", "befehl": "alle" },
        "aktionen": [
            { "id": "l", "art": "fuer_jeden", "quelle": "mitglieder" },
            { "id": "t", "art": "text_bearbeiten", "op": "anhaengen", "text": "{nr}. {eintrag}", "variable": "namen", "bereich": "lauf", "trenner": " | " },
            { "id": "z", "art": "rechnen", "a": "{args}", "op": "geteilt", "b": "4", "variable": "q", "bereich": "lauf" },
            { "id": "s", "art": "senden", "text": "{wert:namen} – {wert:q}" }],
        "kanten": [{ "von": "@start", "nach": "l" }, { "von": "l", "ausgang": "jeder", "nach": "t" },
                   { "von": "l", "ausgang": "fertig", "nach": "z" }, { "von": "z", "nach": "s" }] }]});
    let e = probelauf(&p, &a, &chat, regeln.clone(), "/alle 10").await;
    let mut namen = [a_name.clone(), b_name.clone()];
    namen.sort();
    assert_eq!(
        e["nachrichten"],
        json!([format!("1. {} | 2. {} – 2,5", namen[0], namen[1])]),
        "{e}"
    );
    let e = probelauf(&p, &a, &chat, regeln.clone(), "/alle x").await;
    assert!(e["fehler"].as_str().unwrap().contains("keine Zahl"), "{e}");
    let mut null = regeln.clone();
    null["regeln"][0]["aktionen"][2]["b"] = json!("0");
    let e = probelauf(&p, &a, &chat, null, "/alle 1").await;
    assert!(
        e["fehler"]
            .as_str()
            .unwrap()
            .contains("Division durch null"),
        "{e}"
    );

    // Senden in der Schleife: höchstens 5 Nachrichten – und nichts geht raus.
    let viele = vec!["a"; 600];
    let spam = json!({ "version": 1, "regeln": [{ "id": "r1",
        "ausloeser": { "art": "befehl", "befehl": "spam" },
        "aktionen": [
            { "id": "t", "art": "text_bearbeiten", "op": "teilen", "text": viele.join(","), "variable": "v", "bereich": "lauf" },
            { "id": "l", "art": "fuer_jeden", "quelle": "variable", "name": "v", "bereich": "lauf" },
            { "id": "s", "art": "senden", "text": "{eintrag}" }],
        "kanten": [{ "von": "@start", "nach": "t" }, { "von": "t", "nach": "l" },
                   { "von": "l", "ausgang": "jeder", "nach": "s" }] }]});
    let e = probelauf(&p, &a, &chat, spam.clone(), "/spam").await;
    assert!(
        e["fehler"].as_str().unwrap().contains("5 Nachrichten"),
        "{e}"
    );
    p.bot(&a, &chat, "Spam", spam.clone()).await;
    p.senden(&a, &chat, "/spam").await;
    p.ruhe().await;
    assert!(Probe::bot_texte(&p.nachrichten(&a, &chat).await).is_empty());

    // Zählen statt senden: 500 Durchgänge gehen (Grenze), verschachtelt ist
    // beim Budget von 5000 Schritten Schluss.
    let mut zaehlen = spam.clone();
    zaehlen["regeln"][0]["aktionen"][2] =
        json!({ "id": "s", "art": "zaehlen", "name": "n", "bereich": "lauf" });
    zaehlen["regeln"][0]["aktionen"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "id": "e", "art": "senden", "text": "{wert:n} von {anzahl}" }));
    zaehlen["regeln"][0]["kanten"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "von": "l", "ausgang": "fertig", "nach": "e" }));
    let e = probelauf(&p, &a, &chat, zaehlen.clone(), "/spam").await;
    assert_eq!(e["nachrichten"], json!(["500 von 500"]), "{e}");
    let mut verschachtelt = zaehlen.clone();
    verschachtelt["teilablaeufe"] = json!([{ "id": "innen", "name": "Innen",
        "aktionen": [{ "id": "l2", "art": "fuer_jeden", "quelle": "variable", "name": "v", "bereich": "lauf" },
                     { "id": "z2", "art": "zaehlen", "name": "m", "bereich": "lauf" }],
        "kanten": [{ "von": "@start", "nach": "l2" }, { "von": "l2", "ausgang": "jeder", "nach": "z2" }] }]);
    verschachtelt["regeln"][0]["aktionen"][2] =
        json!({ "id": "s", "art": "teilablauf", "teilablauf": "innen" });
    let e = probelauf(&p, &a, &chat, verschachtelt, "/spam").await;
    assert!(e["fehler"].as_str().unwrap().contains("5000"), "{e}");
}

#[tokio::test(flavor = "multi_thread")]
async fn zaehler_je_zeitraum_ablauf_und_weiche() {
    let p = probe!();
    let a = p.konto(&format!("bza{}", kurz())).await;
    let freund = p.konto(&format!("bfr{}", kurz())).await;
    let chat = p.gruppe(&a, &[&freund]).await;
    let bot = p.bot(&a, &chat, "Zähler", json!({ "version": 1, "regeln": [
        { "id": "r1", "ausloeser": { "art": "befehl", "befehl": "zaehl" },
          "weitereAusloeser": [{ "art": "befehl", "befehl": "z" }],
          "aktionen": [
            { "id": "z", "art": "zaehler", "name": "n", "zeitraum": "tag", "bereich": "person" },
            { "id": "b", "art": "verzweigen", "bedingung": { "art": "zaehler", "name": "n", "zeitraum": "tag", "op": "mindestens", "anzahl": 3, "bereich": "person" } },
            { "id": "j", "art": "senden", "text": "Genug für heute" },
            { "id": "s", "art": "senden", "text": "Nr. {ergebnis}" }],
          "kanten": [{ "von": "@start", "nach": "z" }, { "von": "z", "nach": "b" },
                     { "von": "b", "ausgang": "dann", "nach": "j" }, { "von": "b", "ausgang": "sonst", "nach": "s" }] },
        { "id": "r2", "ausloeser": { "art": "befehl", "befehl": "merk" },
          "aktionen": [{ "id": "m", "art": "merken", "name": "x", "wert": "hallo", "ablauf": { "dauer": 1, "einheit": "minuten" } }] },
        { "id": "r3", "ausloeser": { "art": "befehl", "befehl": "zeig" },
          "aktionen": [{ "id": "s", "art": "senden", "text": "[{wert:x}]" }] },
        { "id": "r4", "ausloeser": { "art": "befehl", "befehl": "los" },
          "aktionen": [{ "id": "w", "art": "zufallsweiche", "gewichte": [100, 1] }, { "id": "s", "art": "senden", "text": "Weg A" }, { "id": "t", "art": "senden", "text": "Weg B" }],
          "kanten": [{ "von": "@start", "nach": "w" }, { "von": "w", "ausgang": "w0", "nach": "s" }, { "von": "w", "ausgang": "w1", "nach": "t" }] }
    ]})).await;
    // Zweiter Auslöser startet dieselbe Regel.
    for (i, befehl) in ["/zaehl", "/z", "/zaehl"].iter().enumerate() {
        p.senden(&a, &chat, befehl).await;
        p.warte_bot(&a, &chat, i + 1).await;
    }
    let texte = p.warte_bot(&a, &chat, 3).await;
    assert_eq!(
        texte[..3],
        ["Nr. 1", "Nr. 2", "Genug für heute"],
        "{texte:?}"
    );
    p.senden(&a, &chat, "/merk").await;
    p.ruhe().await;
    p.senden(&a, &chat, "/zeig").await;
    let texte = p.warte_bot(&a, &chat, 4).await;
    assert_eq!(texte[3], "[hallo]");
    sqlx::query("update bot_werte set ablauf = now() - interval '1 second' where bot_id = $1 and schluessel = 'x'")
        .bind(Uuid::parse_str(bot["id"].as_str().unwrap()).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    p.senden(&a, &chat, "/zeig").await;
    let texte = p.warte_bot(&a, &chat, 5).await;
    assert_eq!(texte[4], "[]");
    // Gewicht 100:1 – fast immer Weg A; mindestens ein Weg läuft genau einmal.
    p.senden(&a, &chat, "/los").await;
    let texte = p.warte_bot(&a, &chat, 6).await;
    assert!(texte[5] == "Weg A" || texte[5] == "Weg B", "{texte:?}");
    assert_eq!(texte.len(), 6);
}

async fn json_server() -> u16 {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = lauscher.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut leitung, _)) = lauscher.accept().await {
            tokio::spawn(async move {
                let mut puffer = vec![0u8; 4096];
                let n = leitung.read(&mut puffer).await.unwrap_or(0);
                let anfrage = String::from_utf8_lossy(&puffer[..n]).to_string();
                let pfad = anfrage.split_whitespace().nth(1).unwrap_or("/").to_string();
                let body = json!({ "pfad": pfad, "temp": { "wert": 21.5 }, "orte": ["A", "B"] })
                    .to_string();
                let antwort = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = leitung.write_all(antwort.as_bytes()).await;
            });
        }
    });
    port
}

#[tokio::test(flavor = "multi_thread")]
async fn daten_abrufen_freigabe_ssrf_und_json() {
    let p = probe!();
    let a = p.konto(&format!("bda{}", kurz())).await;
    let freund = p.konto(&format!("bfr{}", kurz())).await;
    let chat = p.gruppe(&a, &[&freund]).await;
    let port = json_server().await;
    initiative_api::services::messages::linkvorschau::testname_eintragen(
        "wetter.test",
        std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
    );
    let regeln = |url: String, pfad: &str| {
        fluss(
            "wetter",
            json!([
            { "id": "d", "art": "abrufen", "url": url, "pfad": pfad, "variable": "t", "bereich": "lauf" },
            { "id": "s", "art": "senden", "text": "{wert:t} ({ergebnis})" }]),
        )
    };
    // Nicht freigegeben: nicht einmal speichern.
    std::env::set_var(
        "BOT_HTTP_FREIGABE",
        "localhost, 127.0.0.1, wetter.test, wetter.example.org",
    );
    // Die Vorlage „Wetter abrufen“ lässt sich mit Freigabe anlegen.
    let eigener_chat = p.gruppe(&a, &[&freund]).await;
    p.bot(&a, &eigener_chat, "Wetter", vorlage("wetter")).await;
    let (status, body) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/bots"),
            &a,
            Some(json!({ "name": "W", "regeln": regeln("https://andere.example/x".into(), "") })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    // Feld aus JSON, Platzhalter URL-kodiert.
    let e = probelauf(
        &p,
        &a,
        &chat,
        regeln(
            format!("http://wetter.test:{port}/w?q={{args}}"),
            "temp.wert",
        ),
        "/wetter Bad Tölz",
    )
    .await;
    assert_eq!(e["nachrichten"], json!(["21.5 (200)"]), "{e}");
    let e = probelauf(
        &p,
        &a,
        &chat,
        regeln(format!("http://wetter.test:{port}/w?q={{args}}"), "pfad"),
        "/wetter a&b=c",
    )
    .await;
    assert_eq!(e["nachrichten"], json!(["/w?q=a%26b%3Dc (200)"]), "{e}");
    // Liste für „Für jeden“.
    let e = probelauf(
        &p,
        &a,
        &chat,
        regeln(format!("http://wetter.test:{port}/w"), "orte"),
        "/wetter",
    )
    .await;
    assert_eq!(e["nachrichten"], json!(["1. A\n2. B (200)"]), "{e}");
    // Freigegeben, aber intern: der SSRF-Schutz greift.
    let e = probelauf(
        &p,
        &a,
        &chat,
        regeln(format!("http://127.0.0.1:{port}/w"), ""),
        "/wetter",
    )
    .await;
    assert!(e["fehler"].as_str().unwrap().contains("intern"), "{e}");
    std::env::remove_var("BOT_HTTP_FREIGABE");
}

#[tokio::test(flavor = "multi_thread")]
async fn export_import_und_teilablaeufe() {
    let p = probe!();
    let a = p.konto(&format!("bea{}", kurz())).await;
    let freund = p.konto(&format!("bfr{}", kurz())).await;
    let chat = p.gruppe(&a, &[&freund]).await;
    let ziel = p.gruppe(&a, &[&freund]).await;
    let werk = json!({ "version": 1,
        "teilablaeufe": [{ "id": "gruss", "name": "Gruß",
            "aktionen": [{ "id": "s", "art": "senden", "text": "Hallo aus dem Teilablauf" }],
            "kanten": [{ "von": "@start", "nach": "s" }] }],
        "regeln": [{ "id": "r1", "ausloeser": { "art": "befehl", "befehl": "gruss" },
            "weitereAusloeser": [{ "art": "knopf", "knopf": "Gruß" }],
            "aktionen": [{ "id": "t", "art": "teilablauf", "teilablauf": "gruss" }] }] });
    let bot = p.bot(&a, &chat, "Export", werk.clone()).await;
    p.senden(&a, &chat, "/gruss").await;
    assert_eq!(
        p.warte_bot(&a, &chat, 1).await,
        ["Hallo aus dem Teilablauf"]
    );
    // Export = die gespeicherten Regeln; Import in einen anderen Chat legt
    // einen neuen Bot an (gleiche Prüfung wie beim Anlegen).
    let importiert = p.bot(&a, &ziel, "Import", bot["regeln"].clone()).await;
    assert_eq!(importiert["regeln"], bot["regeln"]);
    assert_ne!(importiert["webhookUrl"], bot["webhookUrl"]);
    let mut rekursiv = werk.clone();
    rekursiv["teilablaeufe"][0]["aktionen"] =
        json!([{ "id": "s", "art": "teilablauf", "teilablauf": "gruss" }]);
    let (status, body) = p
        .call(
            "POST",
            &format!("/conversations/{ziel}/bots"),
            &a,
            Some(json!({ "name": "Kaputt", "regeln": rekursiv })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.to_string().contains("Rekursion"), "{body}");
    // Wer im Ziel kein Admin ist, darf nicht importieren.
    let b = p.konto(&format!("beb{}", kurz())).await;
    let fremd = p.gruppe(&b, &[&a]).await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/conversations/{fremd}/bots"),
            &a,
            Some(json!({ "name": "Import", "regeln": werk })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}
