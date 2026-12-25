//! E-Mail: Registrierung mit Einladungscode und Adresse, Bestätigung,
//! Adresse ändern, Passwort vergessen, Bestandskonten und der Notfall-Code.
//!
//! Mails landen in der Senke (`mail::senke_abholen`); der Versanddienst wird
//! hier von Hand angestossen (`mail::dienst::durchgang`).

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use initiative_api::config::{Config, RegistrationMode};
use initiative_api::mail::{self, MailEinstellungen, SenkenMail};
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

struct Probe {
    router: Router,
    state: AppState,
}

impl Probe {
    async fn call(
        &self,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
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
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn code(&self, nutzungen: i32) -> String {
        let code = format!("T{}", &Uuid::now_v7().simple().to_string()[20..]).to_uppercase();
        sqlx::query("insert into invite_codes (code, max_uses) values ($1, $2)")
            .bind(&code)
            .bind(nutzungen)
            .execute(&self.state.pool)
            .await
            .unwrap();
        code
    }

    async fn registrieren(&self, code: &str, email: Option<&str>) -> (StatusCode, Value) {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("em{}", &kennung[kennung.len() - 12..]);
        let mut rumpf = json!({
            "username": name,
            "displayName": name,
            "password": "richtigespasswort",
            "inviteCode": code,
        });
        if let Some(email) = email {
            rumpf["email"] = json!(email);
        }
        self.call("POST", "/api/v1/auth/register", None, Some(rumpf))
            .await
    }

    /// Mails an diese Adresse nach einem Durchgang des Versanddienstes.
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

    async fn token_aus(&self, an: &str, vorlage: &str) -> String {
        let mails = self.mails(an).await;
        let mail = mails
            .iter()
            .rev()
            .find(|m| m.vorlage == vorlage)
            .unwrap_or_else(|| panic!("keine Mail {vorlage} an {an}: {mails:?}"));
        let link = mail.link.as_deref().expect("Link");
        assert!(mail.text.contains(link), "Link steht im Text");
        link.split("#t=")
            .nth(1)
            .expect("Token im Fragment")
            .to_string()
    }
}

fn adresse() -> String {
    format!("Test.{}@Beispiel.de", Uuid::now_v7().simple())
}

async fn aufbauen(pflicht: bool) -> Option<Probe> {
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
    config.mail = MailEinstellungen {
        pflicht,
        ..MailEinstellungen::senke()
    };
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

#[tokio::test]
async fn registrierung_verbraucht_nutzungen_auch_im_rennen() {
    let Some(probe) = aufbauen(true).await else {
        return;
    };
    let code = probe.code(2).await;

    // Ohne Adresse, mit kaputter Adresse: abgelehnt, nichts verbraucht.
    let (status, _) = probe.registrieren(&code, None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = probe.registrieren(&code, Some("kein-at")).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Fünf gleichzeitig um zwei Nutzungen: genau zwei kommen durch.
    let adressen: Vec<String> = (0..5).map(|_| adresse()).collect();
    let klein = code.to_lowercase();
    let versuche = adressen.iter().map(|a| probe.registrieren(&klein, Some(a)));
    let ergebnisse = futures_util::future::join_all(versuche).await;
    let angelegt = ergebnisse
        .iter()
        .filter(|(s, _)| *s == StatusCode::CREATED)
        .count();
    assert_eq!(angelegt, 2, "{ergebnisse:?}");
    for (status, _) in &ergebnisse {
        assert!(
            *status == StatusCode::CREATED || *status == StatusCode::FORBIDDEN,
            "{status}"
        );
    }
    let (genutzt, eingeloest): (i32, i64) = sqlx::query_as(
        "select uses, (select count(*) from invite_redemptions r where r.code = c.code)
           from invite_codes c where code = $1",
    )
    .bind(&code)
    .fetch_one(&probe.state.pool)
    .await
    .unwrap();
    assert_eq!((genutzt, eingeloest), (2, 2));
    // Abgewiesene haben kein Konto hinterlassen.
    let konten: i64 = sqlx::query_scalar("select count(*) from users where email = any($1)")
        .bind(
            adressen
                .iter()
                .map(|a| a.to_lowercase())
                .collect::<Vec<_>>(),
        )
        .fetch_one(&probe.state.pool)
        .await
        .unwrap();
    assert_eq!(konten, 2);

    // Dieselbe Adresse in anderer Schreibweise ist vergeben.
    let erfolgreich = ergebnisse
        .iter()
        .find(|(s, _)| *s == StatusCode::CREATED)
        .unwrap();
    let vergeben = erfolgreich.1["user"]["email"]
        .as_str()
        .unwrap()
        .to_uppercase();
    let (status, _) = probe
        .registrieren(&probe.code(1).await, Some(&vergeben))
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn bestaetigen_und_anmelden_mit_adresse() {
    let Some(probe) = aufbauen(true).await else {
        return;
    };
    let email = adresse();
    let (status, konto) = probe.registrieren(&probe.code(1).await, Some(&email)).await;
    assert_eq!(status, StatusCode::CREATED, "{konto}");
    assert_eq!(konto["user"]["email"], json!(email.to_lowercase()));
    assert_eq!(konto["user"]["emailBestaetigt"], json!(false));
    let zugriff = konto["accessToken"].as_str().unwrap().to_string();

    // Kein Token steht in einer Tabelle, nicht einmal in der Warteschlange.
    let token = probe.token_aus(&email, "bestaetigen").await;
    let roh: i64 = sqlx::query_scalar(
        "select count(*) from mail_ausgang where werte::text like '%' || $1 || '%'",
    )
    .bind(&token)
    .fetch_one(&probe.state.pool)
    .await
    .unwrap();
    assert_eq!(roh, 0);

    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": "falsch" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, antwort) = probe
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    // Einmalig.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (_, ich) = probe
        .call("GET", "/api/v1/auth/me", Some(&zugriff), None)
        .await;
    assert_eq!(ich["emailBestaetigt"], json!(true));

    // Anmelden mit der Adresse statt dem Namen.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({ "username": email.to_uppercase(), "password": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn adresse_aendern_erst_nach_bestaetigung() {
    let Some(probe) = aufbauen(true).await else {
        return;
    };
    let alt = adresse();
    let (_, konto) = probe.registrieren(&probe.code(1).await, Some(&alt)).await;
    let zugriff = konto["accessToken"].as_str().unwrap().to_string();
    let token = probe.token_aus(&alt, "bestaetigen").await;
    probe
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": token })),
        )
        .await;

    let neu = adresse();
    // Bestätigte Adresse ändern braucht das Passwort.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/email",
            Some(&zugriff),
            Some(json!({ "email": neu, "passwort": "falschespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, ich) = probe
        .call(
            "POST",
            "/api/v1/auth/email",
            Some(&zugriff),
            Some(json!({ "email": neu, "passwort": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ich}");
    assert_eq!(ich["email"], json!(alt.to_lowercase()), "alte bleibt aktiv");
    assert_eq!(ich["emailNeu"], json!(neu.to_lowercase()));

    let hinweis = probe.mails(&alt).await;
    assert!(hinweis
        .iter()
        .any(|m| m.vorlage == "adresse_aendern_hinweis"));
    let token = probe.token_aus(&neu, "bestaetigen").await;
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": token })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, ich) = probe
        .call("GET", "/api/v1/auth/me", Some(&zugriff), None)
        .await;
    assert_eq!(ich["email"], json!(neu.to_lowercase()));
    assert_eq!(ich["emailNeu"], Value::Null);
    assert_eq!(ich["emailBestaetigt"], json!(true));
}

#[tokio::test]
async fn passwort_vergessen_bis_neues_passwort() {
    let Some(probe) = aufbauen(true).await else {
        return;
    };
    let email = adresse();
    let (_, konto) = probe.registrieren(&probe.code(1).await, Some(&email)).await;
    let name = konto["user"]["username"].as_str().unwrap().to_string();
    let erneuern = konto["refreshToken"].as_str().unwrap().to_string();

    // Unbestätigt: gleiche Antwort, aber kein Link.
    let (status_a, antwort_a) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-vergessen",
            None,
            Some(json!({ "email": email, "passwort": "richtigespasswort" })),
        )
        .await;
    assert!(!probe
        .mails(&email)
        .await
        .iter()
        .any(|m| m.vorlage == "zuruecksetzen"));
    let token = probe.token_aus(&email, "bestaetigen").await;
    probe
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": token })),
        )
        .await;

    // Unbekannte Adresse und bekannte: dieselbe Antwort.
    let (status_b, antwort_b) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-vergessen",
            None,
            Some(json!({ "email": adresse() })),
        )
        .await;
    let (status_c, antwort_c) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-vergessen",
            None,
            Some(json!({ "email": email, "passwort": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status_a, StatusCode::ACCEPTED);
    assert_eq!((status_a, &antwort_a), (status_b, &antwort_b));
    assert_eq!((status_b, &antwort_b), (status_c, &antwort_c));

    let token = probe.token_aus(&email, "zuruecksetzen").await;
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-neu",
            None,
            Some(json!({ "token": "falsch", "newPassword": "ganzneuespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-neu",
            None,
            Some(json!({ "token": token, "newPassword": "ganzneuespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // Einmalig.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-neu",
            None,
            Some(json!({ "token": token, "newPassword": "nochmalneuespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Alte Sitzung beendet, neues Passwort gilt, Hinweis-Mail ist raus.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/refresh",
            None,
            Some(json!({ "refreshToken": erneuern })),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({ "username": name, "password": "ganzneuespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(probe
        .mails(&email)
        .await
        .iter()
        .any(|m| m.vorlage == "passwort_geaendert"));

    // Abgelaufener Link.
    probe
        .call(
            "POST",
            "/api/v1/auth/passwort-vergessen",
            None,
            Some(json!({ "email": email, "passwort": "richtigespasswort" })),
        )
        .await;
    let token = probe.token_aus(&email, "zuruecksetzen").await;
    sqlx::query(
        "update email_tokens set gueltig_bis = now() - interval '1 minute'
          where token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
    )
    .bind(&token)
    .execute(&probe.state.pool)
    .await
    .unwrap();
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-neu",
            None,
            Some(json!({ "token": token, "newPassword": "ganzneuespasswort2" })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn bestandskonto_ohne_adresse_wird_gefragt() {
    let Some(probe) = aufbauen(false).await else {
        return;
    };
    let (status, konto) = probe.registrieren(&probe.code(1).await, None).await;
    assert_eq!(status, StatusCode::CREATED, "{konto}");
    let zugriff = konto["accessToken"].as_str().unwrap().to_string();
    assert_eq!(konto["user"]["email"], Value::Null);
    assert_eq!(konto["user"]["emailErinnernAb"], Value::Null);
    // Ohne Pflicht (Entwicklung) fragt die App nicht nach.
    assert_eq!(konto["user"]["emailNachfragen"], json!(false));

    let (status, ich) = probe
        .call("POST", "/api/v1/auth/email/spaeter", Some(&zugriff), None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(ich["emailErinnernAb"].is_string());

    // Auch die erste Adresse nur mit Passwort: Sie kann es später zurücksetzen.
    let email = adresse();
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/email",
            Some(&zugriff),
            Some(json!({ "email": email.clone() })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, ich) = probe
        .call(
            "POST",
            "/api/v1/auth/email",
            Some(&zugriff),
            Some(json!({ "email": email, "passwort": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{ich}");
    assert_eq!(ich["email"], json!(email.to_lowercase()));
    let (status, _) = probe
        .call("POST", "/api/v1/auth/email/erneut", Some(&zugriff), None)
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    // Nur der neueste Link gilt. Ein paralleler Test kann die erste Mail
    // schon zugestellt haben – dann muss ihr Link tot sein; sonst wurde sie
    // verworfen.
    let mails: Vec<_> = probe
        .mails(&email)
        .await
        .into_iter()
        .filter(|m| m.vorlage == "bestaetigen")
        .collect();
    assert!(!mails.is_empty() && mails.len() <= 2, "{mails:?}");
    let token = |m: &SenkenMail| {
        m.link
            .as_deref()
            .unwrap()
            .split("#t=")
            .nth(1)
            .unwrap()
            .to_string()
    };
    if mails.len() == 2 {
        let (status, _) = probe
            .call(
                "POST",
                "/api/v1/auth/email/bestaetigen",
                None,
                Some(json!({ "token": token(&mails[0]) })),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "alter Link ist tot");
    }
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/email/bestaetigen",
            None,
            Some(json!({ "token": token(mails.last().unwrap()) })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn notfall_code_nur_mit_pruefung_und_begruendung() {
    let Some(probe) = aufbauen(true).await else {
        return;
    };
    let (_, admin) = probe
        .registrieren(&probe.code(1).await, Some(&adresse()))
        .await;
    let email = adresse();
    let (_, mitglied) = probe.registrieren(&probe.code(1).await, Some(&email)).await;
    let admin_id = admin["user"]["id"].as_str().unwrap();
    sqlx::query("update users set is_admin = true where id = $1::uuid")
        .bind(admin_id)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    let zugriff = admin["accessToken"].as_str().unwrap();
    let pfad = format!(
        "/api/v1/admin/members/{}/passwort-code",
        mitglied["user"]["id"].as_str().unwrap()
    );
    let (status, _) = probe
        .call(
            "POST",
            &pfad,
            Some(zugriff),
            Some(json!({ "begruendung": "Persönlich im Training gesprochen" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "Häkchen fehlt");
    let (status, _) = probe
        .call(
            "POST",
            &pfad,
            Some(zugriff),
            Some(json!({ "identitaetGeprueft": true, "begruendung": "kurz" })),
        )
        .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "Begründung zu kurz"
    );
    let (status, antwort) = probe
        .call(
            "POST",
            &pfad,
            Some(zugriff),
            Some(json!({
                "identitaetGeprueft": true,
                "begruendung": "Persönlich im Training gesprochen, Handy verloren"
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    let code = antwort["code"].as_str().unwrap();

    let (begruendung, geprueft, von): (Option<String>, Option<bool>, Option<Uuid>) =
        sqlx::query_as(
            "select begruendung, identitaet_geprueft, admin_id from passwort_code_protokoll
              where user_id = $1::uuid and aktion = 'erzeugt'",
        )
        .bind(mitglied["user"]["id"].as_str().unwrap())
        .fetch_one(&probe.state.pool)
        .await
        .unwrap();
    assert_eq!(
        begruendung.as_deref(),
        Some("Persönlich im Training gesprochen, Handy verloren")
    );
    assert_eq!(geprueft, Some(true));
    assert_eq!(von.map(|v| v.to_string()).as_deref(), Some(admin_id));

    let mails = probe.mails(&email).await;
    let hinweis = mails
        .iter()
        .find(|m| m.vorlage == "notfall_code")
        .expect("Benachrichtigung");
    assert!(!hinweis.text.contains(code), "ohne den Code");
    assert!(!hinweis.text.contains(&code.replace('-', "")));
}

/// Die Sprache einer Person: Fehlermeldungen nach der Anfrage, Mails und die
/// gespeicherte Wahl nach dem Konto; ohne Angabe bleibt alles deutsch.
#[tokio::test]
async fn englisch_fuer_wer_es_will() {
    let Some(probe) = aufbauen(true).await else {
        return;
    };
    let mit = |methode: &str, uri: &str, sprache: &str, token: Option<&str>, rumpf: Value| {
        let mut b = Request::builder()
            .method(methode)
            .uri(uri)
            .header("accept-language", sprache)
            .header("content-type", "application/json");
        if let Some(token) = token {
            b = b.header("authorization", format!("Bearer {token}"));
        }
        let anfrage = b
            .body(Body::from(serde_json::to_vec(&rumpf).unwrap()))
            .unwrap();
        let router = probe.router.clone();
        async move {
            let antwort = router.oneshot(anfrage).await.unwrap();
            let status = antwort.status();
            let bytes = antwort.into_body().collect().await.unwrap().to_bytes();
            (
                status,
                serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                    Value::String(String::from_utf8_lossy(&bytes).into_owned())
                }),
            )
        }
    };

    // Registrieren auf einem englischen Gerät: schon die erste Mail ist englisch.
    let an = adresse();
    let name = format!("en{}", &Uuid::now_v7().simple().to_string()[20..]);
    let rumpf = json!({
        "username": name, "displayName": "Ada", "password": "richtigespasswort",
        "inviteCode": probe.code(1).await, "email": an,
    });
    let (status, sitzung) = mit("POST", "/api/v1/auth/register", "en", None, rumpf).await;
    assert_eq!(status, StatusCode::CREATED, "{sitzung}");
    assert_eq!(sitzung["user"]["spracheGeraet"], "en");
    assert_eq!(sitzung["user"]["sprache"], Value::Null);
    let token = sitzung["accessToken"].as_str().unwrap().to_string();
    let mails = probe.mails(&an).await;
    assert!(mails[0].html.contains("<html lang=\"en\">"));
    assert!(mails[0].text.starts_with("Hello Ada,"), "{}", mails[0].text);
    assert!(mails[0].text.contains("#t="));

    // Fehler: Text englisch, das Original für Vergleiche dabei.
    let falsch = json!({ "login": name, "username": name, "password": "falschespasswort" });
    let (status, auf_englisch) = mit(
        "POST",
        "/api/v1/auth/login",
        "en-GB,en;q=0.9",
        None,
        falsch.clone(),
    )
    .await;
    let (_, auf_deutsch) = mit("POST", "/api/v1/auth/login", "de", None, falsch.clone()).await;
    let (_, ohne) = probe
        .call("POST", "/api/v1/auth/login", None, Some(falsch))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(auf_deutsch, ohne);
    assert_ne!(auf_englisch["error"]["message"], ohne["error"]["message"]);
    assert_eq!(auf_englisch["error"]["original"], ohne["error"]["message"]);
    assert_eq!(auf_englisch["error"]["code"], ohne["error"]["code"]);

    // Die Wahl im Konto geht dem Gerät vor.
    let me = "/api/v1/users/me";
    let (status, _) = mit("PATCH", me, "en", Some(&token), json!({ "sprache": "fr" })).await;
    assert!(status.is_client_error());
    let (status, ich) = mit("PATCH", me, "en", Some(&token), json!({ "sprache": "de" })).await;
    assert_eq!((status, &ich["sprache"]), (StatusCode::OK, &json!("de")));

    // Rechtliche Seiten: Übersetzung mit Vorbehalt, sonst unverändert deutsch.
    let seite =
        |uri: &'static str, sprache: &'static str| mit("GET", uri, sprache, None, json!({}));
    let (_, deutsch) = seite("/datenschutz", "de-DE").await;
    assert!(!deutsch.as_str().unwrap().contains("convenience"));
    let (_, englisch) = seite("/datenschutz?sprache=en", "de-DE").await;
    let englisch = englisch.as_str().unwrap();
    assert!(englisch.contains("<html lang=\"en\">") && englisch.contains("?sprache=de"));
    let (_, zurueck) = seite("/datenschutz?sprache=de", "en").await;
    assert_eq!(zurueck, deutsch);
}
