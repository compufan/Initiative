//! Endet eine Sitzung, endet alles, was an ihr hängt: Zugriffstoken,
//! Medien-Keks, Push-Abos und ein verbundener Fernseher – und nichts von
//! einem anderen Gerät. Dazu: Wer vor dem Umbau angemeldet war, bleibt es.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::auth::jwt;
use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

const GEHEIMNIS: &str = "test-secret-value-at-least-16-characters";
const PASSWORT: &str = "richtigespasswort";

struct Probe {
    router: Router,
    state: AppState,
}

struct Antwort {
    status: StatusCode,
    kekse: Vec<String>,
    body: Value,
}

impl Antwort {
    fn keks(&self, name: &str) -> Option<String> {
        self.kekse.iter().find_map(|zeile| {
            let wert = zeile.strip_prefix(&format!("{name}="))?;
            Some(wert.split(';').next()?.to_string())
        })
    }
}

/// Ein angemeldetes Gerät.
struct Geraet {
    token: String,
    erneuern: String,
    medien: String,
    person: Uuid,
    sitzung: Uuid,
}

impl Probe {
    async fn senden(
        &self,
        method: &str,
        uri: &str,
        kopf: &[(&str, &str)],
        body: Option<Value>,
    ) -> Antwort {
        let mut builder = Request::builder()
            .method(method)
            .uri(format!("/api/v1{uri}"));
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
        let kekse = response
            .headers()
            .get_all("set-cookie")
            .iter()
            .map(|wert| wert.to_str().unwrap().to_string())
            .collect();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        Antwort {
            status,
            kekse,
            body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        }
    }

    async fn als(&self, geraet: &Geraet, method: &str, uri: &str, body: Option<Value>) -> Antwort {
        let auth = format!("Bearer {}", geraet.token);
        self.senden(method, uri, &[("authorization", &auth)], body)
            .await
    }

    async fn anmelden(&self, name: &str, neu: bool) -> Geraet {
        let pfad = if neu { "/auth/register" } else { "/auth/login" };
        let antwort = self
            .senden(
                "POST",
                pfad,
                &[],
                Some(json!({ "username": name, "displayName": name, "password": PASSWORT })),
            )
            .await;
        assert!(antwort.status.is_success(), "{}", antwort.body);
        self.geraet(&antwort)
    }

    fn geraet(&self, antwort: &Antwort) -> Geraet {
        let token = antwort.body["accessToken"].as_str().unwrap().to_string();
        let claims = jwt::decode(&token, GEHEIMNIS).unwrap();
        Geraet {
            erneuern: antwort.body["refreshToken"]
                .as_str()
                .map(str::to_string)
                .or_else(|| antwort.keks("initiative_erneuern"))
                .unwrap(),
            medien: antwort.keks("initiative_medien").unwrap(),
            person: claims.sub.parse().unwrap(),
            sitzung: claims.sid.unwrap().parse().unwrap(),
            token,
        }
    }

    async fn abo(&self, geraet: &Geraet, endpunkt: &str) {
        let antwort = self
            .als(
                geraet,
                "POST",
                "/push/subscriptions",
                Some(json!({
                    "endpoint": endpunkt,
                    "keys": { "p256dh": initiative_api::push::vapid::generate_keys().public_key,
                              "auth": "AAECAwQFBgcICQoLDA0ODw" },
                })),
            )
            .await;
        assert_eq!(antwort.status, StatusCode::CREATED, "{}", antwort.body);
    }

    async fn abos(&self, person: Uuid) -> Vec<(String, Option<Uuid>)> {
        sqlx::query_as(
            "select endpoint, sitzung_id from push_subscriptions where user_id = $1 order by 1",
        )
        .bind(person)
        .fetch_all(&self.state.pool)
        .await
        .unwrap()
    }

    /// Fragt mit dem Medien-Keks nach einer unbekannten Datei: 200, wenn der
    /// Keks gilt, sonst 401.
    async fn keks_gilt(&self, keks: &str) -> bool {
        let kopf = format!("initiative_medien={keks}");
        let antwort = self
            .senden(
                "POST",
                "/media/entzogen",
                &[("cookie", &kopf)],
                Some(json!({ "ids": [Uuid::now_v7()] })),
            )
            .await;
        antwort.status == StatusCode::OK
    }

