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
    // Der Raum gehört dem Anruf, nicht dem Chat.
    assert_eq!(antwort["zugang"]["raum"], format!("anruf-{anruf_id}"));
    let claims = pruefen(antwort["zugang"]["token"].as_str().unwrap());
    assert_eq!(claims["iss"], SCHLUESSEL);
    assert_eq!(claims["sub"], anna.id);
    assert_eq!(claims["name"], "Anna");
    assert_eq!(claims["video"]["room"], format!("anruf-{anruf_id}"));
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
        assert_eq!(aufrufe[1].2["room"], format!("anruf-{anruf_id}"));
        let admin = pruefen(aufrufe[1].1.trim_start_matches("Bearer "));
        assert_eq!(admin["video"]["roomAdmin"], true);
        assert_eq!(admin["video"]["room"], format!("anruf-{anruf_id}"));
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
    let (_, stand) = probe.call("GET", &pfad, &anna.token, None).await;
    let anruf_id = stand["anruf"]["id"].as_str().unwrap().to_string();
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
            art == "RemoveParticipant" && body["room"] == format!("anruf-{anruf_id}").as_str()
        })
        .map(|(_, _, body)| body["identity"].clone())
        .collect();
    assert_eq!(hinaus, vec![json!(bodo.id)]);
}

/* ---------- Klingeln und Konferenz (`services::konferenz`) ------------------- */

use initiative_api::dto::PushPayload;
use initiative_api::services::{anrufe, gruppenanrufe, konferenz};

type Pushes = Arc<Mutex<Vec<(Uuid, PushPayload)>>>;

/// Hört die Ereignisse einer Person mit.
struct Leitung {
    empfang: tokio::sync::mpsc::Receiver<String>,
}

impl Leitung {
    fn neu(p: &Probe, wer: &Konto) -> Self {
        let (_, ausgang, _) = p.state.hub.register(wer.uuid());
        Self {
            empfang: ausgang.empfang,
        }
    }

    fn alle(&mut self) -> Vec<(String, Value)> {
        let mut liste = Vec::new();
        while let Ok(rahmen) = self.empfang.try_recv() {
            let wert: Value = serde_json::from_str(&rahmen).unwrap();
            liste.push((
                wert["type"].as_str().unwrap_or_default().to_string(),
                wert["payload"].clone(),
            ));
        }
        liste
    }

    fn nur(&mut self, typ: &str) -> Vec<Value> {
        self.alle()
            .into_iter()
            .filter(|(t, _)| t == typ)
            .map(|(_, w)| w)
            .collect()
    }
}

impl Konto {
    fn uuid(&self) -> Uuid {
        Uuid::parse_str(&self.id).unwrap()
    }
}

async fn ruhe() {
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
}

/// Klingelnde Mitteilungen je Person seit dem letzten Mal.
fn klingeln(pushes: &Pushes, wer: &Konto) -> usize {
    let mut liste = pushes.lock().unwrap();
    let vorher = liste.len();
    liste.retain(|(id, p)| !(*id == wer.uuid() && (p.kind == "gruppenanruf" || p.kind == "anruf")));
    vorher - liste.len()
}

impl Probe {
    async fn ok(&self, methode: &str, uri: &str, wer: &Konto, body: Option<Value>) -> Value {
        let (status, antwort) = self.call(methode, uri, &wer.token, body).await;
        assert!(status.is_success(), "{methode} {uri}: {status} {antwort}");
        antwort
    }

    async fn status(
        &self,
        methode: &str,
        uri: &str,
        wer: &Konto,
        body: Option<Value>,
    ) -> StatusCode {
        self.call(methode, uri, &wer.token, body).await.0
    }

    /// Der nächste Takt dieses Anrufs ist fällig. Nur dieses: Die Tests laufen
    /// gleichzeitig in derselben Datenbank – wie mehrere API-Prozesse.
    async fn takt_um(&self, anruf: Uuid) {
        for (tabelle, spalte) in [("gruppenanruf_einladungen", "anruf_id"), ("anrufe", "id")] {
            sqlx::query(&format!(
                "update {tabelle} set naechster_push_at = now() - interval '1 second'
                  where {spalte} = $1"
            ))
            .bind(anruf)
            .execute(&self.state.pool)
            .await
            .unwrap();
        }
    }

    async fn direkt(&self, a: &Konto, b: &Konto) -> String {
        let chat = self
            .ok(
                "POST",
                "/conversations",
                a,
                Some(json!({ "type": "direct", "memberIds": [b.id] })),
            )
            .await;
        chat["id"].as_str().unwrap().to_string()
    }

    /// Ein verbundener Anruf zu zweit.
    async fn telefonat(&self, a: &Konto, b: &Konto, chat: &str) -> Uuid {
        let anruf = Uuid::now_v7();
        anrufe::ereignis(
            &self.state,
            a.uuid(),
            Uuid::now_v7(),
            "anruf.angebot",
            &json!({ "anrufId": anruf, "conversationId": chat, "video": false, "sdp": "v=0 a" }),
        )
        .await
        .unwrap();
        anrufe::ereignis(
            &self.state,
            b.uuid(),
            Uuid::now_v7(),
            "anruf.antwort",
            &json!({ "anrufId": anruf, "sdp": "v=0 b" }),
        )
        .await
        .unwrap();
        assert_eq!(self.anruf_status(anruf).await, "verbunden");
        anruf
    }

    async fn anruf_status(&self, anruf: Uuid) -> String {
        sqlx::query_scalar("select status from anrufe where id = $1")
            .bind(anruf)
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }

    async fn laeuft(&self, anruf: &str) -> bool {
        sqlx::query_scalar("select beendet_at is null from gruppenanrufe where id = $1")
            .bind(Uuid::parse_str(anruf).unwrap())
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }

    async fn einladung(&self, anruf: &str, wer: &Konto) -> Option<String> {
        sqlx::query_scalar(
            "select status from gruppenanruf_einladungen where anruf_id = $1 and user_id = $2",
        )
        .bind(Uuid::parse_str(anruf).unwrap())
        .bind(wer.uuid())
        .fetch_optional(&self.state.pool)
        .await
        .unwrap()
    }

