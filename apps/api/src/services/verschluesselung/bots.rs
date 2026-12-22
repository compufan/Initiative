//! Bots in verschlüsselten Chats (Stufe 5).
//!
//! Ein Bot ist kein Gerät eines Menschen, sondern läuft auf dem Server. Damit
//! er in einem Ende-zu-Ende-verschlüsselten Chat lesen und antworten kann,
//! bekommt er ein eigenes Schlüsselpaar (P-256). Den privaten Schlüssel hält
//! der Server, verschlüsselt mit einem aus `MEDIA_KEY` (sonst `JWT_SECRET`)
//! abgeleiteten Schlüssel. Die Geräte verpacken jeden Epochenschlüssel auch
//! für die aktiven Bots; die Chats zeigen „🤖 Bot liest mit“.
//!
//! Das ist bewusst ein Zugeständnis: Wer den Server betreibt, kann mit dem
//! Bot-Schlüssel die Nachrichten eines Chats mit Bot lesen. Ohne Bot bleibt es
//! dabei, dass der Server nichts lesen kann.
//!
//! Was der Bot liest, bleibt im Server: Antworten gehen verschlüsselt in den
//! Chat (mit blindem Suchindex), Webhooks, Abrufe und Mails sind in
//! verschlüsselten Chats gesperrt.
//!
//! Die Verfahren entsprechen `apps/web/src/lib/e2e/krypto.ts`:
//! * Päckchen: `1 | Wegwerf-Schlüssel roh (65) | IV (12) | Geheimtext`,
//!   ECDH → HKDF-SHA256 (Salz = Wegwerf-Schlüssel, Info `initiative-e2e/<zweck>`)
//!   → AES-256-GCM mit Zusatzdaten = Zweck.
//! * Epochenschlüssel → HKDF (ohne Salz) `initiative-e2e/nachricht` bzw. `/suche`.
//! * Nachricht: AES-GCM über JSON `{body, meta}`, Zusatzdaten
//!   `initiative-e2e/nachricht|<chat>|<epoche>|<absender>` (Bot: leer).
//! * Unterschrift (Stufe 6): Der Bot unterschreibt seine Nachrichten (und
//!   was sein Wortfilter umschreibt) mit einem eigenen ECDSA-Schlüssel, den
//!   der Server ebenso verschlüsselt ablegt; im `e2e`-Feld steht dann `b`
//!   (Kennung des Bots). Die Geräte zeigen solche Nachrichten als „vom Bot“ –
//!   nie als von einem Menschen bestätigt.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::pkcs8::{DecodePublicKey, EncodePublicKey};
use p256::{PublicKey, SecretKey};
use rand::RngCore;
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::PgConnection;
use std::sync::OnceLock;
use uuid::Uuid;

use crate::config::Config;
use crate::error::{AppError, AppResult};

fn zufall<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    rand::rng().fill_bytes(&mut b);
    b
}

fn hkdf32(geheim: &[u8], salz: &[u8], info: &str) -> [u8; 32] {
    let mut aus = [0u8; 32];
    Hkdf::<Sha256>::new(Some(salz), geheim)
        .expand(info.as_bytes(), &mut aus)
        .expect("32 Bytes passen immer");
    aus
}

fn aes_zu(schluessel: &[u8; 32], klartext: &[u8], aad: &str) -> Vec<u8> {
    let iv = zufall::<12>();
    let ct = Aes256Gcm::new(schluessel.into())
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: klartext,
                aad: aad.as_bytes(),
            },
        )
        .expect("AES-GCM verschlüsselt immer");
    [iv.as_slice(), &ct].concat()
}

fn aes_auf(schluessel: &[u8; 32], paket: &[u8], aad: &str) -> Option<Vec<u8>> {
    if paket.len() < 12 + 16 {
        return None;
    }
    Aes256Gcm::new(schluessel.into())
        .decrypt(
            Nonce::from_slice(&paket[..12]),
            Payload {
                msg: &paket[12..],
                aad: aad.as_bytes(),
            },
        )
        .ok()
}

fn neuer_geheimer_schluessel() -> SecretKey {
    loop {
        if let Ok(s) = SecretKey::from_slice(&zufall::<32>()) {
            return s;
        }
    }
}

