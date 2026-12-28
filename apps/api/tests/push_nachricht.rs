//! Mitteilungen zu Nachrichten gehen nur an die, die sie noch nicht gesehen haben.
//!
//! Gemeldet wurde: „Auch in der App GELESENE Nachrichten kommen als Push.“
//! Ursache: `notify_new_message` kannte nur Absender und Stummschaltung. Wer
//! den Chat in diesem Augenblick offen hatte, bekam die Mitteilung trotzdem
//! (der Service Worker zeigte und schloss sie), und wer sie in den ersten
//! Sekunden las, bekam sie, weil der Versand nicht wartete.
//!
//! Geprüft wird am Ausgang (`PushService::mitschneiden`), wem etwas ginge.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
use initiative_api::services::notify::{chat_offen_melden, chat_zu_melden, noch_ungelesen};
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
        token: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = Request::builder()
            .method(method)
            .uri(uri)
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

    /// Gruppe aus `a` (Gründer) und den übrigen.
    async fn gruppe(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/api/v1/conversations",
                &a.token,
                Some(json!({
                    "type": "group",
                    "title": "Runde",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn senden(&self, von: &Konto, chat: &str, text: &str) -> String {
        let (status, nachricht) = self
            .call(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                &von.token,
                Some(json!({ "type": "text", "body": text })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{nachricht}");
        nachricht["id"].as_str().unwrap().to_string()
    }

    fn empfaenger(&self) -> Vec<Uuid> {
        self.push
            .lock()
            .unwrap()
            .iter()
            .map(|(id, _)| *id)
            .collect()
    }

    fn leeren(&self) {
        self.push.lock().unwrap().clear();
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
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/pushnachricht-{}", Uuid::now_v7().simple()),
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

#[tokio::test(flavor = "multi_thread")]
async fn push_geht_nicht_an_den_absender_und_nicht_an_wen_den_chat_offen_hat() {
    let Some(p) = aufbauen().await else { return };
    let (a, b, c) = (
        p.konto(&format!("pa{}", kurz())).await,
        p.konto(&format!("pb{}", kurz())).await,
        p.konto(&format!("pc{}", kurz())).await,
    );
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let chat_id: Uuid = chat.parse().unwrap();

    // Ausgangslage: B und C bekommen, A (Absender) nicht.
    p.senden(&a, &chat, "eins").await;
    let mut ziele = p.empfaenger();
    ziele.sort();
    let mut erwartet = vec![b.id, c.id];
    erwartet.sort();
    assert_eq!(ziele, erwartet, "nur die anderen, nie der Absender");

    // B hat den Chat offen (eine Leitung meldet ihn): keine Mitteilung für B.
    p.leeren();
    let leitung = Uuid::now_v7();
    chat_offen_melden(&p.state.pool, leitung, b.id, chat_id).await;
    p.senden(&a, &chat, "zwei").await;
    assert_eq!(p.empfaenger(), vec![c.id], "B hat den Chat offen");

    // Verlässt B den Chat (Hintergrund / Chatliste), kommt sie wieder.
    p.leeren();
    chat_zu_melden(&p.state.pool, leitung).await;
    p.senden(&a, &chat, "drei").await;
    let mut ziele = p.empfaenger();
    ziele.sort();
    assert_eq!(ziele, erwartet, "B ist weg, B bekommt wieder");

    // Eine abgelaufene Meldung (eingefrorenes Gerät) zählt nicht.
    p.leeren();
    chat_offen_melden(&p.state.pool, leitung, b.id, chat_id).await;
    sqlx::query("update chat_offen set bis = now() - interval '1 second' where verbindung = $1")
        .bind(leitung)
        .execute(&p.state.pool)
        .await
        .unwrap();
    p.senden(&a, &chat, "vier").await;
    assert!(p.empfaenger().contains(&b.id), "abgelaufen zählt nicht");

    // Ein offener Chat ist nur der EINE: ein anderer Chat von B stört nicht.
    p.leeren();
    let anderer = p.gruppe(&a, &[&b]).await;
    chat_offen_melden(&p.state.pool, leitung, b.id, anderer.parse().unwrap()).await;
    sqlx::query("update chat_offen set bis = now() + interval '30 seconds'")
        .execute(&p.state.pool)
        .await
        .unwrap();
    p.senden(&a, &chat, "fuenf").await;
    assert!(p.empfaenger().contains(&b.id), "anderer Chat offen");
}

#[tokio::test(flavor = "multi_thread")]
async fn wer_die_nachricht_in_der_frist_liest_bekommt_keine_mitteilung() {
    let Some(p) = aufbauen().await else { return };
    p.state
        .push
        .verzoegerung_setzen(std::time::Duration::from_millis(600));
    let (a, b, c) = (
        p.konto(&format!("fa{}", kurz())).await,
        p.konto(&format!("fb{}", kurz())).await,
        p.konto(&format!("fc{}", kurz())).await,
    );
    let chat = p.gruppe(&a, &[&b, &c]).await;

    let id = p.senden(&a, &chat, "hallo").await;
    // Nichts geht sofort ab …
    assert!(p.empfaenger().is_empty(), "der Versand wartet die Frist ab");
    // … und B liest in der Frist.
    let (status, _) = p
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/read"),
            &b.token,
            Some(json!({ "messageId": id })),
        )
        .await;
    assert!(status.is_success(), "{status}");
    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
    assert_eq!(p.empfaenger(), vec![c.id], "B hat gelesen, nur C bekommt");
}

#[tokio::test(flavor = "multi_thread")]
async fn noch_ungelesen_kennt_lesestand_und_mitgliedschaft() {
    let Some(p) = aufbauen().await else { return };
    let (a, b) = (
        p.konto(&format!("na{}", kurz())).await,
        p.konto(&format!("nb{}", kurz())).await,
    );
    let chat = p.gruppe(&a, &[&b]).await;
    let chat_id: Uuid = chat.parse().unwrap();
    let eins: Uuid = p.senden(&a, &chat, "eins").await.parse().unwrap();
    let zwei: Uuid = p.senden(&a, &chat, "zwei").await.parse().unwrap();
    let pool = &p.state.pool;
    assert_eq!(
        noch_ungelesen(pool, chat_id, eins, &[b.id]).await,
        vec![b.id]
    );
    p.call(
        "POST",
        &format!("/api/v1/conversations/{chat}/read"),
        &b.token,
        Some(json!({ "messageId": zwei.to_string() })),
    )
    .await;
    assert!(noch_ungelesen(pool, chat_id, eins, &[b.id])
        .await
        .is_empty());
    assert!(noch_ungelesen(pool, chat_id, zwei, &[b.id])
        .await
        .is_empty());
    // Ein Fremder (kein Mitglied) ist nie ein Ziel.
    let c = p.konto(&format!("nc{}", kurz())).await;
    assert!(noch_ungelesen(pool, chat_id, zwei, &[c.id])
        .await
        .is_empty());
}

/// Dieselbe Mitteilung, zwei Sprachen: Feste Sätze werden übersetzt, was
/// jemand geschrieben hat, nie.
#[tokio::test(flavor = "multi_thread")]
async fn jede_person_bekommt_die_mitteilung_in_ihrer_sprache() {
    let Some(p) = aufbauen().await else { return };
    let (a, b) = (
        p.konto(&format!("sa{}", kurz())).await,
        p.konto(&format!("sb{}", kurz())).await,
    );
    sqlx::query("update users set sprache = 'auto', sprache_geraet = 'en' where id = $1")
        .bind(b.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let mitteilung = |titel: &str, text: &str, kind: &str| initiative_api::dto::PushPayload {
        title: titel.into(),
        body: text.into(),
        tag: None,
        url: "/chats".into(),
        conversation_id: None,
        message_id: None,
        kind: kind.into(),
    };
    for (titel, text, kind, erwartet) in [
        (
            "Montag",
            "Neue Nachricht",
            "message",
            ("Montag", "New message"),
        ),
        (
            "Verein",
            "Anna: Heute um acht?",
            "message",
            ("Verein", "Anna: Heute um acht?"),
        ),
        (
            "Neuer zweiter Faktor",
            "Neues zu einer Ausleihe",
            "ausleihe",
            ("", "News about a loan"),
        ),
    ] {
        let fassungen = p
            .state
            .push
            .fassungen(&p.state.pool, &mitteilung(titel, text, kind), &[a.id, b.id])
            .await
            .unwrap();
        let lesen = |person| -> serde_json::Value {
            serde_json::from_slice(fassungen.fuer(person)).unwrap()
        };
        let (deutsch, englisch) = (lesen(a.id), lesen(b.id));
        assert_eq!(deutsch["title"], titel);
        assert_eq!(deutsch["body"], text);
        assert_eq!(deutsch["sprache"], serde_json::Value::Null);
        assert_eq!(englisch["sprache"], "en");
        assert_eq!(englisch["body"], erwartet.1);
        if !erwartet.0.is_empty() {
            assert_eq!(englisch["title"], erwartet.0);
        }
    }
}

/// Gemeldet wurde: „Ausgaben geben keine Push-Nachricht.“ Mitteilung bekommt,
/// wen es Geld angeht – nie, wer es selbst eingetragen hat, nie bloße
/// Chatmitglieder, und nicht zweimal für denselben Haken.
#[tokio::test(flavor = "multi_thread")]
async fn ausgaben_melden_sich_bei_den_beteiligten() {
    let Some(p) = aufbauen().await else { return };
    let (a, b, c) = (
        p.konto(&format!("xa{}", kurz())).await,
        p.konto(&format!("xb{}", kurz())).await,
        p.konto(&format!("xc{}", kurz())).await,
    );
    let chat = p.gruppe(&a, &[&b, &c]).await;
    p.leeren();
    let (status, ausgabe) = p
        .call(
            "POST",
            "/api/v1/expenses",
            &a.token,
            Some(json!({
                "title": "Pizza", "amountCents": 3000, "currency": "EUR",
                "conversationId": chat, "visibility": "conversation",
                "shares": [{"userId": a.id}, {"userId": b.id}],
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{ausgabe}");
    assert_eq!(p.empfaenger(), vec![b.id], "nur B trägt einen Anteil");
    {
        let liste = p.push.lock().unwrap();
        assert!(liste[0]
            .1
            .body
            .contains("„Pizza“ für 30,00 €, dein Anteil 15,00 €"));
        assert_eq!(liste[0].1.url, "/ausgaben");
    }

    // B markiert: A erfährt es. Ein zweiter Tipp meldet nichts mehr.
    let id = ausgabe["id"].as_str().unwrap();
    let haken = format!("/api/v1/expenses/{id}/settle");
    p.leeren();
    for _ in 0..2 {
        let (status, body) = p.call("POST", &haken, &b.token, Some(json!({}))).await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }
    assert_eq!(p.empfaenger(), vec![a.id]);

    // A bestätigt den Eingang: B erfährt es.
    p.leeren();
    p.call("POST", &haken, &a.token, Some(json!({"userId": b.id})))
        .await;
    assert_eq!(p.empfaenger(), vec![b.id]);
    assert!(p.push.lock().unwrap()[0].1.body.contains("bestätigt"));

    // Mitteilungen aus: nichts.
    sqlx::query("update users set settings = '{\"notifications\":{\"push\":false}}' where id = $1")
        .bind(b.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    p.leeren();
    p.call("DELETE", &format!("/api/v1/expenses/{id}"), &a.token, None)
        .await;
    assert!(p.empfaenger().is_empty());

    // Auf Englisch bleibt der Betrag ein Betrag und der Titel, wie er ist.
    let englisch = |text: &str| {
        initiative_api::sprache::push_englisch(&initiative_api::dto::PushPayload {
            title: "Ausgaben".into(),
            body: text.into(),
            tag: None,
            url: "/ausgaben".into(),
            conversation_id: None,
            message_id: None,
            kind: "expense".into(),
        })
        .body
    };
    assert_eq!(
        englisch("Anna hat 15,00 € für „Pizza“ als bezahlt markiert."),
        "Anna marked 15.00 € for “Pizza” as paid."
    );
    assert_eq!(
        englisch("Anna: „Pizza“ für 30,00 €, dein Anteil 15,00 €"),
        "Anna: “Pizza” for 30.00 €, your share 15.00 €"
    );
}

/// Gemeldet wurde: „Weiterhin Push-Mitteilungen zu längst gelesenen
/// Nachrichten.“ Das Gerät fragt vor dem Zeigen nach – ohne Anmeldung, nur mit
/// dem Nachweis aus der Mitteilung.
#[tokio::test(flavor = "multi_thread")]
async fn das_geraet_kann_vor_dem_zeigen_nachfragen() {
    let Some(p) = aufbauen().await else { return };
    let a = p.konto(&format!("na{}", kurz())).await;
    let b = p.konto(&format!("nb{}", kurz())).await;
    let chat = p.gruppe(&a, &[&b]).await;
    p.leeren();
    let nachricht = p.senden(&a, &chat, "Hallo").await;

    let payload = p.push.lock().unwrap()[0].1.clone();
    let fassungen = p
        .state
        .push
        .fassungen(&p.state.pool, &payload, &[b.id])
        .await
        .unwrap();
    let koerper: Value = serde_json::from_slice(&p.state.push.koerper_fuer(
        &fassungen,
        &payload,
        b.id,
        Uuid::new_v4(),
    ))
    .unwrap();
    assert_eq!(koerper["pruefen"]["person"], b.id.to_string());
    let nachweis = koerper["pruefen"]["nachweis"].as_str().unwrap().to_string();
    let frage = |person: Uuid, nachricht: &str| json!({ "person": person, "chat": chat, "nachricht": nachricht, "nachweis": nachweis });

    let uri = "/api/v1/push/ungelesen";
    let (status, antwort) = p.call("POST", uri, "", Some(frage(b.id, &nachricht))).await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["ungelesen"], true);

    // Auf einem anderen Gerät gelesen.
    let (status, _) = p
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/read"),
            &b.token,
            Some(json!({ "messageId": nachricht })),
        )
        .await;
    assert!(status.is_success());
    let (_, antwort) = p.call("POST", uri, "", Some(frage(b.id, &nachricht))).await;
    assert_eq!(antwort["ungelesen"], false);

    // Der Nachweis gilt für niemand anderen und keine andere Nachricht.
    let zweite = p.senden(&a, &chat, "Noch eine").await;
    for falsch in [frage(a.id, &nachricht), frage(b.id, &zweite)] {
        let (status, _) = p.call("POST", uri, "", Some(falsch)).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    // Im Strang gelesen zählt ebenso – der Chat selbst bleibt dabei ungelesen.
    let wurzel: Uuid = nachricht.parse().unwrap();
    let antwort: Uuid = zweite.parse().unwrap();
    sqlx::query("update messages set strang_id = $1 where id = $2")
        .bind(wurzel)
        .bind(antwort)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let chat_id: Uuid = chat.parse().unwrap();
    let pool = &p.state.pool;
    assert_eq!(
        noch_ungelesen(pool, chat_id, antwort, &[b.id]).await,
        vec![b.id]
    );
    initiative_api::services::messages::strang::gelesen(pool, wurzel, b.id, antwort)
        .await
        .unwrap();
    assert!(noch_ungelesen(pool, chat_id, antwort, &[b.id])
        .await
        .is_empty());
}

async fn vorgemerkt(p: &Probe, person: Uuid) -> i64 {
    sqlx::query_scalar("select count(*) from push_warten where person = $1")
        .bind(person)
        .fetch_one(&p.state.pool)
        .await
        .unwrap()
}

/// Gemeldet wurde: „Vorhin kam bei einer Message keine Push nachricht, obwohl
/// die Testnachricht funktioniert.“ Wer die App eben schloss, galt noch als
/// „hat den Chat offen“ – die Mitteilung wurde verworfen statt nachgereicht.
#[tokio::test(flavor = "multi_thread")]
async fn ein_eben_noch_offener_chat_verzoegert_die_mitteilung_nur() {
    use initiative_api::services::push_warten::versenden;
    let Some(p) = aufbauen().await else { return };
    let (a, b) = (
        p.konto(&format!("va{}", kurz())).await,
        p.konto(&format!("vb{}", kurz())).await,
    );
    let chat = p.gruppe(&a, &[&b]).await;
    p.leeren();
    let leitung = Uuid::now_v7();
    chat_offen_melden(&p.state.pool, leitung, b.id, chat.parse().unwrap()).await;
    let nachricht: Uuid = p.senden(&a, &chat, "hallo").await.parse().unwrap();
    assert!(p.empfaenger().is_empty(), "der Chat gilt noch als offen");
    assert_eq!(vorgemerkt(&p, b.id).await, 1);

    // Die Meldung läuft ab, ohne dass B gelesen hat: jetzt kommt sie.
    chat_zu_melden(&p.state.pool, leitung).await;
    let faellig = "update push_warten set faellig_at = now() where nachricht_id = $1";
    sqlx::query(faellig)
        .bind(nachricht)
        .execute(&p.state.pool)
        .await
        .unwrap();
    versenden(&p.state.pool, &p.state.push, Some(nachricht))
        .await
        .unwrap();
    assert_eq!(p.empfaenger(), vec![b.id]);
    assert_eq!(vorgemerkt(&p, b.id).await, 0, "erledigt");

    // Liest B dagegen, während der Chat offen ist, kommt nichts nach.
    p.leeren();
    chat_offen_melden(&p.state.pool, leitung, b.id, chat.parse().unwrap()).await;
    let zweite = p.senden(&a, &chat, "noch da?").await;
    p.call(
        "POST",
        &format!("/api/v1/conversations/{chat}/read"),
        &b.token,
        Some(json!({ "messageId": zweite })),
    )
    .await;
    chat_zu_melden(&p.state.pool, leitung).await;
    let zweite: Uuid = zweite.parse().unwrap();
    sqlx::query(faellig)
        .bind(zweite)
        .execute(&p.state.pool)
        .await
        .unwrap();
    versenden(&p.state.pool, &p.state.push, Some(zweite))
        .await
        .unwrap();
    assert!(p.empfaenger().is_empty(), "gelesen");
    assert_eq!(vorgemerkt(&p, b.id).await, 0);
}

/// Antwortet der Push-Dienst nicht, bleibt die Mitteilung vorgemerkt – nur für
/// das Gerät, bei dem es scheiterte.
#[tokio::test(flavor = "multi_thread")]
async fn ein_gescheiterter_versand_wird_wiederholt() {
    use base64::Engine as _;
    use initiative_api::services::push_warten::versenden;
    let Some(p) = aufbauen().await else { return };
    let (a, b) = (
        p.konto(&format!("wa{}", kurz())).await,
        p.konto(&format!("wb{}", kurz())).await,
    );
    let chat = p.gruppe(&a, &[&b]).await;
    let leitung = Uuid::now_v7();
    chat_offen_melden(&p.state.pool, leitung, b.id, chat.parse().unwrap()).await;
    let nachricht: Uuid = p.senden(&a, &chat, "hallo").await.parse().unwrap();
    chat_zu_melden(&p.state.pool, leitung).await;

    // Ein Push-Dienst, den es nicht gibt, mit gültigem Schlüssel.
    let schluessel = initiative_api::push::vapid::generate_keys();
    let abo = Uuid::now_v7();
    sqlx::query(
        "insert into push_subscriptions (id, user_id, endpoint, p256dh, auth)
         values ($1, $2, $3, $4, $5)",
    )
    .bind(abo)
    .bind(b.id)
    .bind(format!("https://push-{}.example.com/x", kurz()))
    .bind(&schluessel.public_key)
    .bind(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode([7u8; 16]))
    .execute(&p.state.pool)
    .await
    .unwrap();
    let echt = std::sync::Arc::new(initiative_api::push::PushService::new(
        p.state.config.clone(),
    ));
    assert!(echt.bereit(&p.state.pool).await);
    for runde in 1..=7i16 {
        sqlx::query("update push_warten set faellig_at = now() where nachricht_id = $1")
            .bind(nachricht)
            .execute(&p.state.pool)
            .await
            .unwrap();
        versenden(&p.state.pool, &echt, Some(nachricht))
            .await
            .unwrap();
        let zeile: Option<(i16, Option<Vec<Uuid>>, bool)> = sqlx::query_as(
            "select versuche, geraete, faellig_at > now() from push_warten where nachricht_id = $1",
        )
        .bind(nachricht)
        .fetch_optional(&p.state.pool)
        .await
        .unwrap();
        if runde < 7 {
            assert_eq!(zeile, Some((runde, Some(vec![abo]), true)));
        } else {
            assert_eq!(zeile, None, "irgendwann ist Schluss");
        }
    }

    // „Es kam keine an“: Das Protokoll sagt, bei welchem Gerät und warum –
    // und nach der Rückfrage des Geräts, dass sie doch ankam.
    let uri = "/api/v1/push/protokoll";
    let (_, liste) = p.call("GET", uri, &b.token, None).await;
    assert_eq!(liste.as_array().unwrap().len(), 1, "{liste}");
    assert_eq!(liste[0]["angenommen"], false);
    assert!(liste[0]["grund"].is_string() && liste[0]["angekommenAt"].is_null());
    let frage = json!({
        "person": b.id, "chat": chat, "nachricht": nachricht, "abo": abo,
        "nachweis": p.state.push.nachweis(b.id, chat.parse().unwrap(), nachricht),
    });
    let (status, _) = p
        .call("POST", "/api/v1/push/ungelesen", "", Some(frage))
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, liste) = p.call("GET", uri, &b.token, None).await;
    assert_eq!(liste[0]["gezeigt"], true, "{liste}");
    let (_, fremd) = p.call("GET", uri, &a.token, None).await;
    assert_eq!(fremd, json!([]), "nur die eigenen");
}
