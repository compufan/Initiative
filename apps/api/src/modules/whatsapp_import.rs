//! WhatsApp-Chat importieren.
//!
//! Die App liest den Export („Chat exportieren“, ZIP oder `_chat.txt`) im
//! Browser, lädt die Medien über den gewohnten Upload-Weg hoch und schickt die
//! Nachrichten hier in Paketen. Der Server prüft und schreibt nur.
//!
//! # Was ein importierter Verlauf NICHT tut
//!
//! Er läuft an `nachricht_anlegen` vorbei – mit Absicht: Dort hängen Push,
//! Bots, Wortfilter, selbstlöschender Ablauf und der Zeitstempel des Chats.
//! Ein Verlauf von drei Jahren soll niemanden dreitausendmal anpiepen, keine
//! Bot-Regel auslösen und den Chat nicht nach oben schieben. Am Ende geht
//! EIN Rundruf „Chat geändert“ an die Mitglieder.
//!
//! # Wo er im Verlauf steht
//!
//! Vor allem, was der Chat schon hat. Der Verlauf ist nach der Kennung
//! geordnet (UUIDv7, die Zeit vorn), also bekommt jede importierte Nachricht
//! eine Kennung aus ihrer ORIGINALEN Zeit. Was nach der ersten eigenen
//! Nachricht des Chats liegt (der Export überschneidet sich mit der Zeit hier),
//! wird knapp davor gesetzt – Kennung und Zeit gleich, damit Blättern,
//! „Zu Datum springen“ und die Sichtgrenze dasselbe sehen.
//!
//! # Wer ihn sieht
//!
//! Die Mitglieder, die den Chat schon von Anfang an sehen. Wer später
//! dazukam (`sieht_ab` nach der ersten Nachricht), sieht den noch älteren
//! Import ebenso wenig wie den Anfang des Chats – sonst würde ein Import
//! nebenbei den Verlauf vor dem eigenen Beitritt öffnen.
//!
//! # Ungelesen
//!
//! Die Kennungen liegen vor jeder bestehenden Nachricht, also vor jedem
//! Lesezeichen. Wer noch keines hat, bekommt es auf die letzte importierte
//! Nachricht – alles Bestehende bleibt so ungelesen wie vorher.
//!
//! # Wiederaufnehmen
//!
//! Jede Nachricht trägt `importiert.id` und `importiert.index`. Ein Paket mit
//! schon vorhandenen Stellen legt diese nicht noch einmal an, und
//! `GET …/whatsapp-import/{id}` nennt die letzte geschriebene Stelle.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::constants::MESSAGE_BODY_MAX;
use crate::error::{AppError, AppResult};
use crate::services::conversations::{
    assert_membership, broadcast_conversation, member_ids, require_conversation,
};
use crate::state::AppState;

/// Höchstens so viele Nachrichten je Paket.
pub const PAKET_MAX: usize = 500;
/// Höchstens so viele Nachrichten je Import (ein sehr langer Gruppenchat).
pub const IMPORT_MAX: u32 = 1_000_000;
/// Länge des WhatsApp-Namens eines Absenders.
const NAME_MAX: usize = 100;
const ARTEN: &[&str] = &["text", "system", "geloescht", "medienFehlen"];

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/conversations/{id}/whatsapp-import", post(paket))
        .route(
            "/conversations/{id}/whatsapp-import/{import_id}",
            get(stand),
        )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaketEingabe {
    import_id: Uuid,
    nachrichten: Vec<Eintrag>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Eintrag {
    /// Stelle im Export (0, 1, 2 …) – der Schlüssel fürs Wiederaufnehmen.
    index: u32,
    /// Originalzeit aus dem Export.
    zeit: DateTime<Utc>,
    /// Zugeordnetes Mitglied; ohne steht der WhatsApp-Name als Gast da.
    #[serde(default)]
    user_id: Option<Uuid>,
    /// Der Name, wie er im Export steht.
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default = "art_text")]
    art: String,
    #[serde(default)]
    anhang_id: Option<Uuid>,
    #[serde(default)]
    bearbeitet: bool,
}