/// Ein Päckchen für einen öffentlichen Schlüssel (SPKI, base64url) packen.
pub fn verpacken(empfaenger_spki: &str, klartext: &[u8], zweck: &str) -> AppResult<String> {
    let der = URL_SAFE_NO_PAD
        .decode(empfaenger_spki)
        .map_err(|_| AppError::bad_request("Schlüssel unlesbar"))?;
    let empfaenger = PublicKey::from_public_key_der(&der)
        .map_err(|_| AppError::bad_request("Schlüssel unlesbar"))?;
    let wegwerf = neuer_geheimer_schluessel();
    let roh = wegwerf.public_key().to_encoded_point(false);
    let geteilt = p256::ecdh::diffie_hellman(wegwerf.to_nonzero_scalar(), empfaenger.as_affine());
    let s = hkdf32(
        geteilt.raw_secret_bytes(),
        roh.as_bytes(),
        &format!("initiative-e2e/{zweck}"),
    );
    let paket = aes_zu(&s, klartext, zweck);
    Ok(URL_SAFE_NO_PAD.encode([&[1u8][..], roh.as_bytes(), &paket].concat()))
}

/// Ein Päckchen mit dem eigenen geheimen Schlüssel öffnen.
pub fn auspacken(eigen: &SecretKey, verpackt: &str, zweck: &str) -> Option<Vec<u8>> {
    let bytes = URL_SAFE_NO_PAD.decode(verpackt).ok()?;
    if bytes.len() < 66 + 28 || bytes[0] != 1 {
        return None;
    }
    let roh = &bytes[1..66];
    let wegwerf = PublicKey::from_sec1_bytes(roh).ok()?;
    let geteilt = p256::ecdh::diffie_hellman(eigen.to_nonzero_scalar(), wegwerf.as_affine());
    let s = hkdf32(
        geteilt.raw_secret_bytes(),
        roh,
        &format!("initiative-e2e/{zweck}"),
    );
    aes_auf(&s, &bytes[66..], zweck)
}

static ABLAGE: OnceLock<[u8; 32]> = OnceLock::new();

/// Beim Start (`AppState::new`): den Schlüssel festlegen, mit dem der Server
/// die Bot-Schlüssel ablegt – aus `MEDIA_KEY`, sonst aus `JWT_SECRET`.
pub fn ablage_festlegen(config: &Config) {
    let geheim: Vec<u8> = match config.media_key {
        Some(k) => k.to_vec(),
        None => config.jwt_secret.as_bytes().to_vec(),
    };
    let _ = ABLAGE.set(hkdf32(&geheim, b"", "initiative-e2e/bot-schluessel"));
}

fn ablageschluessel() -> AppResult<[u8; 32]> {
    ABLAGE
        .get()
        .copied()
        .ok_or_else(|| AppError::Internal("Bot-Schlüssel: Ablage nicht festgelegt".into()))
}

/// Öffentlicher Schlüssel des Bots (SPKI, base64url) – legt das Paar an,
/// wenn es noch keines gibt.
pub async fn bot_oeffentlich(conn: &mut PgConnection, bot: Uuid) -> AppResult<String> {
    if let Some(p) =
        sqlx::query_scalar::<_, String>("select ecdh_public from e2e_bot_konten where bot_id = $1")
            .bind(bot)
            .fetch_optional(&mut *conn)
            .await?
    {
        return Ok(p);
    }
    let geheim = neuer_geheimer_schluessel();
    let oeffentlich = URL_SAFE_NO_PAD.encode(
        geheim
            .public_key()
            .to_public_key_der()
            .map_err(|_| AppError::Internal("Bot-Schlüssel".into()))?
            .as_bytes(),
    );
    let privat = aes_zu(
        &ablageschluessel()?,
        geheim.to_bytes().as_slice(),
        &format!("bot|{bot}"),
    );
    sqlx::query(
        "insert into e2e_bot_konten (bot_id, ecdh_public, privat) values ($1, $2, $3)
         on conflict (bot_id) do nothing",
    )
    .bind(bot)
    .bind(&oeffentlich)
    .bind(privat)
    .execute(&mut *conn)
    .await?;
    Ok(
        sqlx::query_scalar("select ecdh_public from e2e_bot_konten where bot_id = $1")
            .bind(bot)
            .fetch_one(&mut *conn)
            .await?,
    )
}

async fn bot_geheim(conn: &mut PgConnection, bot: Uuid) -> Option<SecretKey> {
    let privat: Vec<u8> = sqlx::query_scalar("select privat from e2e_bot_konten where bot_id = $1")
        .bind(bot)
        .fetch_optional(&mut *conn)
        .await
        .ok()??;
    let roh = aes_auf(&ablageschluessel().ok()?, &privat, &format!("bot|{bot}"))?;
    SecretKey::from_slice(&roh).ok()
}