    /// Anna und Bodo telefonieren, Anna holt `dazu`; beide ziehen um.
    async fn konferenz(&self, a: &Konto, b: &Konto, dazu: &[&Konto]) -> (Uuid, String, String) {
        let chat = self.direkt(a, b).await;
        let anruf = self.telefonat(a, b, &chat).await;
        let ids: Vec<&str> = dazu.iter().map(|k| k.id.as_str()).collect();
        let konferenz = Uuid::now_v7().to_string();
        let antwort = self
            .ok(
                "POST",
                &format!("/anrufe/{anruf}/konferenz"),
                a,
                Some(json!({ "konferenzId": konferenz, "personen": ids })),
            )
            .await;
        assert_eq!(antwort["anruf"]["id"], konferenz.as_str());
        for wer in [a, b] {
            self.ok(
                "POST",
                &format!("/gruppenanrufe/{konferenz}/annehmen"),
                wer,
                None,
            )
            .await;
        }
        self.ok("POST", &format!("/anrufe/{anruf}/umgezogen"), a, None)
            .await;
        (anruf, konferenz, chat)
    }
}

/// Eine Probe mit nachgeahmtem Medienserver und mitgeschnittenen Pushes.
async fn klingelprobe(name: &str) -> Option<(Probe, Pushes, Mitschrift)> {
    let mitschrift: Mitschrift = Arc::default();
    let api = nachgeahmtes_livekit(mitschrift.clone()).await;
    let probe = aufbauen(name, Some(eingerichtet(&api))).await?;
    let pushes = probe.state.push.mitschneiden();
    Some((probe, pushes, mitschrift))
}

macro_rules! klingelprobe {
    ($name:expr) => {
        match klingelprobe($name).await {
            Some(teile) => teile,
            None => {
                eprintln!("übersprungen: keine Datenbank");
                return;
            }
        }
    };
}

#[tokio::test(flavor = "multi_thread")]
async fn gruppenanruf_klingelt_wiederholt_und_hoert_je_person_auf() {
    let (p, pushes, _) = klingelprobe!("klingeln-gruppe");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let cleo = p.konto("Cleo").await;
    let stumm = p.konto("Stumm").await;
    let aus = p.konto("Aus").await;
    let chat = p.gruppe(&anna, &[&bodo, &cleo, &stumm, &aus]).await;
    let chat_id = Uuid::parse_str(&chat).unwrap();
    sqlx::query(
        "update conversation_members set muted_until = now() + interval '1 day'
          where conversation_id = $1 and user_id = $2",
    )
    .bind(chat_id)
    .bind(stumm.uuid())
    .execute(&p.state.pool)
    .await
    .unwrap();
    sqlx::query(
        "update users set settings = settings || '{\"notifications\":{\"push\":false}}' where id = $1",
    )
    .bind(aus.uuid())
    .execute(&p.state.pool)
    .await
    .unwrap();
    let mut leitung_bodo = Leitung::neu(&p, &bodo);
    let mut leitung_anna = Leitung::neu(&p, &anna);
    let mut leitung_stumm = Leitung::neu(&p, &stumm);

    let antwort = p
        .ok(
            "POST",
            &format!("/conversations/{chat}/gruppenanruf"),
            &anna,
            Some(json!({ "video": true })),
        )
        .await;
    let anruf = antwort["anruf"]["id"].as_str().unwrap().to_string();
    let anruf_id = Uuid::parse_str(&anruf).unwrap();
    ruhe().await;
    let klingelt = leitung_bodo.nur("gruppenanruf.klingelt");
    assert_eq!(klingelt.len(), 1, "{klingelt:?}");
    assert_eq!(klingelt[0]["anruf"]["anrufId"], anruf.as_str());
    assert_eq!(klingelt[0]["anruf"]["vonName"], "Anna");
    assert!(leitung_anna.nur("gruppenanruf.klingelt").is_empty());
    assert!(leitung_stumm.nur("gruppenanruf.klingelt").is_empty());
    assert_eq!(klingeln(&pushes, &bodo), 1);
    assert_eq!(klingeln(&pushes, &cleo), 1);
    assert_eq!(klingeln(&pushes, &anna), 0, "nicht bei der Anruferin");
    assert_eq!(klingeln(&pushes, &stumm), 0, "stummer Chat");
    assert_eq!(klingeln(&pushes, &aus), 0, "Push aus");

    // Vor dem Takt passiert nichts, danach genau einmal – auch wenn mehrere
    // API-Prozesse gleichzeitig nachsehen.
    konferenz::klingeln_wiederholen(&p.state, Some(anruf_id)).await;
    ruhe().await;
    assert_eq!(klingeln(&pushes, &bodo), 0);
    p.takt_um(anruf_id).await;
    tokio::join!(
        konferenz::klingeln_wiederholen(&p.state, Some(anruf_id)),
        konferenz::klingeln_wiederholen(&p.state, Some(anruf_id)),
        konferenz::klingeln_wiederholen(&p.state, Some(anruf_id)),
    );
    ruhe().await;
    assert_eq!(klingeln(&pushes, &bodo), 1, "ein Takt, eine Mitteilung");
    assert_eq!(klingeln(&pushes, &cleo), 1);
    assert_eq!(klingeln(&pushes, &stumm) + klingeln(&pushes, &aus), 0);

    // Bodo lehnt ab: bei ihm Ruhe, bei Cleo klingelt es weiter.
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{anruf}/ablehnen"),
        &bodo,
        None,
    )
    .await;
    assert_eq!(leitung_bodo.nur("gruppenanruf.klingelt_aus").len(), 1);
    p.takt_um(anruf_id).await;
    konferenz::klingeln_wiederholen(&p.state, Some(anruf_id)).await;
    ruhe().await;
    assert_eq!(klingeln(&pushes, &bodo), 0);
    assert_eq!(klingeln(&pushes, &cleo), 1);
    // Seine Geräte bekommen „vorbei“ mit demselben Tag.
    assert!(pushes
        .lock()
        .unwrap()
        .iter()
        .any(|(id, m)| *id == bodo.uuid()
            && m.kind == "anruf-ende"
            && m.tag.as_deref() == Some(format!("gruppenanruf:{anruf}").as_str())));

    // Cleo schaltet währenddessen stumm: sofort Ruhe.
    sqlx::query(
        "update conversation_members set notify_level = 'aus'
          where conversation_id = $1 and user_id = $2",
    )
    .bind(chat_id)
    .bind(cleo.uuid())
    .execute(&p.state.pool)
    .await
    .unwrap();
    p.takt_um(anruf_id).await;
    konferenz::klingeln_wiederholen(&p.state, Some(anruf_id)).await;
    ruhe().await;
    assert_eq!(klingeln(&pushes, &cleo), 0);
    sqlx::query(
        "update conversation_members set notify_level = 'alle'
          where conversation_id = $1 and user_id = $2",
    )
    .bind(chat_id)
    .bind(cleo.uuid())
    .execute(&p.state.pool)
    .await
    .unwrap();

    // Cleo tritt bei: niemand mehr, bei dem es klingelt.
    p.ok(
        "POST",
        &format!("/conversations/{chat}/gruppenanruf"),
        &cleo,
        Some(json!({ "video": true })),
    )
    .await;
    p.takt_um(anruf_id).await;
    konferenz::klingeln_wiederholen(&p.state, Some(anruf_id)).await;
    ruhe().await;
    assert_eq!(klingeln(&pushes, &cleo), 0);

    // Wer abgelehnt hat, hat nichts verpasst.
    for wer in [&anna, &cleo] {
        p.ok(
            "POST",
            &format!("/gruppenanrufe/{anruf}/verlassen"),
            wer,
            None,
        )
        .await;
    }
    assert!(!p.laeuft(&anruf).await);
    ruhe().await;
    assert!(!pushes
        .lock()
        .unwrap()
        .iter()
        .any(|(id, m)| *id == bodo.uuid() && m.kind == "gruppenanruf-ende"));
}

