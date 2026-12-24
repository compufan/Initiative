//! Die weiteren Mail-Arten über die Senke: Sicherheitshinweise, Termine
//! (mit `.ics`), Erinnerung, Wochen-Zusammenfassung, Monatsabrechnung,
//! Verwaltung, Betriebsmeldung, Datenexport per Link, Löschbestätigung.
//!
//! Je Art: ausgelöst, Einstellung respektiert, nur bestätigte Adressen,
//! Drossel bzw. „genau einmal“. Eigene Testdatei (eigener Prozess, eigene
//! Senke); am besten gegen eine eigene Datenbank (`TEST_DATABASE_URL`), damit
//! kein anderer Testlauf die Zeilen der Warteschlange beansprucht.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use base64::Engine as _;
use chrono::{Duration, Utc};
use http_body_util::BodyExt;
use initiative_api::config::{Config, RegistrationMode};
use initiative_api::mail::{self, MailEinstellungen, SenkenMail};
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

const FIREFOX: &str = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";
const IPHONE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const GEHEIMNIS: &str = "betrieb-geheimnis-fuer-tests-0123456789";

/// Die Tests hier laufen nacheinander: Jeder Durchgang des Versands nimmt sich
/// auch die Mails der anderen, und nach dem Senden ist ihr Anhang geleert.
static EINZELN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Probe {
    _allein: tokio::sync::MutexGuard<'static, ()>,
    router: Router,
    state: AppState,
}

struct Konto {
    id: String,
    token: String,
    name: String,
    email: String,
}

