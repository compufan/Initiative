//! Sitzungen: Rechte, Tagesordnung (vorschlagen, annehmen, ordnen,
//! zusammenführen), Beschlüsse mit Stimmenzählung (Gleichstand, Enthaltungen,
//! Mehrheiten), geheime Abstimmung über die Umfragen und die Freigabe, die
//! alles festschreibt.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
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
        k: &Konto,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {}", k.token));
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

    async fn ok(&self, method: &str, uri: &str, k: &Konto, body: Option<Value>) -> Value {
        let (status, wert) = self.call(method, uri, k, body).await;
        assert!(status.is_success(), "{method} {uri}: {status} {wert}");
        wert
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
        format!("./.data/sitzungen-{}", Uuid::now_v7().simple()),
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

fn top<'a>(m: &'a Value, titel: &str) -> &'a Value {
    m["tops"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["titel"] == titel)
        .unwrap_or_else(|| panic!("TOP {titel} fehlt in {m}"))
}

fn beschluss<'a>(m: &'a Value, text: &str) -> &'a Value {
    m["beschluesse"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["text"] == text)
        .unwrap_or_else(|| panic!("Beschluss {text} fehlt"))
}

#[tokio::test(flavor = "multi_thread")]
async fn sitzung_von_der_tagesordnung_bis_zur_freigabe() {
    let Some(p) = aufbauen().await else {
        eprintln!("keine Datenbank – übersprungen");
        return;
    };
    let s = kurz();
    let leitung = p.konto(&format!("leitung{s}")).await;
    let mitglied = p.konto(&format!("mitglied{s}")).await;
    let schrift = p.konto(&format!("schrift{s}")).await;
    let fremd = p.konto(&format!("fremd{s}")).await;

    let chat = p
        .ok(
            "POST",
            "/conversations",
            &leitung,
            Some(json!({ "type": "group", "title": "Verein", "memberIds": [mitglied.id, schrift.id] })),
        )
        .await;
    let chat = chat["id"].as_str().unwrap().to_string();

    // Fremde kommen weder hinein noch legen sie etwas an.
    let (status, _) = p
        .call(
            "POST",
            "/meetings",
            &fremd,
            Some(json!({ "conversationId": chat, "titel": "X", "beginn": "2027-01-10T18:00:00Z" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Protokoll nur an jemanden aus dem Chat.
    let (status, _) = p
        .call(
            "POST",
            "/meetings",
            &leitung,
            Some(
                json!({ "conversationId": chat, "titel": "X", "beginn": "2027-01-10T18:00:00Z",
                          "protokollId": fremd.id }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let m = p
        .ok(
            "POST",
            "/meetings",
            &leitung,
            Some(
                json!({ "conversationId": chat, "titel": "Mitgliederversammlung",
                          "beginn": "2027-01-10T18:00:00Z", "protokollId": schrift.id }),
            ),
        )
        .await;
    let id = m["id"].as_str().unwrap().to_string();
    assert_eq!(m["leitungId"], json!(leitung.id));
    assert_eq!(m["status"], "vorbereitung");
    assert_eq!(m["rechte"]["leiten"], true);

    // Die Karte steht im Chat.
    let verlauf = p
        .ok(
            "GET",
            &format!("/conversations/{chat}/messages"),
            &mitglied,
            None,
        )
        .await;
    assert!(
        verlauf["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["type"] == "sitzung" && n["metadata"]["sitzungId"] == json!(id)),
        "{verlauf}"
    );

    let (status, _) = p
        .call("GET", &format!("/meetings/{id}"), &fremd, None)
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let sicht = p
        .ok("GET", &format!("/meetings/{id}"), &mitglied, None)
        .await;
    assert_eq!(sicht["rechte"]["leiten"], false);
    assert_eq!(sicht["rechte"]["protokollieren"], false);
    assert_eq!(sicht["rechte"]["vorschlagen"], true);

    // Vorschlagen: das Mitglied schlägt vor, die Leitung setzt direkt.
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/tops"),
            &mitglied,
            Some(
                json!({ "titel": "Kassenbericht", "beschreibung": "Bericht 2026", "dauerMin": 15 }),
            ),
        )
        .await;
    assert_eq!(top(&m, "Kassenbericht")["status"], "vorgeschlagen");
    assert_eq!(
        top(&m, "Kassenbericht")["vorgeschlagenVonName"],
        json!(format!("mitglied{s}"))
    );
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/tops"),
            &leitung,
            Some(json!({ "titel": "Begrüßung" })),
        )
        .await;
    assert_eq!(top(&m, "Begrüßung")["status"], "angenommen");
    let kasse = top(&m, "Kassenbericht")["id"].as_str().unwrap().to_string();
    let gruss = top(&m, "Begrüßung")["id"].as_str().unwrap().to_string();

    // Annehmen darf nur die Leitung – nicht der Vorschlagende, nicht das Protokoll.
    for wer in [&mitglied, &schrift] {
        let (status, _) = p
            .call(
                "PATCH",
                &format!("/meetings/{id}/tops/{kasse}"),
                wer,
                Some(json!({ "status": "angenommen" })),
            )
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    // Den eigenen Vorschlag ändern geht; Notizen schreibt das Mitglied nicht.
    p.ok(
        "PATCH",
        &format!("/meetings/{id}/tops/{kasse}"),
        &mitglied,
        Some(json!({ "beschreibung": "Bericht und Entlastung" })),
    )
    .await;
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/meetings/{id}/tops/{kasse}"),
            &mitglied,
            Some(json!({ "notizen": "heimlich" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    p.ok(
        "PATCH",
        &format!("/meetings/{id}/tops/{kasse}"),
        &leitung,
        Some(json!({ "status": "angenommen" })),
    )
    .await;
    // Fremde TOPs ändert das Mitglied nicht.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/meetings/{id}/tops/{gruss}"),
            &mitglied,
            Some(json!({ "titel": "Anders" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Reihenfolge.
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/tops/reihenfolge"),
            &leitung,
            Some(json!({ "ids": [gruss, kasse] })),
        )
        .await;
    assert_eq!(top(&m, "Begrüßung")["position"], 0);
    assert_eq!(top(&m, "Kassenbericht")["position"], 1);
    let (status, _) = p
        .call(
            "POST",
            &format!("/meetings/{id}/tops/reihenfolge"),
            &schrift,
            Some(json!({ "ids": [kasse, gruss] })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Zusammenführen: der Doppelte geht im Kassenbericht auf.
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/tops"),
            &mitglied,
            Some(json!({ "titel": "Entlastung Vorstand" })),
        )
        .await;
    let doppelt = top(&m, "Entlastung Vorstand")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/tops/{doppelt}/zusammenfuehren"),
            &leitung,
            Some(json!({ "ziel": kasse })),
        )
        .await;
    assert_eq!(top(&m, "Entlastung Vorstand")["status"], "zusammengefuehrt");
    assert_eq!(
        top(&m, "Entlastung Vorstand")["zusammengefuehrtIn"],
        json!(kasse)
    );
    assert!(top(&m, "Kassenbericht")["beschreibung"]
        .as_str()
        .unwrap()
        .contains("Entlastung Vorstand"));

    // Sitzung starten: aktueller TOP ist der erste angenommene.
    let m = p
        .ok(
            "PATCH",
            &format!("/meetings/{id}"),
            &leitung,
            Some(json!({ "status": "laufend" })),
        )
        .await;
    assert_eq!(m["aktuellerTop"], json!(gruss));
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/meetings/{id}"),
            &schrift,
            Some(json!({ "status": "beendet" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Protokollführung: Notizen, Anwesenheit, Gäste.
    p.ok(
        "PATCH",
        &format!("/meetings/{id}/tops/{kasse}"),
        &schrift,
        Some(json!({ "notizen": "Kasse *geprüft*." })),
    )
    .await;
    p.ok(
        "PUT",
        &format!("/meetings/{id}/anwesenheit"),
        &schrift,
        Some(json!({ "userId": mitglied.id, "status": "anwesend" })),
    )
    .await;
    let (status, _) = p
        .call(
            "PUT",
            &format!("/meetings/{id}/anwesenheit"),
            &schrift,
            Some(json!({ "userId": fremd.id, "status": "anwesend" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = p
        .call(
            "PUT",
            &format!("/meetings/{id}/anwesenheit"),
            &mitglied,
            Some(json!({ "userId": mitglied.id, "status": "entschuldigt" })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let m = p
        .ok(
            "PATCH",
            &format!("/meetings/{id}"),
            &schrift,
            Some(json!({ "gaeste": ["Frau Gast"] })),
        )
        .await;
    assert_eq!(m["gaeste"], json!(["Frau Gast"]));
    assert!(m["teilnehmer"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["userId"] == json!(mitglied.id) && t["anwesenheit"] == "anwesend"));

    // Beschlüsse und Zählung (einfache Mehrheit).
    let (status, _) = p
        .call(
            "POST",
            &format!("/meetings/{id}/beschluesse"),
            &mitglied,
            Some(json!({ "text": "Nein", "ja": 1, "nein": 0, "enthaltung": 0 })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let faelle = [
        ("Gleichstand", 4, 4, 2, "abgelehnt"),
        ("Viele Enthaltungen", 5, 4, 10, "angenommen"),
        ("Nur Enthaltungen", 0, 0, 3, "abgelehnt"),
    ];
    let mut m = Value::Null;
    for (text, ja, nein, ent, erwartet) in faelle {
        m = p
            .ok(
                "POST",
                &format!("/meetings/{id}/beschluesse"),
                &schrift,
                Some(json!({ "topId": kasse, "text": text, "ja": ja, "nein": nein, "enthaltung": ent })),
            )
            .await;
        assert_eq!(beschluss(&m, text)["ergebnis"], erwartet, "{text}");
    }
    // Ohne Zahlen: das angegebene Ergebnis.
    let m2 = p
        .ok(
            "POST",
            &format!("/meetings/{id}/beschluesse"),
            &schrift,
            Some(json!({ "text": "Per Zuruf", "ergebnis": "angenommen" })),
        )
        .await;
    assert_eq!(beschluss(&m2, "Per Zuruf")["ja"], Value::Null);
    assert_eq!(beschluss(&m2, "Per Zuruf")["ergebnis"], "angenommen");
    // Absolute Mehrheit: Enthaltungen zählen mit – auch schon gezählte
    // Beschlüsse werden neu bewertet, die ohne Zahlen bleiben.
    let neu = p
        .ok(
            "PATCH",
            &format!("/meetings/{id}"),
            &leitung,
            Some(json!({ "mehrheit": "absolut" })),
        )
        .await;
    assert_eq!(
        beschluss(&neu, "Viele Enthaltungen")["ergebnis"],
        "abgelehnt"
    );
    assert_eq!(beschluss(&neu, "Gleichstand")["ergebnis"], "abgelehnt");
    assert_eq!(beschluss(&neu, "Per Zuruf")["ergebnis"], "angenommen");
    let enth = beschluss(&m, "Viele Enthaltungen")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let m = p
        .ok(
            "PATCH",
            &format!("/meetings/{id}/beschluesse/{enth}"),
            &schrift,
            Some(json!({ "ja": 5 })),
        )
        .await;
    assert_eq!(beschluss(&m, "Viele Enthaltungen")["ergebnis"], "abgelehnt");

    // Geheime Abstimmung im Chat.
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/beschluesse"),
            &schrift,
            Some(json!({ "topId": kasse, "text": "Entlastung des Vorstands" })),
        )
        .await;
    let entl = beschluss(&m, "Entlastung des Vorstands")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/beschluesse/{entl}/abstimmung"),
            &schrift,
            Some(json!({ "geheim": true })),
        )
        .await;
    let poll = beschluss(&m, "Entlastung des Vorstands")["pollId"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = p
        .call(
            "POST",
            &format!("/meetings/{id}/beschluesse/{entl}/abstimmung"),
            &schrift,
            Some(json!({ "geheim": false })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let umfrage = p.ok("GET", &format!("/polls/{poll}"), &schrift, None).await;
    let optionen: Vec<String> = umfrage["options"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(optionen.len(), 3);
    for (wer, wahl) in [(&leitung, 0), (&mitglied, 1), (&schrift, 0)] {
        p.ok(
            "POST",
            &format!("/polls/{poll}/vote"),
            wer,
            Some(json!({ "votes": [{ "optionId": optionen[wahl] }] })),
        )
        .await;
    }
    // Niemand sieht Einzelstimmen – auch nicht, wer sie gestartet hat, und
    // nicht die Admins des Chats.
    for wer in [&schrift, &leitung, &mitglied] {
        let sicht = p.ok("GET", &format!("/polls/{poll}"), wer, None).await;
        assert_eq!(sicht["votes"], json!([]), "Einzelstimmen sichtbar: {sicht}");
        assert_eq!(sicht["voterCount"], 3);
        let eigene = sicht["myVotes"].as_array().unwrap();
        assert_eq!(eigene.len(), 1);
        assert_eq!(eigene[0]["userId"], json!(wer.id));
    }
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/beschluesse/{entl}/abstimmung/uebernehmen"),
            &schrift,
            None,
        )
        .await;
    let b = beschluss(&m, "Entlastung des Vorstands");
    assert_eq!(
        (b["ja"].clone(), b["nein"].clone(), b["enthaltung"].clone()),
        (json!(2), json!(1), json!(0))
    );
    assert_eq!(b["ergebnis"], "angenommen");
    assert_eq!(b["geheim"], true);
    // Auch nach dem Schliessen keine Einzelstimmen.
    let sicht = p.ok("GET", &format!("/polls/{poll}"), &leitung, None).await;
    assert!(sicht["closedAt"].is_string());
    assert_eq!(sicht["votes"], json!([]));
    // Die Datenbank behält keinen Ersteller, der sie aufdecken könnte.
    let ersteller: Option<Uuid> =
        sqlx::query_scalar("select created_by from polls where id = $1::uuid")
            .bind(&poll)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(ersteller, None);

    // Beschlusssammlung: suchbar, nach Datum filterbar, nur für Mitglieder.
    let liste = p
        .ok(
            "GET",
            &format!("/conversations/{chat}/beschluesse?q=entlastung"),
            &mitglied,
            None,
        )
        .await;
    let items = liste["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{liste}");
    assert_eq!(items[0]["meetingId"], json!(id));
    assert_eq!(items[0]["topTitel"], "Kassenbericht");
    let liste = p
        .ok(
            "GET",
            &format!("/conversations/{chat}/beschluesse?von=2027-02-01T00:00:00Z"),
            &mitglied,
            None,
        )
        .await;
    assert_eq!(liste["items"], json!([]));
    let (status, _) = p
        .call(
            "GET",
            &format!("/conversations/{chat}/beschluesse"),
            &fremd,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Protokoll: Entwurf, Fassung, Freigabe.
    let m = p
        .ok(
            "PUT",
            &format!("/meetings/{id}/protokoll"),
            &schrift,
            Some(json!({ "text": "# Protokoll\n## TOP 1: Begrüßung\nAlle da." })),
        )
        .await;
    // Speichern beendet die Sitzung nicht – das tut nur „Sitzung beenden“.
    assert_eq!(m["status"], "laufend");
    assert_eq!(m["rechte"]["vorschlagen"], true);
    assert_eq!(m["protokollFassung"], 1);
    let m = p
        .ok(
            "PATCH",
            &format!("/meetings/{id}"),
            &leitung,
            Some(json!({ "status": "beendet" })),
        )
        .await;
    assert_eq!(m["status"], "beendet");
    let (status, _) = p
        .call(
            "POST",
            &format!("/meetings/{id}/tops"),
            &mitglied,
            Some(json!({ "titel": "Spät" })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = p
        .call(
            "POST",
            &format!("/meetings/{id}/freigeben"),
            &mitglied,
            Some(json!({ "fassung": 1 })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Veraltete Fassung wird nicht ungesehen freigegeben.
    let (status, _) = p
        .call(
            "POST",
            &format!("/meetings/{id}/freigeben"),
            &schrift,
            Some(json!({ "fassung": 0 })),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/freigeben"),
            &schrift,
            Some(json!({ "fassung": 1 })),
        )
        .await;
    assert_eq!(m["status"], "freigegeben");
    assert_eq!(m["rechte"]["protokollieren"], false);
    assert!(m["protokollMessageId"].is_string());
    let verlauf = p
        .ok(
            "GET",
            &format!("/conversations/{chat}/messages"),
            &mitglied,
            None,
        )
        .await;
    assert!(verlauf["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["body"]
            .as_str()
            .is_some_and(|b| b.starts_with("*Protokoll*"))));

    // Nach der Freigabe ist alles fest – auch für Leitung und Admins.
    let gesperrt = [
        (
            "PUT",
            format!("/meetings/{id}/protokoll"),
            &schrift,
            json!({ "text": "neu" }),
        ),
        (
            "PATCH",
            format!("/meetings/{id}"),
            &leitung,
            json!({ "titel": "Neu" }),
        ),
        (
            "POST",
            format!("/meetings/{id}/beschluesse"),
            &schrift,
            json!({ "text": "Neu" }),
        ),
        (
            "PATCH",
            format!("/meetings/{id}/tops/{kasse}"),
            &leitung,
            json!({ "notizen": "x" }),
        ),
        (
            "PATCH",
            format!("/meetings/{id}/beschluesse/{entl}"),
            &leitung,
            json!({ "ja": 9 }),
        ),
        (
            "POST",
            format!("/meetings/{id}/freigeben"),
            &schrift,
            json!({ "fassung": 1 }),
        ),
    ];
    for (methode, pfad, wer, body) in gesperrt {
        let (status, _) = p.call(methode, &pfad, wer, Some(body)).await;
        assert_eq!(status, StatusCode::CONFLICT, "{methode} {pfad}");
    }
    // Löschen: das Mitglied nicht; der Admin des Chats schon (Moderation).
    let (status, _) = p
        .call("DELETE", &format!("/meetings/{id}"), &schrift, None)
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let liste = p
        .ok(
            "GET",
            &format!("/conversations/{chat}/meetings"),
            &mitglied,
            None,
        )
        .await;
    assert_eq!(liste["items"][0]["status"], "freigegeben");
    let (status, _) = p
        .call("DELETE", &format!("/meetings/{id}"), &leitung, None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

/// Zweimal gleichzeitig „Abstimmen“: genau eine Umfrage im Chat (Review).
#[tokio::test(flavor = "multi_thread")]
async fn gleichzeitig_abstimmen_ergibt_eine_umfrage() {
    let Some(p) = aufbauen().await else { return };
    let s = kurz();
    let leitung = p.konto(&format!("gleich{s}")).await;
    let zweite = p.konto(&format!("gleichb{s}")).await;
    let chat = p
        .ok(
            "POST",
            "/conversations",
            &leitung,
            Some(json!({ "type": "group", "title": "Verein", "memberIds": [zweite.id] })),
        )
        .await;
    let chat = chat["id"].as_str().unwrap().to_string();
    let m = p
        .ok(
            "POST",
            "/meetings",
            &leitung,
            Some(
                json!({ "conversationId": chat, "titel": "MV", "beginn": "2027-01-10T18:00:00Z" }),
            ),
        )
        .await;
    let id = m["id"].as_str().unwrap().to_string();
    let m = p
        .ok(
            "POST",
            &format!("/meetings/{id}/beschluesse"),
            &leitung,
            Some(json!({ "text": "Satzung ändern" })),
        )
        .await;
    let b = m["beschluesse"][0]["id"].as_str().unwrap().to_string();
    let uri = format!("/meetings/{id}/beschluesse/{b}/abstimmung");
    let (eins, zwei) = tokio::join!(
        p.call("POST", &uri, &leitung, Some(json!({}))),
        p.call("POST", &uri, &leitung, Some(json!({}))),
    );
    let mut status = [eins.0, zwei.0];
    status.sort();
    assert_eq!(status, [StatusCode::CREATED, StatusCode::CONFLICT]);
    let umfragen: i64 =
        sqlx::query_scalar("select count(*) from polls where conversation_id = $1::text::uuid")
            .bind(&chat)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(umfragen, 1);
}
