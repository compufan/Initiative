//! „Wo ist diese Datei?“ – die Übersicht der Besitzerin und ihre Handgriffe.
//!
//! # Besitz und Leihe
//!
//! Wie ein Wert in Rust hat jede Datei genau eine Besitzerin (wer sie
//! hochgeladen hat). Alle anderen haben sie nur **geliehen** – über einen
//! Chat, eine Sammlung, ein Einzelrecht, einen Termin, die Kasse. Geliehenes
//! lässt sich nicht weiterverschenken (eine Fassung, die jemand anderes
//! einstellt, ist nur ein Verweis und öffnet nichts von selbst – Migration
//! 0066), und die Besitzerin kann jede Leihe jederzeit zurücknehmen. Dieses
//! Modul ist die Stelle, an der sie das tut:
//!
//! * `GET  /media/{id}/uebersicht` – wo die Datei liegt und wer sie warum sieht,
//! * `PUT  /media/{id}/schutz` – überall sperren/entsperren, Weitergabe regeln,
//! * `PUT  /media/{id}/schutz/personen/{person}` – eine Person ausschliessen
//!   oder ihr das Weitergeben verbieten,
//! * `POST /media/{id}/entziehen` – einen einzelnen Weg zurücknehmen (Chat,
//!   Sammlung, Einzelrecht, Termin, Kasse, Profil-/Gruppenbild),
//! * `DELETE /media/{id}/ueberall` – überall löschen.
//!
//! Alles nur für die Besitzerin; alle anderen bekommen 404 – ob es die Datei
//! gibt und wer sie sieht, geht sie nichts an.
//!
//! Die Regeln selbst stehen in SQL (`anhang_gruende`, Migration 0090); hier
//! wird nur gelesen und geschrieben, was sie auswerten.

use std::collections::{BTreeMap, HashMap, HashSet};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::{AttachmentRow, MessageRow};
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::attachments::{load_attachment, to_attachment_dto};
use crate::services::zugriff::{zu_grund_von, ANKER, KANDIDATEN};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/media/{id}/uebersicht", get(uebersicht))
        .route("/media/{id}/schutz", put(schutz_setzen))
        .route("/media/{id}/schutz/personen/{person}", put(person_setzen))
        .route("/media/{id}/entziehen", post(entziehen))
        .route(
            "/media/{id}/ueberall",
            axum::routing::delete(ueberall_loeschen),
        )
}

/// Die Datei – aber nur für ihre Besitzerin. Alle anderen: 404.
async fn eigene_datei(state: &AppState, id: Uuid, user: Uuid) -> AppResult<AttachmentRow> {
    let datei = load_attachment(&state.pool, id).await?;
    if datei.besitzer_id != Some(user) {
        return Err(AppError::not_found("Datei nicht gefunden"));
    }
    Ok(datei)
}

