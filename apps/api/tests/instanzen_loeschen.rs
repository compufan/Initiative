//! Instanzen löschen, ihre Marke und ihr Name nach aussen.
//!
//! Löschen darf nur, wer global verwaltet – eine leere Instanz sofort, eine
//! mit Inhalt erst nach 30 Tagen abgeschaltet, die erste nie. Danach ist
//! alles fort: Schema, Dateien unter `i/<id>/`, Mitgliedschaften. Konten,
//! deren einzige Instanz das war, bleiben bestehen und treten mit einem
//! Einladungscode woanders bei.
//!
//! Dazu die Marke einer weiteren Instanz: ein eigenes, erzeugtes Symbol (nie
//! das der ersten), ihr Name in Mitteilungen und Mails, und der Hintergrund
//! mit Fokus.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use base64::Engine;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::dto::PushPayload;
use initiative_api::state::AppState;
use initiative_api::{app, instanzen, MIGRATOR};

const GEHEIMNIS: &str = "test-secret-value-at-least-16-characters";
const PASSWORT: &str = "richtigespasswort";
const ADMIN: &str = "admin-passwort-fuer-tests";

struct Probe {
    router: Router,
    state: AppState,
}

struct Antwort {
    status: StatusCode,
    kopf: axum::http::HeaderMap,
    rumpf: Value,
    roh: Vec<u8>,
}

#[derive(Clone)]
struct Konto {
    name: String,
    token: String,
    id: String,
    antwort: Value,
}