/// Öffentlicher Signaturschlüssel des Bots (SPKI, base64url) – legt ihn an,
/// wenn es noch keinen gibt (Bots aus der Zeit vor Stufe 6 bekommen ihn hier).
pub async fn bot_signatur_oeffentlich(conn: &mut PgConnection, bot: Uuid) -> AppResult<String> {
    bot_oeffentlich(conn, bot).await?;
    if let Some(p) = sqlx::query_scalar::<_, Option<String>>(
        "select ecdsa_public from e2e_bot_konten where bot_id = $1",
    )
    .bind(bot)
    .fetch_one(&mut *conn)
    .await?
    {
        return Ok(p);
    }
    let geheim = neuer_geheimer_schluessel();
    let oeffentlich = URL_SAFE_NO_PAD.encode(
        geheim
            .public_key()
            .to_public_key_der()
            .map_err(|_| AppError::Internal("Bot-Schlüssel".into()))?
            .as_bytes(),
    );
    let privat = aes_zu(
        &ablageschluessel()?,
        geheim.to_bytes().as_slice(),
        &format!("bot-signatur|{bot}"),
    );
    // Zwei gleichzeitig: Der erste gewinnt, beide lesen danach dasselbe.
    sqlx::query(
        "update e2e_bot_konten set ecdsa_public = $2, ecdsa_privat = $3
          where bot_id = $1 and ecdsa_public is null",
    )
    .bind(bot)
    .bind(&oeffentlich)
    .bind(privat)
    .execute(&mut *conn)
    .await?;
    Ok(
        sqlx::query_scalar("select ecdsa_public from e2e_bot_konten where bot_id = $1")
            .bind(bot)
            .fetch_one(&mut *conn)
            .await?,
    )
}

async fn bot_signaturschluessel(conn: &mut PgConnection, bot: Uuid) -> Option<SigningKey> {
    bot_signatur_oeffentlich(conn, bot).await.ok()?;
    let privat: Vec<u8> =
        sqlx::query_scalar("select ecdsa_privat from e2e_bot_konten where bot_id = $1")
            .bind(bot)
            .fetch_optional(&mut *conn)
            .await
            .ok()??;
    let roh = aes_auf(
        &ablageschluessel().ok()?,
        &privat,
        &format!("bot-signatur|{bot}"),
    )?;
    SigningKey::from_slice(&roh).ok()
}

/// Unterschrift über [`super::absender_text`] (r ‖ s, base64url) – so, wie
/// `crypto.subtle.verify({name: 'ECDSA', hash: 'SHA-256'}, …)` sie prüft.
pub fn unterschreiben(schluessel: &SigningKey, text: &str) -> String {
    let sig: Signature = schluessel.sign(text.as_bytes());
    URL_SAFE_NO_PAD.encode(sig.to_bytes())
}

/// `e2e`-Feld einer Nachricht, die ein Bot verschlüsselt hat: Kennung und
/// Unterschrift des Bots dazu. Ohne Signaturschlüssel bleibt sie ohne – die
/// Geräte zeigen sie dann als „Absender nicht bestätigt“.
async fn bot_feld(
    conn: &mut PgConnection,
    bot: Uuid,
    chat: Uuid,
    epoche: i32,
    sender: Option<Uuid>,
    i: Option<&str>,
    c: String,
) -> Value {
    let i = i
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::now_v7().to_string());
    let Some(schluessel) = bot_signaturschluessel(conn, bot).await else {
        return json!({ "e": epoche, "c": c });
    };
    let s = unterschreiben(
        &schluessel,
        &super::absender_text(chat, i64::from(epoche), sender, Some(bot), &i, &c),
    );
    json!({ "e": epoche, "c": c, "i": i, "s": s, "b": bot })
}

/// Der Epochenschlüssel über einen aktiven Bot des Chats (`None`: kein Bot
/// hat ihn).
async fn epochenschluessel(conn: &mut PgConnection, chat: Uuid, epoche: i32) -> Option<[u8; 32]> {
    let zeilen: Vec<(Uuid, String)> = sqlx::query_as(
        "select s.bot_id, s.verpackt from e2e_bot_chat_schluessel s
           join bots b on b.id = s.bot_id and b.aktiv and b.conversation_id = s.conversation_id
          where s.conversation_id = $1 and s.epoche = $2",
    )
    .bind(chat)
    .bind(epoche)
    .fetch_all(&mut *conn)
    .await
    .ok()?;
    for (bot, verpackt) in zeilen {
        let Some(geheim) = bot_geheim(conn, bot).await else {
            continue;
        };
        if let Some(roh) = auspacken(&geheim, &verpackt, "chat") {
            if let Ok(k) = <[u8; 32]>::try_from(roh.as_slice()) {
                return Some(k);
            }
        }
    }
    None
}

