//! Der Hintergrund eines Chats (Migration 0111): für alle gleich, geändert
//! nach der Regel der Gruppeninfo, ein eigenes Bild nur für die Mitglieder –
//! und beim Ersetzen geht nur das eigene Bild des Chats, nie ein Bild, das
//! noch anderswo gebraucht wird, und nie das Hintergrundbild der Verwaltung.
//!
//! Ohne `TEST_DATABASE_URL`/`DATABASE_URL` überspringen sich die Tests wie die
//! übrigen Integrationstests.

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

struct Konto {
    token: String,
    id: Uuid,
}

impl Probe {
    async fn roh(&self, request: Request<Body>) -> (StatusCode, Value) {
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn call(
        &self,
        method: &str,
        uri: &str,
        wer: &Konto,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let builder = Request::builder()
            .method(method)
            .uri(uri)
            .header("authorization", format!("Bearer {}", wer.token));
        let request = match body {
            Some(body) => builder
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        self.roh(request).await
    }

    async fn konto(&self, name: &str) -> Konto {
        let request = Request::builder()
            .method("POST")
            .uri("/api/v1/auth/register")
            .header("content-type", "application/json")
            .header(
                "user-agent",
                "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0",
            )
            .body(Body::from(
                serde_json::to_vec(&json!({
                    "username": name,
                    "displayName": name,
                    "password": "richtigespasswort",
                }))
                .unwrap(),
            ))
            .unwrap();
        let (status, body) = self.roh(request).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        Konto {
            token: body["accessToken"].as_str().unwrap().to_string(),
            id: body["user"]["id"].as_str().unwrap().parse().unwrap(),
        }
    }

    async fn gruppe(&self, a: &Konto, andere: &[&Konto], titel: &str) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/api/v1/conversations",
                a,
                Some(json!({
                    "type": "group",
                    "title": titel,
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn chat(&self, wer: &Konto, chat: &str) -> Value {
        let (status, dto) = self
            .call("GET", &format!("/api/v1/conversations/{chat}"), wer, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{dto}");
        dto
    }

    async fn aendern(&self, wer: &Konto, chat: &str, body: Value) -> (StatusCode, Value) {
        self.call(
            "PATCH",
            &format!("/api/v1/conversations/{chat}"),
            wer,
            Some(body),
        )
        .await
    }

    async fn systemzeilen(&self, wer: &Konto, chat: &str) -> Vec<String> {
        let (status, liste) = self
            .call(
                "GET",
                &format!("/api/v1/conversations/{chat}/messages"),
                wer,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{liste}");
        liste["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m["metadata"]["system"]["kind"].as_str().map(str::to_string))
            .collect()
    }

    async fn hochladen(&self, wer: &Konto) -> Uuid {
        let (status, upload) = self
            .call(
                "POST",
                "/api/v1/media/uploads",
                wer,
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": "hintergrund.png",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung: Uuid = upload["attachmentId"].as_str().unwrap().parse().unwrap();
        let grenze = "----initiativehintergrund";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"hintergrund.png\"\r\n",
        );
        body.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        body.extend_from_slice(&png_pixel());
        body.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", wer.token))
            .header(
                "content-type",
                format!("multipart/form-data; boundary={grenze}"),
            )
            .body(Body::from(body))
            .unwrap();
        let antwort = self.router.clone().oneshot(request).await.unwrap();
        assert_eq!(antwort.status(), StatusCode::OK, "Hochladen");
        kennung
    }

    async fn sieht_bild(&self, wer: &Konto, anhang: Uuid) -> StatusCode {
        self.call("GET", &format!("/api/v1/media/{anhang}"), wer, None)
            .await
            .0
    }

    async fn gibt_es(&self, anhang: Uuid) -> bool {
        sqlx::query_scalar("select exists (select 1 from attachments where id = $1)")
            .bind(anhang)
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }

    async fn im_muell(&self, anhang_schluessel: &str) -> bool {
        sqlx::query_scalar("select exists (select 1 from storage_muell where storage_key = $1)")
            .bind(anhang_schluessel)
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }

    async fn schluessel(&self, anhang: Uuid) -> String {
        sqlx::query_scalar("select storage_key from attachments where id = $1")
            .bind(anhang)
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
    std::env::set_var("DATABASE_POOL_MAX", "4");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/hintergrund-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::remove_var("MEDIA_KEY");
    std::env::remove_var("MEDIA_AUTH");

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

fn png_pixel() -> Vec<u8> {
    const ROH: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];
    ROH.to_vec()
}

/* ---------- Rechte und für alle gleich ---------- */

#[tokio::test(flavor = "multi_thread")]
async fn fuer_alle_gleich_nach_der_regel_der_gruppeninfo() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let anna = p.konto(&format!("hga{n}")).await;
    let bodo = p.konto(&format!("hgb{n}")).await;
    let cleo = p.konto(&format!("hgc{n}")).await;
    let fremd = p.konto(&format!("hgx{n}")).await;
    let chat = p.gruppe(&anna, &[&bodo, &cleo], "Runde").await;

    // „Nur Admins dürfen Gruppeninfo ändern“ ist an: Bodo darf nicht.
    let (s, _) = p
        .aendern(&bodo, &chat, json!({"hintergrund": "sand"}))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Wer nicht im Chat ist, darf gar nichts – auch kein Admin der Instanz.
    let (s, _) = p
        .aendern(&fremd, &chat, json!({"hintergrund": "sand"}))
        .await;
    assert!(
        s == StatusCode::FORBIDDEN || s == StatusCode::NOT_FOUND,
        "{s}"
    );

    let (s, dto) = p
        .aendern(&anna, &chat, json!({"hintergrund": "sand"}))
        .await;
    assert_eq!(s, StatusCode::OK, "{dto}");
    assert_eq!(dto["hintergrund"], "sand");
    // Für alle gleich – nicht mehr je Person.
    assert_eq!(p.chat(&bodo, &chat).await["hintergrund"], "sand");
    assert_eq!(p.chat(&cleo, &chat).await["hintergrund"], "sand");
    assert!(p
        .systemzeilen(&bodo, &chat)
        .await
        .contains(&"conversation.hintergrund".to_string()));

    // Dasselbe noch einmal ist keine Änderung und keine zweite Zeile.
    let vorher = p.systemzeilen(&anna, &chat).await.len();
    let (s, _) = p
        .aendern(&anna, &chat, json!({"hintergrund": "sand"}))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p.systemzeilen(&anna, &chat).await.len(), vorher);

    // Schalter aus: Jetzt dürfen alle Mitglieder.
    let (s, _) = p
        .aendern(&anna, &chat, json!({"settings": {"nurAdminsInfo": false}}))
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, dto) = p.aendern(&bodo, &chat, json!({"hintergrund": null})).await;
    assert_eq!(s, StatusCode::OK, "{dto}");
    assert!(dto["hintergrund"].is_null());
    assert!(dto["hintergrundBild"].is_null());
    assert!(p
        .systemzeilen(&cleo, &chat)
        .await
        .contains(&"conversation.hintergrund.standard".to_string()));

    // Direktchat: beide.
    let (s, direkt) = p
        .call(
            "POST",
            "/api/v1/conversations",
            &anna,
            Some(json!({ "type": "direct", "memberIds": [bodo.id] })),
        )
        .await;
    assert!(s.is_success(), "{direkt}");
    let direkt = direkt["id"].as_str().unwrap().to_string();
    let (s, _) = p
        .aendern(&bodo, &direkt, json!({"hintergrund": "karo"}))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(p.chat(&anna, &direkt).await["hintergrund"], "karo");

    // Unsinn bleibt draussen.
    let (s, _) = p
        .aendern(&anna, &chat, json!({"hintergrund": "url(evil)"}))
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrund": "sand", "hintergrundBild": {"anhangId": Uuid::now_v7()}}),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

/* ---------- Eigenes Bild: nur Mitglieder, nur eigenes ---------- */

#[tokio::test(flavor = "multi_thread")]
async fn eigenes_bild_sehen_nur_die_mitglieder() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let anna = p.konto(&format!("hia{n}")).await;
    let bodo = p.konto(&format!("hib{n}")).await;
    let fremd = p.konto(&format!("hix{n}")).await;
    let chat = p.gruppe(&anna, &[&bodo], "Bilder").await;

    let bild = p.hochladen(&anna).await;
    // Vor dem Setzen sieht Bodo es nicht.
    assert_ne!(p.sieht_bild(&bodo, bild).await, StatusCode::OK);
    // Ein fremdes Bild geht nicht – auch nicht für einen, der setzen darf.
    let (s, _) = p
        .aendern(&anna, &chat, json!({"settings": {"nurAdminsInfo": false}}))
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = p
        .aendern(&bodo, &chat, json!({"hintergrundBild": {"anhangId": bild}}))
        .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Abdunkeln nur im erlaubten Bereich.
    let (s, _) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": bild, "abdunkeln": 95}}),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, dto) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": bild, "abdunkeln": 30}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{dto}");
    assert!(dto["hintergrund"].is_null());
    assert_eq!(dto["hintergrundBild"]["anhangId"], bild.to_string());
    assert_eq!(dto["hintergrundBild"]["abdunkeln"], 30);
    assert!(dto["hintergrundBild"]["url"]
        .as_str()
        .unwrap()
        .ends_with(&format!("/api/v1/media/{bild}")));
    let bei_bodo = p.chat(&bodo, &chat).await;
    assert_eq!(bei_bodo["hintergrundBild"], dto["hintergrundBild"]);

    // Mitglieder laden es, Fremde nicht.
    assert_eq!(p.sieht_bild(&bodo, bild).await, StatusCode::OK);
    assert_ne!(p.sieht_bild(&fremd, bild).await, StatusCode::OK);

    // Nur anders abgedunkelt: Bodo darf das am Bild von Anna.
    let (s, dto) = p
        .aendern(
            &bodo,
            &chat,
            json!({"hintergrundBild": {"anhangId": bild, "abdunkeln": 50}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{dto}");
    assert_eq!(dto["hintergrundBild"]["abdunkeln"], 50);

    // Wer austritt, sieht es nicht mehr.
    let (s, _) = p
        .call(
            "DELETE",
            &format!("/api/v1/conversations/{chat}/members/{}", bodo.id),
            &bodo,
            None,
        )
        .await;
    assert!(s.is_success(), "{s}");
    assert_ne!(p.sieht_bild(&bodo, bild).await, StatusCode::OK);
}

/* ---------- Aufräumen: nur das eigene Bild des Chats ---------- */

#[tokio::test(flavor = "multi_thread")]
async fn ersetzen_raeumt_nur_das_eigene_bild_weg() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let anna = p.konto(&format!("hra{n}")).await;
    let bodo = p.konto(&format!("hrb{n}")).await;
    let chat = p.gruppe(&anna, &[&bodo], "Aufräumen").await;

    // Das Hintergrundbild der Verwaltung (Instanz 1) – es darf nichts davon
    // merken, dass ein Chat sein eigenes Bild setzt und wieder zurücksetzt.
    sqlx::query(
        "insert into konten.instanz_bilder (instanz_id, art, mime, daten)
         values (1, 'hintergrund', 'image/png', $1)
         on conflict (instanz_id, art) do update set daten = excluded.daten, mime = excluded.mime",
    )
    .bind(png_pixel())
    .execute(&p.state.pool)
    .await
    .unwrap();

    // 1. Eigens hochgeladen: Beim Ersetzen geht es samt Bytes in den Müll.
    let frisch = p.hochladen(&anna).await;
    let frisch_schluessel = p.schluessel(frisch).await;
    let (s, _) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": frisch}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = p
        .aendern(&anna, &chat, json!({"hintergrund": "salbei"}))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(
        !p.gibt_es(frisch).await,
        "das eigene Bild des Chats ist weg"
    );
    assert!(
        p.im_muell(&frisch_schluessel).await,
        "und seine Bytes im Müll"
    );

    // 2. Aus einer Sammlung: Der Chat lässt es nur los.
    let sammlungsbild = p.hochladen(&anna).await;
    let (s, sammlung) = p
        .call(
            "POST",
            "/api/v1/collections",
            &anna,
            Some(json!({"name": "Urlaub"})),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{sammlung}");
    let sammlung = sammlung["id"].as_str().unwrap().to_string();
    let (s, eintrag) = p
        .call(
            "POST",
            &format!("/api/v1/collections/{sammlung}/items"),
            &anna,
            Some(json!({"attachmentId": sammlungsbild})),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{eintrag}");
    let (s, _) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": sammlungsbild}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    // Ersetzen durch ein neues Bild, dann zurück auf Standard.
    let zweites = p.hochladen(&anna).await;
    let (s, _) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": zweites}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(p.gibt_es(sammlungsbild).await, "Sammlungsbild bleibt");
    assert!(!p.im_muell(&p.schluessel(sammlungsbild).await).await);
    let (s, liste) = p
        .call(
            "GET",
            &format!("/api/v1/collections/{sammlung}/items"),
            &anna,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(liste["items"].as_array().unwrap().len(), 1, "{liste}");
    let (s, _) = p.aendern(&anna, &chat, json!({"hintergrund": null})).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!p.gibt_es(zweites).await);

    // 3. Dasselbe Bild in zwei Chats (über die Schnittstelle): Der erste, der
    //    wechselt, lässt es nur los.
    let geteilt = p.hochladen(&anna).await;
    let andere = p.gruppe(&anna, &[&bodo], "Zweiter").await;
    for c in [&chat, &andere] {
        let (s, _) = p
            .aendern(&anna, c, json!({"hintergrundBild": {"anhangId": geteilt}}))
            .await;
        assert_eq!(s, StatusCode::OK);
    }
    let (s, _) = p.aendern(&anna, &chat, json!({"hintergrund": null})).await;
    assert_eq!(s, StatusCode::OK);
    assert!(p.gibt_es(geteilt).await, "der andere Chat zeigt es noch");
    assert_eq!(p.sieht_bild(&bodo, geteilt).await, StatusCode::OK);

    // 4. Das Profilbild als Hintergrund: bleibt beim Wechsel Profilbild.
    let profil = p.hochladen(&anna).await;
    let (s, _) = p
        .call(
            "PATCH",
            "/api/v1/users/me",
            &anna,
            Some(json!({"avatarAttachmentId": profil})),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": profil}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = p
        .aendern(&anna, &chat, json!({"hintergrund": "nacht"}))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(p.gibt_es(profil).await, "Profilbild bleibt");

    // 5. Der Chat wird gelöscht: sein eigenes Bild geht mit.
    let letztes = p.hochladen(&anna).await;
    let (s, _) = p
        .aendern(
            &anna,
            &andere,
            json!({"hintergrundBild": {"anhangId": letztes}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(
        !p.gibt_es(geteilt).await,
        "der letzte Chat, der es zeigte, räumt es weg"
    );
    let (s, _) = p
        .call(
            "POST",
            &format!("/api/v1/conversations/{andere}/gruppe-loeschen"),
            &anna,
            Some(json!({"titel": "Zweiter"})),
        )
        .await;
    assert!(s.is_success(), "{s}");
    assert!(!p.gibt_es(letztes).await, "mit dem Chat gelöscht");

    // Das Hintergrundbild der Verwaltung ist unberührt.
    let daten: Vec<u8> = sqlx::query_scalar(
        "select daten from konten.instanz_bilder where instanz_id = 1 and art = 'hintergrund'",
    )
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(daten, png_pixel());
}

/* ---------- Ende-zu-Ende: nur Vorlagen ---------- */

#[tokio::test(flavor = "multi_thread")]
async fn verschluesselt_nur_vorlagen() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let anna = p.konto(&format!("hea{n}")).await;
    let bodo = p.konto(&format!("heb{n}")).await;
    let chat = p.gruppe(&anna, &[&bodo], "Geheim").await;
    let bild = p.hochladen(&anna).await;
    let (s, _) = p
        .aendern(&anna, &chat, json!({"hintergrundBild": {"anhangId": bild}}))
        .await;
    assert_eq!(s, StatusCode::OK);

    // Verschlüsselung an (der Weg dorthin braucht Schlüssel – hier zählt nur
    // der Stand, den der Server liest).
    sqlx::query("insert into e2e_chats (conversation_id, an) values ($1, true)")
        .bind(chat.parse::<Uuid>().unwrap())
        .execute(&p.state.pool)
        .await
        .unwrap();

    let neues = p.hochladen(&anna).await;
    let (s, fehler) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": neues}}),
        )
        .await;
    assert_eq!(s, StatusCode::CONFLICT, "{fehler}");
    assert_eq!(fehler["error"]["code"], "e2e_an", "{fehler}");
    // Das bisherige darf man noch anders abdunkeln – das legt nichts Neues ab.
    let (s, _) = p
        .aendern(
            &anna,
            &chat,
            json!({"hintergrundBild": {"anhangId": bild, "abdunkeln": 40}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, dto) = p
        .aendern(&anna, &chat, json!({"hintergrund": "himmel"}))
        .await;
    assert_eq!(s, StatusCode::OK, "{dto}");
    assert_eq!(dto["hintergrund"], "himmel");
    assert!(!p.gibt_es(bild).await);
}

/* ---------- Echtzeit ---------- */

#[tokio::test(flavor = "multi_thread")]
async fn die_anderen_bekommen_es_sofort() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let anna = p.konto(&format!("hza{n}")).await;
    let bodo = p.konto(&format!("hzb{n}")).await;
    let chat = p.gruppe(&anna, &[&bodo], "Live").await;
    let (_id, ausgang, _) = p.state.hub.register(bodo.id);
    let mut empfang = ausgang.empfang;

    let (s, _) = p
        .aendern(&anna, &chat, json!({"hintergrund": "flieder"}))
        .await;
    assert_eq!(s, StatusCode::OK);
    let mut gesehen = false;
    while let Ok(rahmen) = empfang.try_recv() {
        let wert: Value = serde_json::from_str(&rahmen).unwrap_or(Value::Null);
        if wert["type"] == "conversation.updated"
            && wert["payload"]["conversation"]["hintergrund"] == "flieder"
        {
            gesehen = true;
        }
    }
    assert!(gesehen, "Bodo bekommt die neue Fassung ohne Neuladen");
}