    async fn angemeldet(&self, geraet: &Geraet) -> bool {
        self.als(geraet, "GET", "/auth/me", None).await.status == StatusCode::OK
    }
}

fn endpunkt() -> String {
    format!(
        "https://updates.push.services.mozilla.com/wpush/v2/{}",
        Uuid::now_v7().simple()
    )
}

fn name(vorne: &str) -> String {
    let kennung = Uuid::now_v7().simple().to_string();
    format!("{vorne}{}", &kennung[kennung.len() - 12..])
}

async fn aufbauen(bremse: bool) -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", GEHEIMNIS);
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "4");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("LOCAL_STORAGE_DIR", "./.data/sitzungsende");
    let config = Config {
        rate_limit: bremse,
        trust_proxy: true,
        ..Config::from_env().expect("config")
    };
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

macro_rules! probe {
    ($bremse:expr) => {
        match aufbauen($bremse).await {
            Some(probe) => probe,
            None => {
                eprintln!("TEST_DATABASE_URL fehlt – übersprungen");
                return;
            }
        }
    };
}

#[tokio::test]
async fn ein_abgemeldetes_geraet_verliert_alles_das_andere_nichts() {
    let probe = probe!(false);
    let wer = name("geraet");
    let handy = probe.anmelden(&wer, true).await;
    let laptop = probe.anmelden(&wer, false).await;
    let (am_handy, am_laptop) = (format!("{}h", endpunkt()), format!("{}l", endpunkt()));
    probe.abo(&handy, &am_handy).await;
    probe.abo(&laptop, &am_laptop).await;
    assert!(probe.keks_gilt(&handy.medien).await);

    let antwort = probe
        .als(
            &laptop,
            "DELETE",
            &format!("/auth/sitzungen/{}", handy.sitzung),
            None,
        )
        .await;
    assert!(antwort.status.is_success(), "{}", antwort.body);

    assert!(!probe.angemeldet(&handy).await);
    assert!(!probe.keks_gilt(&handy.medien).await);
    assert!(probe.angemeldet(&laptop).await);
    assert!(probe.keks_gilt(&laptop.medien).await);
    assert_eq!(
        probe.abos(laptop.person).await,
        vec![(am_laptop.clone(), Some(laptop.sitzung))]
    );

    // „Alle anderen“ nimmt auch ein Abo von früher mit, das kein Gerät nennt.
    let tablet = probe.anmelden(&wer, false).await;
    probe.abo(&tablet, &endpunkt()).await;
    sqlx::query("update push_subscriptions set sitzung_id = null where sitzung_id = $1")
        .bind(tablet.sitzung)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    let antwort = probe
        .als(&laptop, "POST", "/auth/sitzungen/andere", None)
        .await;
    assert_eq!(antwort.status, StatusCode::OK, "{}", antwort.body);
    assert!(!probe.angemeldet(&tablet).await);
    assert_eq!(
        probe.abos(laptop.person).await,
        vec![(am_laptop, Some(laptop.sitzung))]
    );
}

#[tokio::test]
async fn abmelden_beendet_zugriffstoken_keks_und_abo() {
    let probe = probe!(false);
    let geraet = probe.anmelden(&name("ab"), true).await;
    probe.abo(&geraet, &endpunkt()).await;
    let antwort = probe
        .senden(
            "POST",
            "/auth/logout",
            &[],
            Some(json!({ "refreshToken": geraet.erneuern })),
        )
        .await;
    assert_eq!(antwort.status, StatusCode::NO_CONTENT);
    assert!(!probe.angemeldet(&geraet).await);
    assert!(!probe.keks_gilt(&geraet.medien).await);
    assert!(probe.abos(geraet.person).await.is_empty());
}

/// Der Prozess kennt den Widerruf nicht (Neustart, andere Maschine): Dann
/// entscheidet die Datenbank.
#[tokio::test]
async fn das_ende_gilt_auch_nach_einem_neustart() {
    let probe = probe!(false);
    let geraet = probe.anmelden(&name("neustart"), true).await;
    sqlx::query("update refresh_tokens set revoked_at = now() where user_id = $1")
        .bind(geraet.person)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    assert!(!probe.angemeldet(&geraet).await);
    assert!(!probe.keks_gilt(&geraet.medien).await);
}

