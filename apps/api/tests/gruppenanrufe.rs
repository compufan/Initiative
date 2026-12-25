//! Gruppenanrufe über LiveKit: Wer bekommt einen Zugangsschlüssel, wofür, und
//! was passiert ohne Einrichtung.
//!
//! LiveKit selbst ist hier ein kleiner nachgeahmter Dienst auf einem lokalen
//! Port – er schreibt mit, welche Server-Aufrufe (Entfernen, Stummschalten)
//! mit welchem Schlüssel ankommen.

use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use axum::routing::post;
use axum::Router;
use base64::Engine;
use hmac::{Hmac, Mac};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::{Config, LivekitConfig};
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

const SCHLUESSEL: &str = "APItestschluessel";
const GEHEIMNIS: &str = "test-geheimnis-test-geheimnis-test-geheimnis";

type Mitschrift = Arc<Mutex<Vec<(String, String, Value)>>>;

/// Nachgeahmte LiveKit-Server-API: nimmt jeden Twirp-Aufruf an.
async fn nachgeahmtes_livekit(mitschrift: Mitschrift) -> String {
    let dienst = Router::new().route(
        "/twirp/livekit.RoomService/{methode}",
        post(
            move |axum::extract::Path(methode): axum::extract::Path<String>,
                  kopf: HeaderMap,
                  axum::Json(body): axum::Json<Value>| {
                let mitschrift = mitschrift.clone();
                async move {
                    let auth = kopf
                        .get("authorization")
                        .and_then(|w| w.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    // Im Raum ist, wer dort hinzugefügt wurde (`ImRaum`).
                    let antwort = if methode == "ListParticipants" {
                        let im_raum: Vec<Value> = mitschrift
                            .lock()
                            .unwrap()
                            .iter()
                            .filter(|(art, _, _)| art == "ImRaum")
                            .map(|(_, _, wer)| json!({ "identity": wer }))
                            .collect();
                        json!({ "participants": im_raum })
                    } else {
                        json!({})
                    };
                    mitschrift.lock().unwrap().push((methode, auth, body));
                    axum::Json(antwort)
                }
            },
        ),
    );
    let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let adresse = format!("http://{}", lauscher.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(lauscher, dienst).await.unwrap() });
    adresse
}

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

struct Konto {
    token: String,
    id: String,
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

    async fn konto(&self, vorne: &str) -> Konto {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("{vorne}{}", &kennung[kennung.len() - 10..]);
        let request = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/register")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "username": name,
                    "displayName": vorne,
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
            id: body["user"]["id"].as_str().unwrap().to_string(),
        }
    }

    async fn gruppe(&self, von: &Konto, andere: &[&Konto]) -> String {
        let ids: Vec<&str> = andere.iter().map(|k| k.id.as_str()).collect();
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &von.token,
                Some(json!({ "type": "group", "title": "Runde", "memberIds": ids })),
            )
            .await;
        assert!(status.is_success(), "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }
}

