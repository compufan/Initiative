//! Suche nach Wortteilen (Migration 0078).
//!
//! „geh“ findet geh, gehe, gehen, geheim, Ausgehen; „strasse“ findet
//! „Straße“ und umgekehrt; Relevanz, Neu und Alt blättern lückenlos. Und vor
//! allem: Was jemand im Chat nicht sieht, findet er auch nicht – Altverlauf
//! vor `sieht_ab`, für sich Gelöschtes, fremde Chats, geschwärzte Verweise
//! und „einmal ansehen“.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

use initiative_api::config::Config;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};

struct Probe {
    router: Router,
    pool: PgPool,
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

    async fn konto(&self, name: &str) -> (String, String) {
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
        (
            body["accessToken"].as_str().unwrap().to_string(),
            body["user"]["id"].as_str().unwrap().to_string(),
        )
    }

    async fn chat(&self, token: &str, mitglieder: &[&str]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/api/v1/conversations",
                Some(token),
                Some(json!({ "type": "group", "title": "Runde", "memberIds": mitglieder })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{chat}");
        chat["id"].as_str().unwrap().to_string()
    }

    async fn senden_mit(&self, token: &str, chat: &str, inhalt: Value) -> String {
        let (status, nachricht) = self
            .call(
                "POST",
                &format!("/api/v1/conversations/{chat}/messages"),
                Some(token),
                Some(inhalt),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{nachricht}");
        nachricht["id"].as_str().unwrap().to_string()
    }

    async fn senden(&self, token: &str, chat: &str, text: &str) -> String {
        self.senden_mit(token, chat, json!({ "type": "text", "body": text }))
            .await
    }

    async fn hochladen(&self, token: &str, name: &str) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/api/v1/media/uploads",
                Some(token),
                Some(json!({
                    "kind": "image",
                    "mime": "image/png",
                    "size": png_pixel().len(),
                    "fileName": name,
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----initiativesuche";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Disposition: form-data; name=\"file\"; filename=\"bild.png\"\r\n",
        );
        body.extend_from_slice(b"Content-Type: image/png\r\n\r\n");
        body.extend_from_slice(&png_pixel());
        body.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {token}"))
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

    /// Eine Seite: (Texte, nextCursor).
    async fn seite(&self, token: &str, abfrage: &str) -> (Vec<Value>, Option<String>) {
        let (status, antwort) = self
            .call(
                "GET",
                &format!("/api/v1/search/messages?{abfrage}"),
                Some(token),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{abfrage}: {antwort}");
        (
            antwort["items"].as_array().cloned().unwrap_or_default(),
            antwort["nextCursor"].as_str().map(str::to_string),
        )
    }

    async fn texte(&self, token: &str, abfrage: &str) -> Vec<String> {
        self.seite(token, abfrage)
            .await
            .0
            .iter()
            .map(|m| m["body"].as_str().unwrap_or("").to_string())
            .collect()
    }

    /// Alle Seiten mit kleiner Seitengrösse – Kennungen in Reihenfolge.
    async fn alle_seiten(&self, token: &str, abfrage: &str, groesse: usize) -> Vec<String> {
        let mut ids = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..50 {
            let mit = match &cursor {
                Some(c) => format!("{abfrage}&limit={groesse}&cursor={c}"),
                None => format!("{abfrage}&limit={groesse}"),
            };
            let (items, next) = self.seite(token, &mit).await;
            ids.extend(items.iter().map(|m| m["id"].as_str().unwrap().to_string()));
            match next {
                Some(n) => cursor = Some(n),
                None => return ids,
            }
        }
        panic!("Blättern endet nicht");
    }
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

async fn aufbauen() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/suche-{}", Uuid::now_v7().simple()),
    );
    std::env::set_var("PUBLIC_API_URL", "http://localhost:8080");
    std::env::set_var("PUBLIC_APP_URL", "http://localhost:5173");
    std::env::set_var("RATE_LIMIT", "false");

    let state = AppState::new(Config::from_env().expect("config"))
        .await
        .expect("state");
    MIGRATOR.run(&state.pool).await.expect("migrations");
    let pool = state.pool.clone();
    Some(Probe {
        router: app::build(state),
        pool,
    })
}

fn kurz() -> String {
    let voll = Uuid::now_v7().simple().to_string();
    voll[voll.len() - 10..].to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn suchform_in_sql_wie_typescript() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let roh = include_str!("../../../packages/shared/src/testdaten/suche_token.json");
    let daten: Value = serde_json::from_str(roh).unwrap();
    for fall in daten["faelle"].as_array().unwrap() {
        let text = fall["text"].as_str().unwrap();
        let (form,): (Option<String>,) = sqlx::query_as("select btrim(suchform($1))")
            .bind(text)
            .fetch_one(&probe.pool)
            .await
            .unwrap();
        assert_eq!(
            form.as_deref(),
            fall["suchform"].as_str(),
            "SQL-Suchform für {text:?}"
        );
        assert_eq!(
            initiative_api::suche_token::suchform(text),
            fall["suchform"].as_str().unwrap()
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn wortteile_umlaute_und_relevanz() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _) = probe.konto(&format!("sanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("sbodo{n}")).await;
    let chat = probe.chat(&anna, &[&bodo_id]).await;
    let q = format!("conversationId={chat}");

    for text in [
        "Wir gehen morgen",
        "Das bleibt geheim",
        "Ausgehen am Freitag",
        "geh schon mal vor",
        "Gegangen ist er",
        "Die Straße ist gesperrt",
        "Herr Müller kommt",
        "Café am Eck",
    ] {
        probe.senden(&anna, &chat, text).await;
    }

    // Wortteile: ganzes Wort vor Wortanfang vor Wortinnerem, neuer vor älter.
    assert_eq!(
        probe.texte(&bodo, &format!("{q}&q=geh")).await,
        vec![
            "geh schon mal vor",
            "Das bleibt geheim",
            "Wir gehen morgen",
            "Ausgehen am Freitag"
        ]
    );
    // Zwei Zeichen: nur Wortanfänge („Ausgehen“ nicht, „Gegangen“ schon).
    let zwei = probe.texte(&bodo, &format!("{q}&q=ge")).await;
    assert!(zwei.contains(&"Gegangen ist er".to_string()), "{zwei:?}");
    assert!(zwei.contains(&"Die Straße ist gesperrt".to_string()));
    assert!(!zwei.contains(&"Ausgehen am Freitag".to_string()));
    // Umlaute und ß in beide Richtungen, Akzente egal, Gross/klein egal.
    for (frage, erwartet) in [
        ("strasse", "Die Straße ist gesperrt"),
        ("STRAßE", "Die Straße ist gesperrt"),
        ("mueller", "Herr Müller kommt"),
        ("Müll", "Herr Müller kommt"),
        ("cafe", "Café am Eck"),
    ] {
        assert_eq!(
            probe
                .texte(&bodo, &format!("{q}&q={}", urlencoding(frage)))
                .await,
            vec![erwartet],
            "{frage}"
        );
    }
    // Mehrere Wörter: alle müssen treffen.
    assert_eq!(
        probe.texte(&bodo, &format!("{q}&q=geh%20frei")).await,
        vec!["Ausgehen am Freitag"]
    );
    // Sortierung neu / alt.
    assert_eq!(
        probe
            .texte(&bodo, &format!("{q}&q=geh&sortierung=alt"))
            .await,
        vec![
            "Wir gehen morgen",
            "Das bleibt geheim",
            "Ausgehen am Freitag",
            "geh schon mal vor"
        ]
    );
    assert_eq!(
        probe
            .texte(&bodo, &format!("{q}&q=geh&sortierung=neu"))
            .await,
        vec![
            "geh schon mal vor",
            "Ausgehen am Freitag",
            "Das bleibt geheim",
            "Wir gehen morgen"
        ]
    );
    // Unbekannte Sortierung und kaputter Cursor werden abgelehnt.
    let (status, _) = probe
        .call(
            "GET",
            "/api/v1/search/messages?q=geh&sortierung=zufall",
            Some(&bodo),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = probe
        .call(
            "GET",
            "/api/v1/search/messages?q=geh&cursor=x.y",
            Some(&bodo),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// Minimal: nur was die Tests brauchen.
fn urlencoding(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn jede_sortierung_blaettert_lueckenlos() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, _) = probe.konto(&format!("panna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("pbodo{n}")).await;
    let chat = probe.chat(&anna, &[&bodo_id]).await;
    // 3 Punktstufen, je mehrere Nachrichten, durcheinander geschickt.
    let mut erwartet_rel: Vec<(u8, String)> = Vec::new();
    for i in 0..13 {
        let (text, punkte) = match i % 3 {
            0 => (format!("geh {i}"), 3),
            1 => (format!("gehen {i}"), 2),
            _ => (format!("ausgehen {i}"), 1),
        };
        let id = probe.senden(&anna, &chat, &text).await;
        erwartet_rel.push((punkte, id));
    }
    let mut neu: Vec<String> = erwartet_rel.iter().map(|(_, id)| id.clone()).collect();
    neu.reverse();
    let mut alt = neu.clone();
    alt.reverse();
    // Relevanz absteigend, bei Gleichstand neuer zuerst.
    let mut rel = erwartet_rel.clone();
    rel.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    let rel: Vec<String> = rel.into_iter().map(|(_, id)| id).collect();

    let basis = format!("conversationId={chat}&q=geh");
    for groesse in [1, 4, 5] {
        assert_eq!(
            probe.alle_seiten(&bodo, &basis, groesse).await,
            rel,
            "Relevanz, Seiten zu {groesse}"
        );
        assert_eq!(
            probe
                .alle_seiten(&bodo, &format!("{basis}&sortierung=neu"), groesse)
                .await,
            neu,
            "neu, Seiten zu {groesse}"
        );
        assert_eq!(
            probe
                .alle_seiten(&bodo, &format!("{basis}&sortierung=alt"), groesse)
                .await,
            alt,
            "alt, Seiten zu {groesse}"
        );
    }
    // Nur Filter, kein Begriff: blättert nach Zeit.
    assert_eq!(
        probe
            .alle_seiten(
                &bodo,
                &format!("conversationId={chat}&art=text&sortierung=alt"),
                4
            )
            .await,
        alt
    );
    // Der alte Parameter `before` geht weiter (neueste zuerst).
    let (erste, _) = probe
        .seite(&bodo, &format!("{basis}&sortierung=neu&limit=2"))
        .await;
    let zweite = probe
        .texte(
            &bodo,
            &format!(
                "{basis}&sortierung=neu&limit=2&before={}",
                erste[1]["id"].as_str().unwrap()
            ),
        )
        .await;
    assert_eq!(zweite, vec!["gehen 10", "geh 9"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn nur_was_man_sieht() {
    let Some(probe) = aufbauen().await else {
        eprintln!("TEST_DATABASE_URL nicht gesetzt – übersprungen");
        return;
    };
    let n = kurz();
    let (anna, anna_id) = probe.konto(&format!("vanna{n}")).await;
    let (bodo, bodo_id) = probe.konto(&format!("vbodo{n}")).await;
    let (cleo, cleo_id) = probe.konto(&format!("vcleo{n}")).await;
    let (dora, dora_id) = probe.konto(&format!("vdora{n}")).await;
    let _ = anna_id;

    let chat = probe.chat(&anna, &[&bodo_id]).await;
    probe.senden(&anna, &chat, "Geheimtreffen vorher").await;
    // Ein fremder Chat, in dem Bodo nicht ist.
    let fremd = probe.chat(&anna, &[&dora_id]).await;
    probe.senden(&anna, &fremd, "Geheimtreffen woanders").await;

    // Cleo kommt später: sieht ab jetzt.
    let (status, _) = probe
        .call(
            "POST",
            &format!("/api/v1/conversations/{chat}/members"),
            Some(&anna),
            Some(json!({ "memberIds": [cleo_id] })),
        )
        .await;
    assert!(status.is_success());
    probe.senden(&anna, &chat, "Geheimtreffen nachher").await;
    let ausgeblendet = probe.senden(&anna, &chat, "Geheimtreffen weg").await;
    let geloescht = probe.senden(&anna, &chat, "Geheimtreffen gelöscht").await;

    // Bodo blendet eine für sich aus, Anna löscht eine für alle.
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/messages/{ausgeblendet}?scope=me"),
            Some(&bodo),
            None,
        )
        .await;
    assert!(status.is_success());
    let (status, _) = probe
        .call(
            "DELETE",
            &format!("/api/v1/messages/{geloescht}?scope=all"),
            Some(&anna),
            None,
        )
        .await;
    assert!(status.is_success());

    let mut bodo_sieht = probe.texte(&bodo, "q=heimtreff").await;
    bodo_sieht.sort();
    assert_eq!(
        bodo_sieht,
        vec!["Geheimtreffen nachher", "Geheimtreffen vorher"]
    );
    let mut cleo_sieht = probe.texte(&cleo, "q=heimtreff").await;
    cleo_sieht.sort();
    assert_eq!(
        cleo_sieht,
        vec!["Geheimtreffen nachher", "Geheimtreffen weg"],
        "vor dem Beitritt bleibt zu; Bodos Ausblenden gilt nur für Bodo"
    );
    assert_eq!(
        probe
            .texte(&cleo, &format!("q=heimtreff&conversationId={fremd}"))
            .await,
        Vec::<String>::new(),
        "fremder Chat bleibt zu, auch mit seiner Kennung"
    );
    let mut anna_sieht = probe.texte(&anna, "q=heimtreff").await;
    anna_sieht.sort();
    assert_eq!(
        anna_sieht,
        vec![
            "Geheimtreffen nachher",
            "Geheimtreffen vorher",
            "Geheimtreffen weg",
            "Geheimtreffen woanders"
        ]
    );

    // Dateinamen: gefunden, solange man die Datei sieht.
    let bild = probe.hochladen(&anna, "Lageplan_Südtor.png").await;
    let mit_bild = probe
        .senden_mit(
            &anna,
            &chat,
            json!({ "type": "image", "attachmentIds": [bild] }),
        )
        .await;
    let (treffer, _) = probe.seite(&bodo, "q=suedtor").await;
    assert_eq!(treffer.len(), 1, "Dateiname wird gefunden");
    assert_eq!(treffer[0]["id"], mit_bild);
    assert_eq!(
        probe.texte(&bodo, "q=lagepl&art=medien").await.len(),
        1,
        "mit Filter Medien"
    );
    assert!(probe.texte(&bodo, "q=lagepl&art=text").await.is_empty());

    // Wird daraus ein Verweis auf eine fremde Datei (die Bodo nicht sehen
    // darf), schwärzt der Verlauf den Namen – und die Suche verrät ihn nicht.
    // `geteilt` ist die Herkunft, `gewaehrt` ihr Zwischenspeicher (Migration 0090).
    sqlx::query(
        "update attachments set geteilt = false, gewaehrt = false, besitzer_id = $2 where id = $1",
    )
    .bind(Uuid::parse_str(&bild).unwrap())
    .bind(Uuid::parse_str(&dora_id).unwrap())
    .execute(&probe.pool)
    .await
    .unwrap();
    let (verlauf_status, verlauf) = probe
        .call(
            "GET",
            &format!("/api/v1/conversations/{chat}/messages"),
            Some(&bodo),
            None,
        )
        .await;
    assert_eq!(verlauf_status, StatusCode::OK);
    let im_verlauf = verlauf["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == mit_bild)
        .unwrap()
        .clone();
    assert!(
        im_verlauf["attachments"][0]["fileName"].is_null(),
        "Voraussetzung: geschwärzt {im_verlauf}"
    );
    assert!(
        probe.seite(&bodo, "q=suedtor").await.0.is_empty(),
        "geschwärzter Name bleibt unauffindbar"
    );

    // „Einmal ansehen“: der Dateiname wird nie gefunden.
    let einmal = probe.hochladen(&anna, "Einmalfoto_Leuchtturm.png").await;
    probe
        .senden_mit(
            &anna,
            &chat,
            json!({ "type": "image", "attachmentIds": [einmal], "metadata": { "einmalAnsehen": true } }),
        )
        .await;
    assert!(probe.seite(&bodo, "q=leuchtturm").await.0.is_empty());
    assert!(probe.seite(&anna, "q=leuchtturm").await.0.is_empty());

    // Zeitraum: alles vor „jetzt minus eine Stunde“ ist leer, ab dann alles.
    let vorher = (chrono::Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
    assert!(probe
        .texte(&bodo, &format!("q=heimtreff&bis={}", urlencoding(&vorher)))
        .await
        .is_empty());
    assert_eq!(
        probe
            .texte(&bodo, &format!("q=heimtreff&von={}", urlencoding(&vorher)))
            .await
            .len(),
        2
    );
    // Absender.
    assert!(probe
        .texte(&bodo, &format!("q=heimtreff&senderId={bodo_id}"))
        .await
        .is_empty());
    let _ = dora;
}