impl Probe {
    async fn roh(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
        kopf: &[(&str, &str)],
    ) -> (StatusCode, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        for (name, wert) in kopf {
            builder = builder.header(*name, *wert);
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
        let (status, bytes) = self.roh(method, uri, token, body, &[]).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn sql(&self, anweisung: &str) {
        sqlx::query(anweisung)
            .execute(&self.state.pool)
            .await
            .unwrap();
    }

    /// Ein Konto mit Adresse; `bestaetigt` setzt die Bestätigung direkt (der
    /// Link selbst ist in `tests/email.rs` geprüft).
    async fn konto(&self, bestaetigt: bool) -> Konto {
        let code = format!("M{}", &Uuid::now_v7().simple().to_string()[20..]).to_uppercase();
        self.sql(&format!(
            "insert into invite_codes (code, max_uses) values ('{code}', 1)"
        ))
        .await;
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("ma{}", &kennung[kennung.len() - 12..]);
        let email = format!("{name}@beispiel.de");
        let (status, antwort) = self
            .call(
                "POST",
                "/api/v1/auth/register",
                None,
                Some(json!({
                    "username": name, "displayName": name, "password": "richtigespasswort",
                    "inviteCode": code, "email": email,
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{antwort}");
        let id = antwort["user"]["id"].as_str().unwrap().to_string();
        if bestaetigt {
            self.sql(&format!(
                "update users set email_bestaetigt_at = now() where id = '{id}'"
            ))
            .await;
        }
        Konto {
            id,
            token: antwort["accessToken"].as_str().unwrap().to_string(),
            name,
            email,
        }
    }

    async fn mail_einstellen(&self, konto: &Konto, mail: Value) {
        let (status, antwort) = self
            .call(
                "PATCH",
                "/api/v1/users/me",
                Some(&konto.token),
                Some(json!({ "settings": { "mail": mail } })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{antwort}");
    }

    async fn mails(&self, an: &str) -> Vec<SenkenMail> {
        // Ein Durchgang nimmt höchstens 20 Mails, die ältesten zuerst – andere
        // Tests hinterlassen in derselben Datenbank welche –, und ein paralleler
        // Test kann die Zeile gerade selbst beansprucht haben. Also so lange, bis
        // für diese Adresse nichts mehr ansteht.
        for _ in 0..100 {
            mail::dienst::durchgang(&self.state).await.unwrap();
            let sendet: i64 = sqlx::query_scalar(
                "select count(*) from mail_ausgang
                  where empfaenger = $1
                    and (status = 'sendet'
                         or (status = 'offen' and naechster_versuch_at <= now()))",
            )
            .bind(an.trim().to_lowercase())
            .fetch_one(&self.state.pool)
            .await
            .unwrap();
            if sendet == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        mail::senke_abholen(an)
    }

    async fn mails_von(&self, an: &str, vorlage: &str) -> Vec<SenkenMail> {
        self.mails(an)
            .await
            .into_iter()
            .filter(|m| m.vorlage == vorlage)
            .collect()
    }

    /// Den `.ics`-Anhang der jüngsten noch offenen Mail an `an` lesen – nach
    /// dem Versand wird er aus der Tabelle geleert.
    async fn ics_offen(&self, an: &str, vorlage: &str) -> String {
        let anhaenge: Value = sqlx::query_scalar(
            "select anhaenge from mail_ausgang
              where empfaenger = $1 and vorlage = $2 and status = 'offen'
              order by created_at desc limit 1",
        )
        .bind(an)
        .bind(vorlage)
        .fetch_one(&self.state.pool)
        .await
        .unwrap();
        let inhalt = anhaenge[0]["inhalt"].as_str().expect("Anhang");
        assert!(anhaenge[0]["typ"]
            .as_str()
            .unwrap()
            .starts_with("text/calendar"));
        String::from_utf8(
            base64::engine::general_purpose::STANDARD
                .decode(inhalt)
                .unwrap(),
        )
        .unwrap()
        .replace("\r\n ", "")
    }

    async fn anmelden(&self, konto: &Konto, ua: &str) {
        let (status, antwort) = self
            .roh(
                "POST",
                "/api/v1/auth/login",
                None,
                Some(json!({ "username": konto.name, "password": "richtigespasswort" })),
                &[("user-agent", ua)],
            )
            .await;
        assert_eq!(
            status,
            StatusCode::OK,
            "{}",
            String::from_utf8_lossy(&antwort)
        );
    }
}

async fn aufbauen() -> Option<Probe> {
    let allein = EINZELN.lock().await;
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("LOCAL_STORAGE_DIR", "./.data/test-uploads");
    let mut config = Config::from_env().expect("config");
    config.registration_mode = RegistrationMode::Invite;
    config.rate_limit = false;
    config.mail = MailEinstellungen::senke();
    config.betrieb_geheimnis = Some(GEHEIMNIS.into());
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        _allein: allein,
        router: app::build(state.clone()),
        state,
    })
}

#[tokio::test]
async fn sicherheit_neues_geraet_passwort_und_adresse() {
    let Some(p) = aufbauen().await else { return };
    let anna = p.konto(true).await;
    let ohne = p.konto(false).await;

    // Das Gerät der Registrierung ist gelernt; Firefox ist neu → Mail.
    p.anmelden(&anna, FIREFOX).await;
    let mails = p.mails_von(&anna.email, "sicherheit_anmeldung").await;
    assert_eq!(mails.len(), 1, "{mails:?}");
    assert!(mails[0].betreff.contains("Firefox auf Linux"));
    assert!(mails[0].text.contains("nicht abbestellen"));
    assert!(mails[0]
        .link
        .as_deref()
        .unwrap()
        .ends_with("/profil/einstellungen#geraete"));
    // Dasselbe Gerät noch einmal (andere Version): keine weitere Mail.
    p.anmelden(&anna, &FIREFOX.replace("128.0", "129.0")).await;
    p.anmelden(&anna, IPHONE).await;
    let mails = p.mails_von(&anna.email, "sicherheit_anmeldung").await;
    assert_eq!(mails.len(), 2);
    assert!(mails[1].betreff.contains("Safari auf iPhone"));

    // Unbestätigte Adresse: nie.
    p.anmelden(&ohne, FIREFOX).await;
    assert!(p
        .mails_von(&ohne.email, "sicherheit_anmeldung")
        .await
        .is_empty());

    // Passwort geändert – einheitlich mit Zeit und Link zur Geräteliste.
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/auth/password",
            Some(&anna.token),
            Some(json!({ "currentPassword": "richtigespasswort", "newPassword": "nochrichtigeres1" })),
        )
        .await;
    assert!(status.is_success(), "{status}");
    let mails = p.mails_von(&anna.email, "passwort_geaendert").await;
    assert_eq!(mails.len(), 1);
    assert!(mails[0].text.contains(" Uhr"), "{}", mails[0].text);

    // Adresse geändert: Nach der Bestätigung erfährt es die alte Adresse.
    let bert = p.konto(true).await;
    let neu = format!("neu.{}", bert.email);
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/auth/email",
            Some(&bert.token),
            Some(json!({ "email": neu, "passwort": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let link = p
        .mails_von(&neu, "bestaetigen")
        .await
        .pop()
        .unwrap()
        .link
        .unwrap();
    let token = link.split("#t=").nth(1).unwrap();
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let mails = p.mails_von(&bert.email, "email_geaendert").await;
    assert_eq!(mails.len(), 1);
    assert!(
        mails[0].text.contains("n***@beispiel.de"),
        "{}",
        mails[0].text
    );
    assert!(p.mails_von(&neu, "email_geaendert").await.is_empty());
}

#[tokio::test]
async fn einstellungen_werden_geprueft_und_aufgefuellt() {
    let Some(p) = aufbauen().await else { return };
    let anna = p.konto(true).await;
    for falsch in [
        json!({ "termine": "manchmal" }),
        json!({ "zusammenfassungTag": 8 }),
        json!({ "zusammenfassungStunde": "18" }),
        json!({ "zeitzone": "Mond/Krater" }),
        json!({ "sicherheit": false }),
    ] {
        let (status, _) = p
            .call(
                "PATCH",
                "/api/v1/users/me",
                Some(&anna.token),
                Some(json!({ "settings": { "mail": falsch } })),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{falsch}");
    }
    let (status, ich) = p
        .call(
            "PATCH",
            "/api/v1/users/me",
            Some(&anna.token),
            Some(json!({ "settings": { "mail": { "zusammenfassung": true, "zeitzone": "Asia/Tokyo" } } })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let mail = &ich["settings"]["mail"];
    assert_eq!(mail["zusammenfassung"], true);
    assert_eq!(mail["zeitzone"], "Asia/Tokyo");
    assert_eq!(mail["termine"], "aus", "Vorgabe bleibt");
    assert_eq!(mail["verwaltung"], true);
}

async fn termin(p: &Probe, von: &Konto, personen: &[&Konto], erinnerung: &[i32]) -> String {
    let ids: Vec<&str> = personen.iter().map(|k| k.id.as_str()).collect();
    // Einladen lässt sich nur, wer einen Chat mit dem Ersteller teilt.
    let (status, chat) = p
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&von.token),
            Some(json!({ "type": "group", "title": "Runde", "memberIds": ids })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let (status, termin) = p
        .call(
            "POST",
            "/api/v1/calendar/events",
            Some(&von.token),
            Some(json!({
                "title": "Grillen am See",
                "location": "Badestelle",
                "startsAt": Utc::now() + Duration::days(3),
                "endsAt": Utc::now() + Duration::days(3) + Duration::hours(2),
                "attendeeIds": ids,
                "reminderMinutes": erinnerung,
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{termin}");
    termin["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn termine_einladung_aenderung_absage_mit_ics() {
    let Some(p) = aufbauen().await else { return };
    let von = p.konto(true).await;
    let immer = p.konto(true).await;
    let aus = p.konto(true).await;
    let selten_aktiv = p.konto(true).await;
    let selten_weg = p.konto(true).await;
    let unbestaetigt = p.konto(false).await;
    p.mail_einstellen(&immer, json!({ "termine": "immer" }))
        .await;
    p.mail_einstellen(&selten_aktiv, json!({ "termine": "selten" }))
        .await;
    p.mail_einstellen(&selten_weg, json!({ "termine": "selten" }))
        .await;
    p.mail_einstellen(&unbestaetigt, json!({ "termine": "immer" }))
        .await;
    p.sql(&format!(
        "update users set last_seen_at = now() where id = '{}'",
        selten_aktiv.id
    ))
    .await;
    p.sql(&format!(
        "update users set last_seen_at = now() - interval '8 days' where id = '{}'",
        selten_weg.id
    ))
    .await;

    let id = termin(
        &p,
        &von,
        &[&immer, &aus, &selten_aktiv, &selten_weg, &unbestaetigt],
        &[],
    )
    .await;
    let ics = p.ics_offen(&immer.email, "termin_einladung").await;
    assert!(ics.contains("METHOD:REQUEST"), "{ics}");
    assert!(ics.contains(&format!("UID:{id}@")));
    assert!(ics.contains(&format!("mailto:{}", immer.email)));
    assert!(ics.contains("SUMMARY:Grillen am See"));
    assert!(ics.contains("LOCATION:Badestelle"));

    let einladung = p.mails_von(&immer.email, "termin_einladung").await;
    assert_eq!(einladung.len(), 1);
    assert_eq!(einladung[0].anhaenge, vec!["einladung.ics".to_string()]);
    assert!(einladung[0].text.contains("Wo: Badestelle"));
    assert!(einladung[0].text.contains("Einstellungen → E-Mails"));
    assert_eq!(
        p.mails_von(&selten_weg.email, "termin_einladung")
            .await
            .len(),
        1
    );
    assert!(p
        .mails_von(&selten_aktiv.email, "termin_einladung")
        .await
        .is_empty());
    assert!(p.mails_von(&aus.email, "termin_einladung").await.is_empty());
    assert!(p
        .mails_von(&unbestaetigt.email, "termin_einladung")
        .await
        .is_empty());
    assert!(p.mails_von(&von.email, "termin_einladung").await.is_empty());

    // Verschoben: Aktualisierung (REQUEST mit höherer SEQUENCE) – auch an
    // „selten“, die gerade aktiv sind, damit ihr Kalender stimmt.
    let sequenz_vorher: i64 =
        sqlx::query_scalar("select stand from calendar_events where id = $1::uuid")
            .bind(&id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/api/v1/calendar/events/{id}"),
            Some(&von.token),
            Some(json!({ "startsAt": Utc::now() + Duration::days(4), "endsAt": Utc::now() + Duration::days(4) + Duration::hours(1) })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let ics = p.ics_offen(&immer.email, "termin_aenderung").await;
    let sequenz: i64 = ics
        .split("SEQUENCE:")
        .nth(1)
        .unwrap()
        .split("\r\n")
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert!(sequenz > sequenz_vorher, "{sequenz} > {sequenz_vorher}");
    assert_eq!(p.mails_von(&immer.email, "termin_aenderung").await.len(), 1);
    assert_eq!(
        p.mails_von(&selten_aktiv.email, "termin_aenderung")
            .await
            .len(),
        1
    );
    assert!(p.mails_von(&aus.email, "termin_aenderung").await.is_empty());

    // Abgesagt: CANCEL.
    let (status, _) = p
        .call(
            "PATCH",
            &format!("/api/v1/calendar/events/{id}"),
            Some(&von.token),
            Some(json!({ "status": "cancelled" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let ics = p.ics_offen(&immer.email, "termin_absage").await;
    assert!(ics.contains("METHOD:CANCEL"));
    assert!(ics.contains("STATUS:CANCELLED"));
    let absage = p.mails_von(&immer.email, "termin_absage").await;
    assert_eq!(absage.len(), 1);
    assert_eq!(absage[0].anhaenge, vec!["absage.ics".to_string()]);

    // Ausladen: CANCEL nur an die ausgeladene Person.
    let id2 = termin(&p, &von, &[&immer, &selten_weg], &[]).await;
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/api/v1/calendar/events/{id2}/attendees/{}", immer.id),
            Some(&von.token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let absagen = p.mails_von(&immer.email, "termin_absage").await;
    assert_eq!(absagen.len(), 2);
    assert!(absagen[1].text.contains("nicht mehr eingeladen"));
    assert_eq!(
        p.mails_von(&selten_weg.email, "termin_absage").await.len(),
        1
    );

    // Gelöscht: CANCEL an die Übrigen.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/api/v1/calendar/events/{id2}"),
            Some(&von.token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let absagen = p.mails_von(&selten_weg.email, "termin_absage").await;
    assert_eq!(absagen.len(), 2);
    assert!(absagen[1].text.contains("gelöscht"));
}

#[tokio::test]
async fn erinnerung_per_mail_genau_einmal() {
    let Some(p) = aufbauen().await else { return };
    let von = p.konto(true).await;
    let will = p.konto(true).await;
    let will_nicht = p.konto(true).await;
    p.mail_einstellen(&will, json!({ "erinnerungen": true }))
        .await;
    let id = termin(&p, &von, &[&will, &will_nicht], &[60]).await;
    // Beginn in 30 Minuten, angelegt vor zwei Stunden: die 60-Minuten-
    // Erinnerung ist fällig.
    p.sql(&format!(
        "update calendar_events
            set starts_at = now() + interval '30 minutes', ends_at = now() + interval '90 minutes',
                created_at = now() - interval '2 hours'
          where id = '{id}'"
    ))
    .await;
    let bilanz = initiative_api::services::vorab::durchgang(&p.state, Utc::now()).await;
    assert!(bilanz.beansprucht >= 2, "{bilanz:?}");
    initiative_api::services::vorab::durchgang(&p.state, Utc::now()).await;
    let mails = p.mails_von(&will.email, "termin_erinnerung").await;
    assert_eq!(mails.len(), 1, "genau einmal");
    assert!(
        mails[0].betreff.contains("1 Stunde"),
        "{}",
        mails[0].betreff
    );
    assert!(p
        .mails_von(&will_nicht.email, "termin_erinnerung")
        .await
        .is_empty());
}

#[tokio::test]
async fn wochen_zusammenfassung_einmal_ohne_heikles() {
    let Some(p) = aufbauen().await else { return };
    let anna = p.konto(true).await;
    let bert = p.konto(true).await;
    let cora = p.konto(true).await;
    let (status, chat) = p
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna.token),
            Some(json!({ "type": "group", "title": "Garten", "memberIds": [bert.id, cora.id] })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    for text in ["Erste Nachricht", "Wer giesst am Sonntag?"] {
        let (status, _) = p
            .call(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                Some(&anna.token),
                Some(
                    json!({ "type": "text", "body": text, "clientId": Uuid::now_v7().to_string() }),
                ),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);
    }
    // Eine selbstlöschende Nachricht zählt nicht und erscheint nicht.
    p.sql(&format!(
        "insert into messages (id, conversation_id, sender_id, type, body, expires_at)
         values ('{}', '{chat}', '{}', 'text', 'GEHEIM', now() + interval '1 day')",
        Uuid::now_v7(),
        anna.id
    ))
    .await;

    // Wochentag und Stunde = jetzt in Berlin: Der Dienst nimmt sie heute.
    let (tag, stunde): (i32, i32) = sqlx::query_as(
        "select extract(isodow from now() at time zone 'Europe/Berlin')::int,
                extract(hour from now() at time zone 'Europe/Berlin')::int",
    )
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    p.mail_einstellen(
        &bert,
        json!({ "zusammenfassung": true, "zusammenfassungTag": tag, "zusammenfassungStunde": stunde }),
    )
    .await;
    p.mail_einstellen(
        &cora,
        json!({ "zusammenfassung": true, "zusammenfassungNurAnzahl": true,
                "zusammenfassungTag": tag, "zusammenfassungStunde": stunde }),
    )
    .await;

    let bilanz = initiative_api::services::mail_dienste::durchgang(&p.state).await;
    assert!(bilanz.zusammenfassungen >= 2, "{bilanz:?}");
    initiative_api::services::mail_dienste::durchgang(&p.state).await;

    let mails = p.mails_von(&bert.email, "zusammenfassung").await;
    assert_eq!(mails.len(), 1, "genau einmal je Woche");
    assert!(
        mails[0].text.contains("Garten: 2 neue Nachrichten"),
        "{}",
        mails[0].text
    );
    assert!(mails[0].text.contains("Wer giesst am Sonntag?"));
    assert!(!mails[0].text.contains("GEHEIM"));
    let mails = p.mails_von(&cora.email, "zusammenfassung").await;
    assert_eq!(mails.len(), 1);
    assert!(mails[0].text.contains("Garten: 2 neue Nachrichten"));
    assert!(!mails[0].text.contains("Sonntag"), "nur Anzahlen");
    // Wer nichts eingestellt hat, bekommt nichts.
    assert!(p.mails_von(&anna.email, "zusammenfassung").await.is_empty());

    // Stummgeschaltet: nichts mehr (direkt über die Funktion, nächste Woche).
    p.sql(&format!(
        "update conversation_members set muted_until = now() + interval '100 years'
          where conversation_id = '{chat}' and user_id = '{}'",
        bert.id
    ))
    .await;
    let bert_id = Uuid::parse_str(&bert.id).unwrap();
    assert!(
        !initiative_api::services::mail_dienste::zusammenfassung_senden(
            &p.state, bert_id, "2099-01"
        )
        .await
        .unwrap()
    );
}

#[tokio::test]
async fn monatsabrechnung_offene_betraege() {
    let Some(p) = aufbauen().await else { return };
    let anna = p.konto(true).await;
    let bert = p.konto(true).await;
    let (_, chat) = p
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&anna.token),
            Some(json!({ "type": "group", "title": "WG", "memberIds": [bert.id] })),
        )
        .await;
    let chat = chat["id"].as_str().unwrap().to_string();
    let (status, ausgabe) = p
        .call(
            "POST",
            "/api/v1/expenses",
            Some(&anna.token),
            Some(json!({
                "conversationId": chat, "title": "Einkauf", "amountCents": 2460,
                "paidBy": anna.id, "shares": [{ "userId": anna.id }, { "userId": bert.id }],
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{ausgabe}");
    p.mail_einstellen(&anna, json!({ "ausgaben": true })).await;
    let anna_id = Uuid::parse_str(&anna.id).unwrap();
    let bert_id = Uuid::parse_str(&bert.id).unwrap();
    use initiative_api::services::mail_dienste::abrechnung_senden;
    assert!(abrechnung_senden(&p.state, anna_id, "2026-11")
        .await
        .unwrap());
    assert!(
        !abrechnung_senden(&p.state, anna_id, "2026-11")
            .await
            .unwrap(),
        "genau einmal"
    );
    let mails = p.mails_von(&anna.email, "ausgaben_monat").await;
    assert_eq!(mails.len(), 1);
    assert!(mails[0].text.contains("November 2026"));
    assert!(
        mails[0]
            .text
            .contains(&format!("WG: {} schuldet dir 12,30 €", bert.name)),
        "{}",
        mails[0].text
    );
    // Der Dienst selbst nimmt nur, wer es eingeschaltet hat: Bert nicht.
    initiative_api::services::mail_dienste::durchgang(&p.state).await;
    assert!(p.mails_von(&bert.email, "ausgaben_monat").await.is_empty());
    // Ohne offene Beträge keine Mail.
    let cora = p.konto(true).await;
    let cora_id = Uuid::parse_str(&cora.id).unwrap();
    assert!(!abrechnung_senden(&p.state, cora_id, "2026-11")
        .await
        .unwrap());
    let _ = bert_id;
}

#[tokio::test]
async fn verwaltung_meldung_beitritt_und_betrieb() {
    let Some(p) = aufbauen().await else { return };
    let admin = p.konto(true).await;
    let admin_still = p.konto(true).await;
    let melder = p.konto(true).await;
    let ziel = p.konto(true).await;
    p.sql(&format!(
        "update users set is_admin = true where id in ('{}', '{}')",
        admin.id, admin_still.id
    ))
    .await;
    // Wie beim Freischalten mit dem Admin-Passwort: auch globaler Admin. Nur
    // die bekommen Betriebsmeldungen, sobald es weitere Instanzen gibt – und
    // die kann ein früheres Testprogramm in derselben Datenbank angelegt haben.
    p.sql(&format!(
        "insert into konten.globale_admins (konto_id) values ('{}'), ('{}') on conflict do nothing",
        admin.id, admin_still.id
    ))
    .await;
    p.mail_einstellen(&admin_still, json!({ "verwaltung": false }))
        .await;

    let (status, _) = p
        .call(
            "POST",
            "/api/v1/meldungen",
            Some(&melder.token),
            Some(json!({ "userId": ziel.id, "grund": "spam", "freitext": "INHALT" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let mails = p.mails_von(&admin.email, "verwaltung_meldung").await;
    assert_eq!(mails.len(), 1);
    assert!(mails[0].text.contains("spam"));
    assert!(!mails[0].text.contains("INHALT"), "kein Inhalt per Mail");
    assert!(p
        .mails_von(&admin_still.email, "verwaltung_meldung")
        .await
        .is_empty());

    // Beitrittsanfrage an die Admins der Gruppe.
    let (_, chat) = p
        .call(
            "POST",
            "/api/v1/conversations",
            Some(&ziel.token),
            Some(json!({ "type": "group", "title": "Chor", "memberIds": [melder.id] })),
        )
        .await;
    let chat = chat["id"].as_str().unwrap().to_string();
    let (status, link) = p
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/einladungen"),
            Some(&ziel.token),
            Some(json!({ "freigabe": true })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{link}");
    let token = link["token"].as_str().unwrap();
    let (status, _) = p
        .call(
            "POST",
            &format!("/api/v1/beitritt/{token}"),
            Some(&admin.token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let mails = p.mails_von(&ziel.email, "verwaltung_beitritt").await;
    assert_eq!(mails.len(), 1);
    assert!(mails[0].betreff.contains("Chor"));
    assert!(p
        .mails_von(&melder.email, "verwaltung_beitritt")
        .await
        .is_empty());

    // Betriebsmeldung vom Host: Geheimnis nötig, gedrosselt je Art.
    let (status, _) = p
        .roh(
            "POST",
            "/api/v1/betrieb/meldung",
            None,
            Some(json!({ "art": "backup" })),
            &[("authorization", "Bearer falsch")],
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    p.sql("delete from mail_drossel where schluessel = 'sicherung:kalt-sicherung'")
        .await;
    let kopf = format!("Bearer {GEHEIMNIS}");
    let (status, antwort) = p
        .roh(
            "POST",
            "/api/v1/betrieb/meldung",
            None,
            Some(json!({ "art": "kalt-sicherung", "hinweis": "Exit 3" })),
            &[("authorization", kopf.as_str())],
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let antwort: Value = serde_json::from_slice(&antwort).unwrap();
    assert!(antwort["gemeldet"].as_u64().unwrap() >= 1, "{antwort}");
    let (_, antwort) = p
        .roh(
            "POST",
            "/api/v1/betrieb/meldung",
            None,
            Some(json!({ "art": "kalt-sicherung" })),
            &[("authorization", kopf.as_str())],
        )
        .await;
    let antwort: Value = serde_json::from_slice(&antwort).unwrap();
    assert_eq!(antwort["gemeldet"], 0, "gedrosselt");
    let mails = p.mails_von(&admin.email, "betrieb_sicherung").await;
    assert_eq!(mails.len(), 1);
    assert!(mails[0].text.contains("Exit 3"));
    assert!(p
        .mails_von(&admin_still.email, "betrieb_sicherung")
        .await
        .is_empty());

    // Platte/Storage Box teilen dieselbe Drossel: zweimal hintereinander → eine.
    p.sql("delete from mail_drossel where schluessel = 'test-platte'")
        .await;
    let erst = mail::arten::betrieb_melden(
        &p.state.pool,
        &p.state.config.mail,
        "test-platte",
        24,
        "betrieb_platte",
        json!({ "belegt": 95, "frei": "1.0 GB", "schwelle": 90 }),
    )
    .await
    .unwrap();
    let dann = mail::arten::betrieb_melden(
        &p.state.pool,
        &p.state.config.mail,
        "test-platte",
        24,
        "betrieb_platte",
        json!({ "belegt": 96, "frei": "0.9 GB", "schwelle": 90 }),
    )
    .await
    .unwrap();
    assert!(erst >= 1);
    assert_eq!(dann, 0);
}

#[tokio::test]
async fn datenexport_per_link_und_loeschbestaetigung() {
    let Some(p) = aufbauen().await else { return };
    let anna = p.konto(true).await;
    let fremd = p.konto(true).await;
    let ohne = p.konto(false).await;

    let (status, _) = p
        .call(
            "POST",
            "/api/v1/users/me/export/anfordern",
            Some(&ohne.token),
            None,
        )
        .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "nur mit bestätigter Adresse"
    );

    let (status, _) = p
        .call(
            "POST",
            "/api/v1/users/me/export/anfordern",
            Some(&anna.token),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    // Ein paralleler Test kann den Export gerade selbst beansprucht haben
    // (gleiche Datenbank): warten, bis er für Anna fertig ist.
    let anna_uuid: Uuid = anna.id.parse().unwrap();
    for _ in 0..100 {
        initiative_api::services::mail_dienste::exporte_erzeugen(&p.state).await;
        let offen: i64 = sqlx::query_scalar(
            "select count(*) from datenexporte where user_id = $1 and status = 'offen'",
        )
        .bind(anna_uuid)
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
        if offen == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let mail = p
        .mails_von(&anna.email, "datenexport")
        .await
        .pop()
        .expect("Mail");
    let link = mail.link.unwrap();
    assert!(link.contains("/datenexport#t="));
    let token = link.split("#t=").nth(1).unwrap().to_string();

    // Fremdes Konto: der Link nützt nichts.
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/users/me/export/abholen",
            Some(&fremd.token),
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Ohne Anmeldung auch nicht.
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/users/me/export/abholen",
            None,
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, export) = p
        .call(
            "POST",
            "/api/v1/users/me/export/abholen",
            Some(&anna.token),
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(export["konto"]["benutzername"], anna.name.as_str());
    // Einmalig.
    let (status, _) = p
        .call(
            "POST",
            "/api/v1/users/me/export/abholen",
            Some(&anna.token),
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let rest: Option<Value> = sqlx::query_scalar(
        "select inhalt from datenexporte where user_id = $1::uuid order by created_at desc limit 1",
    )
    .bind(&anna.id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert!(rest.is_none(), "nach dem Abruf gelöscht");

    // Konto löschen: Bestätigung an die zuletzt bestätigte Adresse, ohne Konto.
    let (status, _) = p
        .call(
            "DELETE",
            "/api/v1/users/me",
            Some(&anna.token),
            Some(json!({ "password": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let mails = p.mails_von(&anna.email, "konto_geloescht").await;
    assert_eq!(mails.len(), 1);
    assert!(mails[0].text.contains("letzte Mail"));
    let (status, _) = p
        .call(
            "DELETE",
            "/api/v1/users/me",
            Some(&ohne.token),
            Some(json!({ "password": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(p.mails_von(&ohne.email, "konto_geloescht").await.is_empty());
}