async fn aufbauen(name: &str, livekit: Option<LivekitConfig>) -> Option<Probe> {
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
        format!("./.data/{name}-{}", Uuid::now_v7().simple()),
    );
    let config = Config {
        livekit,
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

fn eingerichtet(api_url: &str) -> LivekitConfig {
    LivekitConfig {
        url: "wss://example.org/livekit".into(),
        api_url: api_url.into(),
        api_key: SCHLUESSEL.into(),
        api_secret: GEHEIMNIS.into(),
    }
}

/// Die Angaben eines JWT – nachdem die Unterschrift mit dem Geheimnis
/// nachgerechnet ist (so prüft es LiveKit).
fn pruefen(token: &str) -> Value {
    let teile: Vec<&str> = token.split('.').collect();
    assert_eq!(teile.len(), 3, "{token}");
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(GEHEIMNIS.as_bytes()).unwrap();
    mac.update(format!("{}.{}", teile[0], teile[1]).as_bytes());
    let erwartet =
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    assert_eq!(erwartet, teile[2], "Unterschrift passt nicht");
    let kopf: Value = serde_json::from_slice(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(teile[0])
            .unwrap(),
    )
    .unwrap();
    assert_eq!(kopf["alg"], "HS256");
    serde_json::from_slice(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(teile[1])
            .unwrap(),
    )
    .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn ohne_einrichtung_ein_klarer_hinweis() {
    let Some(probe) = aufbauen("gruppenanruf-aus", None).await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let anna = probe.konto("Anna").await;
    let bodo = probe.konto("Bodo").await;
    let chat = probe.gruppe(&anna, &[&bodo]).await;

    let (status, stand) = probe
        .call(
            "GET",
            &format!("/conversations/{chat}/gruppenanruf"),
            &anna.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{stand}");
    assert_eq!(stand["eingerichtet"], false);
    assert!(stand["hinweis"]
        .as_str()
        .unwrap()
        .contains("noch nicht eingerichtet"));
    assert_eq!(stand["anruf"], Value::Null);

    let (status, fehler) = probe
        .call(
            "POST",
            &format!("/conversations/{chat}/gruppenanruf"),
            &anna.token,
            Some(json!({ "video": true })),
        )
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{fehler}");
    assert!(fehler["error"]["message"]
        .as_str()
        .unwrap()
        .contains("noch nicht eingerichtet"));
    // Und es ist auch nichts liegengeblieben.
    let anzahl: i64 =
        sqlx::query_scalar("select count(*) from gruppenanrufe where conversation_id = $1")
            .bind(Uuid::parse_str(&chat).unwrap())
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert_eq!(anzahl, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn schluessel_nur_fuer_mitglieder_mit_richtigem_raum_und_identitaet() {
    let mitschrift: Mitschrift = Arc::default();
    let api = nachgeahmtes_livekit(mitschrift.clone()).await;
    let Some(probe) = aufbauen("gruppenanruf-zutritt", Some(eingerichtet(&api))).await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let anna = probe.konto("Anna").await;
    let bodo = probe.konto("Bodo").await;
    let fremd = probe.konto("Fremd").await;
    let chat = probe.gruppe(&anna, &[&bodo]).await;
    let pfad = format!("/conversations/{chat}/gruppenanruf");

    // Aussenstehende: weder Stand noch Schlüssel.
    let (status, _) = probe.call("GET", &pfad, &fremd.token, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = probe
        .call("POST", &pfad, &fremd.token, Some(json!({ "video": true })))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Anna startet.
    let (status, antwort) = probe
        .call("POST", &pfad, &anna.token, Some(json!({ "video": true })))
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    let anruf_id = antwort["anruf"]["id"].as_str().unwrap().to_string();
    assert_eq!(antwort["zugang"]["url"], "wss://example.org/livekit");
    assert_eq!(antwort["zugang"]["raum"], format!("chat-{chat}"));
    let claims = pruefen(antwort["zugang"]["token"].as_str().unwrap());
    assert_eq!(claims["iss"], SCHLUESSEL);
    assert_eq!(claims["sub"], anna.id);
    assert_eq!(claims["name"], "Anna");
    assert_eq!(claims["video"]["room"], format!("chat-{chat}"));
    assert_eq!(claims["video"]["roomJoin"], true);
    assert_eq!(claims["video"]["canPublish"], true);
    assert_eq!(claims["video"]["canSubscribe"], true);
    assert!(
        claims["video"].get("roomAdmin").is_none(),
        "keine Adminrechte im Raum"
    );
    let jetzt = chrono::Utc::now().timestamp();
    let ablauf = claims["exp"].as_i64().unwrap();
    assert!(
        ablauf > jetzt && ablauf <= jetzt + 600,
        "kurzlebig: {ablauf}"
    );

    // Die Karte im Chat steht: läuft, Anna dabei.
    let karte: Value = sqlx::query_scalar("select metadata from messages where client_id = $1")
        .bind(format!("gruppenanruf:{anruf_id}"))
        .fetch_one(&probe.state.pool)
        .await
        .unwrap();
    assert_eq!(karte["system"]["kind"], "gruppenanruf");
    assert_eq!(karte["gruppenanruf"]["status"], "laeuft");

    // Bodo tritt demselben Anruf bei – kein zweiter.
    let (status, antwort) = probe
        .call("POST", &pfad, &bodo.token, Some(json!({ "video": false })))
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["anruf"]["id"], anruf_id.as_str());
    assert_eq!(
        pruefen(antwort["zugang"]["token"].as_str().unwrap())["sub"],
        bodo.id
    );
    assert_eq!(antwort["anruf"]["teilnehmer"].as_array().unwrap().len(), 2);

    // Der Fremde kann auch mit der Kennung nichts anfangen.
    let (status, _) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/puls"),
            &fremd.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/entfernen"),
            &fremd.token,
            Some(json!({ "userId": bodo.id })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Bodo (kein Admin) darf Anna nicht entfernen.
    let (status, _) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/entfernen"),
            &bodo.token,
            Some(json!({ "userId": anna.id })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(mitschrift.lock().unwrap().is_empty());

    // Anna (Besitzerin) schaltet Bodo stumm und entfernt ihn.
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/stummschalten"),
            &anna.token,
            Some(json!({ "userId": bodo.id, "trackSid": "TR_abc" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    let (status, antwort) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/entfernen"),
            &anna.token,
            Some(json!({ "userId": bodo.id })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    {
        let aufrufe = mitschrift.lock().unwrap();
        assert_eq!(aufrufe.len(), 2);
        assert_eq!(aufrufe[0].0, "MutePublishedTrack");
        assert_eq!(aufrufe[0].2["track_sid"], "TR_abc");
        assert_eq!(aufrufe[0].2["identity"], bodo.id);
        assert_eq!(aufrufe[1].0, "RemoveParticipant");
        assert_eq!(aufrufe[1].2["room"], format!("chat-{chat}"));
        let admin = pruefen(aufrufe[1].1.trim_start_matches("Bearer "));
        assert_eq!(admin["video"]["roomAdmin"], true);
        assert_eq!(admin["video"]["room"], format!("chat-{chat}"));
    }
    // Entfernt heisst: für diesen Anruf kein neuer Schlüssel.
    let (status, fehler) = probe
        .call("POST", &pfad, &bodo.token, Some(json!({ "video": true })))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{fehler}");
    let (status, _) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/puls"),
            &bodo.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Anna legt auf – niemand mehr da, der Anruf ist vorbei.
    let (status, _) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/verlassen"),
            &anna.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, stand) = probe.call("GET", &pfad, &anna.token, None).await;
    assert_eq!(stand["anruf"], Value::Null);
    let (body, karte): (String, Value) =
        sqlx::query_as("select body, metadata from messages where client_id = $1")
            .bind(format!("gruppenanruf:{anruf_id}"))
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert!(body.starts_with("Gruppen-Videoanruf, 0:0"), "{body}");
    assert!(body.ends_with("2 Teilnehmer"), "{body}");
    assert_eq!(karte["gruppenanruf"]["status"], "beendet");
    assert_eq!(
        karte["gruppenanruf"]["teilnehmer"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // Nach dem Ende: ein neuer Anruf, und Bodo darf wieder hinein.
    let (status, antwort) = probe
        .call("POST", &pfad, &bodo.token, Some(json!({ "video": true })))
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_ne!(antwort["anruf"]["id"], anruf_id.as_str());
}

#[tokio::test(flavor = "multi_thread")]
async fn wer_den_chat_verlaesst_fliegt_beim_naechsten_puls() {
    let mitschrift: Mitschrift = Arc::default();
    let api = nachgeahmtes_livekit(mitschrift.clone()).await;
    let Some(probe) = aufbauen("gruppenanruf-gehen", Some(eingerichtet(&api))).await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let anna = probe.konto("Anna").await;
    let bodo = probe.konto("Bodo").await;
    let chat = probe.gruppe(&anna, &[&bodo]).await;
    let pfad = format!("/conversations/{chat}/gruppenanruf");
    let (_, antwort) = probe
        .call("POST", &pfad, &bodo.token, Some(json!({ "video": true })))
        .await;
    let anruf_id = antwort["anruf"]["id"].as_str().unwrap().to_string();
    let (status, _) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/puls"),
            &bodo.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    sqlx::query("delete from conversation_members where conversation_id = $1 and user_id = $2")
        .bind(Uuid::parse_str(&chat).unwrap())
        .bind(Uuid::parse_str(&bodo.id).unwrap())
        .execute(&probe.state.pool)
        .await
        .unwrap();
    let (status, _) = probe
        .call(
            "POST",
            &format!("/gruppenanrufe/{anruf_id}/puls"),
            &bodo.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let aufrufe = mitschrift.lock().unwrap();
    assert_eq!(aufrufe.len(), 1);
    assert_eq!(aufrufe[0].0, "RemoveParticipant");
    assert_eq!(aufrufe[0].2["identity"], bodo.id);
}

#[tokio::test(flavor = "multi_thread")]
async fn einzelchat_und_verschluesselter_chat() {
    let api = nachgeahmtes_livekit(Arc::default()).await;
    let Some(probe) = aufbauen("gruppenanruf-e2e", Some(eingerichtet(&api))).await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let anna = probe.konto("Anna").await;
    let bodo = probe.konto("Bodo").await;

    // Im Einzelchat gibt es den gewöhnlichen Anruf.
    let (status, direkt) = probe
        .call(
            "POST",
            "/conversations",
            &anna.token,
            Some(json!({ "type": "direct", "memberIds": [bodo.id] })),
        )
        .await;
    assert!(status.is_success(), "{direkt}");
    let (status, _) = probe
        .call(
            "POST",
            &format!(
                "/conversations/{}/gruppenanruf",
                direkt["id"].as_str().unwrap()
            ),
            &anna.token,
            Some(json!({ "video": true })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Verschlüsselter Chat (Epoche 3): Ohne Epoche kein Start, mit Epoche
    // steht sie im Anruf, und wer beitritt, bekommt dieselbe.
    let chat = probe.gruppe(&anna, &[&bodo]).await;
    let chat_id = Uuid::parse_str(&chat).unwrap();
    sqlx::query("insert into e2e_chats (conversation_id, an, epoche) values ($1, true, 3)")
        .bind(chat_id)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    sqlx::query("insert into e2e_epochen (conversation_id, epoche) values ($1, 3)")
        .bind(chat_id)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    let pfad = format!("/conversations/{chat}/gruppenanruf");
    let (status, _) = probe
        .call("POST", &pfad, &anna.token, Some(json!({ "video": true })))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = probe
        .call(
            "POST",
            &pfad,
            &anna.token,
            Some(json!({ "video": true, "e2eEpoche": 9 })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "unbekannte Epoche");
    let (status, antwort) = probe
        .call(
            "POST",
            &pfad,
            &anna.token,
            Some(json!({ "video": true, "e2eEpoche": 3 })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["anruf"]["e2eEpoche"], 3);
    let (status, antwort) = probe
        .call("POST", &pfad, &bodo.token, Some(json!({ "video": true })))
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["anruf"]["e2eEpoche"], 3);
}

/// Wer die Kennung nicht mehr meldet, bliebe sonst einfach im Raum: Entfernt
/// aus dem Chat heisst sofort hinaus, ohne Lebenszeichen seines Geräts.
#[tokio::test(flavor = "multi_thread")]
async fn aus_dem_chat_entfernt_fliegt_sofort_aus_dem_anruf() {
    let mitschrift: Mitschrift = Arc::default();
    let api = nachgeahmtes_livekit(mitschrift.clone()).await;
    let Some(probe) = aufbauen("gruppenanruf-entfernt", Some(eingerichtet(&api))).await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let anna = probe.konto("Anna").await;
    let bodo = probe.konto("Bodo").await;
    let chat = probe.gruppe(&anna, &[&bodo]).await;
    let pfad = format!("/conversations/{chat}/gruppenanruf");
    for wer in [&anna, &bodo] {
        let (status, _) = probe
            .call("POST", &pfad, &wer.token, Some(json!({ "video": true })))
            .await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", bodo.id),
            &anna.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    {
        let aufrufe = mitschrift.lock().unwrap();
        assert_eq!(aufrufe.len(), 1);
        assert_eq!(aufrufe[0].0, "RemoveParticipant");
        assert_eq!(aufrufe[0].2["identity"], bodo.id);
    }
    let (_, stand) = probe.call("GET", &pfad, &anna.token, None).await;
    assert_eq!(stand["anruf"]["teilnehmer"].as_array().unwrap().len(), 1);

    // Er verbindet sich mit seinem noch gültigen Schlüssel neu – der Abgleich
    // findet ihn. Anna bleibt.
    mitschrift.lock().unwrap().clear();
    for wer in [&anna, &bodo] {
        mitschrift
            .lock()
            .unwrap()
            .push(("ImRaum".into(), String::new(), json!(wer.id)));
    }
    initiative_api::services::gruppenanrufe::abgleichen(&probe.state).await;
    let hinaus: Vec<Value> = mitschrift
        .lock()
        .unwrap()
        .iter()
        .filter(|(art, _, body)| {
            art == "RemoveParticipant" && body["room"] == format!("chat-{chat}").as_str()
        })
        .map(|(_, _, body)| body["identity"].clone())
        .collect();
    assert_eq!(hinaus, vec![json!(bodo.id)]);
}