#[tokio::test]
async fn passwort_aendern_behaelt_nur_das_eigene_geraet() {
    let probe = probe!(false);
    let wer = name("wechsel");
    let hier = probe.anmelden(&wer, true).await;
    let dort = probe.anmelden(&wer, false).await;
    let (abo_hier, abo_dort) = (endpunkt(), endpunkt());
    probe.abo(&hier, &abo_hier).await;
    probe.abo(&dort, &abo_dort).await;
    // Ein Abo von vor der Umstellung: Niemand weiss, von welchem Gerät.
    sqlx::query(
        "insert into push_subscriptions (id, user_id, endpoint, p256dh, auth)
         values ($1, $2, $3, 'x', 'y')",
    )
    .bind(Uuid::now_v7())
    .bind(hier.person)
    .bind(endpunkt())
    .execute(&probe.state.pool)
    .await
    .unwrap();

    let auth = format!("Bearer {}", hier.token);
    let antwort = probe
        .senden(
            "POST",
            "/auth/password",
            &[
                ("authorization", &auth),
                ("host", "chat.example.org"),
                ("origin", "https://chat.example.org"),
            ],
            Some(json!({ "currentPassword": PASSWORT, "newPassword": "ganzneuespasswort" })),
        )
        .await;
    assert_eq!(antwort.status, StatusCode::NO_CONTENT, "{}", antwort.body);

    assert!(!probe.angemeldet(&dort).await);
    assert!(!probe.keks_gilt(&dort.medien).await);

    // Der Browser hat jetzt die Kekse einer neuen Sitzung …
    let erneuern = format!(
        "initiative_erneuern={}",
        antwort.keks("initiative_erneuern").expect("neuer Keks")
    );
    assert!(
        probe
            .keks_gilt(&antwort.keks("initiative_medien").unwrap())
            .await
    );
    let frisch = probe
        .senden(
            "POST",
            "/auth/refresh",
            &[("cookie", &erneuern), ("x-initiative-sitzung", "keks")],
            Some(json!({})),
        )
        .await;
    assert_eq!(frisch.status, StatusCode::OK, "{}", frisch.body);
    let neu = probe.geraet(&frisch);
    assert_ne!(neu.sitzung, hier.sitzung);
    assert_eq!(
        probe.abos(hier.person).await,
        vec![(abo_hier, Some(neu.sitzung))]
    );

    // … und die alte endet nach der Übergabe.
    tokio::time::sleep(std::time::Duration::from_secs(6)).await;
    assert!(!probe.angemeldet(&hier).await);
    assert!(probe.angemeldet(&neu).await);
    assert_eq!(probe.abos(hier.person).await.len(), 1);
}

#[tokio::test]
async fn ein_gestohlener_erneuerungs_token_beendet_alles_sofort() {
    let probe = probe!(false);
    let geraet = probe.anmelden(&name("dieb"), true).await;
    probe.abo(&geraet, &endpunkt()).await;
    let erneuern = json!({ "refreshToken": geraet.erneuern });
    let erste = probe
        .senden("POST", "/auth/refresh", &[], Some(erneuern.clone()))
        .await;
    assert_eq!(erste.status, StatusCode::OK);
    // Auch der Nachfolger ist eingelöst: Es sind zwei.
    let naechste = json!({ "refreshToken": probe.geraet(&erste).erneuern });
    let danach = probe
        .senden("POST", "/auth/refresh", &[], Some(naechste))
        .await;
    assert_eq!(danach.status, StatusCode::OK);
    let neu = probe.geraet(&danach);
    sqlx::query(
        "update refresh_tokens set revoked_at = revoked_at - interval '10 minutes'
          where user_id = $1 and revoked_at is not null",
    )
    .bind(geraet.person)
    .execute(&probe.state.pool)
    .await
    .unwrap();
    assert!(probe.angemeldet(&neu).await);

    let zweite = probe
        .senden("POST", "/auth/refresh", &[], Some(erneuern))
        .await;
    assert_eq!(zweite.status, StatusCode::UNAUTHORIZED);
    assert!(!probe.angemeldet(&neu).await);
    assert!(!probe.keks_gilt(&neu.medien).await);
    assert!(probe.abos(geraet.person).await.is_empty());
}