fn aad(chat: Uuid, epoche: i32, sender: Option<Uuid>) -> String {
    let sender = sender.map(|s| s.to_string()).unwrap_or_default();
    format!("initiative-e2e/nachricht|{chat}|{epoche}|{sender}")
}

/// Wie `textVerschluesseln` im Browser (base64url).
pub fn nachricht_zu(
    k: &[u8; 32],
    chat: Uuid,
    epoche: i32,
    sender: Option<Uuid>,
    inhalt: &Value,
) -> String {
    let schluessel = hkdf32(k, b"", "initiative-e2e/nachricht");
    let klar = serde_json::to_vec(inhalt).unwrap_or_default();
    URL_SAFE_NO_PAD.encode(aes_zu(&schluessel, &klar, &aad(chat, epoche, sender)))
}

/// Wie `textEntschluesseln` im Browser.
pub fn nachricht_auf(
    k: &[u8; 32],
    chat: Uuid,
    epoche: i32,
    sender: Option<Uuid>,
    c: &str,
) -> Option<Value> {
    let schluessel = hkdf32(k, b"", "initiative-e2e/nachricht");
    let c = URL_SAFE_NO_PAD.decode(c).ok()?;
    serde_json::from_slice(&aes_auf(&schluessel, &c, &aad(chat, epoche, sender))?).ok()
}

/// Klartext `{body, meta}` einer verschlüsselten Nachricht – für die Bots.
pub async fn entschluesseln(
    conn: &mut PgConnection,
    chat: Uuid,
    sender: Option<Uuid>,
    e2e: &Value,
) -> Option<Value> {
    let epoche = i32::try_from(e2e.get("e")?.as_i64()?).ok()?;
    let c = e2e.get("c")?.as_str()?;
    let k = epochenschluessel(conn, chat, epoche).await?;
    nachricht_auf(&k, chat, epoche, sender, c)
}

/// Eine Nachricht für den aktuellen Stand verschlüsseln. Liefert das
/// `e2e`-Feld und den blinden Suchindex – oder `None`, wenn kein Bot den
/// aktuellen Schlüssel hat (dann wird NICHT im Klartext gesendet).
pub async fn verschluesseln(
    conn: &mut PgConnection,
    chat: Uuid,
    bot: Uuid,
    sender: Option<Uuid>,
    inhalt: &Value,
) -> AppResult<Option<(Value, Vec<String>)>> {
    let Some(stand) = super::chat_stand(&mut *conn, chat).await? else {
        return Ok(None);
    };
    if !stand.an || stand.neu_noetig || stand.epoche < 1 {
        return Ok(None);
    }
    let Some(k) = epochenschluessel(conn, chat, stand.epoche).await else {
        return Ok(None);
    };
    let c = nachricht_zu(&k, chat, stand.epoche, sender, inhalt);
    let text = inhalt.get("body").and_then(Value::as_str).unwrap_or("");
    let index = blinde_token(&k, text);
    let feld = bot_feld(conn, bot, chat, stand.epoche, sender, None, c).await;
    Ok(Some((feld, index)))
}

/// Wie `suchindexFuer` im Browser: Such-Token → HMAC (16 Bytes, hex).
pub fn blinde_token(epochenschluessel: &[u8; 32], text: &str) -> Vec<String> {
    let suche = hkdf32(epochenschluessel, b"", "initiative-e2e/suche");
    crate::suche_token::token(text)
        .into_iter()
        .take(4000)
        .map(|t| {
            let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&suche).expect("HMAC");
            mac.update(t.as_bytes());
            hex::encode(&mac.finalize().into_bytes()[..16])
        })
        .collect()
}

