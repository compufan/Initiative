//! Spiele je Instanz freigeben (`games::freigabe`, `migrations/0115`).
//!
//! Geprüft: Ohne Freigabe ist jede Instanz leer – die erste wie jede neue.
//! Nur Admins sehen und setzen die Liste (mit Eintrag im Verlauf). Ein
//! ausgeschaltetes Spiel lässt sich nicht anlegen, nicht beitreten, nicht
//! ziehen; seine Statistik bleibt verborgen; „Bierjunge“/„hängt“ tun nichts.
//! Einschalten in Instanz A schaltet in B nichts ein.
//!
//! Ein Test (nicht mehrere): Die erste Instanz ist das Schema `public` der
//! Testdatenbank, und die Freigabe dort ist ein gemeinsamer Zustand.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, instanzen, MIGRATOR};

const PASSWORT: &str = "richtigespasswort";

struct Probe {
    router: Router,
    state: AppState,
}

struct Konto {
    token: String,
    id: String,
}

impl Probe {
    async fn senden(
        &self,
        methode: &str,
        pfad: &str,
        token: Option<&str>,
        instanz: Option<&str>,
        rumpf: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut anfrage = Request::builder().method(methode).uri(pfad);
        if let Some(token) = token {
            anfrage = anfrage.header("authorization", format!("Bearer {token}"));
        }
        if let Some(instanz) = instanz {
            anfrage = anfrage.header(instanzen::KOPF, instanz);
        }
        let anfrage = match rumpf {
            Some(rumpf) => anfrage
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&rumpf).unwrap()))
                .unwrap(),
            None => anfrage.body(Body::empty()).unwrap(),
        };
        let antwort = self.router.clone().oneshot(anfrage).await.unwrap();
        let status = antwort.status();
        let roh = antwort.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&roh).unwrap_or(Value::Null))
    }

    async fn rufen(
        &self,
        methode: &str,
        pfad: &str,
        wer: &Konto,
        rumpf: Option<Value>,
    ) -> (StatusCode, Value) {
        self.senden(methode, pfad, Some(&wer.token), None, rumpf)
            .await
    }

    async fn konto(&self, name: &str, instanz: Option<&str>, anmelden: bool) -> Konto {
        let (pfad, rumpf) = if anmelden {
            (
                "/api/v1/auth/login",
                json!({ "username": name, "password": PASSWORT }),
            )
        } else {
            (
                "/api/v1/auth/register",
                json!({ "username": name, "displayName": name, "password": PASSWORT,
                        "email": format!("{name}@example.org") }),
            )
        };
        let (status, rumpf) = self.senden("POST", pfad, None, instanz, Some(rumpf)).await;
        assert!(status.is_success(), "{name}: {rumpf}");
        Konto {
            token: rumpf["accessToken"].as_str().unwrap().to_string(),
            id: rumpf["user"]["id"].as_str().unwrap().to_string(),
        }
    }

    async fn zahl(&self, abfrage: &str) -> i64 {
        sqlx::query_scalar(abfrage)
            .fetch_one(&self.state.pool)
            .await
            .unwrap_or_else(|f| panic!("{abfrage}: {f}"))
    }
}