/* ---------- Übersicht ------------------------------------------------------ */

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Ort {
    /// `chat` | `sammlung` | `einzelrecht` | `termin` | `kasse` |
    /// `profilbild` | `gruppenbild` | `sticker`
    art: &'static str,
    /// Wofür `entziehen` den Weg braucht (Chat, Sammlung, Recht, Termin-
    /// Dokument, Buchung …).
    bezug: Option<Uuid>,
    name: String,
    /// Wer die Datei dorthin gebracht hat (Chat: wer sie geschickt hat).
    von: Option<Uuid>,
    von_name: Option<String>,
    /// Die Besitzerin selbst hat sie dort hingelegt (sonst: ein Verweis).
    eigen: bool,
    zurueckgezogen: bool,
    seit: Option<DateTime<Utc>>,
    /// Lässt sich hier zurücknehmen.
    entziehbar: bool,
    /// Wie viele Nachrichten (nur Chat).
    anzahl: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Weg {
    art: String,
    bezug: Option<Uuid>,
    name: Option<String>,
    satz: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Person {
    id: Uuid,
    name: String,
    /// Über welche Wege sie die Datei bekäme (alle, nicht nur der erste).
    wege: Vec<Weg>,
    /// Von der Besitzerin ausgeschlossen – sieht sie trotz der Wege nicht.
    verwehrt: bool,
    weitergabe_verboten: bool,
    /// Sieht sie gerade (Wege, nicht ausgeschlossen, nicht gesperrt).
    sieht: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Uebersicht {
    datei: AttachmentDto,
    /// Wo die Bytes liegen: `server` | `box` (Storage Box) | `unterwegs`.
    speicherort: &'static str,
    wurzel_id: Uuid,
    gesperrt: bool,
    /// `alle` | `niemand` | `liste`
    weitergabe: String,
    /// Die eigene Einstellung „Wer darf meine Bilder in Sammlungen legen?“.
    sammel_modus: String,
    /// Für jede angemeldete Person sichtbar (Profilbild, öffentliches
    /// Sticker-Paket, Gruppenbild mit offenem Einladungslink).
    alle_angemeldeten: bool,
    /// Ende-zu-Ende verschlüsselt: `ausstehend` | `verschluesselt`.
    e2e: Option<String>,
    orte: Vec<Ort>,
    personen: Vec<Person>,
}

/// Ein Chat, in dem die Datei steht: Chat, wer sie dort zuerst geteilt hat,
/// ob sie dort geteilt (nicht nur verwiesen) ist, ob überall zurückgezogen,
/// seit wann, wie oft.
type ChatZeile = (Uuid, Option<Uuid>, bool, bool, DateTime<Utc>, i64);
/// Ein Einzelrecht: Kennung, Person, Chat, seit wann.
type RechtZeile = (Uuid, Option<Uuid>, Option<Uuid>, DateTime<Utc>);

async fn uebersicht(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Uebersicht>> {
    let datei = eigene_datei(&state, id, user.id()).await?;
    let ich = user.id();
    let pool = &state.pool;
    let wurzel: Uuid = sqlx::query_scalar("select wurzel_id from attachments where id = $1")
        .bind(id)
        .fetch_one(pool)
        .await?;

    // Verweise tragen den Ort ihres Originals nicht mit – die Wurzel zählt.
    let ablage: String = sqlx::query_scalar("select ablage from attachments where id = $1")
        .bind(wurzel)
        .fetch_one(pool)
        .await?;
    let speicherort = match ablage.as_str() {
        "fern" => "box",
        "wandert" => "unterwegs",
        _ => "server",
    };

    let schutz: Option<(bool, String)> =
        sqlx::query_as("select gesperrt, weitergabe from datei_schutz where wurzel_id = $1")
            .bind(wurzel)
            .fetch_optional(pool)
            .await?;
    let (gesperrt, weitergabe) = schutz.unwrap_or((false, "alle".into()));
    let sammel_modus: Option<String> = sqlx::query_scalar(
        "select settings -> 'privacy' ->> 'bilderInSammlungen' from users where id = $1",
    )
    .bind(ich)
    .fetch_optional(pool)
    .await?
    .flatten();
    let e2e: Option<String> =
        sqlx::query_scalar("select zustand from e2e_dateien where wurzel_id = $1")
            .bind(wurzel)
            .fetch_optional(pool)
            .await?;

    let mut orte: Vec<Ort> = Vec::new();

    // Chats: je Chat eine Zeile (mehrfach geschickt zählt als „anzahl“).
    let chats: Vec<ChatZeile> = sqlx::query_as(
        "select m.conversation_id,
                (array_agg(m.sender_id order by f.geteilt desc, m.created_at asc))[1],
                bool_or(f.geteilt),
                bool_and(f.zurueckgezogen_at is not null),
                min(m.created_at),
                count(*)
           from attachments f join messages m on m.id = f.message_id
          where f.wurzel_id = $1 and m.deleted_at is null
            and (m.expires_at is null or m.expires_at > now())
          group by m.conversation_id
          order by min(m.created_at) desc",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;
    let chat_ids: Vec<Uuid> = chats.iter().map(|c| c.0).collect();

    // Sammlungen (echte Einträge).
    let sammlungen: Vec<(Uuid, String, Option<Uuid>, DateTime<Utc>)> = sqlx::query_as(
        "select c.id, c.name, i.added_by, min(i.created_at)
           from attachments f
           join collection_items i on i.attachment_id = f.id and i.deleted_at is null
           join collections c on c.id = i.collection_id and c.deleted_at is null
          where f.wurzel_id = $1
          group by c.id, c.name, i.added_by
          order by min(i.created_at) desc",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;

    // Einzelrechte (nur die Besitzerin vergibt sie).
    let rechte: Vec<RechtZeile> = sqlx::query_as(
        "select g.id, g.user_id, g.conversation_id, g.created_at
           from attachments f
           join collection_items i on i.attachment_id = f.id and i.deleted_at is null
           join collection_grants g on g.item_id = i.id
          where f.wurzel_id = $1
          order by g.created_at desc",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;

    let termine: Vec<(Uuid, String, Option<Uuid>, DateTime<Utc>)> = sqlx::query_as(
        "select ea.id, e.title, ea.added_by, ea.created_at
           from attachments f
           join event_attachments ea on ea.attachment_id = f.id
           join calendar_events e on e.id = ea.event_id
          where f.wurzel_id = $1
          order by ea.created_at desc",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;

    let kasse: Vec<(Uuid, String, Uuid, DateTime<Utc>)> = sqlx::query_as(
        "select b.id, b.titel, b.conversation_id, b.created_at
           from attachments f join kasse_buchungen b on b.beleg_id = f.id
          where f.wurzel_id = $1
          order by b.created_at desc",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;

    let profilbild: bool = sqlx::query_scalar(
        "select exists (select 1 from attachments f join users u on u.avatar_attachment_id = f.id
                         where f.wurzel_id = $1)",
    )
    .bind(wurzel)
    .fetch_one(pool)
    .await?;
    let gruppenbilder: Vec<Uuid> = sqlx::query_scalar(
        "select c.id from attachments f join conversations c on c.avatar_attachment_id = f.id
          where f.wurzel_id = $1",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;
    let sticker: i64 = sqlx::query_scalar(
        "select count(*) from attachments f, stickers s
          where f.wurzel_id = $1 and f.id in (s.attachment_id, s.ton_attachment_id)",
    )
    .bind(wurzel)
    .fetch_one(pool)
    .await?;

    // Wer käme über welche Wege dran? Je Kandidat die EINE Regel – ohne
    // Sperre und Ausschluss (`anhang_wege`), damit die Liste auch zeigt,
    // wen die Besitzerin gerade ausschliesst.
    let wege: Vec<(Uuid, String, Option<Uuid>)> = sqlx::query_as(&format!(
        "with kandidaten as ({KANDIDATEN}), anker as ({ANKER})
         select distinct k.p, w.art, w.bezug
           from kandidaten k
           cross join anker x
           cross join lateral anhang_wege(x.id, k.p) w
          where k.p is not null and k.p <> $2"
    ))
    .bind(id)
    .bind(ich)
    .fetch_all(pool)
    .await?;
    let markiert: Vec<(Uuid, bool, bool)> = sqlx::query_as(
        "select user_id, sehen_verwehrt, weitergabe_verboten
           from datei_schutz_personen where wurzel_id = $1",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await?;
    let alle_angemeldeten = wege.iter().any(|(_, art, _)| {
        matches!(
            art.as_str(),
            "profilbild" | "sticker_oeffentlich" | "gruppenbild_link"
        )
    }) && !gesperrt;

    // Namen: Personen, Chats, Sammlungen – je eine Abfrage.
    let mut personen_ids: Vec<Uuid> = wege.iter().map(|w| w.0).collect();
    personen_ids.extend(markiert.iter().map(|m| m.0));
    personen_ids.extend(chats.iter().filter_map(|c| c.1));
    personen_ids.extend(sammlungen.iter().filter_map(|s| s.2));
    personen_ids.extend(rechte.iter().filter_map(|r| r.1));
    personen_ids.extend(termine.iter().filter_map(|t| t.2));
    personen_ids.sort();
    personen_ids.dedup();
    let namen: HashMap<Uuid, String> = sqlx::query_as::<_, (Uuid, String)>(
        "select id, display_name from users where id = any($1)",
    )
    .bind(&personen_ids)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();
    let mut gespraeche: Vec<Uuid> = chat_ids.clone();
    gespraeche.extend(rechte.iter().filter_map(|r| r.2));
    gespraeche.extend(kasse.iter().map(|k| k.2));
    gespraeche.extend(gruppenbilder.iter().copied());
    gespraeche.extend(
        wege.iter()
            .filter(|w| matches!(w.1.as_str(), "gespraech" | "kasse" | "sticker_gespraech"))
            .filter_map(|w| w.2),
    );
    let chatnamen = chat_namen(pool, &gespraeche, ich).await?;
    let sammlungsnamen: HashMap<Uuid, String> = {
        let ids: Vec<Uuid> = wege
            .iter()
            .filter(|w| w.1 == "sammlung")
            .filter_map(|w| w.2)
            .chain(sammlungen.iter().map(|s| s.0))
            .collect();
        sqlx::query_as::<_, (Uuid, String)>("select id, name from collections where id = any($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await?
            .into_iter()
            .collect()
    };
    let terminnamen: HashMap<Uuid, String> = {
        let ids: Vec<Uuid> = wege
            .iter()
            .filter(|w| w.1 == "termin")
            .filter_map(|w| w.2)
            .collect();
        sqlx::query_as::<_, (Uuid, String)>(
            "select id, title from calendar_events where id = any($1)",
        )
        .bind(&ids)
        .fetch_all(pool)
        .await?
        .into_iter()
        .collect()
    };
    let name_von = |p: Option<Uuid>| p.and_then(|p| namen.get(&p).cloned());
    let chatname = |c: &Uuid| chatnamen.get(c).cloned().unwrap_or_else(|| "Chat".into());

    for (chat, von, geteilt, zurueck, seit, anzahl) in &chats {
        orte.push(Ort {
            art: "chat",
            bezug: Some(*chat),
            name: chatname(chat),
            von: *von,
            von_name: name_von(*von),
            eigen: *geteilt,
            zurueckgezogen: *zurueck,
            seit: Some(*seit),
            entziehbar: true,
            anzahl: *anzahl,
        });
    }
    for (sammlung, name, von, seit) in &sammlungen {
        orte.push(Ort {
            art: "sammlung",
            bezug: Some(*sammlung),
            name: name.clone(),
            von: *von,
            von_name: name_von(*von),
            eigen: *von == Some(ich),
            zurueckgezogen: false,
            seit: Some(*seit),
            entziehbar: true,
            anzahl: 1,
        });
    }
    for (recht, person, gespraech, seit) in &rechte {
        let name = match (person, gespraech) {
            (Some(p), _) => format!("Einzeln für {}", name_von(Some(*p)).unwrap_or_default()),
            (None, Some(c)) => format!("Einzeln für alle in „{}“", chatname(c)),
            _ => "Einzelfreigabe".into(),
        };
        orte.push(Ort {
            art: "einzelrecht",
            bezug: Some(*recht),
            name,
            von: Some(ich),
            von_name: None,
            eigen: true,
            zurueckgezogen: false,
            seit: Some(*seit),
            entziehbar: true,
            anzahl: 1,
        });
    }
    for (dokument, titel, von, seit) in &termine {
        orte.push(Ort {
            art: "termin",
            bezug: Some(*dokument),
            name: titel.clone(),
            von: *von,
            von_name: name_von(*von),
            eigen: *von == Some(ich),
            zurueckgezogen: false,
            seit: Some(*seit),
            entziehbar: true,
            anzahl: 1,
        });
    }
    for (buchung, titel, chat, seit) in &kasse {
        orte.push(Ort {
            art: "kasse",
            bezug: Some(*buchung),
            name: format!("Beleg „{titel}“ in der Kasse von „{}“", chatname(chat)),
            von: Some(ich),
            von_name: None,
            eigen: true,
            zurueckgezogen: false,
            seit: Some(*seit),
            entziehbar: true,
            anzahl: 1,
        });
    }
    if profilbild {
        orte.push(Ort {
            art: "profilbild",
            bezug: None,
            name: "Dein Profilbild".into(),
            von: Some(ich),
            von_name: None,
            eigen: true,
            zurueckgezogen: false,
            seit: None,
            entziehbar: true,
            anzahl: 1,
        });
    }
    for chat in &gruppenbilder {
        orte.push(Ort {
            art: "gruppenbild",
            bezug: Some(*chat),
            name: format!("Gruppenbild von „{}“", chatname(chat)),
            von: Some(ich),
            von_name: None,
            eigen: true,
            zurueckgezogen: false,
            seit: None,
            entziehbar: true,
            anzahl: 1,
        });
    }
    if sticker > 0 {
        orte.push(Ort {
            art: "sticker",
            bezug: None,
            name: "Als Sticker".into(),
            von: Some(ich),
            von_name: None,
            eigen: true,
            zurueckgezogen: false,
            seit: None,
            entziehbar: false,
            anzahl: sticker,
        });
    }

    // Personen: je Person alle Wege, dazu die Markierungen.
    let markiert: HashMap<Uuid, (bool, bool)> =
        markiert.into_iter().map(|(p, s, w)| (p, (s, w))).collect();
    let mut je_person: BTreeMap<Uuid, Vec<Weg>> = BTreeMap::new();
    for (person, art, bezug) in wege {
        let name = match art.as_str() {
            "gespraech" | "kasse" | "sticker_gespraech" | "gruppenbild" | "gruppenbild_link" => {
                bezug.map(|c| chatname(&c))
            }
            "sammlung" => bezug.and_then(|c| sammlungsnamen.get(&c).cloned()),
            "termin" => bezug.and_then(|t| terminnamen.get(&t).cloned()),
            _ => None,
        };
        let satz = zu_grund_von(art.clone(), bezug).satz();
        let eintrag = je_person.entry(person).or_default();
        if !eintrag.iter().any(|w| w.art == art && w.bezug == bezug) {
            eintrag.push(Weg {
                art,
                bezug,
                name,
                satz,
            });
        }
    }
    for person in markiert.keys() {
        je_person.entry(*person).or_default();
    }
    let mut personen: Vec<Person> = je_person
        .into_iter()
        .map(|(id, wege)| {
            let (verwehrt, weitergabe_verboten) = markiert.get(&id).copied().unwrap_or_default();
            Person {
                id,
                name: namen
                    .get(&id)
                    .cloned()
                    .unwrap_or_else(|| "Gelöschtes Konto".into()),
                sieht: !wege.is_empty() && !verwehrt && !gesperrt,
                wege,
                verwehrt,
                weitergabe_verboten,
            }
        })
        .collect();
    personen.sort_by(|a, b| {
        b.sieht
            .cmp(&a.sieht)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(Json(Uebersicht {
        datei: to_attachment_dto(&datei, &state.config),
        speicherort,
        wurzel_id: wurzel,
        gesperrt,
        weitergabe,
        sammel_modus: sammel_modus.unwrap_or_else(|| "nurIch".into()),
        alle_angemeldeten,
        e2e,
        orte,
        personen,
    }))
}

/// Name je Chat aus Sicht von `betrachter` (Direktchat: die andere Person).
async fn chat_namen(
    pool: &sqlx::PgPool,
    chats: &[Uuid],
    betrachter: Uuid,
) -> AppResult<HashMap<Uuid, String>> {
    if chats.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(sqlx::query_as::<_, (Uuid, String)>(
        "select k.id,
                coalesce(nullif(k.title, ''),
                         (select u.display_name from conversation_members cm
                            join users u on u.id = cm.user_id
                           where cm.conversation_id = k.id and cm.user_id <> $2
                           order by cm.joined_at limit 1),
                         'Chat')
           from conversations k where k.id = any($1)",
    )
    .bind(chats)
    .bind(betrachter)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect())
}

/* ---------- Schutz: sperren, Weitergabe ------------------------------------ */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SchutzInput {
    gesperrt: Option<bool>,
    /// `alle` | `niemand` | `liste`
    weitergabe: Option<String>,
}

async fn schutz_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<SchutzInput>,
) -> AppResult<StatusCode> {
    let datei = eigene_datei(&state, id, user.id()).await?;
    let wurzel = familie(&state, datei.id).await?;
    if let Some(modus) = input.weitergabe.as_deref() {
        if !matches!(modus, "alle" | "niemand" | "liste") {
            return Err(AppError::bad_request(
                "Unbekannte Einstellung zur Weitergabe",
            ));
        }
    }
    let mut tx = state.pool.begin().await?;
    if input.weitergabe.is_some() {
        // Wer die Datei heute über eine Sammlung sieht, behält sie – erst
        // festhalten, dann beschränken (siehe `datei_eintrag_eingefroren`).
        // In derselben Transaktion: Scheitert das Beschränken, bleibt auch
        // kein Kreis zurück, und beides wird zugleich sichtbar.
        kreise_festhalten(&mut tx, wurzel).await?;
    }
    sqlx::query(
        "insert into datei_schutz (wurzel_id, besitzer_id, gesperrt, weitergabe)
         values ($1, $2, coalesce($3, false), coalesce($4, 'alle'))
         on conflict (wurzel_id) do update
           set gesperrt = coalesce($3, datei_schutz.gesperrt),
               weitergabe = coalesce($4, datei_schutz.weitergabe),
               geaendert_at = now()",
    )
    .bind(wurzel)
    .bind(user.id())
    .bind(input.gesperrt)
    .bind(input.weitergabe.as_deref())
    .execute(&mut *tx)
    .await?;
    if input.gesperrt == Some(true) {
        // Schlüssel einer verschlüsselten Datei: keine weiteren ausliefern.
        // Was schon auf einem Gerät liegt, holt niemand zurück.
        sqlx::query("delete from e2e_datei_schluessel where wurzel_id = $1 and user_id <> $2")
            .bind(wurzel)
            .bind(user.id())
            .execute(&mut *tx)
            .await?;
    }
    aufraeumen(&mut tx, wurzel).await?;
    tx.commit().await?;
    neu_ausspielen(&state, wurzel).await?;
    // Bearbeitete Fassungen anderer sind mitgesperrt (Migration 0113).
    if let Some(gesperrt) = input.gesperrt {
        mitgesperrte_ausspielen(&state, wurzel, user.id(), gesperrt).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Die bearbeiteten Fassungen anderer folgen der Sperre der Ausgangsdatei
/// (`datei_fremd_gesperrt`): neu ausspielen, und beim Sperren wie oben keine
/// Schlüssel mehr an andere als die Bearbeiterin.
async fn mitgesperrte_ausspielen(
    state: &AppState,
    wurzel: Uuid,
    besitzer: Uuid,
    gesperrt: bool,
) -> AppResult<()> {
    let fassungen =
        crate::services::bearbeitung::fremde_fassungen(&state.pool, wurzel, besitzer).await?;
    if gesperrt && !fassungen.is_empty() {
        sqlx::query(
            "delete from e2e_datei_schluessel k using datei_bearbeitung b
              where b.wurzel_id = k.wurzel_id and k.wurzel_id = any($1)
                and k.user_id is distinct from b.bearbeiter",
        )
        .bind(&fassungen)
        .execute(&state.pool)
        .await?;
    }
    for fassung in fassungen {
        neu_ausspielen(state, fassung).await?;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersonInput {
    sehen_verwehrt: Option<bool>,
    weitergabe_verboten: Option<bool>,
}

async fn person_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, person)): Path<(Uuid, Uuid)>,
    Json(input): Json<PersonInput>,
) -> AppResult<StatusCode> {
    let datei = eigene_datei(&state, id, user.id()).await?;
    if person == user.id() {
        return Err(AppError::bad_request(
            "Dich selbst kannst du nicht ausschliessen",
        ));
    }
    let gibt_es: bool = sqlx::query_scalar("select exists (select 1 from users where id = $1)")
        .bind(person)
        .fetch_one(&state.pool)
        .await?;
    if !gibt_es {
        return Err(AppError::not_found("Person nicht gefunden"));
    }
    let wurzel = familie(&state, datei.id).await?;
    let mut tx = state.pool.begin().await?;
    if input.weitergabe_verboten == Some(true) {
        kreise_festhalten(&mut tx, wurzel).await?;
    }
    sqlx::query(
        "insert into datei_schutz (wurzel_id, besitzer_id) values ($1, $2)
         on conflict (wurzel_id) do nothing",
    )
    .bind(wurzel)
    .bind(user.id())
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into datei_schutz_personen (wurzel_id, user_id, sehen_verwehrt, weitergabe_verboten)
         values ($1, $2, coalesce($3, false), coalesce($4, false))
         on conflict (wurzel_id, user_id) do update
           set sehen_verwehrt = coalesce($3, datei_schutz_personen.sehen_verwehrt),
               weitergabe_verboten = coalesce($4, datei_schutz_personen.weitergabe_verboten),
               geaendert_at = now()",
    )
    .bind(wurzel)
    .bind(person)
    .bind(input.sehen_verwehrt)
    .bind(input.weitergabe_verboten)
    .execute(&mut *tx)
    .await?;
    if input.sehen_verwehrt == Some(true) {
        sqlx::query("delete from e2e_datei_schluessel where wurzel_id = $1 and user_id = $2")
            .bind(wurzel)
            .bind(person)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "delete from datei_schutz_personen
          where wurzel_id = $1 and user_id = $2 and not sehen_verwehrt and not weitergabe_verboten",
    )
    .bind(wurzel)
    .bind(person)
    .execute(&mut *tx)
    .await?;
    aufraeumen(&mut tx, wurzel).await?;
    tx.commit().await?;
    neu_ausspielen(&state, wurzel).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn familie(state: &AppState, id: Uuid) -> AppResult<Uuid> {
    Ok(
        sqlx::query_scalar("select wurzel_id from attachments where id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?,
    )
}

/// Ein Schutzeintrag ohne jede Wirkung geht wieder (dann nimmt keine Liste
/// mehr den langsamen Weg über die Prüfung je Betrachter).
async fn aufraeumen(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, wurzel: Uuid) -> AppResult<()> {
    sqlx::query(
        "delete from datei_schutz s
          where s.wurzel_id = $1 and not s.gesperrt and s.weitergabe = 'alle'
            and not exists (select 1 from datei_schutz_personen p where p.wurzel_id = s.wurzel_id)",
    )
    .bind(wurzel)
    .execute(&mut **tx)
    .await?;
    let beschraenkt: bool = sqlx::query_scalar(
        "select exists (select 1 from datei_schutz where wurzel_id = $1 and weitergabe <> 'alle')",
    )
    .bind(wurzel)
    .fetch_one(&mut **tx)
    .await?;
    if !beschraenkt {
        sqlx::query(
            "delete from datei_weitergabe_kreis k
              using collection_items i, attachments f
              where k.item_id = i.id and i.attachment_id = f.id and f.wurzel_id = $1",
        )
        .bind(wurzel)
        .execute(&mut **tx)
        .await?;
        sqlx::query(
            "delete from datei_termin_kreis k
              using event_attachments ea, attachments f
              where k.eintrag_id = ea.id and ea.attachment_id = f.id and f.wurzel_id = $1",
        )
        .bind(wurzel)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/**
 * Wer die Datei JETZT über eine Sammlung oder einen Termin sieht, wird je
 * Eintrag festgehalten – bevor eine Weitergabe-Beschränkung greift. So
 * verliert niemand etwas, das er schon hatte; wer die Sammlung (den Termin)
 * später bekommt, sieht den Eintrag nicht, falls er eingefroren ist. Ergänzt nur (`on conflict do nothing`).
 */
async fn kreise_festhalten(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    wurzel: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "insert into datei_weitergabe_kreis (item_id, user_id)
         select i.id, p
           from attachments f
           join collection_items i on i.attachment_id = f.id and i.deleted_at is null,
                lateral wer_sieht_sammlung(i.collection_id) as p
          where f.wurzel_id = $1 and p is not null
            and exists (select 1 from anhang_wege(f.id, p) w
                         where w.art = 'sammlung' and w.bezug = i.collection_id)
         on conflict do nothing",
    )
    .bind(wurzel)
    .execute(&mut **tx)
    .await?;
    // Dasselbe je Termin-Dokument: Ersteller und Gäste, die es heute sehen
    // (Migration 0101).
    sqlx::query(
        "insert into datei_termin_kreis (eintrag_id, user_id)
         select ea.id, x.p
           from attachments f
           join event_attachments ea on ea.attachment_id = f.id
           join calendar_events e on e.id = ea.event_id,
                lateral (select e.created_by as p
                         union
                         select t.user_id from event_attendees t where t.event_id = e.id) x
          where f.wurzel_id = $1 and x.p is not null
            and exists (select 1 from anhang_wege(f.id, x.p) w
                         where w.art = 'termin' and w.bezug = e.id)
         on conflict do nothing",
    )
    .bind(wurzel)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/* ---------- Einzelne Wege zurücknehmen ------------------------------------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntziehenInput {
    /// `chat` | `sammlung` | `einzelrecht` | `termin` | `kasse` |
    /// `profilbild` | `gruppenbild`
    art: String,
    bezug: Option<Uuid>,
    /// Nur `chat`: die zurückgezogene Freigabe wieder erteilen.
    #[serde(default)]
    wieder: bool,
}

async fn entziehen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(input): Json<EntziehenInput>,
) -> AppResult<Json<serde_json::Value>> {
    let datei = eigene_datei(&state, id, user.id()).await?;
    let wurzel = familie(&state, datei.id).await?;
    let bezug = || {
        input
            .bezug
            .ok_or_else(|| AppError::bad_request("Bezug fehlt"))
    };
    let pool = &state.pool;
    let betroffen: u64 = match input.art.as_str() {
        "chat" if input.wieder => {
            let n = sqlx::query(
                "update attachments a set zurueckgezogen_at = null
                   from messages m
                  where m.id = a.message_id and a.wurzel_id = $1 and m.conversation_id = $2
                    and a.zurueckgezogen_at is not null",
            )
            .bind(wurzel)
            .bind(bezug()?)
            .execute(pool)
            .await?
            .rows_affected();
            sqlx::query("select datei_gewaehrt_neu($1)")
                .bind(wurzel)
                .execute(pool)
                .await?;
            n
        }
        "chat" => sqlx::query(
            "update attachments a set zurueckgezogen_at = now(), gewaehrt = false
                   from messages m
                  where m.id = a.message_id and a.wurzel_id = $1 and m.conversation_id = $2
                    and a.zurueckgezogen_at is null",
        )
        .bind(wurzel)
        .bind(bezug()?)
        .execute(pool)
        .await?
        .rows_affected(),
        "sammlung" => {
            let sammlung = bezug()?;
            let n = sqlx::query(
                "update collection_items i set deleted_at = now(), updated_at = now()
                   from attachments f
                  where f.id = i.attachment_id and f.wurzel_id = $1
                    and i.collection_id = $2 and i.deleted_at is null",
            )
            .bind(wurzel)
            .bind(sammlung)
            .execute(pool)
            .await?
            .rows_affected();
            // Den Dateischlüssel einer verschlüsselten Sammlung nicht weiter
            // an deren Mitglieder ausliefern.
            sqlx::query(
                "delete from e2e_sammlung_dateien where collection_id = $1 and wurzel_id = $2",
            )
            .bind(sammlung)
            .bind(wurzel)
            .execute(pool)
            .await?;
            n
        }
        "einzelrecht" => sqlx::query(
            "delete from collection_grants g
              using collection_items i, attachments f
              where g.id = $2 and g.item_id = i.id and i.attachment_id = f.id
                and f.wurzel_id = $1",
        )
        .bind(wurzel)
        .bind(bezug()?)
        .execute(pool)
        .await?
        .rows_affected(),
        "termin" => sqlx::query(
            "delete from event_attachments ea using attachments f
              where ea.id = $2 and ea.attachment_id = f.id and f.wurzel_id = $1",
        )
        .bind(wurzel)
        .bind(bezug()?)
        .execute(pool)
        .await?
        .rows_affected(),
        "kasse" => sqlx::query(
            "update kasse_buchungen b set beleg_id = null
               from attachments f
              where b.id = $2 and b.beleg_id = f.id and f.wurzel_id = $1",
        )
        .bind(wurzel)
        .bind(bezug()?)
        .execute(pool)
        .await?
        .rows_affected(),
        // Jedes Profilbild aus dieser Familie – auch eines, das jemand anderes
        // aus einer Fassung gesetzt hatte (vor der Prüfung auf Besitz in
        // `require_eigener_anhang`): Es ist eine Leihe wie jede andere, und
        // ein Profilbild sehen alle Angemeldeten.
        "profilbild" => sqlx::query(
            "update users set avatar_attachment_id = null
              where avatar_attachment_id in (select id from attachments where wurzel_id = $1)",
        )
        .bind(wurzel)
        .execute(pool)
        .await?
        .rows_affected(),
        "gruppenbild" => sqlx::query(
            "update conversations set avatar_attachment_id = null
              where id = $2
                and avatar_attachment_id in (select id from attachments where wurzel_id = $1)",
        )
        .bind(wurzel)
        .bind(bezug()?)
        .execute(pool)
        .await?
        .rows_affected(),
        _ => {
            return Err(AppError::bad_request(
                "Diesen Weg kann man hier nicht zurücknehmen",
            ))
        }
    };
    if betroffen == 0 {
        return Err(AppError::not_found("Dort liegt diese Datei nicht (mehr)"));
    }
    if input.art == "chat" {
        neu_ausspielen(&state, wurzel).await?;
    }
    Ok(Json(serde_json::json!({ "geaendert": betroffen })))
}

/* ---------- Überall löschen ------------------------------------------------ */

async fn ueberall_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let datei = eigene_datei(&state, id, user.id()).await?;
    let wurzel = familie(&state, datei.id).await?;
    let nachrichten: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select distinct m.id, m.conversation_id
           from attachments f join messages m on m.id = f.message_id
          where f.wurzel_id = $1 and m.deleted_at is null",
    )
    .bind(wurzel)
    .fetch_all(&state.pool)
    .await?;
    let ids: Vec<Uuid> = nachrichten.iter().map(|(m, _)| *m).collect();
    // Wer was erfährt, hängt am Verlauf – vor dem Löschen bestimmen. EINE
    // Abfrage für alle Nachrichten (ein oft geteiltes Bild steht in vielen).
    let mut empfaenger: HashMap<Uuid, Vec<Uuid>> =
        crate::services::verlauf::empfaenger_fuer_nachrichten(&state.pool, &ids)
            .await?
            .into_iter()
            .map(|(nachricht, _, an)| (nachricht, an))
            .collect();

    let mut tx = state.pool.begin().await?;
    // Alle Fassungen: Chats, Sammlungen (Einträge, Einzelrechte), Termine,
    // Sticker und Schlüssel hängen mit `on delete cascade` daran; Kasse,
    // Profil- und Gruppenbild werden leer. Die Bytes räumt der Müll-Auslöser
    // (Migration 0020) ab, sobald keine Zeile sie mehr hält – samt
    // Miniaturbildern.
    sqlx::query("delete from attachments where wurzel_id = $1")
        .bind(wurzel)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from datei_schutz where wurzel_id = $1")
        .bind(wurzel)
        .execute(&mut *tx)
        .await?;
    // Bearbeitete Fassungen anderer enthalten das Bild: Für sie bleibt die
    // Datei gesperrt, auch wenn es sie nicht mehr gibt (Migration 0113).
    crate::services::bearbeitung::nach_loeschen_sperren(&mut tx, wurzel, user.id()).await?;
    // Eine Nachricht, die nur aus dieser Datei bestand, ist jetzt leer: Sie
    // gilt als gelöscht (wie „für alle löschen“). Mit Text bleibt sie stehen.
    let leer: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "update messages m set deleted_at = now(), body = null, metadata = '{}'::jsonb
          where m.id = any($1) and m.deleted_at is null
            and coalesce(btrim(m.body), '') = ''
            and not (m.metadata ? 'e2e')
            and not exists (select 1 from attachments a where a.message_id = m.id)
          returning m.id, m.conversation_id",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let leer_ids: HashSet<Uuid> = leer.iter().map(|(m, _)| *m).collect();
    for (nachricht, chat) in &leer {
        if let Some(an) = empfaenger.remove(nachricht) {
            state
                .hub
                .publish(an, Event::message_deleted(*chat, *nachricht))
                .await;
        }
    }
    let rest: Vec<Uuid> = ids.into_iter().filter(|m| !leer_ids.contains(m)).collect();
    nachrichten_ausspielen(&state, &rest).await?;
    mitgesperrte_ausspielen(&state, wurzel, user.id(), true).await?;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Ausspielen ----------------------------------------------------- */

/// Die Nachrichten mit einer Fassung dieser Datei neu an alle schicken – jedem
/// in seiner Fassung (geschwärzt, wo die Freigabe fehlt oder zurückgezogen
/// ist). Damit verschwindet ein gesperrtes Bild sofort aus offenen Chats.
pub(crate) async fn neu_ausspielen(state: &AppState, wurzel: Uuid) -> AppResult<()> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select distinct m.id from attachments f join messages m on m.id = f.message_id
          where f.wurzel_id = $1 and m.deleted_at is null",
    )
    .bind(wurzel)
    .fetch_all(&state.pool)
    .await?;
    nachrichten_ausspielen(state, &ids).await
}

async fn nachrichten_ausspielen(state: &AppState, ids: &[Uuid]) -> AppResult<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let zeilen = sqlx::query_as::<_, MessageRow>("select * from messages where id = any($1)")
        .bind(ids)
        .fetch_all(&state.pool)
        .await?;
    for zeile in zeilen {
        // Aufbereitet aus Sicht des Absenders (der ist im Chat); geschwärzt
        // wird beim Ausspielen je Empfänger.
        let Some(absender) = zeile.sender_id else {
            continue;
        };
        if let Some(dto) = crate::services::messages::hydrate_messages(state, vec![zeile], absender)
            .await?
            .into_iter()
            .next()
        {
            crate::services::messages::publish_message_update(state, &dto).await?;
        }
    }
    Ok(())
}