/// Kekse von vor der Umstellung nennen keine Sitzung.
#[tokio::test]
async fn ein_alter_keks_gilt_bis_die_sitzung_erneuert_oder_beendet_ist() {
    let probe = probe!(false);
    let geraet = probe.anmelden(&name("alt"), true).await;
    let alt = jwt::encode(&geraet.person.to_string(), "medien", GEHEIMNIS, 3600);
    assert!(probe.keks_gilt(&alt).await);

    let erneuert = probe
        .senden(
            "POST",
            "/auth/refresh",
            &[],
            Some(json!({ "refreshToken": geraet.erneuern })),
        )
        .await;
    let neu = probe.geraet(&erneuert);
    assert!(probe.keks_gilt(&neu.medien).await);
    // Beide Token auseinanderziehen, als läge ein halber Tag dazwischen.
    sqlx::query(
        "update refresh_tokens
            set created_at = case when revoked_at is null
                                  then created_at + interval '12 hours' else created_at end,
                revoked_at = revoked_at - interval '1 hour'
          where user_id = $1",
    )
    .bind(geraet.person)
    .execute(&probe.state.pool)
    .await
    .unwrap();
    assert!(!probe.keks_gilt(&alt).await, "durch den neuen ersetzt");
    assert!(probe.keks_gilt(&neu.medien).await);

    let zweites = probe.anmelden(&name("altzwei"), true).await;
    let alt = jwt::encode(&zweites.person.to_string(), "medien", GEHEIMNIS, 3600);
    assert!(probe.keks_gilt(&alt).await);
    probe
        .senden(
            "POST",
            "/auth/logout",
            &[],
            Some(json!({ "refreshToken": zweites.erneuern })),
        )
        .await;
    assert!(!probe.keks_gilt(&alt).await, "Sitzung beendet");
}

/// Ein Abo von früher bekommt seine Sitzung, wenn die App es neu meldet.
#[tokio::test]
async fn ein_altes_abo_wird_beim_naechsten_start_gebunden() {
    let probe = probe!(false);
    let geraet = probe.anmelden(&name("abo"), true).await;
    let endpunkt = endpunkt();
    probe.abo(&geraet, &endpunkt).await;
    sqlx::query("update push_subscriptions set sitzung_id = null where endpoint = $1")
        .bind(&endpunkt)
        .execute(&probe.state.pool)
        .await
        .unwrap();
    probe.abo(&geraet, &endpunkt).await;
    assert_eq!(
        probe.abos(geraet.person).await,
        vec![(endpunkt, Some(geraet.sitzung))]
    );
}

#[tokio::test]
async fn der_fernseher_endet_mit_der_sitzung_des_telefons() {
    let probe = probe!(false);
    let anna = probe.anmelden(&name("tva"), true).await;
    let bodo = probe.anmelden(&name("tvb"), true).await;
    let chat = probe
        .als(
            &anna,
            "POST",
            "/conversations",
            Some(json!({ "type": "group", "title": "TV", "memberIds": [bodo.person] })),
        )
        .await;
    assert!(chat.status.is_success(), "{}", chat.body);

    let tv = probe.senden("POST", "/tv/sitzungen", &[], None).await;
    assert_eq!(tv.status, StatusCode::CREATED, "{}", tv.body);
    let code = tv.body["code"].as_str().unwrap().replace(['-', ' '], "");
    let geheim = tv.body["geheim"].as_str().unwrap();
    let verbunden = probe
        .als(
            &anna,
            "POST",
            &format!("/tv/sitzungen/{code}/programm"),
            Some(json!({ "conversationId": chat.body["id"] })),
        )
        .await;
    assert!(verbunden.status.is_success(), "{}", verbunden.body);
    let stand = format!("/tv/sitzungen/{code}/stand?geheim={geheim}");
    let programm = format!("/tv/sitzungen/{code}/programm?geheim={geheim}");
    assert_eq!(
        probe.senden("GET", &programm, &[], None).await.status,
        StatusCode::OK
    );

    probe
        .senden(
            "POST",
            "/auth/logout",
            &[],
            Some(json!({ "refreshToken": anna.erneuern })),
        )
        .await;
    assert_ne!(
        probe.senden("GET", &programm, &[], None).await.status,
        StatusCode::OK
    );
    let danach = probe.senden("GET", &stand, &[], None).await;
    assert_eq!(danach.status, StatusCode::OK, "der Code steht wieder da");
    let besitzer: Option<Uuid> =
        sqlx::query_scalar("select besitzer_id from fernsehsitzungen where code = $1")
            .bind(&code)
            .fetch_one(&probe.state.pool)
            .await
            .unwrap();
    assert_eq!(besitzer, None);
}

