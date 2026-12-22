//! Abwesenheit: Profil, automatische Antwort, gesammelte Mitteilungen, Ende.
//!
//! Die automatische Antwort läuft im Hintergrund (`tokio::spawn`); die Tests
//! warten deshalb kurz, bis sie steht – und prüfen „nicht“ nach einer Pause.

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
use initiative_api::services::abwesenheit;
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

    async fn chat(&self, a: &Konto, art: &str, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &a.token,
                Some(json!({
                    "type": art,
                    "title": "Runde",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn senden(&self, von: &Konto, chat: &str, text: &str, erwaehnt: &[Uuid]) -> String {
        let mut body = json!({ "type": "text", "body": text });
        if !erwaehnt.is_empty() {
            body["metadata"] = json!({ "mentions": erwaehnt });
        }
        let (status, nachricht) = self
            .call(
                "POST",
                &format!("/conversations/{chat}/messages"),
                &von.token,
                Some(body),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{nachricht}");
        nachricht["id"].as_str().unwrap().to_string()
    }

    async fn abwesend(&self, wer: &Konto, eingabe: Value) -> Value {
        let (status, body) = self
            .call("PUT", "/users/me/abwesenheit", &wer.token, Some(eingabe))
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    /// Die automatischen Antworten im Chat (aus Sicht von `wer`).
    async fn automatische(&self, wer: &Konto, chat: &str) -> Vec<Value> {
        let (status, body) = self
            .call(
                "GET",
                &format!("/conversations/{chat}/messages?limit=100"),
                &wer.token,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["metadata"]["abwesenheit"] == json!(true))
            .cloned()
            .collect()
    }

    /// Warten, bis die Hintergrund-Antworten durch sind.
    async fn warten_auf(&self, wer: &Konto, chat: &str, anzahl: usize) -> Vec<Value> {
        for _ in 0..40 {
            let liste = self.automatische(wer, chat).await;
            if liste.len() >= anzahl {
                // Etwas länger warten: Kommt noch eine zu viel?
                tokio::time::sleep(Duration::from_millis(300)).await;
                return self.automatische(wer, chat).await;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        self.automatische(wer, chat).await
    }

    fn pushes_an(&self, wer: Uuid) -> Vec<(String, String)> {
        self.push
            .lock()
            .unwrap()
            .iter()
            .filter(|(id, _)| *id == wer)
            .map(|(_, p)| (p.title.clone(), p.body.clone()))
            .collect()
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
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/abwesenheit-{}", Uuid::now_v7().simple()),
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

fn in_tagen(tage: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::days(tage)).to_rfc3339()
}

#[tokio::test(flavor = "multi_thread")]
async fn antwort_einmal_je_absender_und_profil() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("aa{n}")).await;
    let b = p.konto(&format!("ab{n}")).await;
    let c = p.konto(&format!("ac{n}")).await;
    let ab = p.chat(&b, "direct", &[&a]).await;
    let ac = p.chat(&c, "direct", &[&a]).await;

    // Ungültig: „bis“ in der Vergangenheit, falscher Takt.
    let (status, _) = p
        .call(
            "PUT",
            "/users/me/abwesenheit",
            &a.token,
            Some(json!({ "bis": in_tagen(-1) })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p
        .call(
            "PUT",
            "/users/me/abwesenheit",
            &a.token,
            Some(json!({ "bis": in_tagen(3), "taktStunden": 5 })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let gesetzt = p
        .abwesend(
            &a,
            json!({ "bis": in_tagen(3), "text": "Im Urlaub bis 3.1.",
                    "autoAntwort": "Bin im Urlaub, melde mich danach." }),
        )
        .await;
    assert_eq!(gesetzt["aktiv"], json!(true));

    // Andere sehen Text und Ende – nicht die automatische Antwort.
    let (_, profil) = p
        .call("GET", &format!("/users/{}", a.id), &b.token, None)
        .await;
    assert_eq!(profil["abwesenheit"]["text"], "Im Urlaub bis 3.1.");
    assert!(profil.to_string().find("melde mich danach").is_none());
    // Die eigene Einstellung liest nur man selbst.
    let (_, eigen) = p.call("GET", "/users/me/abwesenheit", &a.token, None).await;
    assert_eq!(eigen["autoAntwort"], "Bin im Urlaub, melde mich danach.");

    let erste = p.senden(&b, &ab, "Hallo?", &[]).await;
    let zweite = p.senden(&b, &ab, "Bist du da?", &[]).await;
    let antworten = p.warten_auf(&b, &ab, 1).await;
    assert_eq!(antworten.len(), 1, "einmal je Absender: {antworten:?}");
    assert_eq!(antworten[0]["senderId"], a.id.to_string());
    assert_eq!(antworten[0]["body"], "Bin im Urlaub, melde mich danach.");
    // Bezieht sich auf eine von Bs Nachrichten (beide laufen nebeneinander).
    let bezug = antworten[0]["replyTo"]["id"].as_str().unwrap().to_string();
    assert!(bezug == erste || bezug == zweite, "{bezug}");

    // Ein anderer Absender bekommt seine eigene.
    p.senden(&c, &ac, "Moin", &[]).await;
    assert_eq!(p.warten_auf(&c, &ac, 1).await.len(), 1);

    // Von Hand beendet: Profil wieder ohne, keine Antwort mehr.
    let (status, _) = p
        .call("DELETE", "/users/me/abwesenheit", &a.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, profil) = p
        .call("GET", &format!("/users/{}", a.id), &b.token, None)
        .await;
    assert!(profil.get("abwesenheit").is_none(), "{profil}");

    // Eine NEUE Abwesenheit antwortet wieder – einmal.
    p.abwesend(
        &a,
        json!({ "bis": in_tagen(1), "autoAntwort": "Wieder weg." }),
    )
    .await;
    p.senden(&b, &ab, "Und jetzt?", &[]).await;
    assert_eq!(p.warten_auf(&b, &ab, 2).await.len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn gruppe_nur_bei_erwaehnung_und_nicht_bei_sperre() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ga{n}")).await;
    let b = p.konto(&format!("gb{n}")).await;
    let c = p.konto(&format!("gc{n}")).await;
    let gruppe = p.chat(&b, "group", &[&a, &c]).await;
    p.abwesend(&a, json!({ "bis": in_tagen(2), "autoAntwort": "Weg." }))
        .await;

    p.senden(&b, &gruppe, "Allgemein in die Runde", &[]).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(
        p.automatische(&b, &gruppe).await.is_empty(),
        "ohne Erwähnung keine"
    );

    // A hat C gesperrt: Cs Erwähnung bekommt keine Antwort.
    let (status, _) = p
        .call("PUT", &format!("/users/{}/block", c.id), &a.token, None)
        .await;
    assert!(status.is_success(), "{status}");
    p.senden(&c, &gruppe, "@A schau mal", &[a.id]).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(p.automatische(&b, &gruppe).await.is_empty(), "Sperre");

    p.senden(&b, &gruppe, "@A schau mal", &[a.id]).await;
    let antworten = p.warten_auf(&b, &gruppe, 1).await;
    assert_eq!(antworten.len(), 1);
    p.senden(&b, &gruppe, "@A nochmal", &[a.id]).await;
    assert_eq!(
        p.warten_auf(&b, &gruppe, 2).await.len(),
        1,
        "einmal je Absender"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn zwei_abwesende_antworten_sich_nicht_gegenseitig() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("sa{n}")).await;
    let b = p.konto(&format!("sb{n}")).await;
    let chat = p.chat(&a, "direct", &[&b]).await;
    p.abwesend(
        &a,
        json!({ "bis": in_tagen(2), "autoAntwort": "A ist weg." }),
    )
    .await;
    p.abwesend(
        &b,
        json!({ "bis": in_tagen(2), "autoAntwort": "B ist weg." }),
    )
    .await;

    p.senden(&a, &chat, "Noch schnell was", &[]).await;
    let antworten = p.warten_auf(&a, &chat, 1).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    let antworten_spaeter = p.automatische(&a, &chat).await;
    assert_eq!(antworten.len(), 1);
    assert_eq!(
        antworten_spaeter.len(),
        1,
        "keine Schleife: {antworten_spaeter:?}"
    );
    assert_eq!(antworten[0]["senderId"], b.id.to_string());
}

#[tokio::test(flavor = "multi_thread")]
async fn gesammelte_mitteilungen_und_ende_von_selbst() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("da{n}")).await;
    let b = p.konto(&format!("db{n}")).await;
    let c = p.konto(&format!("dc{n}")).await;
    let gruppe = p.chat(&b, "group", &[&a, &c]).await;

    // Geplant: beginnt erst morgen – noch nichts am Profil, Mitteilungen normal.
    let geplant = p
        .abwesend(
            &a,
            json!({ "von": in_tagen(1), "bis": in_tagen(3), "text": "Urlaub",
                    "gesammelt": true, "taktStunden": 3 }),
        )
        .await;
    assert_eq!(geplant["aktiv"], json!(false));
    p.senden(&b, &gruppe, "eins", &[]).await;
    assert_eq!(p.pushes_an(a.id).len(), 1);
    p.push.lock().unwrap().clear();

    // Der Beginn kommt durch den Dienst.
    sqlx::query("update users set abwesend_von = now() - interval '1 minute' where id = $1")
        .bind(a.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let d = abwesenheit::durchgang(&p.state).await.unwrap();
    assert!(d.begonnen >= 1);
    let (_, profil) = p
        .call("GET", &format!("/users/{}", a.id), &c.token, None)
        .await;
    assert_eq!(profil["abwesenheit"]["text"], "Urlaub");

    // Drei Nachrichten: nur die erste kommt sofort, C bekommt alle.
    for text in ["zwei", "drei", "vier"] {
        p.senden(&b, &gruppe, text, &[]).await;
    }
    assert_eq!(
        p.pushes_an(a.id).len(),
        1,
        "gesammelt: {:?}",
        p.pushes_an(a.id)
    );
    assert_eq!(p.pushes_an(c.id).len(), 3);

    // Vor Ablauf des Takts reicht der Dienst nichts nach …
    abwesenheit::durchgang(&p.state).await.unwrap();
    assert_eq!(p.pushes_an(a.id).len(), 1);
    // … danach eine Mitteilung mit dem, was auflief.
    sqlx::query(
        "update abwesenheit_sammlung set letzter_push_at = now() - interval '4 hours'
          where user_id = $1",
    )
    .bind(a.id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    abwesenheit::durchgang(&p.state).await.unwrap();
    let pushes = p.pushes_an(a.id);
    assert_eq!(pushes.len(), 2, "{pushes:?}");
    assert_eq!(pushes[1].1, "2 neue Nachrichten (gesammelt)");
    // Ein zweiter Durchgang schickt nichts doppelt.
    abwesenheit::durchgang(&p.state).await.unwrap();
    assert_eq!(p.pushes_an(a.id).len(), 2);

    // Ende von selbst bei „bis“: Zusammenfassung, Profil leer, Felder weg.
    sqlx::query("update users set abwesend_bis = now() - interval '1 second' where id = $1")
        .bind(a.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let d = abwesenheit::durchgang(&p.state).await.unwrap();
    assert!(d.beendet >= 1);
    let pushes = p.pushes_an(a.id);
    assert_eq!(
        pushes.last().unwrap(),
        &(
            "Willkommen zurück".to_string(),
            "Während deiner Abwesenheit: 3 Nachrichten in 1 Chat".to_string()
        )
    );
    let (_, eigen) = p.call("GET", "/users/me/abwesenheit", &a.token, None).await;
    assert!(
        eigen["bis"].is_null() && eigen["aktiv"] == json!(false),
        "{eigen}"
    );
    assert_eq!(eigen["gesammelt"], json!(true), "die Vorliebe bleibt");
    let (_, profil) = p
        .call("GET", &format!("/users/{}", a.id), &c.token, None)
        .await;
    assert!(profil.get("abwesenheit").is_none());

    // Danach wieder einzeln.
    p.push.lock().unwrap().clear();
    p.senden(&b, &gruppe, "fünf", &[]).await;
    p.senden(&b, &gruppe, "sechs", &[]).await;
    assert_eq!(p.pushes_an(a.id).len(), 2);
}

/// Wer einen Chat verlassen hat, bekommt für ihn nichts mehr nachgereicht –
/// weder Titel noch Zahl der neuen Nachrichten.
#[tokio::test(flavor = "multi_thread")]
async fn nach_dem_verlassen_nichts_mehr_nachgereicht() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("va{n}")).await;
    let b = p.konto(&format!("vb{n}")).await;
    let c = p.konto(&format!("vc{n}")).await;
    let gruppe = p.chat(&b, "group", &[&a, &c]).await;
    p.abwesend(
        &a,
        json!({ "bis": in_tagen(2), "gesammelt": true, "taktStunden": 1 }),
    )
    .await;
    for text in ["eins", "zwei", "drei"] {
        p.senden(&b, &gruppe, text, &[]).await;
    }
    assert_eq!(p.pushes_an(a.id).len(), 1, "gesammelt");

    let (status, _) = p
        .call(
            "DELETE",
            &format!("/conversations/{gruppe}/members/{}", a.id),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    sqlx::query(
        "update abwesenheit_sammlung set letzter_push_at = now() - interval '2 hours'
          where user_id = $1",
    )
    .bind(a.id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    abwesenheit::durchgang(&p.state).await.unwrap();
    assert_eq!(
        p.pushes_an(a.id).len(),
        1,
        "nichts über den verlassenen Chat: {:?}",
        p.pushes_an(a.id)
    );
}

/// Eine laufende Abwesenheit, ersetzt durch eine spätere: Die laufende endet
/// mit ihrer Zusammenfassung, ihr Gesammeltes zählt in der neuen nicht mit.
#[tokio::test(flavor = "multi_thread")]
async fn laufende_durch_spaetere_ersetzt_endet_jetzt() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ea{n}")).await;
    let b = p.konto(&format!("eb{n}")).await;
    let c = p.konto(&format!("ec{n}")).await;
    let gruppe = p.chat(&b, "group", &[&a, &c]).await;
    p.abwesend(
        &a,
        json!({ "bis": in_tagen(2), "gesammelt": true, "taktStunden": 3 }),
    )
    .await;
    for text in ["eins", "zwei"] {
        p.senden(&b, &gruppe, text, &[]).await;
    }
    p.push.lock().unwrap().clear();

    let geplant = p
        .abwesend(
            &a,
            json!({ "von": in_tagen(5), "bis": in_tagen(7), "gesammelt": true }),
        )
        .await;
    assert_eq!(geplant["aktiv"], json!(false));
    assert_eq!(
        p.pushes_an(a.id),
        vec![(
            "Willkommen zurück".to_string(),
            "Während deiner Abwesenheit: 2 Nachrichten in 1 Chat".to_string()
        )]
    );
    let offen: i64 =
        sqlx::query_scalar("select count(*) from abwesenheit_sammlung where user_id = $1")
            .bind(a.id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(offen, 0, "nichts aus der alten bleibt liegen");
}