/// Der Takt läuft von selbst (echte zehn Sekunden) und endet mit dem Anruf.
#[tokio::test(flavor = "multi_thread")]
async fn der_takt_laeuft_von_selbst_und_endet_mit_dem_anruf() {
    let (p, pushes, _) = klingelprobe!("klingeln-takt");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let cleo = p.konto("Cleo").await;
    let chat = p.gruppe(&anna, &[&bodo]).await;
    let direkt = p.direkt(&cleo, &bodo).await;
    let antwort = p
        .ok(
            "POST",
            &format!("/conversations/{chat}/gruppenanruf"),
            &anna,
            Some(json!({ "video": false })),
        )
        .await;
    let gruppe = antwort["anruf"]["id"].as_str().unwrap().to_string();
    let einzeln = Uuid::now_v7();
    anrufe::ereignis(
        &p.state,
        cleo.uuid(),
        Uuid::now_v7(),
        "anruf.angebot",
        &json!({ "anrufId": einzeln, "conversationId": direkt, "video": false, "sdp": "v=0" }),
    )
    .await
    .unwrap();
    ruhe().await;
    assert_eq!(klingeln(&pushes, &bodo), 2, "je Anruf eine");
    tokio::time::sleep(std::time::Duration::from_millis(10_600)).await;
    assert_eq!(
        klingeln(&pushes, &bodo),
        2,
        "nach zehn Sekunden noch einmal"
    );

    // Wer die App jetzt öffnet, erfährt von beiden; der Anrufer von keinem.
    let liste = p.ok("GET", "/gruppenanrufe/klingelt", &bodo, None).await;
    assert_eq!(liste["anrufe"][0]["anrufId"], gruppe.as_str());
    assert_eq!(liste["einzeln"], einzeln.to_string());
    let liste = p.ok("GET", "/gruppenanrufe/klingelt", &cleo, None).await;
    assert_eq!(liste["einzeln"], Value::Null);

    // Cleo legt auf, Anna auch.
    anrufe::ereignis(
        &p.state,
        cleo.uuid(),
        Uuid::now_v7(),
        "anruf.ende",
        &json!({ "anrufId": einzeln }),
    )
    .await
    .unwrap();
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{gruppe}/verlassen"),
        &anna,
        None,
    )
    .await;
    tokio::time::sleep(std::time::Duration::from_millis(10_600)).await;
    assert_eq!(klingeln(&pushes, &bodo), 0);
    let liste = p.ok("GET", "/gruppenanrufe/klingelt", &bodo, None).await;
    assert_eq!(liste, json!({ "anrufe": [], "einzeln": null }));
}

