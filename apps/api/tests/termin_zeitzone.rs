//! Serien laufen in der Zeitzone des Termins (`migrations/0072_termin_zeitzone.sql`).
//!
//! Vorher rechnete der Server die Reihe in UTC fort: „dienstags 19 Uhr“ in
//! Berlin stand nach der Zeitumstellung um 20 Uhr im Kalender, in den
//! Vorkommen und im Abo.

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
}

impl Probe {
    async fn roh(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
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
        (status, bytes.to_vec())
    }

    async fn call(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let (status, bytes) = self.roh(method, uri, token, body).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// (Zugriffstoken, Kalender-Abo-Schlüssel)
    async fn konto(&self) -> (String, String) {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("zone{}", &kennung[kennung.len() - 12..]);
        let (status, body) = self
            .call(
                "POST",
                "/api/v1/auth/register",
                None,
                Some(json!({ "username": name, "displayName": name, "password": "richtigespasswort" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["calendarToken"].as_str().unwrap().to_string(),
        )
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
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("LOCAL_STORAGE_DIR", "./.data/test-uploads");
    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state),
    })
}

fn stunden(vorkommen: &Value) -> Vec<String> {
    vorkommen["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["startsAt"].as_str().unwrap()[..16].to_string())
        .collect()
}

#[tokio::test]
async fn neunzehn_uhr_bleibt_neunzehn_uhr_ueber_die_zeitumstellung() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
        return;
    };
    let (token, abo) = probe.konto().await;
    let termin = |zone: Option<&str>| {
        let mut body = json!({
            "title": "Probe",
            // Dienstag, 16. März 2027, 19:00 in Berlin (Winterzeit).
            "startsAt": "2027-03-16T18:00:00Z",
            "endsAt": "2027-03-16T20:00:00Z",
            "rrule": "FREQ=WEEKLY;COUNT=4",
        });
        if let Some(zone) = zone {
            body["zeitzone"] = json!(zone);
        }
        body
    };

    // Eine Zone, die der Server nicht kennt, wird abgelehnt.
    for falsch in ["Mars/Olympus", "", "Europe/Berlin\r\nX"] {
        let (status, body) = probe
            .call(
                "POST",
                "/api/v1/calendar/events",
                Some(&token),
                Some(termin(Some(falsch))),
            )
            .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{falsch:?}: {body}"
        );
    }

    // Ohne Angabe (ältere App-Stände): Berliner Zeit.
    let (status, ohne) = probe
        .call(
            "POST",
            "/api/v1/calendar/events",
            Some(&token),
            Some(termin(None)),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{ohne}");
    assert_eq!(ohne["zeitzone"], "Europe/Berlin");

    let (status, termin) = probe
        .call(
            "POST",
            "/api/v1/calendar/events",
            Some(&token),
            Some(termin(Some("Europe/Berlin"))),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{termin}");
    let id = termin["id"].as_str().unwrap().to_string();
    let vorkommen_url =
        format!("/api/v1/calendar/events/{id}/occurrences?from=2027-03-01T00:00:00Z&to=2027-05-01T00:00:00Z");
    let (status, vorkommen) = probe.call("GET", &vorkommen_url, Some(&token), None).await;
    assert_eq!(status, StatusCode::OK, "{vorkommen}");
    // Am 28. März wird umgestellt: danach 17:00 UTC – weiter 19:00 in Berlin.
    assert_eq!(
        stunden(&vorkommen),
        [
            "2027-03-16T18:00",
            "2027-03-23T18:00",
            "2027-03-30T17:00",
            "2027-04-06T17:00"
        ]
    );

    // Die Liste des Kalenders rechnet genauso (das Fenster schneidet nur die Umstellung).
    let (status, liste) = probe
        .call(
            "GET",
            "/api/v1/calendar/events?from=2027-03-29T00:00:00Z&to=2027-03-31T00:00:00Z",
            Some(&token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{liste}");
    assert!(liste.to_string().contains(&id), "{liste}");

    // Im Abo: Wanduhrzeit mit TZID und die passende VTIMEZONE.
    let (status, ics) = probe
        .roh(
            "GET",
            &format!("/api/v1/calendar/{abo}/feed.ics"),
            None,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let ics = String::from_utf8(ics).unwrap().replace("\r\n ", "");
    assert!(
        ics.contains("DTSTART;TZID=Europe/Berlin:20270316T190000\r\n"),
        "{ics}"
    );
    assert!(
        ics.contains("BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\n"),
        "{ics}"
    );

    // Ändern ohne Zone lässt sie stehen; mit Zone gilt die neue.
    let pfad = format!("/api/v1/calendar/events/{id}");
    let (status, geaendert) = probe
        .call(
            "PATCH",
            &pfad,
            Some(&token),
            Some(json!({ "title": "Neu" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{geaendert}");
    assert_eq!(geaendert["zeitzone"], "Europe/Berlin");
    let (status, body) = probe
        .call(
            "PATCH",
            &pfad,
            Some(&token),
            Some(json!({ "zeitzone": "Nirgendwo" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let (status, geaendert) = probe
        .call(
            "PATCH",
            &pfad,
            Some(&token),
            Some(json!({ "zeitzone": "America/New_York" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{geaendert}");
    assert_eq!(geaendert["zeitzone"], "America/New_York");
    // In New York ist der Beginn Dienstag 14:00 (EDT ab 14. März): bleibt 14:00 dort.
    let (_, vorkommen) = probe.call("GET", &vorkommen_url, Some(&token), None).await;
    assert_eq!(
        stunden(&vorkommen),
        [
            "2027-03-16T18:00",
            "2027-03-23T18:00",
            "2027-03-30T18:00",
            "2027-04-06T18:00"
        ]
    );
}