fn schluessel(liste: &Value) -> Vec<String> {
    liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["key"].as_str().unwrap().to_string())
        .collect()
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
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    let mut config = Config::from_env().expect("config");
    config.instanzen = true;
    config.local_storage_dir = format!("./.data/spielfreigabe-{}", Uuid::now_v7().simple());
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    state.instanzen.alle_hochfahren().await;
    // Gemeinsamer Zustand der ersten Instanz: von vorn.
    sqlx::query("delete from spiele_freigabe")
        .execute(&state.pool)
        .await
        .unwrap();
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn spiele_sind_je_instanz_ausdruecklich_freizugeben() {
    let Some(p) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let k = Uuid::now_v7().simple().to_string()[20..].to_string();
    let alice = p.konto(&format!("alice{k}"), None, false).await;
    let bob = p.konto(&format!("bob{k}"), None, false).await;

    // ---------- Standard: alles aus, auch in der ersten Instanz ----------
    let (s, katalog) = p.rufen("GET", "/api/v1/games", &alice, None).await;
    assert_eq!(s, StatusCode::OK, "{katalog}");
    assert!(schluessel(&katalog).is_empty(), "{katalog}");

    // ---------- Nur Admins ----------
    let (s, _) = p.rufen("GET", "/api/v1/games/freigabe", &bob, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = p
        .rufen(
            "PUT",
            "/api/v1/games/freigabe",
            &bob,
            Some(json!({ "spiele": ["pressen"] })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert_eq!(p.zahl("select count(*) from spiele_freigabe").await, 0);

    sqlx::query("update users set is_admin = true where id = $1")
        .bind(alice.id.parse::<Uuid>().unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    let (s, alle) = p.rufen("GET", "/api/v1/games/freigabe", &alice, None).await;
    assert_eq!(s, StatusCode::OK, "{alle}");
    let eintraege = alle["items"].as_array().unwrap();
    assert!(eintraege.len() >= 3, "{alle}");
    assert!(eintraege.iter().all(|e| e["an"] == false), "{alle}");
    assert!(eintraege.iter().all(|e| e["name"].is_string()));

    // Ein Tippfehler schaltet nichts ein.
    let (s, _) = p
        .rufen(
            "PUT",
            "/api/v1/games/freigabe",
            &alice,
            Some(json!({ "spiele": ["schacht"] })),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, neu) = p
        .rufen(
            "PUT",
            "/api/v1/games/freigabe",
            &alice,
            Some(json!({ "spiele": ["pressen", "tic-tac-toe"] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{neu}");
    let (_, katalog) = p.rufen("GET", "/api/v1/games", &bob, None).await;
    assert_eq!(schluessel(&katalog), vec!["tic-tac-toe", "pressen"]);
    assert_eq!(
        p.zahl(&format!(
            "select count(*) from konten.instanzen_protokoll
                  where aktion = 'spiele_freigabe' and von = '{}'
                    and angaben -> 'eingeschaltet' ? 'pressen'",
            alice.id
        ))
        .await,
        1
    );

    // ---------- Ein ausgeschaltetes Spiel ----------
    let (s, chat) = p
        .rufen(
            "POST",
            "/api/v1/conversations",
            &alice,
            Some(json!({ "type": "direct", "memberIds": [bob.id] })),
        )
        .await;
    assert!(s.is_success(), "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    let (s, fehler) = p
        .rufen(
            "POST",
            "/api/v1/games/sessions",
            &alice,
            Some(json!({ "conversationId": chat, "gameKey": "connect-four", "opponentIds": [bob.id] })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{fehler}");
    assert_eq!(fehler["error"]["code"], "spiel_aus", "{fehler}");
    assert!(
        fehler["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ausgeschaltet"),
        "{fehler}"
    );

    // Eine laufende Partie, dann wird das Spiel ausgeschaltet.
    let (s, partie) = p
        .rufen(
            "POST",
            "/api/v1/games/sessions",
            &alice,
            Some(json!({ "conversationId": chat, "gameKey": "tic-tac-toe", "opponentIds": [bob.id] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{partie}");
    let partie = partie["id"].as_str().unwrap().to_string();
    let (s, _) = p
        .rufen(
            "PUT",
            "/api/v1/games/freigabe",
            &alice,
            Some(json!({ "spiele": ["pressen"] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, fehler) = p
        .rufen(
            "POST",
            &format!("/api/v1/games/sessions/{partie}/moves"),
            &alice,
            Some(json!({ "move": { "cell": 0 } })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{fehler}");
    assert_eq!(fehler["error"]["code"], "spiel_aus");
    let (s, _) = p
        .rufen(
            "POST",
            &format!("/api/v1/games/sessions/{partie}/rematch"),
            &bob,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Aufgeben geht – die Partie bleibt nicht ewig offen.
    let (s, beendet) = p
        .rufen(
            "POST",
            &format!("/api/v1/games/sessions/{partie}/abort"),
            &alice,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{beendet}");

    // Pressen gegen den Spiegel geht, solange Pressen an ist.
    let (s, uebung) = p
        .rufen(
            "POST",
            "/api/v1/games/sessions",
            &alice,
            Some(json!({ "gameKey": "pressen", "opponentIds": [] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{uebung}");
    let (s, _) = p
        .rufen("GET", "/api/v1/games/pressen/statistik", &alice, None)
        .await;
    assert_eq!(s, StatusCode::OK);

    // ---------- Pressen aus: kein Bierjunge, keine Statistik, kein Spiegel ----------
    let (s, _) = p
        .rufen(
            "PUT",
            "/api/v1/games/freigabe",
            &alice,
            Some(json!({ "spiele": [] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (_, katalog) = p.rufen("GET", "/api/v1/games", &bob, None).await;
    assert!(schluessel(&katalog).is_empty());
    for (wer, text) in [(&alice, "Bierjunge!"), (&bob, "hängt")] {
        let (s, n) = p
            .rufen(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                wer,
                Some(json!({ "type": "text", "body": text })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{n}");
    }
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(
        p.zahl(&format!(
            "select count(*) from game_sessions where conversation_id = '{chat}' and game_key = 'pressen'"
        ))
        .await,
        0
    );
    assert_eq!(
        p.zahl(&format!(
            "select count(*) from bierjunge_aufrufe a join messages m on m.id = a.message_id
              where m.conversation_id = '{chat}'"
        ))
        .await,
        0
    );
    // Keine Antwort im Chat: nur die zwei eigenen Nachrichten.
    assert_eq!(
        p.zahl(&format!(
            "select count(*) from messages where conversation_id = '{chat}' and type = 'text'"
        ))
        .await,
        2
    );
    let (s, _) = p
        .rufen("GET", "/api/v1/games/pressen/statistik", &alice, None)
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = p
        .rufen("GET", "/api/v1/games/pressen/laeufe", &alice, None)
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = p
        .rufen(
            "POST",
            "/api/v1/games/sessions",
            &alice,
            Some(json!({ "gameKey": "pressen", "opponentIds": [] })),
        )
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // ---------- Instanzen getrennt ----------
    let (s, _) = p
        .rufen(
            "PUT",
            "/api/v1/games/freigabe",
            &alice,
            Some(json!({ "spiele": ["tic-tac-toe"] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let slug = format!("s{k}");
    let zeile = p
        .state
        .instanzen
        .anlegen(&slug, "Spielfrei", alice.id.parse().unwrap(), None)
        .await
        .expect("anlegen");
    let b = p.state.instanzen.zustand(zeile.id).await.unwrap();
    let alice_b = p.konto(&format!("alice{k}"), Some(&slug), true).await;
    // Neue Instanz: leer, obwohl die erste Tic Tac Toe anbietet.
    let (s, katalog) = p.rufen("GET", "/api/v1/games", &alice_b, None).await;
    assert_eq!(s, StatusCode::OK, "{katalog}");
    assert!(schluessel(&katalog).is_empty(), "{katalog}");
    let (s, gesetzt) = p
        .rufen(
            "PUT",
            "/api/v1/games/freigabe",
            &alice_b,
            Some(json!({ "spiele": ["connect-four"] })),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{gesetzt}");
    let (_, katalog) = p.rufen("GET", "/api/v1/games", &alice_b, None).await;
    assert_eq!(schluessel(&katalog), vec!["connect-four"]);
    let (_, katalog) = p.rufen("GET", "/api/v1/games", &bob, None).await;
    assert_eq!(schluessel(&katalog), vec!["tic-tac-toe"]);
    let in_b: Vec<String> = sqlx::query_scalar("select spiel from spiele_freigabe")
        .fetch_all(&b.pool)
        .await
        .unwrap();
    assert_eq!(in_b, vec!["connect-four".to_string()]);

    p.state.pool.close().await;
}