#[tokio::test(flavor = "multi_thread")]
async fn anruf_zu_zweit_klingelt_wiederholt_ausser_stumm() {
    let (p, pushes, _) = klingelprobe!("klingeln-zweit");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let chat = p.direkt(&anna, &bodo).await;
    let anruf = Uuid::now_v7();
    anrufe::ereignis(
        &p.state,
        anna.uuid(),
        Uuid::now_v7(),
        "anruf.angebot",
        &json!({ "anrufId": anruf, "conversationId": chat, "video": false, "sdp": "v=0" }),
    )
    .await
    .unwrap();
    ruhe().await;
    assert_eq!(klingeln(&pushes, &bodo), 1);
    p.takt_um(anruf).await;
    tokio::join!(
        anrufe::wiederholen(&p.state, Some(anruf)),
        anrufe::wiederholen(&p.state, Some(anruf)),
    );
    ruhe().await;
    assert_eq!(klingeln(&pushes, &bodo), 1);

    // Stummgeschaltet: keine Wiederholung.
    let stumm = "update conversation_members set muted_until = now() + $3::interval
                  where conversation_id = $1 and user_id = $2";
    for (dauer, erwartet) in [("1 hour", 0), ("-1 hour", 1)] {
        sqlx::query(stumm)
            .bind(Uuid::parse_str(&chat).unwrap())
            .bind(bodo.uuid())
            .bind(
                sqlx::postgres::types::PgInterval::try_from(std::time::Duration::from_secs(3600))
                    .map(|mut i| {
                        if dauer.starts_with('-') {
                            i.microseconds = -i.microseconds;
                        }
                        i
                    })
                    .unwrap(),
            )
            .execute(&p.state.pool)
            .await
            .unwrap();
        p.takt_um(anruf).await;
        anrufe::wiederholen(&p.state, Some(anruf)).await;
        ruhe().await;
        assert_eq!(klingeln(&pushes, &bodo), erwartet, "{dauer}");
    }

    // Ablehnen aus der Mitteilung: Nachweis nötig, danach Ruhe.
    let nachweis = p.state.push.anruf_nachweis(bodo.uuid(), anruf);
    let frage = |person: &Konto, nachweis: &str| json!({ "person": person.id, "anruf": anruf, "nachweis": nachweis });
    let (status, _) = p
        .call("POST", "/push/klingelt", "", Some(frage(&anna, &nachweis)))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, noch) = p
        .call("POST", "/push/klingelt", "", Some(frage(&bodo, &nachweis)))
        .await;
    assert_eq!((status, &noch["klingelt"]), (StatusCode::OK, &json!(true)));
    let (status, _) = p
        .call("POST", "/push/ablehnen", "", Some(frage(&bodo, "falsch")))
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(p.anruf_status(anruf).await, "klingelt");
    let (status, _) = p
        .call("POST", "/push/ablehnen", "", Some(frage(&bodo, &nachweis)))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(p.anruf_status(anruf).await, "abgelehnt");
    let (_, noch) = p
        .call("POST", "/push/klingelt", "", Some(frage(&bodo, &nachweis)))
        .await;
    assert_eq!(noch["klingelt"], false);
    p.takt_um(anruf).await;
    anrufe::wiederholen(&p.state, Some(anruf)).await;
    ruhe().await;
    assert_eq!(klingeln(&pushes, &bodo), 0);

    // Ein angenommenes Gespräch beendet der Nachweis nicht.
    let anruf = p.telefonat(&anna, &bodo, &chat).await;
    let nachweis = p.state.push.anruf_nachweis(bodo.uuid(), anruf);
    let (status, _) = p
        .call(
            "POST",
            "/push/ablehnen",
            "",
            Some(json!({ "person": bodo.id, "anruf": anruf, "nachweis": nachweis })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(p.anruf_status(anruf).await, "verbunden");
}

/// Kurz aufbewahrt, eigenes Thema, Nachweis im Körper.
#[tokio::test(flavor = "multi_thread")]
async fn klingel_mitteilung_verfaellt_schnell() {
    let (p, _, _) = klingelprobe!("klingeln-ttl");
    let bodo = p.konto("Bodo").await;
    let anruf = Uuid::now_v7();
    let mut mitteilung = PushPayload {
        title: "Anruf von Anna".into(),
        body: "Sprachanruf – tippen zum Annehmen".into(),
        tag: Some(format!("gruppenanruf:{anruf}")),
        url: "/chats".into(),
        conversation_id: None,
        message_id: None,
        kind: "gruppenanruf".into(),
    };
    assert_eq!(initiative_api::push::ttl(&mitteilung), 15);
    let fassungen = p
        .state
        .push
        .fassungen(&p.state.pool, &mitteilung, &[bodo.uuid()])
        .await
        .unwrap();
    let koerper: Value = serde_json::from_slice(&p.state.push.koerper_fuer(
        &fassungen,
        &mitteilung,
        bodo.uuid(),
        Uuid::new_v4(),
    ))
    .unwrap();
    assert_eq!(koerper["klingeln"]["anruf"], anruf.to_string());
    assert!(p.state.push.anruf_nachweis_gilt(
        bodo.uuid(),
        anruf,
        koerper["klingeln"]["nachweis"].as_str().unwrap()
    ));
    mitteilung.kind = "gruppenanruf-ende".into();
    assert_eq!(initiative_api::push::ttl(&mitteilung), 43_200);
}

#[tokio::test(flavor = "multi_thread")]
async fn gast_kommt_nur_in_diesen_einen_anruf() {
    let (p, pushes, mitschrift) = klingelprobe!("konferenz-gast");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let gast = p.konto("Gast").await;
    let fremd = p.konto("Fremd").await;
    let mut leitung_bodo = Leitung::neu(&p, &bodo);
    let mut leitung_gast = Leitung::neu(&p, &gast);
    let mut leitung_fremd = Leitung::neu(&p, &fremd);

    let (anruf, konferenz, chat) = p.konferenz(&anna, &bodo, &[&gast]).await;
    ruhe().await;
    let umzug = leitung_bodo.nur("anruf.konferenz");
    assert_eq!(umzug.len(), 1);
    assert_eq!(umzug[0]["konferenzId"], konferenz.as_str());
    assert_eq!(p.anruf_status(anruf).await, "beendet");

    // Es klingelt beim Gast – ohne ein Wort über den Chat.
    let klingelt = leitung_gast.nur("gruppenanruf.klingelt");
    assert_eq!(klingelt.len(), 1);
    assert_eq!(klingelt[0]["anruf"]["conversationId"], Value::Null);
    assert_eq!(klingelt[0]["anruf"]["titel"], Value::Null);
    let push = pushes
        .lock()
        .unwrap()
        .iter()
        .find(|(id, m)| *id == gast.uuid() && m.kind == "anruf")
        .cloned()
        .unwrap()
        .1;
    assert_eq!(push.title, "Anruf von Anna");
    assert_eq!(push.conversation_id, None);
    assert!(!push.url.contains(&chat), "{}", push.url);
    let liste = p.ok("GET", "/gruppenanrufe/klingelt", &gast, None).await;
    assert_eq!(liste["anrufe"][0]["anrufId"], konferenz.as_str());
    assert!(!liste.to_string().contains(&chat));

    // Fremde: nichts. Weder annehmen noch Schlüssel noch einladen.
    for (methode, was, body) in [
        ("POST", "annehmen", None),
        ("POST", "puls", None),
        ("POST", "verlassen", None),
        ("GET", "schluessel", None),
        ("POST", "einladen", Some(json!({ "personen": [fremd.id] }))),
    ] {
        assert_eq!(
            p.status(
                methode,
                &format!("/gruppenanrufe/{konferenz}/{was}"),
                &fremd,
                body
            )
            .await,
            StatusCode::NOT_FOUND,
            "{was}"
        );
    }

    // Der Gast nimmt an: Zugang zu genau diesem Raum.
    let antwort = p
        .ok(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/annehmen"),
            &gast,
            None,
        )
        .await;
    assert_eq!(antwort["gast"], true);
    assert_eq!(antwort["anruf"]["conversationId"], Value::Null);
    assert!(!antwort.to_string().contains(&chat));
    let claims = pruefen(antwort["zugang"]["token"].as_str().unwrap());
    assert_eq!(claims["video"]["room"], format!("anruf-{konferenz}"));
    let puls = p
        .ok(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/puls"),
            &gast,
            None,
        )
        .await;
    assert!(!puls.to_string().contains(&chat));

    // Und sonst: kein Chat, keine Nachrichten, Mitglieder, Dateien.
    for (methode, pfad) in [
        ("GET", format!("/conversations/{chat}")),
        ("GET", format!("/conversations/{chat}/messages")),
        ("GET", format!("/conversations/{chat}/anhaenge?art=medien")),
        ("GET", format!("/conversations/{chat}/gruppenanruf")),
        ("GET", format!("/anrufe/{anruf}")),
        ("POST", format!("/anrufe/{anruf}/umgezogen")),
    ] {
        let status = p.status(methode, &pfad, &gast, None).await;
        assert!(
            status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
            "{pfad}: {status}"
        );
    }
    let status = p
        .status(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &gast,
            Some(json!({ "type": "text", "body": "x" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let mitglied: bool = sqlx::query_scalar(
        "select exists (select 1 from conversation_members where conversation_id = $1 and user_id = $2)",
    )
    .bind(Uuid::parse_str(&chat).unwrap())
    .bind(gast.uuid())
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert!(!mitglied);
    // Ein Gast holt niemanden dazu.
    assert_eq!(
        p.status(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/einladen"),
            &gast,
            Some(json!({ "personen": [fremd.id] })),
        )
        .await,
        StatusCode::FORBIDDEN
    );
    // Niemand beendet für alle.
    assert_eq!(
        p.status(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/beenden"),
            &anna,
            None
        )
        .await,
        StatusCode::FORBIDDEN
    );

    // Eine Nachricht im Chat erreicht den Gast nicht, und kein Ereignis verrät
    // ihn. Fremde hören gar nichts.
    p.ok(
        "POST",
        &format!("/conversations/{chat}/messages"),
        &anna,
        Some(json!({ "type": "text", "body": "geheim" })),
    )
    .await;
    ruhe().await;
    for (typ, wert) in leitung_gast.alle() {
        assert!(typ.starts_with("gruppenanruf."), "{typ}");
        assert!(!wert.to_string().contains(&chat), "{typ}: {wert}");
    }
    assert!(leitung_fremd.alle().is_empty());

    // Der Abgleich wirft den Gast nicht hinaus, einen Fremden schon.
    mitschrift.lock().unwrap().clear();
    for wer in [&gast, &fremd] {
        mitschrift
            .lock()
            .unwrap()
            .push(("ImRaum".into(), String::new(), json!(wer.id)));
    }
    gruppenanrufe::abgleichen(&p.state).await;
    let raum = format!("anruf-{konferenz}");
    let hinaus: Vec<Value> = mitschrift
        .lock()
        .unwrap()
        .iter()
        .filter(|(art, _, b)| art == "RemoveParticipant" && b["room"] == raum.as_str())
        .map(|(_, _, b)| b["identity"].clone())
        .collect();
    assert_eq!(hinaus, vec![json!(fremd.id)]);

    // Der Gast legt auf: Das Gespräch geht weiter, er kommt nicht zurück.
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/verlassen"),
        &gast,
        None,
    )
    .await;
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/verlassen"),
        &gast,
        None,
    )
    .await;
    assert!(p.laeuft(&konferenz).await);
    assert_eq!(
        p.status(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/annehmen"),
            &gast,
            None
        )
        .await,
        StatusCode::GONE
    );
    assert_eq!(
        p.status(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/puls"),
            &gast,
            None
        )
        .await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn auflegen_verlaesst_nur_und_die_konferenz_endet_unter_zwei() {
    let (p, pushes, mitschrift) = klingelprobe!("konferenz-ende");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let cleo = p.konto("Cleo").await;
    let dora = p.konto("Dora").await;
    let (_, konferenz, chat) = p.konferenz(&anna, &bodo, &[&cleo, &dora]).await;
    let gehen = |wer| {
        let p = &p;
        let pfad = format!("/gruppenanrufe/{konferenz}/verlassen");
        async move { p.ok("POST", &pfad, wer, None).await }
    };
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/annehmen"),
        &cleo,
        None,
    )
    .await;
    // Die Anruferin geht: Bodo und Cleo sprechen weiter.
    gehen(&anna).await;
    assert!(p.laeuft(&konferenz).await);
    // Bodo geht: Cleo ist allein, aber bei Dora klingelt es noch.
    gehen(&bodo).await;
    assert!(p.laeuft(&konferenz).await);
    // Dora lehnt ab: vorbei. Cleo bleibt nicht im Raum stehen.
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/ablehnen"),
        &dora,
        None,
    )
    .await;
    assert!(!p.laeuft(&konferenz).await);
    assert!(mitschrift
        .lock()
        .unwrap()
        .iter()
        .any(|(art, _, _)| art == "DeleteRoom"));
    let karte: Value = sqlx::query_scalar("select metadata from messages where client_id = $1")
        .bind(format!("gruppenanruf:{konferenz}"))
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(karte["gruppenanruf"]["status"], "beendet");
    assert_eq!(karte["gruppenanruf"]["konferenz"], true);
    assert_eq!(karte["gruppenanruf"]["gaeste"][0]["name"], "Cleo");
    // Anna, Bodo und Cleo waren dabei – nichts verpasst.
    ruhe().await;
    assert!(!pushes
        .lock()
        .unwrap()
        .iter()
        .any(|(_, m)| m.kind == "gruppenanruf-ende" || m.kind == "anruf-verpasst"));

    // Nicht abgehoben: verpasst, und wer allein übrig ist, legt damit auf.
    let anruf = p.telefonat(&anna, &bodo, &chat).await;
    let konferenz = Uuid::now_v7().to_string();
    p.ok(
        "POST",
        &format!("/anrufe/{anruf}/konferenz"),
        &anna,
        Some(json!({ "konferenzId": konferenz, "personen": [cleo.id] })),
    )
    .await;
    for wer in [&anna, &bodo] {
        p.ok(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/annehmen"),
            wer,
            None,
        )
        .await;
    }
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/verlassen"),
        &bodo,
        None,
    )
    .await;
    assert!(p.laeuft(&konferenz).await);
    sqlx::query(
        "update gruppenanruf_einladungen set klingelt_bis = now()
          where status = 'klingelt' and anruf_id = $1",
    )
    .bind(Uuid::parse_str(&konferenz).unwrap())
    .execute(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(
        p.status(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/annehmen"),
            &cleo,
            None
        )
        .await,
        StatusCode::GONE,
        "zu spät"
    );
    konferenz::klingeln_ablaufen(&p.state, Some(Uuid::parse_str(&konferenz).unwrap())).await;
    assert!(!p.laeuft(&konferenz).await);
    assert_eq!(
        p.einladung(&konferenz, &cleo).await.as_deref(),
        Some("verpasst")
    );
    ruhe().await;
    assert_eq!(
        pushes
            .lock()
            .unwrap()
            .iter()
            .filter(|(id, m)| *id == cleo.uuid() && m.kind == "anruf-verpasst")
            .count(),
        1
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn gewoehnlicher_gruppenanruf_laeuft_mit_einer_person_weiter() {
    let (p, _, _) = klingelprobe!("gruppe-bleibt");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let gast = p.konto("Gast").await;
    let chat = p.gruppe(&anna, &[&bodo]).await;
    let pfad = format!("/conversations/{chat}/gruppenanruf");
    let antwort = p
        .ok("POST", &pfad, &anna, Some(json!({ "video": false })))
        .await;
    let anruf = antwort["anruf"]["id"].as_str().unwrap().to_string();
    // Auch hier lässt sich jemand dazuholen; Bodo (nicht dabei) darf es nicht.
    let dazu = Some(json!({ "personen": [gast.id] }));
    let einladen = format!("/gruppenanrufe/{anruf}/einladen");
    assert_eq!(
        p.status("POST", &einladen, &bodo, dazu.clone()).await,
        StatusCode::FORBIDDEN
    );
    let stand = p.ok("POST", &einladen, &anna, dazu).await;
    assert_eq!(stand["anruf"]["klingelt"][0]["name"], "Gast");
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{anruf}/annehmen"),
        &gast,
        None,
    )
    .await;
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{anruf}/verlassen"),
        &gast,
        None,
    )
    .await;
    assert!(p.laeuft(&anruf).await, "Anna wartet allein weiter");
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{anruf}/verlassen"),
        &anna,
        None,
    )
    .await;
    assert!(!p.laeuft(&anruf).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn sperren_und_fehlende_einrichtung() {
    let (p, _, _) = klingelprobe!("konferenz-sperren");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let gast = p.konto("Gast").await;
    let boese = p.konto("Boese").await;
    // Einmal Anna, einmal der andere im Gespräch: beides zählt.
    for (wer, wen) in [(&boese, &anna), (&bodo, &gast)] {
        sqlx::query("insert into user_blocks (blocker_id, blocked_id) values ($1, $2)")
            .bind(wer.uuid())
            .bind(wen.uuid())
            .execute(&p.state.pool)
            .await
            .unwrap();
    }
    let chat = p.direkt(&anna, &bodo).await;
    let anruf = p.telefonat(&anna, &bodo, &chat).await;
    let pfad = format!("/anrufe/{anruf}/konferenz");
    for person in [
        boese.id.clone(),
        gast.id.clone(),
        Uuid::now_v7().to_string(),
    ] {
        let (status, fehler) = p
            .call(
                "POST",
                &pfad,
                &anna.token,
                Some(json!({ "konferenzId": Uuid::now_v7(), "personen": [person] })),
            )
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{fehler}");
        assert_eq!(
            fehler["error"]["message"], "Diese Person kannst du nicht dazuholen.",
            "der Grund verrät nichts"
        );
    }
    // Nur ihr beide – und allein ist es keine Konferenz.
    assert_eq!(
        p.status(
            "POST",
            &pfad,
            &anna,
            Some(json!({ "konferenzId": Uuid::now_v7(), "personen": [bodo.id] })),
        )
        .await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        p.anruf_status(anruf).await,
        "verbunden",
        "der Anruf überlebt"
    );
    let ice = p.ok("GET", "/anrufe/ice", &anna, None).await;
    assert_eq!(ice["konferenz"], true);

    let Some(ohne) = aufbauen("konferenz-aus", None).await else {
        return;
    };
    let anna = ohne.konto("Anna").await;
    let bodo = ohne.konto("Bodo").await;
    let cleo = ohne.konto("Cleo").await;
    let chat = ohne.direkt(&anna, &bodo).await;
    let anruf = ohne.telefonat(&anna, &bodo, &chat).await;
    let (status, fehler) = ohne
        .call(
            "POST",
            &format!("/anrufe/{anruf}/konferenz"),
            &anna.token,
            Some(json!({ "konferenzId": Uuid::now_v7(), "personen": [cleo.id] })),
        )
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{fehler}");
    let ice = ohne.ok("GET", "/anrufe/ice", &anna, None).await;
    assert_eq!(ice["konferenz"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn gleichzeitiges_dazuholen_ergibt_eine_konferenz() {
    let (p, pushes, _) = klingelprobe!("konferenz-rennen");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let cleo = p.konto("Cleo").await;
    let dora = p.konto("Dora").await;
    let chat = p.direkt(&anna, &bodo).await;
    let anruf = p.telefonat(&anna, &bodo, &chat).await;
    let pfad = format!("/anrufe/{anruf}/konferenz");
    let body =
        |personen: Vec<&str>| Some(json!({ "konferenzId": Uuid::now_v7(), "personen": personen }));
    let (eins, zwei) = tokio::join!(
        p.call("POST", &pfad, &anna.token, body(vec![&cleo.id, &dora.id])),
        p.call("POST", &pfad, &bodo.token, body(vec![&dora.id, &cleo.id])),
    );
    assert_eq!(eins.0, StatusCode::OK, "{}", eins.1);
    assert_eq!(zwei.0, StatusCode::OK, "{}", zwei.1);
    assert_eq!(
        eins.1["anruf"]["id"], zwei.1["anruf"]["id"],
        "EINE Konferenz"
    );
    let konferenz = eins.1["anruf"]["id"].as_str().unwrap().to_string();
    ruhe().await;
    assert_eq!(klingeln(&pushes, &cleo), 1, "es klingelt einmal");
    assert_eq!(klingeln(&pushes, &dora), 1);

    for wer in [&anna, &bodo, &cleo] {
        p.ok(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/annehmen"),
            wer,
            None,
        )
        .await;
    }
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/ablehnen"),
        &dora,
        None,
    )
    .await;
    // Zwei legen im selben Augenblick auf: Der Anruf endet genau einmal.
    let weg = format!("/gruppenanrufe/{konferenz}/verlassen");
    let (a, b, c) = tokio::join!(
        p.call("POST", &weg, &anna.token, None),
        p.call("POST", &weg, &bodo.token, None),
        gruppenanrufe::abschliessen_wenn_leer(&p.state, Uuid::parse_str(&konferenz).unwrap()),
    );
    assert_eq!((a.0, b.0), (StatusCode::OK, StatusCode::OK));
    c.unwrap();
    assert!(!p.laeuft(&konferenz).await);
    let offen: i64 = sqlx::query_scalar(
        "select count(*) from gruppenanruf_teilnehmer where anruf_id = $1 and verlassen_at is null",
    )
    .bind(Uuid::parse_str(&konferenz).unwrap())
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(offen, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn wer_telefoniert_ist_besetzt() {
    let (p, pushes, _) = klingelprobe!("konferenz-besetzt");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let cleo = p.konto("Cleo").await;
    let dora = p.konto("Dora").await;
    let eins = p.direkt(&anna, &bodo).await;
    let zwei = p.direkt(&cleo, &dora).await;
    let anruf = p.telefonat(&anna, &bodo, &eins).await;
    p.telefonat(&cleo, &dora, &zwei).await;
    pushes.lock().unwrap().clear();
    let (status, fehler) = p
        .call(
            "POST",
            &format!("/anrufe/{anruf}/konferenz"),
            &anna.token,
            Some(json!({ "konferenzId": Uuid::now_v7(), "personen": [cleo.id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{fehler}");
    ruhe().await;
    assert_eq!(klingeln(&pushes, &cleo), 0);
    assert_eq!(p.anruf_status(anruf).await, "verbunden");
    let konferenzen: i64 =
        sqlx::query_scalar("select count(*) from gruppenanrufe where conversation_id = $1")
            .bind(Uuid::parse_str(&eins).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(konferenzen, 0, "nichts Halbes");
}

#[tokio::test(flavor = "multi_thread")]
async fn verschluesselte_konferenz_nur_mit_eigenem_schluessel() {
    let (p, _, _) = klingelprobe!("konferenz-e2e");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let gast = p.konto("Gast").await;
    let ohne = p.konto("Ohne").await;
    let chat = p.direkt(&anna, &bodo).await;
    sqlx::query("insert into e2e_chats (conversation_id, an, epoche) values ($1, true, 1)")
        .bind(Uuid::parse_str(&chat).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    for wer in [&anna, &bodo, &gast] {
        sqlx::query(
            "insert into e2e_konten (user_id, ecdh_public, ecdsa_public, fingerabdruck)
             values ($1, 'ecdh', 'ecdsa', 'abdruck')",
        )
        .bind(wer.uuid())
        .execute(&p.state.pool)
        .await
        .unwrap();
    }
    let anruf = p.telefonat(&anna, &bodo, &chat).await;
    let pfad = format!("/anrufe/{anruf}/konferenz");
    let konferenz = Uuid::now_v7().to_string();
    let fuer = |personen: &[&Konto]| -> Vec<Value> {
        personen
            .iter()
            .map(|k| json!({ "userId": k.id, "verpackt": format!("fuer-{}", k.id), "signatur": "sig" }))
            .collect()
    };
    let body = |personen: &[&Konto], schluessel: Vec<Value>, neu: bool| {
        let ids: Vec<&str> = personen.iter().map(|k| k.id.as_str()).collect();
        Some(json!({ "konferenzId": konferenz, "personen": ids,
                     "neuerSchluessel": neu, "schluessel": schluessel }))
    };
    // Ohne Schlüssel wird aus einem verschlüsselten Chat keine Konferenz.
    let (status, _) = p
        .call("POST", &pfad, &anna.token, body(&[&gast], vec![], false))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Jemand ohne Schlüsselpaar: klare Absage mit Namen.
    let (status, fehler) = p
        .call(
            "POST",
            &pfad,
            &anna.token,
            body(&[&ohne], fuer(&[&anna, &bodo, &ohne]), true),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        fehler["error"]["message"]
            .as_str()
            .unwrap()
            .starts_with("Ohne hat noch keine Verschlüsselung"),
        "{fehler}"
    );
    // Fehlt einer der beiden, ebenso.
    let (status, _) = p
        .call(
            "POST",
            &pfad,
            &anna.token,
            body(&[&gast], fuer(&[&anna, &gast]), true),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(p.anruf_status(anruf).await, "verbunden");

    let antwort = p
        .ok(
            "POST",
            &pfad,
            &anna,
            body(&[&gast], fuer(&[&anna, &bodo, &gast, &ohne]), true),
        )
        .await;
    assert_eq!(antwort["anruf"]["eigenerSchluessel"], true);
    let holen = format!("/gruppenanrufe/{konferenz}/schluessel");
    for wer in [&anna, &bodo, &gast] {
        let s = p.ok("GET", &holen, wer, None).await;
        assert_eq!(s["verpackt"], format!("fuer-{}", wer.id));
        assert_eq!(s["von"]["userId"], anna.id);
    }
    assert_eq!(
        p.status("GET", &holen, &ohne, None).await,
        StatusCode::NOT_FOUND
    );
    let fremde: i64 =
        sqlx::query_scalar("select count(*) from gruppenanruf_schluessel where user_id = $1")
            .bind(ohne.uuid())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(fremde, 0, "nur für Beteiligte abgelegt");

    // Ein zweiter „neuer“ Schlüssel würde die anderen aussperren.
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/annehmen"),
        &bodo,
        None,
    )
    .await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/einladen"),
            &bodo.token,
            body(&[&gast], fuer(&[&anna, &bodo, &gast]), true),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    // Nach dem Ende liegt kein Schlüssel mehr da.
    gruppenanrufe::abschliessen(&p.state, Uuid::parse_str(&konferenz).unwrap())
        .await
        .unwrap();
    let rest: i64 =
        sqlx::query_scalar("select count(*) from gruppenanruf_schluessel where anruf_id = $1")
            .bind(Uuid::parse_str(&konferenz).unwrap())
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(rest, 0);
}

/// Beide sind weg, bevor der Dazugeholte abhebt: Niemand wird in ein leeres
/// Gespräch geklingelt.
#[tokio::test(flavor = "multi_thread")]
async fn in_ein_leeres_gespraech_klingelt_es_nicht_weiter() {
    let (p, _, _) = klingelprobe!("konferenz-leer");
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let cleo = p.konto("Cleo").await;
    let dora = p.konto("Dora").await;
    let (_, konferenz, _) = p.konferenz(&anna, &bodo, &[&cleo]).await;
    for wer in [&anna, &bodo] {
        p.ok(
            "POST",
            &format!("/gruppenanrufe/{konferenz}/verlassen"),
            wer,
            None,
        )
        .await;
    }
    assert!(!p.laeuft(&konferenz).await);
    assert_eq!(
        p.einladung(&konferenz, &cleo).await.as_deref(),
        Some("verpasst")
    );

    // Lehnt dagegen einer von zweien ab, bevor überhaupt jemand umgezogen
    // ist, läuft das Klingeln beim anderen weiter.
    let chat = p.direkt(&anna, &dora).await;
    let anruf = p.telefonat(&anna, &dora, &chat).await;
    let konferenz = Uuid::now_v7().to_string();
    p.ok(
        "POST",
        &format!("/anrufe/{anruf}/konferenz"),
        &anna,
        Some(json!({ "konferenzId": konferenz, "personen": [bodo.id, cleo.id] })),
    )
    .await;
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/ablehnen"),
        &cleo,
        None,
    )
    .await;
    assert!(p.laeuft(&konferenz).await);
    p.ok(
        "POST",
        &format!("/gruppenanrufe/{konferenz}/ablehnen"),
        &bodo,
        None,
    )
    .await;
    // Niemand kommt: Die Konferenz ist vorbei, der Anruf zu zweit nicht.
    assert!(!p.laeuft(&konferenz).await);
    assert_eq!(p.anruf_status(anruf).await, "verbunden");
}

/// Protokoll über den Server: nur wer JETZT im Anruf ist, nur unverschlüsselt.
/// Der Ton geht an den Inhaltsdienst und sonst nirgendwohin.
#[tokio::test(flavor = "multi_thread")]
async fn saetze_fuers_protokoll_nur_aus_dem_eigenen_offenen_anruf() {
    let gehoert: Arc<Mutex<Vec<usize>>> = Arc::default();
    let dienst = {
        let gehoert = gehoert.clone();
        Router::new().route(
            "/mitschreiben",
            post(move |ton: axum::body::Bytes| {
                let gehoert = gehoert.clone();
                async move {
                    gehoert.lock().unwrap().push(ton.len());
                    axum::Json(json!({ "text": "Hallo zusammen." }))
                }
            }),
        )
    };
    let ohr = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", ohr.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(ohr, dienst).await.unwrap() });

    let api = nachgeahmtes_livekit(Arc::default()).await;
    let Some(mut p) = aufbauen("mitschrift", Some(eingerichtet(&api))).await else {
        eprintln!("übersprungen: keine Datenbank");
        return;
    };
    let schicken = |p: &Probe, anruf: String, token: String, ton: Vec<u8>| {
        let router = p.router.clone();
        async move {
            let anfrage = axum::http::Request::post(format!("/api/v1/anrufe/{anruf}/mitschrift"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "application/octet-stream")
                .body(axum::body::Body::from(ton))
                .unwrap();
            let antwort = tower::ServiceExt::oneshot(router, anfrage).await.unwrap();
            let status = antwort.status();
            let body = axum::body::to_bytes(antwort.into_body(), 1 << 20)
                .await
                .unwrap();
            (
                status,
                serde_json::from_slice::<Value>(&body).unwrap_or_default(),
            )
        }
    };
    let anna = p.konto("Anna").await;
    let bodo = p.konto("Bodo").await;
    let cleo = p.konto("Cleo").await;
    let fremd = p.konto("Fremd").await;

    // Ohne Inhaltsdienst: Der Server sagt gleich, dass er nicht helfen kann.
    let chat = p.direkt(&anna, &bodo).await;
    let anruf = p.telefonat(&anna, &bodo, &chat).await.to_string();
    let pfad = format!("/anrufe/{anruf}/mitschrift");
    assert_eq!(p.ok("GET", &pfad, &anna, None).await["moeglich"], false);
    let (status, _) = schicken(&p, anruf.clone(), anna.token.clone(), vec![0; 3200]).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);

    let mut config = (*p.state.config).clone();
    config.inhalt_url = url;
    p.state = AppState::new(config).await.unwrap();
    p.router = app::build(p.state.clone());
    let antwort = p.ok("GET", &pfad, &anna, None).await;
    assert_eq!(antwort["moeglich"], true);
    assert!(antwort["sprachen"]
        .as_array()
        .unwrap()
        .contains(&json!("de")));
    let (status, body) = schicken(&p, anruf.clone(), bodo.token.clone(), vec![0; 3200]).await;
    assert_eq!(
        (status, &body["text"]),
        (StatusCode::OK, &json!("Hallo zusammen."))
    );
    // Wer nicht im Anruf ist, erfährt nicht einmal, dass es ihn gibt.
    let (status, _) = schicken(&p, anruf.clone(), fremd.token.clone(), vec![0; 3200]).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Länger als ein Satz: nein.
    let (status, _) = schicken(&p, anruf.clone(), anna.token.clone(), vec![0; 1_500_000]).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(*gehoert.lock().unwrap(), [3200]);

    // Der Chat wird verschlüsselt: Ab sofort hört der Server nichts mehr.
    let e2e = |chat: Uuid| {
        sqlx::query("insert into e2e_chats (conversation_id, an, epoche) values ($1, true, 1)")
            .bind(chat)
            .execute(&p.state.pool)
    };
    e2e(Uuid::parse_str(&chat).unwrap()).await.unwrap();
    assert_eq!(p.ok("GET", &pfad, &anna, None).await["moeglich"], false);
    let (status, _) = schicken(&p, anruf, anna.token.clone(), vec![0; 3200]).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Gruppenanruf: nur, solange man dabei ist, und nie mit eigenem Schlüssel.
    let (_, konferenz, _) = p.konferenz(&bodo, &cleo, &[&fremd]).await;
    let (status, _) = schicken(&p, konferenz.clone(), cleo.token.clone(), vec![0; 640]).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = schicken(&p, konferenz.clone(), fremd.token.clone(), vec![0; 640]).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "eingeladen ist nicht dabei");
    sqlx::query("update gruppenanrufe set eigener_schluessel = true where id = $1")
        .bind(Uuid::parse_str(&konferenz).unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();
    let (status, _) = schicken(&p, konferenz, cleo.token.clone(), vec![0; 640]).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(*gehoert.lock().unwrap(), [3200, 640]);
}