impl Probe {
    async fn senden(
        &self,
        methode: &str,
        pfad: &str,
        token: Option<&str>,
        koepfe: &[(&str, &str)],
        rumpf: Option<Value>,
    ) -> Antwort {
        let mut anfrage = Request::builder().method(methode).uri(pfad);
        if let Some(token) = token {
            anfrage = anfrage.header("authorization", format!("Bearer {token}"));
        }
        for (name, wert) in koepfe {
            anfrage = anfrage.header(*name, *wert);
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
        let kopf = antwort.headers().clone();
        let roh = antwort
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        Antwort {
            status,
            kopf,
            rumpf: serde_json::from_slice(&roh).unwrap_or(Value::Null),
            roh,
        }
    }

    async fn rufen(
        &self,
        methode: &str,
        pfad: &str,
        wer: &Konto,
        rumpf: Option<Value>,
    ) -> (StatusCode, Value) {
        let a = self
            .senden(methode, pfad, Some(&wer.token), &[], rumpf)
            .await;
        (a.status, a.rumpf)
    }

    async fn registrieren(&self, name: &str, instanz: Option<&str>, code: Option<&str>) -> Konto {
        let koepfe: Vec<(&str, &str)> = instanz.map(|i| (instanzen::KOPF, i)).into_iter().collect();
        let a = self
            .senden(
                "POST",
                "/api/v1/auth/register",
                None,
                &koepfe,
                Some(json!({
                    "username": name,
                    "displayName": name,
                    "password": PASSWORT,
                    "email": format!("{name}@example.org"),
                    "inviteCode": code,
                })),
            )
            .await;
        assert_eq!(
            a.status,
            StatusCode::CREATED,
            "Registrierung {name}: {}",
            a.rumpf
        );
        konto_aus(name, a.rumpf)
    }

    async fn anmelden_mit(&self, name: &str, koepfe: &[(&str, &str)]) -> Antwort {
        self.senden(
            "POST",
            "/api/v1/auth/login",
            None,
            koepfe,
            Some(json!({ "username": name, "password": PASSWORT })),
        )
        .await
    }

    async fn anmelden(&self, name: &str, instanz: Option<&str>) -> Konto {
        let koepfe: Vec<(&str, &str)> = instanz.map(|i| (instanzen::KOPF, i)).into_iter().collect();
        let a = self.anmelden_mit(name, &koepfe).await;
        assert_eq!(a.status, StatusCode::OK, "Anmeldung {name}: {}", a.rumpf);
        konto_aus(name, a.rumpf)
    }

    /// Ein globaler Admin (kennt das Admin-Passwort).
    async fn global(&self, name: &str) -> Konto {
        let k = self.registrieren(name, None, None).await;
        let (s, r) = self
            .rufen(
                "POST",
                "/api/v1/admin/unlock",
                &k,
                Some(json!({ "password": ADMIN })),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{r}");
        assert_eq!(r["global"], true, "{r}");
        k
    }

    async fn instanz(&self, admin: &Konto, slug: &str, name: &str) -> i32 {
        let (s, neu) = self
            .rufen(
                "POST",
                "/api/v1/admin/instanzen",
                admin,
                Some(json!({ "slug": slug, "name": name })),
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{neu}");
        neu["id"].as_i64().unwrap() as i32
    }

    async fn code(&self, admin_dort: &Konto) -> String {
        let (s, code) = self
            .rufen(
                "POST",
                "/api/v1/admin/invites",
                admin_dort,
                Some(json!({ "maxUses": 5 })),
            )
            .await;
        assert!(s.is_success(), "{code}");
        code["code"].as_str().unwrap().to_string()
    }

    async fn pruefen(&self, admin: &Konto, id: i32) -> Value {
        let (s, r) = self
            .rufen(
                "GET",
                &format!("/api/v1/admin/instanzen/{id}/loeschen"),
                admin,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{r}");
        r
    }

    async fn loeschen(&self, admin: &Konto, id: i32, kennung: &str) -> (StatusCode, Value) {
        self.rufen(
            "DELETE",
            &format!("/api/v1/admin/instanzen/{id}"),
            admin,
            Some(json!({ "kennung": kennung })),
        )
        .await
    }

    async fn hochladen(&self, wer: &Konto) -> String {
        let (status, upload) = self
            .rufen(
                "POST",
                "/api/v1/media/uploads",
                wer,
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": "bild.png",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----initiativeloeschen";
        let mut rumpf = Vec::new();
        rumpf.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        rumpf.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"bild.png\"\r\n",
        );
        rumpf.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        rumpf.extend_from_slice(&png_pixel());
        rumpf.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let anfrage = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", wer.token))
            .header(
                "content-type",
                format!("multipart/form-data; boundary={grenze}"),
            )
            .body(Body::from(rumpf))
            .unwrap();
        let antwort = self.router.clone().oneshot(anfrage).await.unwrap();
        assert_eq!(antwort.status(), StatusCode::OK, "Hochladen");
        kennung
    }
}

fn konto_aus(name: &str, rumpf: Value) -> Konto {
    Konto {
        name: name.to_string(),
        token: rumpf["accessToken"].as_str().unwrap().to_string(),
        id: rumpf["user"]["id"].as_str().unwrap().to_string(),
        antwort: rumpf,
    }
}

fn png_pixel() -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
        .unwrap()
}

fn kurz() -> String {
    Uuid::now_v7().simple().to_string()[20..].to_string()
}

/// Alle Dateien unter einem Verzeichnis (rekursiv).
fn dateien_unter(pfad: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut gefunden = Vec::new();
    let Ok(eintraege) = std::fs::read_dir(pfad) else {
        return gefunden;
    };
    for eintrag in eintraege.flatten() {
        let p = eintrag.path();
        if p.is_dir() {
            gefunden.extend(dateien_unter(&p));
        } else {
            gefunden.push(p);
        }
    }
    gefunden
}

async fn aufbauen() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    let url = eigene_datenbank(&url, "il").await;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", GEHEIMNIS);
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("RATE_LIMIT", "false");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var("ADMIN_PASSWORD", ADMIN);
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    let mut config = Config::from_env().expect("config");
    config.database_pool_max = 4;
    config.instanzen = true;
    config.local_storage_dir = format!("./.data/instanzloeschen-{}", Uuid::now_v7().simple());
    let state = AppState::new(config).await.expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    state.instanzen.alle_hochfahren().await;
    Some(Probe {
        router: app::build(state.clone()),
        state,
    })
}

/// Eine eigene, frische Datenbank je Testdatei: Instanzen anderer Testdateien
/// (alle mit eigenem Verbindungsvorrat) brächten Postgres sonst an seine
/// Grenze von 100 Verbindungen.
async fn eigene_datenbank(url: &str, zusatz: &str) -> String {
    static FERTIG: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
    FERTIG
        .get_or_init(|| async {
            let (basis, name) = url.rsplit_once('/').expect("Datenbank-Adresse");
            let name = name.split('?').next().unwrap_or(name);
            let neu = format!("{name}_{zusatz}");
            let verwaltung = sqlx::PgPool::connect(&format!("{basis}/postgres"))
                .await
                .expect("postgres");
            let _ = sqlx::query(&format!("drop database if exists {neu} with (force)"))
                .execute(&verwaltung)
                .await;
            sqlx::query(&format!("create database {neu}"))
                .execute(&verwaltung)
                .await
                .expect("create database");
            verwaltung.close().await;
            format!("{basis}/{neu}")
        })
        .await
        .clone()
}

macro_rules! probe {
    () => {
        match aufbauen().await {
            Some(p) => p,
            None => {
                eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
                return;
            }
        }
    };
}

async fn schema_da(p: &Probe, id: i32) -> bool {
    sqlx::query_scalar("select exists (select 1 from pg_namespace where nspname = $1)")
        .bind(format!("instanz_{id}"))
        .fetch_one(&p.state.pool)
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn eine_leere_instanz_geht_sofort_die_erste_nie() {
    let p = probe!();
    let k = kurz();
    let alice = p.global(&format!("lalice{k}")).await;
    let slug = format!("leer{k}");
    let id = p.instanz(&alice, &slug, "Leerer Verein").await;
    assert!(schema_da(&p, id).await);

    let pruefung = p.pruefen(&alice, id).await;
    assert_eq!(pruefung["leer"], true, "{pruefung}");
    assert_eq!(pruefung["darf"], true, "{pruefung}");
    assert_eq!(pruefung["slug"], slug.as_str());

    // Die Liste nennt Kennung, Adresse und ob sie sich löschen lässt.
    let (_, liste) = p
        .rufen("GET", "/api/v1/admin/instanzen", &alice, None)
        .await;
    let eintrag = liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == id)
        .cloned()
        .expect("in der Liste");
    assert_eq!(
        eintrag["adresse"],
        format!("http://localhost:5173/?instanz={slug}"),
        "{eintrag}"
    );
    assert_eq!(eintrag["loeschen"]["darf"], true, "{eintrag}");
    let erste = liste["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == 1)
        .unwrap();
    assert!(erste["loeschen"].is_null(), "{erste}");

    // Nur wer global verwaltet.
    let bob = p.registrieren(&format!("lbob{k}"), None, None).await;
    let (s, _) = p.loeschen(&bob, id, &slug).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Ohne die richtige Kennung nicht.
    let (s, r) = p.loeschen(&alice, id, "falsch").await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{r}");
    assert!(schema_da(&p, id).await);

    // Die erste nie – auch nicht mit ihrer Kennung.
    let pruefung = p.pruefen(&alice, 1).await;
    assert_eq!(pruefung["darf"], false, "{pruefung}");
    let (s, r) = p.loeschen(&alice, 1, "haupt").await;
    assert!(s.is_client_error(), "{s}: {r}");

    let (s, r) = p.loeschen(&alice, id, &slug).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert!(!schema_da(&p, id).await, "Schema ist fort");
    let zeile: Option<i32> = sqlx::query_scalar("select id from konten.instanzen where id = $1")
        .bind(id)
        .fetch_optional(&p.state.pool)
        .await
        .unwrap();
    assert!(zeile.is_none());
    let mitglieder: i64 =
        sqlx::query_scalar("select count(*) from konten.mitglieder where instanz_id = $1")
            .bind(id)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert_eq!(mitglieder, 0);
    // Im Verlauf: angelegt, löschen, gelöscht.
    let (_, verlauf) = p
        .rufen("GET", "/api/v1/admin/instanzen/protokoll", &alice, None)
        .await;
    let aktionen: Vec<&str> = verlauf["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["instanzId"] == id)
        .map(|e| e["aktion"].as_str().unwrap())
        .collect();
    for aktion in ["angelegt", "loeschen", "geloescht"] {
        assert!(aktionen.contains(&aktion), "{aktion} fehlt: {verlauf}");
    }
    // Die Kennung ist wieder frei.
    let wieder = p.instanz(&alice, &slug, "Neu").await;
    assert_ne!(wieder, id);
}

#[tokio::test(flavor = "multi_thread")]
async fn mit_inhalt_erst_nach_dreissig_tagen_und_dann_ist_alles_fort() {
    let p = probe!();
    let k = kurz();
    let alice = p.global(&format!("valice{k}")).await;
    let slug = format!("voll{k}");
    let id = p.instanz(&alice, &slug, "Voller Verein").await;
    let alice_v = p.anmelden(&alice.name, Some(&slug)).await;
    let code_v = p.code(&alice_v).await;
    let code_haupt = p.code(&alice).await;

    // Bob gehört nur hierher, Carol auch zur ersten (Heimat aber hier).
    let bob = p
        .registrieren(&format!("vbob{k}"), Some(&slug), Some(&code_v))
        .await;
    let carol = p
        .registrieren(&format!("vcarol{k}"), Some(&slug), Some(&code_v))
        .await;
    let (s, r) = p
        .rufen(
            "POST",
            "/api/v1/instanzen/beitreten",
            &carol,
            Some(json!({ "code": code_haupt })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");

    // Inhalt: ein Chat mit Nachricht und Bild.
    let (s, chat) = p
        .rufen(
            "POST",
            "/api/v1/conversations",
            &alice_v,
            Some(json!({ "type": "group", "title": "Vorstand", "memberIds": [bob.id] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    let anhang = p.hochladen(&alice_v).await;
    let (s, r) = p
        .rufen(
            "POST",
            &format!("/api/v1/conversations/{chat}/messages"),
            &alice_v,
            Some(
                json!({ "type": "image", "body": "Hallo", "attachmentIds": [anhang],
                          "clientId": Uuid::now_v7().to_string() }),
            ),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{r}");
    let ablage = std::path::Path::new(&p.state.config.local_storage_dir).join(format!("i/{id}"));
    assert!(
        !dateien_unter(&ablage).is_empty(),
        "Datei liegt unter i/{id}/"
    );

    // Aktiv und mit Inhalt: nein.
    let pruefung = p.pruefen(&alice, id).await;
    assert_eq!(pruefung["leer"], false, "{pruefung}");
    assert_eq!(pruefung["darf"], false, "{pruefung}");
    assert!(
        pruefung["grund"]
            .as_str()
            .unwrap()
            .contains("Schalte sie zuerst ab"),
        "{pruefung}"
    );
    assert_eq!(pruefung["nurHier"], 1, "Bob gehört nur hierher: {pruefung}");
    let (s, r) = p.loeschen(&alice, id, &slug).await;
    assert_eq!(s, StatusCode::CONFLICT, "{r}");

    // Abgeschaltet: noch 30 Tage.
    let (s, r) = p
        .rufen(
            "PATCH",
            &format!("/api/v1/admin/instanzen/{id}"),
            &alice,
            Some(json!({ "aktiv": false })),
        )
        .await;
    assert!(s.is_success(), "{r}");
    let pruefung = p.pruefen(&alice, id).await;
    assert_eq!(pruefung["tageOffen"], 30, "{pruefung}");
    assert_eq!(pruefung["darf"], false);
    assert!(
        pruefung["grund"].as_str().unwrap().contains("30 Tagen"),
        "{pruefung}"
    );
    // Kurz wieder an: Die Frist beginnt von vorn.
    p.rufen(
        "PATCH",
        &format!("/api/v1/admin/instanzen/{id}"),
        &alice,
        Some(json!({ "aktiv": true })),
    )
    .await;
    p.rufen(
        "PATCH",
        &format!("/api/v1/admin/instanzen/{id}"),
        &alice,
        Some(json!({ "aktiv": false })),
    )
    .await;
    sqlx::query(
        "update konten.instanzen set abgeschaltet_at = now() - interval '29 days' where id = $1",
    )
    .bind(id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    let pruefung = p.pruefen(&alice, id).await;
    assert_eq!(pruefung["tageOffen"], 1, "{pruefung}");
    assert_eq!(pruefung["darf"], false);
    sqlx::query(
        "update konten.instanzen set abgeschaltet_at = now() - interval '31 days' where id = $1",
    )
    .bind(id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    let pruefung = p.pruefen(&alice, id).await;
    assert_eq!(pruefung["tageOffen"], 0, "{pruefung}");
    assert_eq!(pruefung["darf"], true, "{pruefung}");

    let (s, bericht) = p.loeschen(&alice, id, &slug).await;
    assert_eq!(s, StatusCode::OK, "{bericht}");
    assert_eq!(bericht["umgezogen"], 1, "Carol zieht um: {bericht}");
    assert_eq!(bericht["geparkt"], 1, "Bob wird geparkt: {bericht}");
    assert!(!schema_da(&p, id).await, "Schema ist fort");
    assert!(
        dateien_unter(&ablage).is_empty(),
        "Dateien unter i/{id}/ sind fort"
    );
    let reste: i64 = sqlx::query_scalar(
        "select (select count(*) from konten.mitglieder where instanz_id = $1)
              + (select count(*) from konten.instanz_bilder where instanz_id = $1)",
    )
    .bind(id)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(reste, 0);

    // Alte Sitzungen der Instanz gelten nicht mehr.
    let a = p
        .senden("GET", "/api/v1/auth/me", Some(&bob.token), &[], None)
        .await;
    assert!(a.status.is_client_error(), "{}: {}", a.status, a.rumpf);

    // Carol meldet sich an wie immer – jetzt in der ersten.
    let carol_neu = p.anmelden(&carol.name, None).await;
    assert_eq!(
        carol_neu.antwort["instanz"]["slug"], "haupt",
        "{}",
        carol_neu.antwort
    );

    // Bob hat sein Konto noch, aber keine Instanz: ohne Code abgelehnt …
    let a = p.anmelden_mit(&bob.name, &[]).await;
    assert_eq!(a.status, StatusCode::FORBIDDEN, "{}", a.rumpf);
    assert_eq!(
        a.rumpf["error"]["code"], "keine_mitgliedschaft",
        "{}",
        a.rumpf
    );
    // … mit falschem Code auch …
    let a = p
        .anmelden_mit(&bob.name, &[("x-initiative-beitritt", "FALSCH123")])
        .await;
    assert!(a.status.is_client_error(), "{}", a.rumpf);
    // … mit einem Code der ersten tritt er bei und ist angemeldet.
    let a = p
        .anmelden_mit(&bob.name, &[("x-initiative-beitritt", code_haupt.as_str())])
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
    assert_eq!(a.rumpf["instanz"]["slug"], "haupt", "{}", a.rumpf);
    let bob_neu = p.anmelden(&bob.name, None).await;
    let (s, ich) = p.rufen("GET", "/api/v1/auth/me", &bob_neu, None).await;
    assert_eq!(s, StatusCode::OK, "{ich}");
    // Die Ruheablage taucht in keiner Liste auf.
    let (_, liste) = p
        .rufen("GET", "/api/v1/admin/instanzen", &alice, None)
        .await;
    assert!(
        !liste.to_string().contains(instanzen::loeschen::RUHE_SLUG),
        "{liste}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn eine_weitere_instanz_hat_ihr_eigenes_symbol_und_ihren_namen() {
    let p = probe!();
    let k = kurz();
    let alice = p.global(&format!("salice{k}")).await;
    let slug = format!("orden{k}");
    let id = p.instanz(&alice, &slug, "Orden der Ritter").await;

    // Erzeugtes Symbol: PNG in der verlangten Grösse.
    let a = p
        .senden(
            "GET",
            &format!("/api/v1/instanz/symbol?kante=192&instanz={slug}"),
            None,
            &[],
            None,
        )
        .await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(a.kopf["content-type"], "image/png");
    let bild = image::load_from_memory(&a.roh).expect("PNG");
    assert_eq!((bild.width(), bild.height()), (192, 192));
    // Das Abzeichen für die Statusleiste: weiss auf durchsichtig.
    let a = p
        .senden(
            "GET",
            &format!("/api/v1/instanz/symbol?kante=96&abzeichen=1&instanz={slug}"),
            None,
            &[],
            None,
        )
        .await;
    assert_eq!(a.status, StatusCode::OK);
    let abzeichen = image::load_from_memory(&a.roh).unwrap().to_rgba8();
    assert_eq!(abzeichen.get_pixel(0, 0)[3], 0, "Ecke durchsichtig");

    // Die erste behält ihr eingebautes Symbol – kein erzeugtes.
    let a = p
        .senden("GET", "/api/v1/instanz/symbol?kante=192", None, &[], None)
        .await;
    assert!(
        matches!(a.status, StatusCode::FOUND | StatusCode::NOT_FOUND),
        "{}",
        a.status
    );

    // Das Manifest nennt Namen und eigene Symbole.
    let a = p
        .senden(
            "GET",
            &format!("/api/v1/instanz/manifest.webmanifest?instanz={slug}"),
            None,
            &[],
            None,
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.rumpf);
    assert_eq!(a.rumpf["name"], "Orden der Ritter");
    let icons = a.rumpf["icons"].to_string();
    assert!(icons.contains("/api/v1/instanz/symbol"), "{icons}");
    assert!(icons.contains(&format!("instanz={slug}")), "{icons}");

    // Mitteilungen tragen Namen, Symbol und Abzeichen der Instanz.
    let zustand = p.state.instanzen.zustand(id).await.unwrap();
    let nutzlast = zustand.push.nutzlast(&PushPayload {
        title: initiative_api::push::APP_TITEL.to_string(),
        body: "Neue Nachricht".to_string(),
        tag: None,
        url: "/chats".to_string(),
        conversation_id: None,
        message_id: None,
        kind: "message".to_string(),
    });
    assert_eq!(nutzlast["title"], "Orden der Ritter", "{nutzlast}");
    assert_eq!(nutzlast["instanz"], slug.as_str(), "{nutzlast}");
    let icon = nutzlast["icon"].as_str().unwrap();
    assert!(
        icon.starts_with("http://localhost:8080/api/v1/instanz/symbol"),
        "{icon}"
    );
    assert!(
        icon.contains(&format!("instanz={slug}")) && icon.contains("v="),
        "{icon}"
    );
    let badge = nutzlast["badge"].as_str().unwrap();
    assert!(badge.contains("abzeichen=1"), "{badge}");
    // Die erste: eingebaute Symbole (die App setzt sie), Titel unverändert.
    let erste = p.state.push.nutzlast(&PushPayload {
        title: "Anna".to_string(),
        body: "Hallo".to_string(),
        tag: None,
        url: "/chats".to_string(),
        conversation_id: None,
        message_id: None,
        kind: "message".to_string(),
    });
    assert_eq!(erste["title"], "Anna");
    assert!(erste.get("icon").is_none_or(Value::is_null), "{erste}");
    assert_eq!(erste["instanz"], "haupt");

    // Umbenennen: der neue Name gilt gleich.
    let (s, r) = p
        .rufen(
            "PATCH",
            &format!("/api/v1/admin/instanzen/{id}"),
            &alice,
            Some(json!({ "name": "Orden" })),
        )
        .await;
    assert!(s.is_success(), "{r}");
    assert_eq!(instanzen::name_von(&zustand), "Orden");

    // Hintergrund füllend mit Fokus.
    let alice_o = p.anmelden(&alice.name, Some(&slug)).await;
    let (s, r) = p
        .rufen(
            "PATCH",
            "/api/v1/instanz",
            &alice_o,
            Some(json!({ "hintergrundFuellen": true, "hintergrundFokus": "30% 70%" })),
        )
        .await;
    assert!(s.is_success(), "{r}");
    let a = p
        .senden("GET", "/api/v1/instanz", Some(&alice_o.token), &[], None)
        .await;
    assert_eq!(a.rumpf["hintergrundFuellen"], true, "{}", a.rumpf);
    assert_eq!(a.rumpf["hintergrundFokus"], "30% 70%", "{}", a.rumpf);
    assert!(
        a.rumpf["symbol"]
            .as_str()
            .unwrap_or_default()
            .contains("instanz/symbol"),
        "{}",
        a.rumpf
    );
    let (s, _) = p
        .rufen(
            "PATCH",
            "/api/v1/instanz",
            &alice_o,
            Some(json!({ "hintergrundFokus": "200% x" })),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test(flavor = "multi_thread")]
async fn eine_mitteilung_fuehrt_zur_nachricht() {
    let p = probe!();
    let k = kurz();
    let mitschnitt = p.state.push.mitschneiden();
    let anna = p.registrieren(&format!("panna{k}"), None, None).await;
    let ben = p.registrieren(&format!("pben{k}"), None, None).await;
    let (s, chat) = p
        .rufen(
            "POST",
            "/api/v1/conversations",
            &anna,
            Some(json!({ "type": "group", "title": "Probe", "memberIds": [ben.id] })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    let (s, nachricht) = p
        .rufen(
            "POST",
            &format!("/api/v1/conversations/{chat}/messages"),
            &anna,
            Some(json!({ "type": "text", "body": "Hallo Ben", "clientId": Uuid::now_v7().to_string() })),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{nachricht}");
    let id = nachricht["id"].as_str().unwrap();
    let mut url = None;
    for _ in 0..50 {
        if let Some((_, payload)) = mitschnitt
            .lock()
            .unwrap()
            .iter()
            .find(|(an, _)| an.to_string() == ben.id)
        {
            url = Some(payload.url.clone());
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(
        url.as_deref(),
        Some(format!("/chats/{chat}?m={id}").as_str())
    );
}
