//! Dienstpläne: Verteilung (Reihum, Pause, Tausch), Zeitumstellung,
//! Erinnerung und Karte genau einmal, Rechte, gleichzeitiges Annehmen.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use chrono::{DateTime, Duration, Timelike, Utc};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::push::Mitschnitt;
use initiative_api::services::dienstplaene;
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

    async fn gruppe(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &a.token,
                Some(json!({
                    "type": "group",
                    "title": "Verein",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    fn pushes_an(&self, wer: Uuid) -> Vec<String> {
        self.push
            .lock()
            .unwrap()
            .iter()
            .filter(|(id, _)| *id == wer)
            .map(|(_, p)| p.body.clone())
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
    std::env::set_var("DATABASE_POOL_MAX", "12");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/dienste-{}", Uuid::now_v7().simple()),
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

/// Datum in Berlin, `tage` ab heute.
fn datum(tage: i64) -> String {
    (Utc::now().with_timezone(&chrono_tz::Europe::Berlin) + Duration::days(tage))
        .format("%Y-%m-%d")
        .to_string()
}

fn wer(plan: &Value) -> Vec<String> {
    plan["dienste"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| {
            d["personen"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p.as_str().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("+")
        })
        .collect()
}

impl Probe {
    async fn plan(&self, k: &Konto, body: Value) -> Value {
        let (status, plan) = self
            .call("POST", "/dienstplaene", &k.token, Some(body))
            .await;
        assert_eq!(status, StatusCode::CREATED, "{plan}");
        plan
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn reihum_pause_und_tausch_bleiben_fair() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("da{n}")).await;
    let b = p.konto(&format!("db{n}")).await;
    let c = p.konto(&format!("dc{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Putzdienst", "personen": [a.id, b.id, c.id],
                    "rhythmus": { "art": "woechentlich" }, "startDatum": datum(1), "uhrzeit": "09:00",
                    "zeitzone": "Europe/Berlin" }),
        )
        .await;
    let id = plan["id"].as_str().unwrap().to_string();
    let (a_, b_, c_) = (a.id.to_string(), b.id.to_string(), c.id.to_string());
    let (a_, b_, c_) = (a_.as_str(), b_.as_str(), c_.as_str());
    // Genau Reihum, die nächsten acht.
    assert_eq!(wer(&plan), vec![a_, b_, c_, a_, b_, c_, a_, b_]);
    assert_eq!(plan["darfBearbeiten"], json!(true));

    // B pausiert den 2. und 3. Dienst: übersprungen, danach holt B auf.
    let d = plan["dienste"].as_array().unwrap();
    let von: DateTime<Utc> = d[1]["beginn"].as_str().unwrap().parse().unwrap();
    let bis: DateTime<Utc> = d[2]["ende"].as_str().unwrap().parse().unwrap();
    let (status, plan) = p
        .call(
            "PUT",
            &format!("/dienstplaene/{id}/pause/{}", b.id),
            &b.token,
            Some(json!({ "von": von - Duration::hours(1), "bis": bis - Duration::hours(1) })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{plan}");
    assert_eq!(wer(&plan), vec![a_, c_, a_, b_, c_, b_, a_, c_]);
    // Pause wieder weg: wie vorher.
    let (_, plan) = p
        .call(
            "PUT",
            &format!("/dienstplaene/{id}/pause/{}", b.id),
            &b.token,
            Some(json!({ "von": null })),
        )
        .await;
    assert_eq!(wer(&plan), vec![a_, b_, c_, a_, b_, c_, a_, b_]);

    // C bietet den 3. Dienst an, A übernimmt: A hat einen mehr, C ist danach
    // früher wieder dran.
    let dritter = plan["dienste"][2]["id"].as_str().unwrap().to_string();
    let (status, t) = p
        .call(
            "POST",
            &format!("/dienste/{dritter}/tausch"),
            &c.token,
            Some(json!({})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{t}");
    assert!(p
        .pushes_an(a.id)
        .iter()
        .any(|x| x.contains("wer übernimmt")));
    assert!(p
        .pushes_an(c.id)
        .iter()
        .all(|x| !x.contains("wer übernimmt")));
    let tid = t["id"].as_str().unwrap();
    let (status, plan) = p
        .call(
            "POST",
            &format!("/dienst-tausche/{tid}/annehmen"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{plan}");
    // Die übrigen Dienste bleiben stehen; der Zählstand gleicht später aus.
    assert_eq!(wer(&plan), vec![a_, b_, a_, a_, b_, c_, a_, b_]);
    assert_eq!(plan["dienste"][2]["getauscht"], json!(true));
    assert!(p
        .pushes_an(c.id)
        .iter()
        .any(|x| x.contains("übernimmt deinen Putzdienst")));
    // Der Verlauf bleibt.
    assert_eq!(plan["tausche"][0]["status"], "angenommen");
    assert_eq!(plan["tausche"][0]["angenommenVon"], json!(a.id));
    // Ein zweites Annehmen geht nicht.
    let (status, _) = p
        .call(
            "POST",
            &format!("/dienst-tausche/{tid}/annehmen"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // Echter Tausch mit einer bestimmten Person: B gibt den 2. gegen A's 7.
    let zweiter = plan["dienste"][1]["id"].as_str().unwrap().to_string();
    let siebter = plan["dienste"][6]["id"].as_str().unwrap().to_string();
    let (status, t) = p
        .call(
            "POST",
            &format!("/dienste/{zweiter}/tausch"),
            &b.token,
            Some(json!({ "an": a.id, "gegenDienstId": siebter })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{t}");
    let tid = t["id"].as_str().unwrap();
    // C darf eine Anfrage an A weder annehmen noch ablehnen.
    let (status, _) = p
        .call(
            "POST",
            &format!("/dienst-tausche/{tid}/annehmen"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/dienst-tausche/{tid}/ablehnen"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, plan) = p
        .call(
            "POST",
            &format!("/dienst-tausche/{tid}/annehmen"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{plan}");
    let w = wer(&plan);
    assert_eq!(w[1], a_);
    assert_eq!(w[6], b_);

    // Ablehnen: bleibt im Verlauf, der Dienst bleibt bei B.
    let fuenfter = plan["dienste"][4]["id"].as_str().unwrap().to_string();
    assert_eq!(w[4], b_);
    let (_, t) = p
        .call(
            "POST",
            &format!("/dienste/{fuenfter}/tausch"),
            &b.token,
            Some(json!({ "an": c.id })),
        )
        .await;
    let tid = t["id"].as_str().unwrap();
    let (status, plan) = p
        .call(
            "POST",
            &format!("/dienst-tausche/{tid}/ablehnen"),
            &c.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(wer(&plan)[4], b_);
    assert!(plan["tausche"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["status"] == "abgelehnt"));
    assert!(p
        .pushes_an(b.id)
        .iter()
        .any(|x| x.contains("nicht übernehmen")));

    // „Meine Dienste“ für C.
    let (_, meine) = p.call("GET", "/dienstplaene/meine", &c.token, None).await;
    assert!(!meine["dienste"].as_array().unwrap().is_empty());
    assert!(meine["dienste"]
        .as_array()
        .unwrap()
        .iter()
        .all(|d| d["dienst"]["personen"]
            .as_array()
            .unwrap()
            .contains(&json!(c.id))));
}

#[tokio::test(flavor = "multi_thread")]
async fn abwesende_werden_uebersprungen_und_neue_starten_beim_stand() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ea{n}")).await;
    let b = p.konto(&format!("eb{n}")).await;
    let c = p.konto(&format!("ec{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    // B ist die ganze Zeit abwesend (Profil-Abwesenheit, Migration 0075).
    sqlx::query("update users set abwesend_von = now() - interval '1 day', abwesend_bis = now() + interval '200 days' where id = $1")
        .bind(b.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Thekendienst", "personen": [a.id, b.id],
                    "rhythmus": { "art": "taeglich" }, "startDatum": datum(1), "plaetze": 1 }),
        )
        .await;
    let (a_, c_) = (a.id.to_string(), c.id.to_string());
    assert!(wer(&plan).iter().all(|w| *w == a_), "{plan}");
    assert!(plan["personen"][1]["abwesendBis"].is_string());
    // C kommt dazu: startet beim Stand der anderen (0) – und teilt sich mit A.
    let id = plan["id"].as_str().unwrap();
    let (status, plan) = p
        .call(
            "PATCH",
            &format!("/dienstplaene/{id}"),
            &a.token,
            Some(json!({ "personen": [a.id, b.id, c.id], "plaetze": 2 })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{plan}");
    let w = wer(&plan);
    let mut erwartet = [a_.clone(), c_.clone()];
    erwartet.sort();
    assert!(w.iter().all(|x| *x == erwartet.join("+")), "{w:?}");

    // Später trägt C eine Abwesenheit ein: Der Takt ersetzt nur die
    // betroffenen Dienste, die übrigen bleiben stehen.
    sqlx::query("update users set abwesend_von = now(), abwesend_bis = now() + interval '3 days' where id = $1")
        .bind(c.id)
        .execute(&p.state.pool)
        .await
        .unwrap();
    let plan_id: Uuid = id.parse().unwrap();
    assert!(
        dienstplaene::planen_einzeln(&p.state.pool, plan_id, Utc::now())
            .await
            .unwrap()
    );
    let (_, plan) = p
        .call("GET", &format!("/dienstplaene/{id}"), &a.token, None)
        .await;
    let grenze = Utc::now() + Duration::days(3);
    for d in plan["dienste"].as_array().unwrap() {
        let beginn: DateTime<Utc> = d["beginn"].as_str().unwrap().parse().unwrap();
        let personen = d["personen"].as_array().unwrap();
        if beginn < grenze {
            assert!(!personen.contains(&json!(c.id)), "{d}");
        } else {
            assert_eq!(personen.len(), 2, "{d}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn zeitumstellung_bleibt_bei_der_wanduhrzeit() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("za{n}")).await;
    let b = p.konto(&format!("zb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    // Montags 09:00 Berlin, über das Vorstellen der Uhr Ende März.
    let jahr = Utc::now().year_ce().1 as i32 + 1;
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Fahrdienst", "personen": [a.id, b.id],
                    "rhythmus": { "art": "woechentlich", "wochentage": ["MO"] },
                    "startDatum": format!("{jahr}-03-15"), "uhrzeit": "09:00" }),
        )
        .await;
    let beginne: Vec<DateTime<Utc>> = plan["dienste"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| d["beginn"].as_str().unwrap().parse().unwrap())
        .collect();
    assert_eq!(beginne.len(), 8);
    for b in &beginne {
        let lokal = b.with_timezone(&chrono_tz::Europe::Berlin);
        assert_eq!(lokal.hour(), 9, "{b}");
        // Winterzeit 08:00 UTC, Sommerzeit 07:00 UTC.
        assert!(b.hour() == 8 || b.hour() == 7);
    }
    assert!(beginne.iter().any(|b| b.hour() == 8) && beginne.iter().any(|b| b.hour() == 7));
    // Ein Dienst endet, wo der nächste beginnt – auch über die Umstellung.
    assert_eq!(plan["dienste"][0]["ende"], plan["dienste"][1]["beginn"]);
}

use chrono::Datelike;

#[tokio::test(flavor = "multi_thread")]
async fn erinnerung_und_karte_genau_einmal() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ra{n}")).await;
    let b = p.konto(&format!("rb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Gießdienst", "personen": [b.id, a.id],
                    "rhythmus": { "art": "woechentlich" }, "startDatum": datum(1), "uhrzeit": "09:00",
                    "erinnernStd": 48, "karte": true }),
        )
        .await;
    let erster: DateTime<Utc> = plan["dienste"][0]["beginn"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let jetzt = Utc::now();
    dienstplaene::durchgang(&p.state, jetzt).await.unwrap();
    dienstplaene::durchgang(&p.state, jetzt + Duration::minutes(1))
        .await
        .unwrap();
    let erinnert = |wer: Uuid| {
        p.pushes_an(wer)
            .iter()
            .filter(|t| t.contains("Erinnerung: Du hast Gießdienst"))
            .count()
    };
    assert_eq!(erinnert(b.id), 1);
    assert_eq!(erinnert(a.id), 0);

    // Karte zu Beginn – einmal, auch bei zwei Durchgängen.
    dienstplaene::durchgang(&p.state, erster + Duration::minutes(1))
        .await
        .unwrap();
    dienstplaene::durchgang(&p.state, erster + Duration::minutes(2))
        .await
        .unwrap();
    let (_, verlauf) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            None,
        )
        .await;
    let karten: Vec<&Value> = verlauf["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["metadata"]["dienstplan"]["id"] == plan["id"])
        .collect();
    assert_eq!(karten.len(), 1, "{verlauf}");
    assert_eq!(
        karten[0]["body"],
        "🔁 Gießdienst – Diese Woche: rb".to_string() + &n
    );

    // Erledigt: B (diensthabend) ja, abhaken eines fremden Dienstes nein.
    let d0 = plan["dienste"][0]["id"].as_str().unwrap();
    let d1 = plan["dienste"][1]["id"].as_str().unwrap();
    let (status, x) = p
        .call("POST", &format!("/dienste/{d0}/erledigt"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::OK, "{x}");
    let (status, _) = p
        .call("POST", &format!("/dienste/{d1}/erledigt"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test(flavor = "multi_thread")]
async fn termintitel_nur_fuer_eingeladene() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ta{n}")).await;
    let b = p.konto(&format!("tb{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    let beginn = Utc::now() + Duration::days(2);
    let (status, t) = p
        .call(
            "POST",
            "/calendar/events",
            &a.token,
            Some(json!({
                "conversationId": chat,
                "title": "Geheime Vorstandsrunde",
                "startsAt": beginn,
                "endsAt": beginn + Duration::hours(1),
                "rrule": "FREQ=WEEKLY;COUNT=6",
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{t}");
    let termin = t["id"].as_str().unwrap();
    // b gehört zum Chat, ist zum Termin aber nicht eingeladen.
    p.call(
        "DELETE",
        &format!("/calendar/events/{termin}/attendees/{}", b.id),
        &a.token,
        None,
    )
    .await;
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Kaffee", "personen": [a.id, b.id],
                    "rhythmus": { "art": "termine", "eventId": termin } }),
        )
        .await;
    assert_eq!(plan["eventTitel"], "Geheime Vorstandsrunde");
    let id = plan["id"].as_str().unwrap();
    let (_, fuer_b) = p
        .call("GET", &format!("/dienstplaene/{id}"), &b.token, None)
        .await;
    assert_eq!(fuer_b["eventTitel"], "Termin");
    assert!(!fuer_b.to_string().contains("Vorstandsrunde"), "{fuer_b}");
    let (_, liste) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/dienstplaene"),
            &b.token,
            None,
        )
        .await;
    assert!(!liste.to_string().contains("Vorstandsrunde"), "{liste}");
}

#[tokio::test(flavor = "multi_thread")]
async fn rechte() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ka{n}")).await;
    let b = p.konto(&format!("kb{n}")).await;
    let d = p.konto(&format!("kd{n}")).await;
    let chat = p.gruppe(&a, &[&b]).await;
    // Nur Mitglieder im Plan.
    let (status, _) = p
        .call(
            "POST",
            "/dienstplaene",
            &a.token,
            Some(
                json!({ "conversationId": chat, "name": "X", "personen": [a.id, d.id],
                          "rhythmus": { "art": "taeglich" }, "startDatum": datum(1) }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Wer nicht im Chat ist, legt nichts an.
    let (status, _) = p
        .call(
            "POST",
            "/dienstplaene",
            &d.token,
            Some(
                json!({ "conversationId": chat, "name": "X", "personen": [d.id],
                          "rhythmus": { "art": "taeglich" }, "startDatum": datum(1) }),
            ),
        )
        .await;
    assert!(
        status == StatusCode::NOT_FOUND || status == StatusCode::FORBIDDEN,
        "{status}"
    );
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Müll", "personen": [a.id, b.id],
                    "rhythmus": { "art": "monatlich" }, "startDatum": datum(1) }),
        )
        .await;
    let id = plan["id"].as_str().unwrap();
    let a_dienst = plan["dienste"][0]["id"].as_str().unwrap();
    // Fremde sehen nichts.
    for (m, uri) in [
        ("GET", format!("/dienstplaene/{id}")),
        ("GET", format!("/conversations/{chat}/dienstplaene")),
        ("DELETE", format!("/dienstplaene/{id}")),
        ("POST", format!("/dienste/{a_dienst}/erledigt")),
    ] {
        let (status, _) = p.call(m, &uri, &d.token, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{m} {uri}");
    }
    // Mitglieder sehen, bearbeiten aber nicht.
    let (status, liste) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/dienstplaene"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(liste["items"][0]["darfBearbeiten"], json!(false));
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/dienstplaene/{id}"),
            &b.token,
            Some(json!({ "name": "Y" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call("DELETE", &format!("/dienstplaene/{id}"), &b.token, None)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "PUT",
            &format!("/dienstplaene/{id}/pause/{}", a.id),
            &b.token,
            Some(json!({ "von": Utc::now() })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Fremden Dienst tauschen: nein.
    let (status, _) = p
        .call(
            "POST",
            &format!("/dienste/{a_dienst}/tausch"),
            &b.token,
            Some(json!({})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Der Ersteller ändert und löscht.
    let (status, x) = p
        .call(
            "PATCH",
            &format!("/dienstplaene/{id}"),
            &a.token,
            Some(json!({ "name": "Müll raus" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{x}");
    assert_eq!(x["name"], "Müll raus");
    let (status, _) = p
        .call("DELETE", &format!("/dienstplaene/{id}"), &a.token, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[tokio::test(flavor = "multi_thread")]
async fn gleichzeitiges_annehmen_nur_einer_gewinnt() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ga{n}")).await;
    let b = p.konto(&format!("gb{n}")).await;
    let c = p.konto(&format!("gc{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Fahrdienst", "personen": [a.id, b.id, c.id],
                    "rhythmus": { "art": "woechentlich" }, "startDatum": datum(2) }),
        )
        .await;
    let erster = plan["dienste"][0]["id"].as_str().unwrap();
    let (_, t) = p
        .call(
            "POST",
            &format!("/dienste/{erster}/tausch"),
            &a.token,
            Some(json!({})),
        )
        .await;
    let tid = t["id"].as_str().unwrap().to_string();
    for _ in 0..1 {
        let uri = format!("/dienst-tausche/{tid}/annehmen");
        let (x, y) = tokio::join!(
            p.call("POST", &uri, &b.token, None),
            p.call("POST", &uri, &c.token, None)
        );
        let mut s = [x.0, y.0];
        s.sort();
        assert_eq!(s, [StatusCode::OK, StatusCode::CONFLICT], "{} {}", x.1, y.1);
    }
    let (_, plan) = p
        .call(
            "GET",
            &format!("/dienstplaene/{}", plan["id"].as_str().unwrap()),
            &a.token,
            None,
        )
        .await;
    assert_eq!(plan["dienste"][0]["personen"].as_array().unwrap().len(), 1);
    assert_ne!(plan["dienste"][0]["personen"][0], json!(a.id));
}

/// Wer den Chat verlässt, fällt aus der Verteilung – sonst bekäme er weiter
/// Dienste, die niemand übernimmt (Review: Austritt).
#[tokio::test(flavor = "multi_thread")]
async fn wer_den_chat_verlaesst_bekommt_keine_dienste_mehr() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("la{n}")).await;
    let b = p.konto(&format!("lb{n}")).await;
    let c = p.konto(&format!("lc{n}")).await;
    let chat = p.gruppe(&a, &[&b, &c]).await;
    let plan = p
        .plan(
            &a,
            json!({ "conversationId": chat, "name": "Spüldienst", "personen": [a.id, b.id, c.id],
                    "rhythmus": { "art": "taeglich" }, "startDatum": datum(1) }),
        )
        .await;
    assert!(wer(&plan).contains(&c.id.to_string()), "{plan}");
    let id = plan["id"].as_str().unwrap();
    let (status, body) = p
        .call(
            "DELETE",
            &format!("/conversations/{chat}/members/{}", c.id),
            &c.token,
            None,
        )
        .await;
    assert!(status.is_success(), "{status} {body}");
    dienstplaene::planen_einzeln(&p.state.pool, id.parse().unwrap(), Utc::now())
        .await
        .unwrap();
    let (_, plan) = p
        .call("GET", &format!("/dienstplaene/{id}"), &a.token, None)
        .await;
    let c_ = c.id.to_string();
    assert!(wer(&plan).iter().all(|w| !w.contains(&c_)), "{plan}");
    assert!(
        plan["personen"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["userId"] != json!(c.id)),
        "{plan}"
    );
    assert_eq!(plan["dienste"].as_array().unwrap().len(), 8, "{plan}");
}