/// Ist der Chat verschlüsselt? Dann darf ein Bot nichts nach außen geben.
pub async fn nach_aussen_gesperrt(conn: &mut PgConnection, chat: Uuid) -> Result<(), String> {
    match super::chat_stand(&mut *conn, chat).await {
        Ok(Some(s)) if s.an => Err(
            "In verschlüsselten Chats gibt ein Bot nichts nach außen (Webhook, Abruf, Mail)".into(),
        ),
        Ok(_) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Suchindex für eine Nachricht des Bots ablegen.
pub async fn suchindex_ablegen(
    conn: &mut PgConnection,
    message_id: Uuid,
    token: &[String],
) -> AppResult<()> {
    sqlx::query("delete from e2e_suchindex where message_id = $1")
        .bind(message_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "insert into e2e_suchindex (message_id, token)
         select $1, t from unnest($2::text[]) t on conflict do nothing",
    )
    .bind(message_id)
    .bind(token)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Für `bot_senden`: im verschlüsselten Chat Text → Geheimtext. Liefert den
/// Klartext für die Datenbank (`None` im verschlüsselten Chat) und den
/// blinden Suchindex. Fehlt dem Bot der aktuelle Schlüssel, scheitert der
/// Schritt – gesendet wird nie im Klartext.
pub async fn bot_nachricht(
    conn: &mut PgConnection,
    chat: Uuid,
    bot: Uuid,
    body: String,
    metadata: &mut Value,
) -> Result<(Option<String>, Option<Vec<String>>), String> {
    let an = super::chat_stand(&mut *conn, chat)
        .await
        .map_err(|e| e.to_string())?
        .is_some_and(|s| s.an);
    if !an {
        return Ok((Some(body), None));
    }
    let inhalt = json!({ "body": body, "meta": {} });
    match verschluesseln(conn, chat, bot, None, &inhalt).await {
        Ok(Some((e2e, index))) => {
            metadata["e2e"] = e2e;
            Ok((None, Some(index)))
        }
        Ok(None) => Err(
            "Der Bot hat den aktuellen Schlüssel dieses verschlüsselten Chats noch nicht – \
             er bekommt ihn mit der nächsten Nachricht eines Mitglieds"
                .into(),
        ),
        Err(e) => Err(e.to_string()),
    }
}

/// Wortfilter der Bots für eine verschlüsselte Nachricht: Der Bot öffnet
/// sie mit seinem Schlüssel, filtert wie im Klartext und verschlüsselt das
/// Ergebnis neu. Blockieren → Fehler. Liefert den neuen blinden Suchindex,
/// wenn der Text umgeschrieben wurde (der des Geräts passt dann nicht mehr).
pub async fn wortfilter_verschluesselt(
    conn: &mut PgConnection,
    chat: Uuid,
    sender: Option<Uuid>,
    metadata: &mut Value,
) -> AppResult<Option<Vec<String>>> {
    let filter: i64 = sqlx::query_scalar(
        "select count(*) from bots
          where conversation_id = $1 and aktiv and 'wortfilter' = any(arten)",
    )
    .bind(chat)
    .fetch_one(&mut *conn)
    .await?;
    if filter == 0 {
        return Ok(None);
    }
    let Some(e2e) = metadata.get("e2e").cloned() else {
        return Ok(None);
    };
    let Some(epoche) = e2e
        .get("e")
        .and_then(Value::as_i64)
        .and_then(|e| i32::try_from(e).ok())
    else {
        return Ok(None);
    };
    let Some(inhalt) = entschluesseln(conn, chat, sender, &e2e).await else {
        // Ohne Schlüssel kein Filter – das kommt nur vor, wenn der Bot erst
        // nach der Epoche dazukam; dann fordert der Server ohnehin eine neue.
        return Ok(None);
    };
    let Some(text) = inhalt.get("body").and_then(Value::as_str) else {
        return Ok(None);
    };
    let mut filter_meta = json!({});
    let neu = crate::services::bots::wortfilter_anwenden(
        conn,
        chat,
        Some(text.to_string()),
        &mut filter_meta,
    )
    .await?;
    let Some(art) = filter_meta.get("botFilter").cloned() else {
        return Ok(None);
    };
    let Some(neu) = neu else { return Ok(None) };
    let Some(k) = epochenschluessel(conn, chat, epoche).await else {
        return Ok(None);
    };
    let mut inhalt = inhalt;
    inhalt["body"] = Value::String(neu.clone());
    let c = nachricht_zu(&k, chat, epoche, sender, &inhalt);
    // Der Text ist jetzt der des Bots: Er unterschreibt (die Unterschrift des
    // Menschen passt nicht mehr) – die Kennung der Nachricht bleibt.
    let filter_bot = art
        .get("id")
        .and_then(Value::as_str)
        .and_then(|b| Uuid::parse_str(b).ok());
    let i = e2e.get("i").and_then(Value::as_str);
    metadata["e2e"] = match filter_bot {
        Some(bot) => bot_feld(conn, bot, chat, epoche, sender, i, c).await,
        None => json!({ "e": epoche, "c": c }),
    };
    metadata["botFilter"] = art;
    Ok(Some(blinde_token(&k, &neu)))
}