fn art_text() -> String {
    "text".to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stand {
    import_id: Uuid,
    anzahl: i32,
    letzter_index: Option<i32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PaketErgebnis {
    angelegt: usize,
    vorhanden: usize,
    letzter_index: Option<i32>,
}

/// Darf diese Person in diesen Chat importieren? Gruppe: Besitzer und Admins.
/// Direktchat: beide – dort gibt es keine Admins, und es ist ihr gemeinsamer
/// Verlauf.
async fn darf_importieren(state: &AppState, chat: Uuid, person: Uuid) -> AppResult<()> {
    let mitglied = assert_membership(&state.pool, chat, person).await?;
    let gespraech = require_conversation(&state.pool, chat).await?;
    if gespraech.r#type == "group" && mitglied.role == "member" {
        return Err(AppError::forbidden(
            "Nur Besitzer und Admins dürfen einen Verlauf importieren",
        ));
    }
    // Der Server läse den Verlauf im Klartext ein – in einen verschlüsselten
    // Chat gehört er so nicht.
    if crate::services::verschluesselung::chat_verschluesselt(&state.pool, chat).await? {
        return Err(AppError::bad_request(
            "In verschlüsselte Chats lässt sich (noch) nichts importieren – erst importieren, dann verschlüsseln",
        ));
    }
    Ok(())
}

async fn stand(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, import_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Stand>> {
    darf_importieren(&state, id, user.id()).await?;
    let zeile: Option<(Uuid, Option<Uuid>, i32, Option<i32>)> = sqlx::query_as(
        "select conversation_id, importer_id, anzahl, letzter_index
           from whatsapp_importe where id = $1",
    )
    .bind(import_id)
    .fetch_optional(&state.pool)
    .await?;
    let (anzahl, letzter_index) = match zeile {
        None => (0, None),
        Some((chat, importer, anzahl, letzter)) => {
            if chat != id || importer != Some(user.id()) {
                return Err(AppError::not_found("Import nicht gefunden"));
            }
            (anzahl, letzter)
        }
    };
    Ok(Json(Stand {
        import_id,
        anzahl,
        letzter_index,
    }))
}

/// Millisekunden seit 1970 aus einer UUIDv7 – sonst `None`.
fn v7_ms(id: Uuid) -> Option<i64> {
    if id.get_version_num() != 7 {
        return None;
    }
    let b = id.as_bytes();
    let mut ms: i64 = 0;
    for byte in &b[0..6] {
        ms = (ms << 8) | i64::from(*byte);
    }
    Some(ms)
}

/**
 * Die Kennung einer importierten Nachricht: UUIDv7 mit der (ggf. vorgezogenen)
 * Zeit, danach die Stelle im Export, dann ein Hash aus Import und Stelle.
 *
 * Die Stelle steht direkt hinter der Zeit, damit Nachrichten derselben
 * Millisekunde (oder alle, die vor die erste eigene Nachricht gezogen wurden)
 * in der Reihenfolge des Exports bleiben. 22 Bit reichen für vier Millionen.
 */
pub fn nachricht_kennung(import_id: Uuid, index: u32, ms: i64) -> Uuid {
    let mut hasher = Sha256::new();
    hasher.update(import_id.as_bytes());
    hasher.update(index.to_be_bytes());
    let hash = hasher.finalize();

    let mut b = [0u8; 16];
    let ms = ms.max(0) as u64;
    b[0..6].copy_from_slice(&ms.to_be_bytes()[2..8]);
    let oben = ((index >> 10) & 0x0fff) as u16;
    b[6] = 0x70 | ((oben >> 8) as u8 & 0x0f);
    b[7] = (oben & 0xff) as u8;
    let unten = (index & 0x03ff) as u16;
    b[8] = 0x80 | ((unten >> 4) as u8 & 0x3f);
    b[9] = (((unten & 0x0f) as u8) << 4) | (hash[0] & 0x0f);
    b[10..16].copy_from_slice(&hash[1..7]);
    Uuid::from_bytes(b)
}

fn pruefen(eingabe: &PaketEingabe) -> AppResult<()> {
    if eingabe.nachrichten.is_empty() {
        return Err(AppError::bad_request("Das Paket ist leer"));
    }
    if eingabe.nachrichten.len() > PAKET_MAX {
        return Err(AppError::too_large(format!(
            "Höchstens {PAKET_MAX} Nachrichten je Paket"
        )));
    }
    let frueheste = Utc.with_ymd_and_hms(2009, 1, 1, 0, 0, 0).unwrap();
    let spaeteste = Utc::now() + chrono::Duration::days(1);
    let mut stellen = HashSet::new();
    for eintrag in &eingabe.nachrichten {
        if eintrag.index >= IMPORT_MAX {
            return Err(AppError::too_large("Der Verlauf ist zu lang"));
        }
        if !stellen.insert(eintrag.index) {
            return Err(AppError::bad_request("Eine Stelle kommt doppelt vor"));
        }
        if !ARTEN.contains(&eintrag.art.as_str()) {
            return Err(AppError::bad_request("Unbekannte Art einer Nachricht"));
        }
        if eintrag.zeit < frueheste || eintrag.zeit > spaeteste {
            return Err(AppError::bad_request(
                "Eine Nachricht hat ein unmögliches Datum",
            ));
        }
        if eintrag
            .text
            .as_deref()
            .is_some_and(|t| t.chars().count() > MESSAGE_BODY_MAX)
        {
            return Err(AppError::too_large(format!(
                "Eine Nachricht ist länger als {MESSAGE_BODY_MAX} Zeichen"
            )));
        }
        if eintrag
            .name
            .as_deref()
            .is_some_and(|n| n.chars().count() > NAME_MAX)
        {
            return Err(AppError::bad_request("Ein Name ist zu lang"));
        }
        if eintrag.art == "system" && (eintrag.anhang_id.is_some() || eintrag.user_id.is_some()) {
            return Err(AppError::bad_request(
                "Eine Systemzeile hat weder Absender noch Anhang",
            ));
        }
    }
    Ok(())
}

async fn paket(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<PaketEingabe>,
) -> AppResult<(StatusCode, Json<PaketErgebnis>)> {
    pruefen(&eingabe)?;
    darf_importieren(&state, id, user.id()).await?;

    // Zuordnen nur zu Mitgliedern dieses Chats.
    let mitglieder: HashSet<Uuid> = member_ids(&state.pool, id).await?.into_iter().collect();
    if eingabe
        .nachrichten
        .iter()
        .filter_map(|e| e.user_id)
        .any(|person| !mitglieder.contains(&person))
    {
        return Err(AppError::bad_request(
            "Zugeordnet werden kann nur, wer Mitglied dieses Chats ist",
        ));
    }

    let mut tx = state.pool.begin().await?;

    /*
     * Der Vorgang – beim ersten Paket angelegt, danach gesperrt, damit zwei
     * gleichzeitige Pakete (zwei Tabs, ein Neuversuch) nacheinander laufen.
     * Die Grenze ist die erste eigene Nachricht des Chats JETZT; danach steht
     * sie fest, auch wenn währenddessen jemand schreibt.
     */
    let erste: Option<(Uuid, DateTime<Utc>)> = sqlx::query_as(
        "select id, created_at from messages
          where conversation_id = $1 and not (metadata ? 'importiert')
          order by id asc limit 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let grenze = match erste {
        Some((kennung, zeit)) => {
            let ms = v7_ms(kennung).map_or(zeit.timestamp_millis(), |ms| {
                ms.min(zeit.timestamp_millis())
            });
            Utc.timestamp_millis_opt(ms).single().unwrap_or(zeit)
        }
        None => Utc::now(),
    };
    sqlx::query(
        "insert into whatsapp_importe (id, conversation_id, importer_id, grenze_at)
         values ($1, $2, $3, $4) on conflict (id) do nothing",
    )
    .bind(eingabe.import_id)
    .bind(id)
    .bind(user.id())
    .bind(grenze)
    .execute(&mut *tx)
    .await?;
    let (chat, importer, grenze): (Uuid, Option<Uuid>, DateTime<Utc>) = sqlx::query_as(
        "select conversation_id, importer_id, grenze_at from whatsapp_importe
          where id = $1 for update",
    )
    .bind(eingabe.import_id)
    .fetch_one(&mut *tx)
    .await?;
    if chat != id || importer != Some(user.id()) {
        return Err(AppError::conflict(
            "Diese Import-Kennung gehört zu einem anderen Import",
        ));
    }
    let grenze_ms = grenze.timestamp_millis() - 1;

    // Was schon steht, bleibt, wie es ist.
    let stellen: Vec<i32> = eingabe.nachrichten.iter().map(|e| e.index as i32).collect();
    let vorhanden: HashSet<i32> = sqlx::query_scalar::<_, i32>(
        "select (metadata -> 'importiert' ->> 'index')::int from messages
          where conversation_id = $1 and metadata ? 'importiert'
            and metadata -> 'importiert' ->> 'id' = $2
            and (metadata -> 'importiert' ->> 'index')::int = any($3)",
    )
    .bind(id)
    .bind(eingabe.import_id.to_string())
    .bind(&stellen)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    let neue: Vec<&Eintrag> = eingabe
        .nachrichten
        .iter()
        .filter(|e| !vorhanden.contains(&(e.index as i32)))
        .collect();

    /*
     * Die Anhänge: eigene, fertig hochgeladene, noch an keiner Nachricht.
     * Alle oder keiner – sonst stünde eine Nachricht ohne ihr Bild da, und der
     * Neuversuch fände sie als „vorhanden“ und ließe sie so.
     */
    let anhang_ids: Vec<Uuid> = neue.iter().filter_map(|e| e.anhang_id).collect();
    let mut arten: HashMap<Uuid, String> = HashMap::new();
    if !anhang_ids.is_empty() {
        let zeilen: Vec<(Uuid, String)> = sqlx::query_as(
            "select id, kind from attachments
              where id = any($1) and uploader_id = $2 and status = 'ready'
                and message_id is null
              for update",
        )
        .bind(&anhang_ids)
        .bind(user.id())
        .fetch_all(&mut *tx)
        .await?;
        arten = zeilen.into_iter().collect();
        let verschieden: HashSet<&Uuid> = anhang_ids.iter().collect();
        if arten.len() != verschieden.len() || verschieden.len() != anhang_ids.len() {
            return Err(AppError::bad_request(
                "Mindestens ein Anhang ist nicht (fertig) hochgeladen oder schon vergeben",
            ));
        }
    }

    let mut kennungen = Vec::with_capacity(neue.len());
    let mut absender: Vec<Option<Uuid>> = Vec::with_capacity(neue.len());
    let mut typen = Vec::with_capacity(neue.len());
    let mut texte: Vec<Option<String>> = Vec::with_capacity(neue.len());
    let mut metadaten: Vec<Value> = Vec::with_capacity(neue.len());
    let mut zeiten: Vec<DateTime<Utc>> = Vec::with_capacity(neue.len());
    let mut bindungen: HashMap<Uuid, Uuid> = HashMap::new();
    for eintrag in &neue {
        let ms = eintrag.zeit.timestamp_millis().min(grenze_ms);
        let kennung = nachricht_kennung(eingabe.import_id, eintrag.index, ms);
        let zeit = Utc
            .timestamp_millis_opt(ms)
            .single()
            .unwrap_or(eintrag.zeit);
        let typ = match (eintrag.art.as_str(), eintrag.anhang_id) {
            ("system", _) => "system".to_string(),
            (_, Some(anhang)) => match arten.get(&anhang).map(String::as_str) {
                Some("sticker") | Some("image") => "image".to_string(),
                Some(art) => art.to_string(),
                None => "file".to_string(),
            },
            _ => "text".to_string(),
        };
        let name = eintrag
            .name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty());
        let mut importiert = json!({
            "quelle": "whatsapp",
            "id": eingabe.import_id,
            "index": eintrag.index,
            "zeit": eintrag.zeit,
        });
        if let Some(name) = name {
            importiert["name"] = json!(name);
        }
        if eintrag.user_id.is_none() && eintrag.art != "system" {
            importiert["gast"] = json!(true);
        }
        if eintrag.bearbeitet {
            importiert["bearbeitet"] = json!(true);
        }
        if eintrag.art == "geloescht" || eintrag.art == "medienFehlen" {
            importiert["art"] = json!(eintrag.art);
        }
        let mut meta = json!({ "importiert": importiert });
        if typ == "system" {
            meta["system"] = json!({ "kind": "whatsapp.import" });
        }
        let text = eintrag
            .text
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_string);
        if text.is_none() && eintrag.anhang_id.is_none() {
            // Nichts zu zeigen – eine leere Blase hilft niemandem.
            continue;
        }
        if let Some(anhang) = eintrag.anhang_id {
            bindungen.insert(kennung, anhang);
        }
        kennungen.push(kennung);
        absender.push(eintrag.user_id);
        typen.push(typ);
        texte.push(text);
        metadaten.push(meta);
        zeiten.push(zeit);
    }

    let angelegt: Vec<Uuid> = if kennungen.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(
            "insert into messages (id, conversation_id, sender_id, type, body, metadata, created_at)
             select u.id, $1, u.sender, u.typ, u.body, u.meta, u.zeit
               from unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::jsonb[],
                           $7::timestamptz[]) as u(id, sender, typ, body, meta, zeit)
             on conflict (id) do nothing
             returning id",
        )
        .bind(id)
        .bind(&kennungen)
        .bind(&absender)
        .bind(&typen)
        .bind(&texte)
        .bind(&metadaten)
        .bind(&zeiten)
        .fetch_all(&mut *tx)
        .await?
    };

    let mut anhang_spalte = Vec::new();
    let mut nachricht_spalte = Vec::new();
    for kennung in &angelegt {
        if let Some(anhang) = bindungen.get(kennung) {
            anhang_spalte.push(*anhang);
            nachricht_spalte.push(*kennung);
        }
    }
    if !anhang_spalte.is_empty() {
        sqlx::query(
            "update attachments a set message_id = u.mid
               from unnest($1::uuid[], $2::uuid[]) as u(aid, mid)
              where a.id = u.aid and a.message_id is null",
        )
        .bind(&anhang_spalte)
        .bind(&nachricht_spalte)
        .execute(&mut *tx)
        .await?;
    }

    if !angelegt.is_empty() {
        let frueheste = zeiten.iter().min().copied().unwrap_or(grenze);
        let letzte = angelegt.iter().max().copied();
        /*
         * Sichtbar für alle, die den Chat von Anfang an sehen: Vor ihrer
         * Grenze liegt keine eigene Nachricht des Chats. Wer später kam oder
         * geleert hat, behält die Grenze – der Import öffnet nichts, was
         * davor lag.
         */
        sqlx::query(
            "update conversation_members cm set sieht_ab = $2
              where cm.conversation_id = $1 and cm.sieht_ab is not null and cm.sieht_ab > $2
                and not exists (
                  select 1 from messages m
                   where m.conversation_id = cm.conversation_id
                     and m.created_at < cm.sieht_ab
                     and not (m.metadata ? 'importiert')
                )",
        )
        .bind(id)
        .bind(frueheste)
        .execute(&mut *tx)
        .await?;
        // Kein Zähler für Ungelesenes: Das Lesezeichen steht mindestens auf
        // der letzten importierten Nachricht (alles Bestehende liegt danach).
        sqlx::query(
            "update conversation_members set last_read_message_id = $2
              where conversation_id = $1
                and (last_read_message_id is null or last_read_message_id < $2)",
        )
        .bind(id)
        .bind(letzte)
        .execute(&mut *tx)
        .await?;
    }

    let hoechste = eingabe.nachrichten.iter().map(|e| e.index as i32).max();
    let letzter_index: Option<i32> = sqlx::query_scalar(
        "update whatsapp_importe
            set anzahl = anzahl + $2,
                letzter_index = greatest(coalesce(letzter_index, -1), $3),
                updated_at = now()
          where id = $1
          returning letzter_index",
    )
    .bind(eingabe.import_id)
    .bind(angelegt.len() as i32)
    .bind(hoechste)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    if !angelegt.is_empty() {
        broadcast_conversation(&state, id, None).await?;
    }

    Ok((
        StatusCode::OK,
        Json(PaketErgebnis {
            angelegt: angelegt.len(),
            vorhanden: vorhanden.len(),
            letzter_index,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kennungen_folgen_zeit_und_stelle() {
        let import = Uuid::now_v7();
        let a = nachricht_kennung(import, 0, 1_700_000_000_000);
        let b = nachricht_kennung(import, 1, 1_700_000_000_000);
        let c = nachricht_kennung(import, 2, 1_700_000_000_001);
        let d = nachricht_kennung(import, 5000, 1_700_000_000_001);
        assert!(a < b && b < c && c < d);
        assert_eq!(a.get_version_num(), 7);
        assert_eq!(v7_ms(a), Some(1_700_000_000_000));
        // Stabil: derselbe Import, dieselbe Stelle → dieselbe Kennung.
        assert_eq!(a, nachricht_kennung(import, 0, 1_700_000_000_000));
        assert_ne!(a, nachricht_kennung(Uuid::now_v7(), 0, 1_700_000_000_000));
    }
}
