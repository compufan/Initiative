//! Zweiter Faktor (TOTP) und Passkeys – der ganze Weg gegen die echte API.
//!
//! Für die Passkeys steckt hier ein kleiner Software-Authenticator (P-256,
//! Attestierung „none“): Er erzeugt dieselben Bytes wie ein Gerät, damit
//! `webauthn-rs` sie wirklich prüft – Signatur, Herkunft, Zähler.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use http_body_util::BodyExt;
use initiative_api::config::Config;
use initiative_api::modules::zweiter_faktor::code_fuer;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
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

    /// Konto mit bestätigter Adresse (für die Sicherheits-Mails).
    async fn konto(&self, vorne: &str) -> (String, Uuid, String) {
        let kennung = Uuid::now_v7().simple().to_string();
        let name = format!("{vorne}{}", &kennung[kennung.len() - 12..]);
        let (status, body) = self
            .call(
                "POST",
                "/api/v1/auth/register",
                None,
                Some(json!({
                    "username": name,
                    "displayName": name,
                    "password": "richtigespasswort",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let id: Uuid = body["user"]["id"].as_str().unwrap().parse().unwrap();
        sqlx::query("update users set email = $2, email_bestaetigt_at = now() where id = $1")
            .bind(id)
            .bind(format!("{name}@beispiel.test"))
            .execute(&self.state.pool)
            .await
            .unwrap();
        (body["accessToken"].as_str().unwrap().to_string(), id, name)
    }

    async fn passwort_login(&self, name: &str, passwort: &str) -> (StatusCode, Value) {
        self.call(
            "POST",
            "/api/v1/auth/login",
            None,
            Some(json!({ "username": name, "password": passwort })),
        )
        .await
    }

    async fn mails(&self, user: Uuid, vorlage: &str) -> i64 {
        sqlx::query_scalar("select count(*) from mail_ausgang where user_id = $1 and vorlage = $2")
            .bind(user)
            .bind(vorlage)
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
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
    std::env::set_var("MAIL_MODUS", "senke");
    // Die Bremse hat ihren eigenen Test (`bremse.rs`); hier geht es um die
    // Grenzen, die immer gelten (fünf Versuche je Anfrage).
    std::env::set_var("RATE_LIMIT", "false");
    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

fn base32_lesen(text: &str) -> Vec<u8> {
    const ZEICHEN: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut aus = Vec::new();
    let mut puffer: u32 = 0;
    let mut bits = 0;
    for zeichen in text.bytes().filter(|z| *z != b' ') {
        let wert = ZEICHEN.iter().position(|z| *z == zeichen).unwrap() as u32;
        puffer = (puffer << 5) | wert;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            aus.push((puffer >> bits) as u8);
        }
    }
    aus
}

fn schritt_jetzt() -> i64 {
    chrono::Utc::now().timestamp() / 30
}

// ---------------------------------------------------------------------------
// Software-Authenticator
// ---------------------------------------------------------------------------

struct Geraet {
    schluessel: SigningKey,
    kennung: Vec<u8>,
    zaehler: u32,
    rp_id: String,
    origin: String,
}

fn cbor_kopf(major: u8, laenge: usize) -> Vec<u8> {
    let m = major << 5;
    match laenge {
        0..=23 => vec![m | laenge as u8],
        24..=255 => vec![m | 24, laenge as u8],
        _ => {
            let mut v = vec![m | 25];
            v.extend_from_slice(&(laenge as u16).to_be_bytes());
            v
        }
    }
}

fn cbor_bytes(daten: &[u8]) -> Vec<u8> {
    let mut v = cbor_kopf(2, daten.len());
    v.extend_from_slice(daten);
    v
}

fn cbor_text(text: &str) -> Vec<u8> {
    let mut v = cbor_kopf(3, text.len());
    v.extend_from_slice(text.as_bytes());
    v
}

impl Geraet {
    fn neu(origin: &str) -> Self {
        let rp_id = url::Url::parse(origin)
            .unwrap()
            .host_str()
            .unwrap()
            .to_string();
        Self {
            schluessel: SigningKey::from_bytes(&Sha256::digest(Uuid::now_v7().as_bytes())).unwrap(),
            kennung: Uuid::now_v7().as_bytes().to_vec(),
            zaehler: 0,
            rp_id,
            origin: origin.to_string(),
        }
    }

    fn client_data(&self, art: &str, challenge: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "type": art,
            "challenge": challenge,
            "origin": self.origin,
            "crossOrigin": false,
        }))
        .unwrap()
    }

    fn anlegen(&self, optionen: &Value) -> Value {
        let challenge = optionen["publicKey"]["challenge"].as_str().unwrap();
        let punkt = self.schluessel.verifying_key().to_encoded_point(false);
        let mut cose = vec![0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21];
        cose.extend(cbor_bytes(punkt.x().unwrap()));
        cose.push(0x22);
        cose.extend(cbor_bytes(punkt.y().unwrap()));

        let mut auth = Sha256::digest(self.rp_id.as_bytes()).to_vec();
        auth.push(0x45); // UP | UV | AT
        auth.extend_from_slice(&self.zaehler.to_be_bytes());
        auth.extend_from_slice(&[0u8; 16]);
        auth.extend_from_slice(&(self.kennung.len() as u16).to_be_bytes());
        auth.extend_from_slice(&self.kennung);
        auth.extend(cose);

        let mut att = vec![0xa3];
        att.extend(cbor_text("fmt"));
        att.extend(cbor_text("none"));
        att.extend(cbor_text("attStmt"));
        att.push(0xa0);
        att.extend(cbor_text("authData"));
        att.extend(cbor_bytes(&auth));

        let kennung = URL_SAFE_NO_PAD.encode(&self.kennung);
        json!({
            "id": kennung,
            "rawId": kennung,
            "type": "public-key",
            "response": {
                "attestationObject": URL_SAFE_NO_PAD.encode(att),
                "clientDataJSON": URL_SAFE_NO_PAD.encode(self.client_data("webauthn.create", challenge)),
            },
            "extensions": {},
        })
    }

    /// Eine Anmeldung mit dem angegebenen Zählerstand.
    fn bestaetigen(&self, optionen: &Value, zaehler: u32) -> Value {
        let challenge = optionen["publicKey"]["challenge"].as_str().unwrap();
        let mut auth = Sha256::digest(self.rp_id.as_bytes()).to_vec();
        auth.push(0x05); // UP | UV
        auth.extend_from_slice(&zaehler.to_be_bytes());
        let client = self.client_data("webauthn.get", challenge);
        let mut zu_signieren = auth.clone();
        zu_signieren.extend_from_slice(&Sha256::digest(&client));
        let signatur: Signature = self.schluessel.sign(&zu_signieren);
        let kennung = URL_SAFE_NO_PAD.encode(&self.kennung);
        json!({
            "id": kennung,
            "rawId": kennung,
            "type": "public-key",
            "response": {
                "authenticatorData": URL_SAFE_NO_PAD.encode(auth),
                "clientDataJSON": URL_SAFE_NO_PAD.encode(client),
                "signature": URL_SAFE_NO_PAD.encode(signatur.to_der().as_bytes()),
                "userHandle": null,
            },
            "extensions": {},
        })
    }
}

async fn passkey_login(
    probe: &Probe,
    geraet: &Geraet,
    name: &str,
    zaehler: u32,
) -> (StatusCode, Value) {
    let (status, start) = probe
        .call(
            "POST",
            "/api/v1/passkeys/login/start",
            None,
            Some(json!({ "username": name })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{start}");
    probe
        .call(
            "POST",
            "/api/v1/passkeys/login/finish",
            None,
            Some(json!({
                "requestId": start["requestId"],
                "credential": geraet.bestaetigen(&start["options"], zaehler),
            })),
        )
        .await
}

#[tokio::test]
async fn passkeys_anlegen_anmelden_umbenennen_entfernen() {
    let Some(probe) = aufbauen().await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let (token, id, name) = probe.konto("pk").await;
    let geraet = Geraet::neu(&probe.state.config.public_app_url);

    // Ein entsperrtes Handy allein genügt nicht.
    for (rumpf, erwartet) in [
        (None, StatusCode::BAD_REQUEST),
        (
            Some(json!({ "passwort": "falschespasswort" })),
            StatusCode::UNAUTHORIZED,
        ),
    ] {
        let (status, _) = probe
            .call(
                "POST",
                "/api/v1/passkeys/register/start",
                Some(&token),
                rumpf,
            )
            .await;
        assert_eq!(status, erwartet);
    }
    let (status, start) = probe
        .call(
            "POST",
            "/api/v1/passkeys/register/start",
            Some(&token),
            Some(json!({ "passwort": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{start}");
    let (status, angelegt) = probe
        .call(
            "POST",
            "/api/v1/passkeys/register/finish",
            Some(&token),
            Some(json!({
                "requestId": start["requestId"],
                "label": "Testgerät",
                "credential": geraet.anlegen(&start["options"]),
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{angelegt}");
    assert_eq!(probe.mails(id, "passkey_hinzugefuegt").await, 1);
    let pk_id = angelegt["id"].as_str().unwrap().to_string();

    // Derselbe Schlüssel ein zweites Mal: ausgeschlossen.
    let (_, start) = probe
        .call(
            "POST",
            "/api/v1/passkeys/register/start",
            Some(&token),
            Some(json!({ "passwort": "richtigespasswort" })),
        )
        .await;
    let ausgeschlossen = start["options"]["publicKey"]["excludeCredentials"]
        .as_array()
        .unwrap();
    assert_eq!(ausgeschlossen.len(), 1);

    // Anmelden mit Zähler 1, dann 2.
    let (status, sitzung) = passkey_login(&probe, &geraet, &name, 1).await;
    assert_eq!(status, StatusCode::OK, "{sitzung}");
    assert!(sitzung["accessToken"].is_string());
    let (status, _) = passkey_login(&probe, &geraet, &name, 2).await;
    assert_eq!(status, StatusCode::OK);
    // Zähler läuft zurück: geklontes Gerät – abgelehnt.
    let (status, _) = passkey_login(&probe, &geraet, &name, 2).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    // Mit der E-Mail-Adresse statt des Namens (das Feld heisst
    // „Benutzername oder E-Mail“).
    let (status, sitzung) =
        passkey_login(&probe, &geraet, &format!("{name}@beispiel.test"), 3).await;
    assert_eq!(status, StatusCode::OK, "{sitzung}");

    // Fremdes Gerät mit demselben Namen: abgelehnt.
    let fremd = Geraet::neu(&probe.state.config.public_app_url);
    let (status, _) = passkey_login(&probe, &fremd, &name, 1).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Umbenennen – nur das eigene.
    let (anderer, _, _) = probe.konto("pkx").await;
    let pfad = format!("/api/v1/passkeys/{pk_id}");
    let (status, _) = probe
        .call(
            "PATCH",
            &pfad,
            Some(&anderer),
            Some(json!({ "label": "fremd" })),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, neu) = probe
        .call(
            "PATCH",
            &pfad,
            Some(&token),
            Some(json!({ "label": "  Mein Handy " })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{neu}");
    assert_eq!(neu["label"], "Mein Handy");
    let (_, liste) = probe
        .call("GET", "/api/v1/passkeys", Some(&token), None)
        .await;
    assert_eq!(liste[0]["label"], "Mein Handy");
    assert!(liste[0]["lastUsedAt"].is_string());

    // Entfernen: danach geht die Anmeldung nicht mehr, das Passwort schon.
    let (status, _) = probe.call("DELETE", &pfad, Some(&anderer), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = probe.call("DELETE", &pfad, Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(probe.mails(id, "passkey_entfernt").await, 1);
    let (status, _) = passkey_login(&probe, &geraet, &name, 4).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = probe.passwort_login(&name, "richtigespasswort").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn zweiter_faktor_ganzer_weg() {
    let Some(probe) = aufbauen().await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let (token, id, name) = probe.konto("zf").await;

    // Ein Passkey vorab – er soll später am Code vorbeiführen.
    let geraet = Geraet::neu(&probe.state.config.public_app_url);
    let (_, start) = probe
        .call(
            "POST",
            "/api/v1/passkeys/register/start",
            Some(&token),
            Some(json!({ "passwort": "richtigespasswort" })),
        )
        .await;
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/passkeys/register/finish",
            Some(&token),
            Some(json!({
                "requestId": start["requestId"],
                "credential": geraet.anlegen(&start["options"]),
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    let (_, stand) = probe
        .call("GET", "/api/v1/zweiter-faktor", Some(&token), None)
        .await;
    assert_eq!(stand["aktiv"], false);

    // Einrichten braucht das Passwort.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/einrichten",
            Some(&token),
            Some(json!({ "passwort": "falsch" })),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, einrichtung) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/einrichten",
            Some(&token),
            Some(json!({ "passwort": "richtigespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{einrichtung}");
    assert!(einrichtung["qrSvg"].as_str().unwrap().contains("<svg"));
    let uri = einrichtung["uri"].as_str().unwrap();
    assert!(uri.starts_with("otpauth://totp/"), "{uri}");
    let geheimnis = base32_lesen(einrichtung["schluessel"].as_str().unwrap());
    assert_eq!(geheimnis.len(), 20, "160 Bit");
    // In der Datenbank liegt es nicht im Klartext.
    let roh: Vec<u8> =
        sqlx::query_scalar("select geheimnis from zweiter_faktor where user_id = $1")
            .bind(id)
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert!(!roh.windows(20).any(|w| w == geheimnis.as_slice()));

    // Noch nicht aktiv: Anmeldung ohne Code.
    let (status, sitzung) = probe.passwort_login(&name, "richtigespasswort").await;
    assert_eq!(status, StatusCode::OK);
    assert!(sitzung["accessToken"].is_string());
    let alte_sitzung = sitzung["accessToken"].as_str().unwrap().to_string();

    // Aktivieren: falscher Code nein, richtiger ja.
    let code = |schritt: i64| code_fuer(&geheimnis, schritt as u64, 6);
    let falsch = format!(
        "{:06}",
        (code(schritt_jetzt()).parse::<u32>().unwrap() + 1) % 1_000_000
    );
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/aktivieren",
            Some(&token),
            Some(json!({ "code": falsch })),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let aktiv_schritt = schritt_jetzt();
    let (status, aktiv) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/aktivieren",
            Some(&token),
            Some(json!({ "code": code(aktiv_schritt) })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{aktiv}");
    let ersatz: Vec<String> = aktiv["ersatzcodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c.as_str().unwrap().to_string())
        .collect();
    assert_eq!(ersatz.len(), 10);
    assert_eq!(probe.mails(id, "zweiter_faktor_an").await, 1);

    // Bestehende Sitzungen bleiben.
    let (status, _) = probe
        .call("GET", "/api/v1/auth/me", Some(&alte_sitzung), None)
        .await;
    assert_eq!(status, StatusCode::OK);

    // Passwort allein genügt nicht mehr.
    let (status, antwort) = probe.passwort_login(&name, "richtigespasswort").await;
    assert_eq!(status, StatusCode::OK);
    assert!(antwort.get("accessToken").is_none(), "{antwort}");
    let anfrage = antwort["zweiterFaktor"]["anfrage"]
        .as_str()
        .unwrap()
        .to_string();
    // Falsches Passwort verrät nichts über den zweiten Faktor.
    let (status, _) = probe.passwort_login(&name, "falsch").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let faktor = |anfrage: &str, code: &str| {
        let body = json!({ "anfrage": anfrage, "code": code });
        let probe = &probe;
        async move {
            probe
                .call(
                    "POST",
                    "/api/v1/auth/login/zweiter-faktor",
                    None,
                    Some(body),
                )
                .await
        }
    };
    // Falscher Code.
    let (status, _) = faktor(&anfrage, &falsch).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    // Der Code der Aktivierung: schon benutzt – Wiederholung abgelehnt.
    let (status, _) = faktor(&anfrage, &code(aktiv_schritt)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    // Der nächste Schritt (Uhr eine halbe Minute vor): angenommen.
    let naechster = code(schritt_jetzt() + 1);
    let (status, sitzung) = faktor(&anfrage, &naechster).await;
    assert_eq!(status, StatusCode::OK, "{sitzung}");
    assert!(sitzung["accessToken"].is_string());
    // Die Anfrage ist verbraucht, und derselbe Code gilt nicht noch einmal.
    let (status, _) = faktor(&anfrage, &naechster).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (_, antwort) = probe.passwort_login(&name, "richtigespasswort").await;
    let anfrage = antwort["zweiterFaktor"]["anfrage"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = faktor(&anfrage, &naechster).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "Wiederholung");

    // Höchstens fünf Versuche je Anfrage – danach hilft auch der richtige nicht.
    let (_, antwort) = probe.passwort_login(&name, "richtigespasswort").await;
    let anfrage = antwort["zweiterFaktor"]["anfrage"]
        .as_str()
        .unwrap()
        .to_string();
    for _ in 0..5 {
        let (status, _) = faktor(&anfrage, &falsch).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
    sqlx::query("update zweiter_faktor set letzter_schritt = null where user_id = $1")
        .bind(id)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    let (status, fehler) = faktor(&anfrage, &code(schritt_jetzt())).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(fehler.to_string().contains("abgelaufen"), "{fehler}");

    // Ersatzcode: genau einmal, mit Mail.
    let (_, antwort) = probe.passwort_login(&name, "richtigespasswort").await;
    let anfrage = antwort["zweiterFaktor"]["anfrage"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, sitzung) = faktor(&anfrage, &ersatz[0].to_lowercase()).await;
    assert_eq!(status, StatusCode::OK, "{sitzung}");
    assert_eq!(probe.mails(id, "zweiter_faktor_ersatzcode").await, 1);
    let (_, antwort) = probe.passwort_login(&name, "richtigespasswort").await;
    let anfrage = antwort["zweiterFaktor"]["anfrage"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = faktor(&anfrage, &ersatz[0]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (_, stand) = probe
        .call("GET", "/api/v1/zweiter-faktor", Some(&token), None)
        .await;
    assert_eq!(stand["aktiv"], true);
    assert_eq!(stand["ersatzcodesOffen"], 9);

    // Passkey führt am Code vorbei.
    let (status, sitzung) = passkey_login(&probe, &geraet, &name, 1).await;
    assert_eq!(status, StatusCode::OK, "{sitzung}");
    assert!(sitzung["accessToken"].is_string());

    // Neue Ersatzcodes: Passwort und Code nötig; die alten gelten danach nicht.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/ersatzcodes",
            Some(&token),
            Some(json!({ "passwort": "falsch", "code": ersatz[1] })),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, neu) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/ersatzcodes",
            Some(&token),
            Some(json!({ "passwort": "richtigespasswort", "code": ersatz[1] })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{neu}");
    assert_eq!(probe.mails(id, "zweiter_faktor_ersatzcodes_neu").await, 1);
    let neue: Vec<String> = neu["ersatzcodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c.as_str().unwrap().to_string())
        .collect();
    let (_, antwort) = probe.passwort_login(&name, "richtigespasswort").await;
    let anfrage = antwort["zweiterFaktor"]["anfrage"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = faktor(&anfrage, &ersatz[2]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "alter Ersatzcode");

    // Abschalten: Passwort und gültiger Code.
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/aus",
            Some(&token),
            Some(json!({ "passwort": "richtigespasswort", "code": falsch })),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/aus",
            Some(&token),
            Some(json!({ "passwort": "richtigespasswort", "code": neue[0] })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(probe.mails(id, "zweiter_faktor_aus").await, 1);
    let (status, sitzung) = probe.passwort_login(&name, "richtigespasswort").await;
    assert_eq!(status, StatusCode::OK);
    assert!(sitzung["accessToken"].is_string());
    let rest: i64 =
        sqlx::query_scalar("select count(*) from zweiter_faktor_ersatzcodes where user_id = $1")
            .bind(id)
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert_eq!(rest, 0);
}

/// Der Notfall-Code vom Admin setzt den zweiten Faktor mit zurück; die
/// Admin-Einstellung „verpflichtend“ gilt nur für Admins.
#[tokio::test]
async fn notfall_code_und_admin_pflicht() {
    let Some(probe) = aufbauen().await else {
        eprintln!("DATABASE_URL fehlt – übersprungen");
        return;
    };
    let (admin, admin_id, _) = probe.konto("zfa").await;
    let (mitglied, mitglied_id, name) = probe.konto("zfm").await;
    sqlx::query("update users set is_admin = true where id = $1")
        .bind(admin_id)
        .execute(&probe.state.pool)
        .await
        .unwrap();

    // Einschalten.
    let (_, einrichtung) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/einrichten",
            Some(&mitglied),
            Some(json!({ "passwort": "richtigespasswort" })),
        )
        .await;
    let geheimnis = base32_lesen(einrichtung["schluessel"].as_str().unwrap());
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/zweiter-faktor/aktivieren",
            Some(&mitglied),
            Some(json!({ "code": code_fuer(&geheimnis, schritt_jetzt() as u64, 6) })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    // Notfall-Code erzeugen und einlösen.
    let (status, erzeugt) = probe
        .call(
            "POST",
            &format!("/api/v1/admin/members/{mitglied_id}/passwort-code"),
            Some(&admin),
            Some(json!({ "identitaetGeprueft": true, "begruendung": "Persönlich gesprochen, Handy verloren" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{erzeugt}");
    let (status, _) = probe
        .call(
            "POST",
            "/api/v1/auth/passwort-code",
            None,
            Some(json!({ "username": name, "code": erzeugt["code"], "newPassword": "neuespasswort" })),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(probe.mails(mitglied_id, "zweiter_faktor_aus").await, 1);
    let (status, sitzung) = probe.passwort_login(&name, "neuespasswort").await;
    assert_eq!(status, StatusCode::OK);
    assert!(sitzung["accessToken"].is_string(), "ohne Code: {sitzung}");

    // Admin-Pflicht: nur Admins dürfen sie setzen, nur Admins betrifft sie.
    let mitglied = sitzung["accessToken"].as_str().unwrap().to_string();
    let (status, _) = probe
        .call(
            "PUT",
            "/api/v1/admin/zweiter-faktor",
            Some(&mitglied),
            Some(json!({ "adminsPflicht": true })),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = probe
        .call(
            "PUT",
            "/api/v1/admin/zweiter-faktor",
            Some(&admin),
            Some(json!({ "adminsPflicht": true })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, stand) = probe
        .call("GET", "/api/v1/zweiter-faktor", Some(&admin), None)
        .await;
    assert_eq!(stand["pflicht"], true);
    let (_, stand) = probe
        .call("GET", "/api/v1/zweiter-faktor", Some(&mitglied), None)
        .await;
    assert_eq!(stand["pflicht"], false);
    let (_, stand) = probe
        .call(
            "PUT",
            "/api/v1/admin/zweiter-faktor",
            Some(&admin),
            Some(json!({ "adminsPflicht": false })),
        )
        .await;
    assert_eq!(stand["adminsPflicht"], false);
}