/* ---------- Bremsen -------------------------------------------------------- */

#[tokio::test]
async fn ein_ipv6_anschluss_ist_ein_absender() {
    let probe = probe!(true);
    // Der Vorrat (30) füllt sich nebenbei auf; ein langsamer Rechner braucht
    // deshalb ein paar Versuche mehr. Einzeln gezählt käme die Bremse nie.
    let mut gebremst = false;
    for i in 0..60 {
        let von = format!("2001:db8:7:7:{i:x}::1");
        let antwort = probe
            .senden(
                "POST",
                "/auth/login",
                &[("x-forwarded-for", &von)],
                Some(json!({ "username": name("nie"), "password": "x" })),
            )
            .await;
        gebremst = antwort.status == StatusCode::TOO_MANY_REQUESTS;
        if gebremst {
            assert!(i >= 30, "schon nach {i} Versuchen");
            break;
        }
    }
    assert!(gebremst);
}

/// Eine Anmeldung am eigenen Konto gibt nicht die Versuche an fremden zurück.
#[tokio::test]
async fn die_eigene_anmeldung_loescht_den_zaehler_der_adresse_nicht() {
    let probe = probe!(true);
    let wer = name("eigen");
    probe.anmelden(&wer, true).await;
    let von = [("x-forwarded-for", "198.51.100.77")];
    let mut gebremst = false;
    for _ in 0..5 {
        for _ in 0..8 {
            let antwort = probe
                .senden(
                    "POST",
                    "/auth/login",
                    &von,
                    Some(json!({ "username": name("fremd"), "password": "x" })),
                )
                .await;
            gebremst |= antwort.status == StatusCode::TOO_MANY_REQUESTS;
        }
        probe
            .senden(
                "POST",
                "/auth/login",
                &von,
                Some(json!({ "username": wer, "password": PASSWORT })),
            )
            .await;
    }
    assert!(gebremst);
}

#[tokio::test]
async fn ein_ueberlanger_name_sieht_aus_wie_ein_falscher() {
    let probe = probe!(true);
    for _ in 0..8 {
        let antwort = probe
            .senden(
                "POST",
                "/auth/login",
                &[("x-forwarded-for", "198.51.100.78")],
                Some(json!({ "username": "a".repeat(100_000), "password": "x" })),
            )
            .await;
        assert_eq!(antwort.status, StatusCode::UNAUTHORIZED);
    }
}

/// Falsche Webhook-Geheimnisse zählen beim Absender, nicht beim Bot.
#[tokio::test]
async fn webhook_raten_bremst_nur_den_der_raet() {
    let probe = probe!(true);
    let pfad = format!("/bot-webhook/{}/{}", Uuid::now_v7(), "0".repeat(64));
    let mut letzter = StatusCode::OK;
    for _ in 0..40 {
        letzter = probe
            .senden("POST", &pfad, &[("x-forwarded-for", "198.51.100.79")], None)
            .await
            .status;
    }
    assert_eq!(letzter, StatusCode::TOO_MANY_REQUESTS);
    let anderer = probe
        .senden("POST", &pfad, &[("x-forwarded-for", "198.51.100.80")], None)
        .await;
    assert_eq!(anderer.status, StatusCode::NOT_FOUND);
}
