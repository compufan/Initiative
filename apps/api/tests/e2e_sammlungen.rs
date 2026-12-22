//! Ende-zu-Ende-Verschlüsselung, Stufe 3 (Rest): Sammlungen, einzelne
//! Dateien, das Austauschen des Objekts für die ganze Familie, die getrennte
//! blinde Suche, Abwesenheit und Dokumente in verschlüsselten Chats.
//!
//! Wie in `ende_zu_ende.rs`: Der Server rechnet nie mit Schlüsseln, die Tests
//! legen undurchsichtige Blobs ab und prüfen, wer was darf.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use http_body_util::BodyExt;
use p256::pkcs8::EncodePublicKey;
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

    /// Schlüssel einrichten (mit erfundenen, aber gültigen öffentlichen Schlüsseln).
    async fn schluessel(&self, k: &Konto, saat: u8) -> Value {
        let (status, body) = self
            .call(
                "PUT",
                "/e2e/konto",
                &k.token,
                Some(json!({
                    "ecdhPublic": spki(saat),
                    "ecdsaPublic": spki(saat.wrapping_add(100)),
                    "sicherung": "c2ljaGVydW5n",
                })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn chat(&self, a: &Konto, andere: &[&Konto]) -> String {
        let (status, chat) = self
            .call(
                "POST",
                "/conversations",
                &a.token,
                Some(json!({
                    "type": "group",
                    "title": "Runde",
                    "memberIds": andere.iter().map(|k| k.id).collect::<Vec<_>>(),
                })),
            )
            .await;
        assert!(status.is_success(), "{status} {chat}");
        chat["id"].as_str().unwrap().to_string()
    }
}

fn spki(saat: u8) -> String {
    let mut roh = [saat.max(1); 32];
    roh[0] = 1;
    let geheim = p256::SecretKey::from_slice(&roh).unwrap();
    let der = geheim.public_key().to_public_key_der().unwrap();
    URL_SAFE_NO_PAD.encode(der.as_bytes())
}

async fn aufbauen() -> Option<Probe> {
    let url = std::env::var("TEST_DATABASE_URL")
        .or_else(|_| std::env::var("DATABASE_URL"))
        .ok()?;
    std::env::set_var("DATABASE_URL", &url);
    std::env::set_var("NODE_ENV", "test");
    std::env::set_var("JWT_SECRET", "test-secret-value-at-least-16-characters");
    std::env::set_var("REALTIME_BUS", "memory");
    std::env::set_var("DATABASE_POOL_MAX", "6");
    std::env::set_var("STORAGE_DRIVER", "local");
    std::env::set_var(
        "LOCAL_STORAGE_DIR",
        format!("./.data/e2e-s-{}", Uuid::now_v7().simple()),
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

impl Probe {
    /// Hochladen in zwei Schritten (Anlegen, Daten); gibt die Kennung zurück.
    async fn hochladen(
        &self,
        k: &Konto,
        kind: &str,
        mime: &str,
        name: &str,
        bytes: &[u8],
    ) -> String {
        let (status, upload) = self
            .call(
                "POST",
                "/media/uploads",
                &k.token,
                Some(json!({"kind": kind, "mime": mime, "size": bytes.len(), "fileName": name})),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{upload}");
        let kennung = upload["attachmentId"].as_str().unwrap().to_string();
        let grenze = "----e2egrenze";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{grenze}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n")
                .as_bytes(),
        );
        body.extend_from_slice(format!("Content-Type: {mime}\r\n\r\n").as_bytes());
        body.extend_from_slice(bytes);
        body.extend_from_slice(format!("\r\n--{grenze}--\r\n").as_bytes());
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/media/uploads/{kennung}/data"))
            .header("authorization", format!("Bearer {}", k.token))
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

    async fn roh(&self, k: &Konto, uri: &str) -> (StatusCode, Vec<u8>) {
        let request = Request::builder()
            .method("GET")
            .uri(format!("/api/v1{uri}"))
            .header("authorization", format!("Bearer {}", k.token))
            .body(Body::empty())
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, bytes.to_vec())
    }
}

fn paeckchen(fuer: &[&Konto]) -> Value {
    json!(fuer
        .iter()
        .map(|k| json!({"userId": k.id, "verpackt": "AQIDBA", "signatur": "c2ln"}))
        .collect::<Vec<_>>())
}

impl Probe {
    async fn sammlung(&self, k: &Konto, name: &str) -> String {
        let (status, body) = self
            .call(
                "POST",
                "/collections",
                &k.token,
                Some(json!({"name": name})),
            )
            .await;
        assert!(status.is_success(), "{status} {body}");
        body["id"].as_str().unwrap().to_string()
    }

    async fn freigeben(&self, k: &Konto, sammlung: &str, an: &Konto) -> String {
        let (status, body) = self
            .call(
                "POST",
                &format!("/collections/{sammlung}/grants"),
                &k.token,
                Some(json!({"userId": an.id, "level": "view"})),
            )
            .await;
        assert!(status.is_success(), "{status} {body}");
        body["id"].as_str().unwrap().to_string()
    }

    async fn stand(&self, k: &Konto, sammlung: &str) -> Value {
        let (status, body) = self
            .call(
                "GET",
                &format!("/collections/{sammlung}/e2e"),
                &k.token,
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn familie(&self, wurzel: Uuid) -> Vec<(Uuid, String, String, Option<String>)> {
        sqlx::query_as(
            "select id, storage_key, mime, preview_data_url from attachments where wurzel_id = $1",
        )
        .bind(wurzel)
        .fetch_all(&self.state.pool)
        .await
        .unwrap()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn sammlung_epochen_und_zugriff() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ka{n}")).await;
    let b = p.konto(&format!("kb{n}")).await;
    let c = p.konto(&format!("kc{n}")).await;
    p.schluessel(&a, 61).await;
    p.schluessel(&b, 62).await;
    p.schluessel(&c, 63).await;
    let s = p.sammlung(&a, "Geheimordner").await;
    let freigabe_b = p.freigeben(&a, &s, &b).await;

    // Wer die Sammlung nicht sieht, sieht auch ihre Verschlüsselung nicht.
    let (status, _) = p
        .call("GET", &format!("/collections/{s}/e2e"), &c.token, None)
        .await;
    assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);
    // Nur wer sie besitzt, schaltet.
    let (status, _) = p
        .call(
            "PUT",
            &format!("/collections/{s}/e2e"),
            &b.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Päckchen für alle mit Zugriff – sonst 409.
    let (status, body) = p
        .call(
            "PUT",
            &format!("/collections/{s}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a])}})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    let (status, body) = p
        .call(
            "PUT",
            &format!("/collections/{s}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["an"], json!(true));
    assert_eq!(body["epoche"], json!(1));
    assert_eq!(body["neuNoetig"], json!(false));
    assert_eq!(body["schluessel"].as_array().unwrap().len(), 1);

    // C bekommt Zugriff: Er braucht Epoche 1 – nachgereicht von einem Gerät.
    let _ = p.freigeben(&a, &s, &c).await;
    let stand = p.stand(&a, &s).await;
    assert_eq!(stand["fehlend"], json!([{"userId": c.id, "epoche": 1}]));
    assert_eq!(
        stand["neuNoetig"],
        json!(false),
        "Dazukommen braucht keine neue Epoche"
    );
    // Nachreichen nur, was fehlt.
    let (status, _) = p
        .call(
            "POST",
            &format!("/collections/{s}/e2e/schluessel"),
            &b.token,
            Some(json!({"schluessel": [{"userId": a.id, "epoche": 1, "verpackt": "AQ", "signatur": "c2ln"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/collections/{s}/e2e/schluessel"),
            &b.token,
            Some(json!({"schluessel": [{"userId": c.id, "epoche": 1, "verpackt": "AQ", "signatur": "c2ln"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        p.stand(&c, &s).await["schluessel"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // B verliert den Zugriff: neue Epoche nötig, alte nimmt keine Datei mehr.
    let (status, _) = p
        .call(
            "DELETE",
            &format!("/collections/{s}/grants/{freigabe_b}"),
            &a.token,
            None,
        )
        .await;
    assert!(status.is_success());
    let stand = p.stand(&a, &s).await;
    assert_eq!(stand["neuNoetig"], json!(true));
    let (status, _) = p
        .call("GET", &format!("/collections/{s}/e2e"), &b.token, None)
        .await;
    assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);
    // Eine neue Epoche mit B darin lehnt der Server ab; ohne B geht sie.
    let (status, _) = p
        .call(
            "POST",
            &format!("/collections/{s}/e2e/epochen"),
            &c.token,
            Some(json!({"epoche": 2, "schluessel": paeckchen(&[&a, &b, &c])})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, body) = p
        .call(
            "POST",
            &format!("/collections/{s}/e2e/epochen"),
            &c.token,
            Some(json!({"epoche": 2, "schluessel": paeckchen(&[&a, &c])})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["neuNoetig"], json!(false));
    assert_eq!(body["epoche"], json!(2));
    // Die Liste aller eigenen Sammlungsschlüssel (für die Suche): C hat beide.
    let (_, alle) = p
        .call("GET", "/e2e/sammlung-schluessel", &c.token, None)
        .await;
    assert_eq!(alle.as_array().unwrap().len(), 2);
    let (_, alle) = p
        .call("GET", "/e2e/sammlung-schluessel", &b.token, None)
        .await;
    assert!(
        alle.as_array().unwrap().is_empty(),
        "B sieht die Sammlung nicht mehr"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn datei_tausch_ein_objekt_fuer_die_ganze_familie() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ta{n}")).await;
    let b = p.konto(&format!("tb{n}")).await;
    let fremd = p.konto(&format!("tf{n}")).await;
    p.schluessel(&a, 71).await;
    p.schluessel(&b, 72).await;
    p.schluessel(&fremd, 73).await;

    // Ein Klartext-Bild, gepostet in einem gewöhnlichen Chat …
    let chat = p.chat(&a, &[&b]).await;
    let klar = p
        .hochladen(
            &a,
            "file",
            "text/plain",
            "urlaubsplan.txt",
            b"Klartext im Chat",
        )
        .await;
    let (status, nachricht) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            Some(json!({"type": "file", "attachmentIds": [klar]})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{nachricht}");
    let im_chat = nachricht["attachments"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let wurzel: Uuid = sqlx::query_scalar("select wurzel_id from attachments where id = $1")
        .bind(Uuid::parse_str(&im_chat).unwrap())
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    // … in einen zweiten Chat weitergegeben (eine Kopie-Zeile derselben Familie) …
    let chat2 = p.chat(&a, &[&b]).await;
    let (status, geteilt) = p
        .call(
            "POST",
            "/media/teilen",
            &a.token,
            Some(json!({"ids": [im_chat], "conversationId": chat2})),
        )
        .await;
    assert!(status.is_success(), "{status} {geteilt}");
    // … und eine zweite, normale Sammlung (gemischt ist erlaubt).
    let normal = p.sammlung(&a, "Normal").await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/collections/{normal}/items"),
            &a.token,
            Some(json!({"attachmentId": im_chat})),
        )
        .await;
    assert!(status.is_success());

    // Eine verschlüsselte Sammlung; das Bild kommt hinein → ausstehend.
    let s = p.sammlung(&a, "Tresor").await;
    let (status, _) = p
        .call(
            "PUT",
            &format!("/collections/{s}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = p
        .call(
            "POST",
            &format!("/collections/{s}/items"),
            &a.token,
            Some(json!({"attachmentId": im_chat})),
        )
        .await;
    assert!(status.is_success());
    let (_, aufgaben) = p.call("GET", "/e2e/dateien/aufgaben", &a.token, None).await;
    assert_eq!(aufgaben["ausstehend"][0]["wurzelId"], json!(wurzel));
    let (_, aufgaben_b) = p.call("GET", "/e2e/dateien/aufgaben", &b.token, None).await;
    assert!(
        aufgaben_b["ausstehend"].as_array().unwrap().is_empty(),
        "nicht B (Modus A)"
    );
    let (_, info) = p
        .call("GET", &format!("/e2e/dateien/{im_chat}"), &a.token, None)
        .await;
    assert_eq!(info["zustand"], json!("ausstehend"));
    assert_eq!(info["darfVerschluesseln"], json!(true));
    assert_eq!(
        info["sammlungen"],
        json!([{"collectionId": s, "epoche": 1}])
    );
    let empfaenger: Vec<String> = info["empfaenger"]
        .as_array()
        .unwrap()
        .iter()
        .map(|k| k["userId"].as_str().unwrap().to_string())
        .collect();
    assert!(empfaenger.contains(&a.id.to_string()) && empfaenger.contains(&b.id.to_string()));
    assert!(!empfaenger.contains(&fremd.id.to_string()));

    let alte: Vec<String> = p.familie(wurzel).await.into_iter().map(|f| f.1).collect();
    let altes_objekt = alte[0].clone();
    assert!(alte.iter().all(|k| *k == altes_objekt));

    // Das Gerät verschlüsselt und lädt hoch – undurchsichtig.
    let geheim = p
        .hochladen(
            &a,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            b"\x01\x02GEHEIMTEXT",
        )
        .await;
    // B (Modus A: nur der Besitzer) darf nicht tauschen.
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{im_chat}/tauschen"),
            &b.token,
            Some(json!({"neu": geheim, "schluessel": paeckchen(&[&b]), "sammlungen": []})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Ohne Päckchen für die verschlüsselte Sammlung: 409.
    let (status, fehler) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{im_chat}/tauschen"),
            &a.token,
            Some(json!({"neu": geheim, "schluessel": paeckchen(&[&a]), "sammlungen": []})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{fehler}");
    // Einem Fremden lässt sich kein Schlüssel zuspielen.
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{im_chat}/tauschen"),
            &a.token,
            Some(
                json!({"neu": geheim, "schluessel": paeckchen(&[&a, &fremd]),
                        "sammlungen": [{"collectionId": s, "epoche": 1, "verpackt": "QUJD"}]}),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let k1: &[u8] = b"sammlungs-suchschluessel-epoche1";
    let namensindex: Vec<String> = initiative_api::suche_token::token("urlaubsplan.txt")
        .iter()
        .map(|t| blind(k1, t))
        .collect();
    let (status, body) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{im_chat}/tauschen"),
            &a.token,
            Some(json!({"neu": geheim, "schluessel": paeckchen(&[&a]),
                        "sammlungen": [{"collectionId": s, "epoche": 1, "verpackt": "QUJD",
                                        "suchindex": namensindex}]})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");

    // EIN Objekt für die ganze Familie: Chat, normale und verschlüsselte Sammlung.
    let familie = p.familie(wurzel).await;
    assert!(familie.len() >= 2);
    let neu_objekt = &familie[0].1;
    assert_ne!(*neu_objekt, altes_objekt);
    assert!(familie
        .iter()
        .all(|f| f.1 == *neu_objekt && f.2 == "application/octet-stream" && f.3.is_none()));
    let hilfszeile: i64 = sqlx::query_scalar("select count(*) from attachments where id = $1")
        .bind(Uuid::parse_str(&geheim).unwrap())
        .fetch_one(&p.state.pool)
        .await
        .unwrap();
    assert_eq!(hilfszeile, 0, "die Upload-Zeile ist aufgegangen");
    let andere: i64 = sqlx::query_scalar(
        "select count(*) from attachments where storage_key = $1 and wurzel_id <> $2",
    )
    .bind(neu_objekt)
    .bind(wurzel)
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(andere, 0);
    // Der Klartext liegt im Müll und wird weggeräumt.
    let im_muell: bool =
        sqlx::query_scalar("select exists (select 1 from storage_muell where storage_key = $1)")
            .bind(&altes_objekt)
            .fetch_one(&p.state.pool)
            .await
            .unwrap();
    assert!(im_muell);
    initiative_api::storage::muell::aufraeumen(&p.state.pool, &p.state.storage).await;
    assert!(p
        .state
        .storage
        .read(&altes_objekt, None)
        .await
        .unwrap()
        .is_none());

    // Ausgeliefert wird nur Geheimtext – und nur an Berechtigte.
    let (status, bytes) = p.roh(&b, &format!("/media/{im_chat}/bytes")).await;
    if status == StatusCode::OK {
        assert_eq!(bytes, b"\x01\x02GEHEIMTEXT");
    }
    let (status, _) = p.roh(&fremd, &format!("/media/{im_chat}/bytes")).await;
    assert!(!status.is_success());

    // Ein zweites Mal tauschen geht nicht.
    let nochmal = p
        .hochladen(
            &a,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            b"x",
        )
        .await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{im_chat}/tauschen"),
            &a.token,
            Some(json!({"neu": nochmal, "schluessel": paeckchen(&[&a]),
                        "sammlungen": [{"collectionId": s, "epoche": 1, "verpackt": "QUJD"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // B (nur über den unverschlüsselten Chat) hat noch keinen Schlüssel: A reicht nach.
    let (_, schl) = p
        .call(
            "GET",
            &format!("/e2e/dateien/schluessel?ids={im_chat}"),
            &b.token,
            None,
        )
        .await;
    assert!(schl[0]["direkt"].is_null());
    assert!(
        schl[0]["sammlungen"].as_array().unwrap().is_empty(),
        "B sieht den Tresor nicht"
    );
    let (_, aufgaben) = p.call("GET", "/e2e/dateien/aufgaben", &a.token, None).await;
    let fehlend = aufgaben["fehlend"].as_array().unwrap();
    assert!(
        fehlend.iter().any(|f| f["userId"] == json!(b.id)),
        "{aufgaben}"
    );
    assert!(!fehlend.iter().any(|f| f["userId"] == json!(fremd.id)));
    let (status, _) = p
        .call(
            "POST",
            "/e2e/dateien/schluessel",
            &a.token,
            Some(json!({"schluessel": [{"wurzelId": wurzel, "userId": fremd.id, "verpackt": "QQ", "signatur": "c2ln"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            "/e2e/dateien/schluessel",
            &a.token,
            Some(json!({"schluessel": [{"wurzelId": wurzel, "userId": b.id, "verpackt": "QQ", "signatur": "c2ln"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, schl) = p
        .call(
            "GET",
            &format!("/e2e/dateien/schluessel?ids={im_chat}"),
            &b.token,
            None,
        )
        .await;
    assert_eq!(schl[0]["direkt"]["verpackt"], json!("QQ"));
    let (_, schl) = p
        .call(
            "GET",
            &format!("/e2e/dateien/schluessel?ids={im_chat}"),
            &fremd.token,
            None,
        )
        .await;
    assert!(schl.as_array().unwrap().is_empty());

    // Suche: Der Dateiname ist nur noch blind auffindbar – im Klartext nicht mehr.
    let (_, klar_treffer) = p
        .call("GET", "/search/messages?q=urlaub", &a.token, None)
        .await;
    assert!(
        klar_treffer["items"].as_array().unwrap().is_empty(),
        "{klar_treffer}"
    );
    let mut saetze = Vec::new();
    for begriff in initiative_api::suche_token::anfrage("urlaub") {
        saetze.push(json!({
            "b": 0,
            "w": blind(k1, &format!("w:{}", begriff.wort)),
            "p": blind(k1, &format!("p:{}", begriff.wort)),
            "f": begriff.pflicht.iter().map(|t| blind(k1, t)).collect::<Vec<_>>(),
        }));
    }
    while saetze.len() < 16 {
        let lock = blind(b"lock", &saetze.len().to_string());
        saetze.push(json!({"b": 0, "w": lock, "p": lock, "f": [lock]}));
    }
    let (status, blind_treffer) = p
        .call(
            "POST",
            "/search/messages",
            &a.token,
            Some(json!({"begriffe": 1, "laengster": 0, "blind": saetze})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{blind_treffer}");
    // Beide Nachrichten mit der Datei (Chat und Weitergabe) – wer beide sieht.
    let ids: Vec<&serde_json::Value> = blind_treffer["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| &t["id"])
        .collect();
    assert_eq!(ids.len(), 2, "{blind_treffer}");
    assert!(ids.contains(&&nachricht["id"]));
    let (_, fremd_treffer) = p
        .call(
            "POST",
            "/search/messages",
            &fremd.token,
            Some(json!({"begriffe": 1, "laengster": 0, "blind": saetze})),
        )
        .await;
    assert!(fremd_treffer["items"].as_array().unwrap().is_empty());
}

/// HMAC wie auf dem Gerät (`blindToken`).
fn blind(schluessel: &[u8], token: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(schluessel).unwrap();
    mac.update(token.as_bytes());
    hex::encode(&mac.finalize().into_bytes()[..16])
}

#[tokio::test(flavor = "multi_thread")]
async fn hochladen_direkt_verschluesselt_und_einzeln_anfordern() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("ha{n}")).await;
    let b = p.konto(&format!("hb{n}")).await;
    p.schluessel(&a, 81).await;
    p.schluessel(&b, 82).await;
    let s = p.sammlung(&a, "Direkt").await;
    let (status, _) = p
        .call(
            "PUT",
            &format!("/collections/{s}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    // Schon auf dem Gerät verschlüsselt: ablegen, dann anmelden – nie Klartext.
    let geheim = p
        .hochladen(
            &a,
            "file",
            "application/octet-stream",
            "verschluesselt.bin",
            b"\x09GEHEIM",
        )
        .await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/collections/{s}/items"),
            &a.token,
            Some(json!({"attachmentId": geheim})),
        )
        .await;
    assert!(status.is_success());
    let (status, body) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{geheim}/anmelden"),
            &a.token,
            Some(json!({"schluessel": paeckchen(&[&a]),
                        "sammlungen": [{"collectionId": s, "epoche": 1, "verpackt": "QUJD"}]})),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    let (_, info) = p
        .call("GET", &format!("/e2e/dateien/{geheim}"), &a.token, None)
        .await;
    assert_eq!(info["zustand"], json!("verschluesselt"));
    let (_, aufgaben) = p.call("GET", "/e2e/dateien/aufgaben", &a.token, None).await;
    assert!(aufgaben["ausstehend"].as_array().unwrap().is_empty());
    // Eine Klartext-Datei lässt sich so nicht anmelden.
    let klar = p
        .hochladen(&a, "file", "text/plain", "a.txt", b"klar")
        .await;
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{klar}/anmelden"),
            &a.token,
            Some(json!({"schluessel": paeckchen(&[&a])})),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Einzeln anfordern: nur der Besitzer.
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{klar}/anfordern"),
            &b.token,
            None,
        )
        .await;
    assert!(status == StatusCode::NOT_FOUND || status == StatusCode::FORBIDDEN);
    let (status, _) = p
        .call(
            "POST",
            &format!("/e2e/dateien/{klar}/anfordern"),
            &a.token,
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, aufgaben) = p.call("GET", "/e2e/dateien/aufgaben", &a.token, None).await;
    assert_eq!(aufgaben["ausstehend"][0]["attachmentId"], json!(klar));
}

#[tokio::test(flavor = "multi_thread")]
async fn abwesenheit_und_dokumente_in_verschluesselten_chats() {
    let Some(p) = aufbauen().await else { return };
    let n = kurz();
    let a = p.konto(&format!("wa{n}")).await;
    let b = p.konto(&format!("wb{n}")).await;
    p.schluessel(&a, 91).await;
    p.schluessel(&b, 92).await;
    let (status, chat) = p
        .call(
            "POST",
            "/conversations",
            &a.token,
            Some(json!({"type": "direct", "memberIds": [b.id]})),
        )
        .await;
    assert!(status.is_success(), "{chat}");
    let chat = chat["id"].as_str().unwrap().to_string();
    let (status, _) = p
        .call(
            "PUT",
            &format!("/conversations/{chat}/e2e"),
            &a.token,
            Some(json!({"an": true, "epoche": {"epoche": 1, "schluessel": paeckchen(&[&a, &b])}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    // Dokumente: im verschlüsselten Chat nicht.
    let (status, body) = p
        .call(
            "POST",
            "/dokumente",
            &a.token,
            Some(json!({"titel": "Protokoll", "conversationId": chat})),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"]["code"], json!("e2e_dokument"));

    // B ist abwesend und hat eine automatische Antwort.
    sqlx::query(
        "update users set abwesend_von = now() - interval '1 hour',
                          abwesend_bis = now() + interval '1 day',
                          abwesend_antwort = 'Bin im Urlaub' where id = $1",
    )
    .bind(b.id)
    .execute(&p.state.pool)
    .await
    .unwrap();
    let (status, gesendet) = p
        .call(
            "POST",
            &format!("/conversations/{chat}/messages"),
            &a.token,
            Some(json!({"type": "text", "metadata": {"e2e": {"e": 1, "c": "R2VoZWlt"}}})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{gesendet}");
    // Die Antwort läuft im Hintergrund – warten, bis sie vorgemerkt ist.
    let mut offen = Value::Null;
    for _ in 0..50 {
        let (_, o) = p
            .call("GET", "/e2e/abwesenheit/offen", &b.token, None)
            .await;
        if o.as_array().is_some_and(|l| !l.is_empty()) {
            offen = o;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(offen[0]["antwort"], json!("Bin im Urlaub"), "{offen}");
    assert_eq!(offen[0]["messageId"], gesendet["id"]);
    // Kein Klartext im Chat.
    let klartext: i64 = sqlx::query_scalar(
        "select count(*) from messages where conversation_id = $1 and body is not null",
    )
    .bind(Uuid::parse_str(&chat).unwrap())
    .fetch_one(&p.state.pool)
    .await
    .unwrap();
    assert_eq!(klartext, 0);
    // A sieht B's Liste nicht.
    let (_, fuer_a) = p
        .call("GET", "/e2e/abwesenheit/offen", &a.token, None)
        .await;
    assert!(fuer_a.as_array().unwrap().is_empty());
    // B's Gerät schickt sie verschlüsselt.
    let id = offen[0]["id"].as_str().unwrap();
    let (status, antwort) = p
        .call(
            "POST",
            &format!("/e2e/abwesenheit/offen/{id}"),
            &b.token,
            Some(json!({"e2e": {"e": 1, "c": "QW50d29ydA"}})),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{antwort}");
    assert_eq!(antwort["metadata"]["abwesenheit"], json!(true));
    assert!(antwort["body"].is_null());
    assert_eq!(antwort["replyToId"], gesendet["id"]);
    let (_, danach) = p
        .call("GET", "/e2e/abwesenheit/offen", &b.token, None)
        .await;
    assert!(danach.as_array().unwrap().is_empty());
}
