//! Message assembly and the single entry point for putting a message into a chat.

use std::collections::HashMap;

use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::db::{AttachmentRow, MessageRow, ReactionRow};
use crate::dto::{AttachmentDto, MessageDto, MessageSnippet, ReactionDto};
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::state::AppState;

pub mod formatierung;
pub mod geplant;
pub mod linkvorschau;
pub mod regeln;
pub mod selbstloeschen;
pub mod strang;
pub mod weiterleiten;
pub mod zustellung;

pub fn to_reaction_dtos(rows: &[ReactionRow]) -> Vec<ReactionDto> {
    let mut grouped: HashMap<String, Vec<Uuid>> = HashMap::new();
    for row in rows {
        grouped
            .entry(row.emoji.clone())
            .or_default()
            .push(row.user_id);
    }
    let mut reactions: Vec<ReactionDto> = grouped
        .into_iter()
        .map(|(emoji, user_ids)| ReactionDto { emoji, user_ids })
        .collect();
    reactions.sort_by(|a, b| {
        b.user_ids
            .len()
            .cmp(&a.user_ids.len())
            .then_with(|| a.emoji.cmp(&b.emoji))
    });
    reactions
}

fn base_dto(row: &MessageRow) -> MessageDto {
    let deleted = row.deleted_at.is_some();
    MessageDto {
        id: row.id,
        conversation_id: row.conversation_id,
        sender_id: row.sender_id,
        r#type: row.r#type.clone(),
        body: if deleted { None } else { row.body.clone() },
        attachments: Vec::new(),
        reply_to_id: row.reply_to_id,
        reply_to: None,
        metadata: if deleted {
            // Nur, wer eine fremde Nachricht gelöscht hat (`services::loeschen`).
            super::loeschen::geloescht_angabe(&row.metadata)
        } else {
            row.metadata.clone()
        },
        reactions: Vec::new(),
        client_id: row.client_id.clone(),
        created_at: row.created_at,
        edited_at: row.edited_at,
        deleted_at: row.deleted_at,
        expires_at: row.expires_at,
        poll: None,
        event: None,
        game: None,
        sticker: None,
        strang_id: row.strang_id,
        nur_im_strang: row.nur_im_strang(),
        strang: None,
    }
}

/// Loads attachments, reactions, reply previews and module expansions in bulk.
pub async fn hydrate_messages(
    state: &AppState,
    rows: Vec<MessageRow>,
    viewer_id: Uuid,
) -> AppResult<Vec<MessageDto>> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let mut reply_ids: Vec<Uuid> = rows.iter().filter_map(|row| row.reply_to_id).collect();
    reply_ids.sort();
    reply_ids.dedup();

    let attachments =
        super::attachments::load_by_message_ids(&state.pool, &ids, &state.config, viewer_id)
            .await?;

    let reaction_rows =
        sqlx::query_as::<_, ReactionRow>("select * from reactions where message_id = any($1)")
            .bind(&ids)
            .fetch_all(&state.pool)
            .await?;
    let mut reactions_by_message: HashMap<Uuid, Vec<ReactionRow>> = HashMap::new();
    for row in reaction_rows {
        reactions_by_message
            .entry(row.message_id)
            .or_default()
            .push(row);
    }

    let mut replies: HashMap<Uuid, MessageSnippet> = HashMap::new();
    if !reply_ids.is_empty() {
        /*
         * Auch das Zitat hört an der eigenen Grenze auf.
         *
         * Hier stand `where id = any($1)` – ohne jede Prüfung. Antwortet
         * jemand auf eine alte Nachricht, bekam ein Neuzugang die Antwort zu
         * sehen UND den Text des Zitierten gleich mit. Der ganze Altverlauf
         * wäre über Zitate scheibchenweise lesbar gewesen, und zwar auf einem
         * Weg, den niemand als Verlaufszugriff erkennt.
         *
         * Fehlt das Recht, fehlt der Eintrag in `replies` – die Blase zeigt
         * dann dasselbe wie bei einer gelöschten Nachricht, statt zu verraten,
         * dass da etwas ist.
         */
        let reply_rows = sqlx::query_as::<_, MessageRow>(
            "select m.* from messages m
               join conversation_members cm on cm.conversation_id = m.conversation_id
              where m.id = any($1)
                and cm.user_id = $2
                and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)",
        )
        .bind(&reply_ids)
        .bind(viewer_id)
        .fetch_all(&state.pool)
        .await?;
        let reply_row_ids: Vec<Uuid> = reply_rows.iter().map(|row| row.id).collect();
        let kinds = sqlx::query_as::<_, AttachmentRow>(
            "select distinct on (message_id) * from attachments where message_id = any($1)",
        )
        .bind(&reply_row_ids)
        .fetch_all(&state.pool)
        .await?;
        let mut kind_by_message: HashMap<Uuid, String> = HashMap::new();
        for row in kinds {
            if let Some(message_id) = row.message_id {
                kind_by_message.entry(message_id).or_insert(row.kind);
            }
        }
        for row in reply_rows {
            replies.insert(
                row.id,
                MessageSnippet {
                    id: row.id,
                    sender_id: row.sender_id,
                    r#type: row.r#type.clone(),
                    body: if row.deleted_at.is_some() {
                        None
                    } else {
                        row.body.clone()
                    },
                    attachment_kind: kind_by_message.get(&row.id).cloned(),
                    deleted_at: row.deleted_at,
                },
            );
        }
    }

    let mut expansions = super::expanders::run(state, viewer_id, &rows).await;
    let mut attachments = attachments;
    // Antwortstränge: die Zusammenfassung an jeder Wurzel der Seite (eine
    // Abfrage). Antworten liegen nach der Wurzel, wer sie sieht, sieht also
    // auch, was darunter steht – die Zahl ist für alle Betrachter dieselbe.
    let wurzeln: Vec<Uuid> = rows
        .iter()
        .filter(|row| row.strang_id.is_none())
        .map(|row| row.id)
        .collect();
    let mut straenge = strang::zusammenfassungen(&state.pool, &wurzeln).await?;

    let mut fertig: Vec<MessageDto> = rows
        .into_iter()
        .map(|row| {
            let mut dto = base_dto(&row);
            if row.deleted_at.is_none() {
                dto.attachments = attachments.remove(&row.id).unwrap_or_default();
                if let Some(expansion) = expansions.remove(&row.id) {
                    dto.poll = expansion.poll;
                    dto.event = expansion.event;
                    dto.game = expansion.game;
                    dto.sticker = expansion.sticker;
                }
                // Eine Termin-Karte, zu der der Betrachter keinen Termin
                // sehen darf (nicht eingeladen, gelöscht, fremde Kennung),
                // verrät auch die Kennung nicht: Sie wäre ein Ansatzpunkt für
                // `event.ics` und die Terminrouten. Die Blase zeigt
                // dann „Termin nicht verfügbar“. Das gilt auch, wenn der
                // Expander scheitert – im Zweifel zu.
                if row.r#type == "event" && dto.event.is_none() {
                    dto.metadata = json!({});
                }
            }
            dto.reply_to = row.reply_to_id.and_then(|id| replies.get(&id).cloned());
            dto.strang = straenge.remove(&row.id);
            dto.reactions = reactions_by_message
                .remove(&row.id)
                .map(|rows| to_reaction_dtos(&rows))
                .unwrap_or_default();
            dto
        })
        .collect();
    nachbereiten(state, viewer_id, &mut fertig).await?;
    Ok(fertig)
}

/// Ist das ein einmal ansehbares Foto oder Video?
pub fn ist_einmal(metadata: &Value) -> bool {
    metadata.get("einmalAnsehen").and_then(Value::as_bool) == Some(true)
}

/**
 * Was die zweite Welle an einer fertigen Nachricht je Betrachter ergänzt.
 *
 * * **Einmal ansehen**: keine Adresse, keine Vorschau, keine Miniatur – nur die
 *   Kennung und die Maße. Die Bytes gibt es genau einmal je Person über
 *   `/messages/{id}/einmal/{anhang}`; die Medienroute verweigert sie
 *   (`services::zugriff`). Dazu `einmalStatus`: ob ICH sie schon geöffnet
 *   habe und wie viele andere.
 * * **Link-Vorschau**: Das Vorschaubild ist ein Anhang der Nachricht im
 *   eigenen Speicher; es wandert aus der Anhangsliste (sonst stünde es als
 *   Foto in der Blase) in `linkVorschau.bildUrl`.
 * * **Kontaktkarte**: Name und Bild der geteilten Person, so wie DIESER
 *   Betrachter sie sehen darf (Privatsphäre, Sperren).
 */
async fn nachbereiten(
    state: &AppState,
    viewer_id: Uuid,
    nachrichten: &mut [MessageDto],
) -> AppResult<()> {
    let einmal_ids: Vec<Uuid> = nachrichten
        .iter()
        .filter(|m| m.deleted_at.is_none() && ist_einmal(&m.metadata))
        .map(|m| m.id)
        .collect();
    let mut geoeffnet: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    if !einmal_ids.is_empty() {
        let zeilen: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "select distinct a.message_id, e.user_id
               from einmal_ansichten e
               join attachments a on a.id = e.attachment_id
              where a.message_id = any($1)",
        )
        .bind(&einmal_ids)
        .fetch_all(&state.pool)
        .await?;
        for (nachricht, person) in zeilen {
            geoeffnet.entry(nachricht).or_default().push(person);
        }
    }

    let kontakt_ids: Vec<Uuid> = nachrichten
        .iter()
        .filter(|m| m.deleted_at.is_none() && m.r#type == "contact")
        .filter_map(|m| m.metadata.get("kontakt").and_then(|k| k.get("userId")))
        .filter_map(|v| v.as_str().and_then(|t| Uuid::parse_str(t).ok()))
        .collect();
    let mut kontakte = if kontakt_ids.is_empty() {
        HashMap::new()
    } else {
        super::users::load_users_by_ids(&state.pool, &kontakt_ids, &state.config).await?
    };
    if !kontakte.is_empty() {
        super::privatsphaere::fuer_betrachter(&state.pool, viewer_id, kontakte.values_mut(), false)
            .await?;
    }

    for nachricht in nachrichten.iter_mut() {
        if nachricht.deleted_at.is_some() {
            continue;
        }
        if ist_einmal(&nachricht.metadata) {
            for anhang in &mut nachricht.attachments {
                anhang.url = String::new();
                anhang.preview_data_url = None;
            }
            let wer = geoeffnet.get(&nachricht.id).cloned().unwrap_or_default();
            let andere = wer
                .iter()
                .filter(|p| Some(**p) != nachricht.sender_id)
                .count();
            if let Some(felder) = nachricht.metadata.as_object_mut() {
                felder.insert(
                    "einmalStatus".into(),
                    json!({ "ichGeoeffnet": wer.contains(&viewer_id), "geoeffnet": andere }),
                );
            }
        }
        let bild_id = nachricht
            .metadata
            .get("linkVorschau")
            .and_then(|v| v.get("bildId"))
            .and_then(Value::as_str)
            .and_then(|t| Uuid::parse_str(t).ok());
        if let Some(bild_id) = bild_id {
            let stelle = nachricht.attachments.iter().position(|a| a.id == bild_id);
            let adresse = stelle.map(|i| nachricht.attachments.remove(i).url);
            if let Some(vorschau) = nachricht
                .metadata
                .get_mut("linkVorschau")
                .and_then(Value::as_object_mut)
            {
                match adresse {
                    Some(url) => {
                        vorschau.insert("bildUrl".into(), json!(url));
                    }
                    None => {
                        vorschau.remove("bildId");
                    }
                }
            }
        }
        if nachricht.r#type == "contact" {
            let profil = nachricht
                .metadata
                .get("kontakt")
                .and_then(|k| k.get("userId"))
                .and_then(Value::as_str)
                .and_then(|t| Uuid::parse_str(t).ok())
                .and_then(|id| kontakte.get(&id));
            let karte = profil.map(|p| {
                json!({
                    "id": p.id,
                    "displayName": p.display_name,
                    "username": p.username,
                    "avatarUrl": p.avatar_url,
                    "accent": p.accent,
                })
            });
            if let Some(felder) = nachricht.metadata.as_object_mut() {
                felder.insert("kontaktProfil".into(), karte.unwrap_or(Value::Null));
            }
        }
    }
    Ok(())
}

pub async fn load_message(
    state: &AppState,
    message_id: Uuid,
    viewer_id: Uuid,
) -> AppResult<Option<MessageDto>> {
    let rows = sqlx::query_as::<_, MessageRow>("select * from messages where id = $1")
        .bind(message_id)
        .fetch_all(&state.pool)
        .await?;
    Ok(hydrate_messages(state, rows, viewer_id)
        .await?
        .into_iter()
        .next())
}

pub async fn require_message(pool: &PgPool, message_id: Uuid) -> AppResult<MessageRow> {
    sqlx::query_as::<_, MessageRow>("select * from messages where id = $1")
        .bind(message_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Nachricht nicht gefunden"))
}

#[derive(Debug, Clone)]
pub struct NewMessage {
    pub conversation_id: Uuid,
    pub sender_id: Option<Uuid>,
    pub r#type: String,
    pub body: Option<String>,
    pub attachment_ids: Vec<Uuid>,
    pub reply_to_id: Option<Uuid>,
    pub client_id: Option<String>,
    pub metadata: Value,
    /// Skip push notifications – used for system messages.
    pub silent: bool,
}

impl NewMessage {
    pub fn text(conversation_id: Uuid, sender_id: Uuid, body: impl Into<String>) -> Self {
        Self {
            conversation_id,
            sender_id: Some(sender_id),
            r#type: "text".to_string(),
            body: Some(body.into()),
            attachment_ids: Vec::new(),
            reply_to_id: None,
            client_id: None,
            metadata: json!({}),
            silent: false,
        }
    }

    pub fn system(conversation_id: Uuid, actor_id: Uuid, kind: &str, targets: Vec<Uuid>) -> Self {
        Self {
            conversation_id,
            sender_id: Some(actor_id),
            r#type: "system".to_string(),
            body: None,
            attachment_ids: Vec::new(),
            reply_to_id: None,
            client_id: None,
            metadata: json!({
                "system": { "kind": kind, "actorId": actor_id, "targetIds": targets }
            }),
            silent: true,
        }
    }

    /// Die Karte einer Termin-Einladung.
    ///
    /// Immer **stumm**: Eine Einladung steht oft in mehreren Chats (Gruppe und
    /// Einzelchat), und jede Karte würde sonst ihre eigene Mitteilung auslösen.
    /// Die Einladung meldet sich stattdessen genau einmal je Person
    /// (`notify::benachrichtige_einladung`).
    ///
    /// Der feste `client_id` macht das Zustellen wiederholbar: Bricht es ab,
    /// liefert ein zweiter Anlauf dieselbe Nachricht zurück statt einer
    /// zweiten Karte. Er hängt an der Platzierung und nicht an Termin und
    /// Chat, damit eine nach dem Ausladen neu angelegte Karte nicht die
    /// gelöschte Nachricht zurückbekommt.
    pub fn einladung(
        conversation_id: Uuid,
        sender_id: Uuid,
        event_id: Uuid,
        platzierung_id: Uuid,
    ) -> Self {
        Self {
            client_id: Some(format!("karte:{platzierung_id}")),
            silent: true,
            ..Self::entity(conversation_id, sender_id, "event", "eventId", event_id)
        }
    }

    /// Die Karte einer Erinnerung an eine ausstehende Antwort.
    ///
    /// Eine `event`-Karte mit Zusatz (`metadata.erinnerung`): Es ist dieselbe
    /// Blase mit Datum, Ort und Zu-/Absage-Knöpfen, und die Antwort darin gilt in
    /// allen Karten des Termins – ohne dass dafür etwas Neues nachgebaut werden
    /// müsste. Der Zusatz hängt an der `eventId`, die der Client nicht senden
    /// darf (`modules::messages`): Eine Erinnerung lässt sich nicht fälschen.
    ///
    /// Stumm, aus demselben Grund wie die Einladungskarte: Die Mitteilung kommt
    /// einmal, gesondert und mit eigenem Text (`notify::benachrichtige_erinnerungen`).
    /// Absender ist der Ersteller – es gibt im Bestand keine absenderlose
    /// Automatik, und nur so ist die Karte für den Eingeladenen eingehend und für
    /// den Ersteller nicht ungelesen. Die Karte sagt in jedem Zustand, dass sie
    /// eine automatische Erinnerung ist.
    ///
    /// Der feste `client_id` hängt an der Kennung der Zeile und nicht an
    /// (Termin, Person, Nummer): Wird jemand ausgeladen und später wieder
    /// eingeladen, beginnt die Zählung bei eins – mit der Nummer im Schlüssel
    /// bekäme die neue Erinnerung die gelöschte Nachricht von damals zurück.
    pub fn erinnerung(
        conversation_id: Uuid,
        sender_id: Uuid,
        event_id: Uuid,
        zeile_id: Uuid,
        nummer: i16,
        titel: &str,
    ) -> Self {
        let mut karte = Self::entity(conversation_id, sender_id, "event", "eventId", event_id);
        karte.client_id = Some(format!("erinnerung:{zeile_id}"));
        karte.silent = true;
        karte.body = Some(super::erinnern::erinnerungstext(titel));
        karte.metadata = json!({ "eventId": event_id, "erinnerung": { "nummer": nummer } });
        karte
    }

    /// Die Karte einer „Erinnerung vor dem Termin“ (`services::vorab`).
    ///
    /// Wie [`NewMessage::erinnerung`] eine stumme `event`-Karte mit
    /// `metadata.erinnerung` – dieselbe Blase, nur mit dem Kennzeichen
    /// `art: "vorab"` und den `minuten`, damit die Oberfläche „Beginnt in 1
    /// Stunde“ sagt statt „Antwort ausstehend“. `nummer` steht auf 1, damit
    /// ältere App-Stände (Schema: `nummer` ≥ 1) die Karte weiter lesen können.
    /// Der feste `client_id` hängt an der Kennung der Zeile, aus demselben Grund
    /// wie bei der Erinnerung an Antworten.
    pub fn vorab_erinnerung(
        conversation_id: Uuid,
        sender_id: Uuid,
        event_id: Uuid,
        zeile_id: Uuid,
        minuten: i32,
        titel: &str,
    ) -> Self {
        let mut karte = Self::entity(conversation_id, sender_id, "event", "eventId", event_id);
        karte.client_id = Some(format!("vorab:{zeile_id}"));
        karte.silent = true;
        karte.body = Some(super::vorab::vorab_text(titel, minuten));
        karte.metadata = json!({
            "eventId": event_id,
            "erinnerung": { "nummer": 1, "art": "vorab", "minuten": minuten },
        });
        karte
    }

    pub fn entity(
        conversation_id: Uuid,
        sender_id: Uuid,
        r#type: &str,
        key: &str,
        id: Uuid,
    ) -> Self {
        Self {
            conversation_id,
            sender_id: Some(sender_id),
            r#type: r#type.to_string(),
            body: None,
            attachment_ids: Vec::new(),
            reply_to_id: None,
            client_id: None,
            metadata: json!({ key: id }),
            silent: false,
        }
    }
}

/// Eine Nachricht, die in einer Transaktion steht, aber noch niemandem
/// gemeldet wurde.
///
/// # Warum es diesen Zwischenschritt gibt
///
/// `create_message` schrieb früher drei Anweisungen einzeln (Nachricht,
/// Anhänge, Chat-Zeitstempel) und spielte danach aus. Brach etwas dazwischen
/// ab, stand eine Nachricht ohne ihre Anhänge da – und weil der
/// Wiederholungsschlüssel (`client_id`) schon vergeben war, bekam der Client
/// beim nächsten Versuch genau diese halbe Nachricht als „schon gesendet“
/// zurück. Eine Umfrage, eine Partie oder ein Chat legten ihre Karte bzw.
/// Systemzeile sogar erst NACH ihrem eigenen Commit an.
///
/// Jetzt gilt: [`nachricht_anlegen`] schreibt nur, in der Transaktion des
/// Aufrufers; [`ausliefern`] meldet (Echtzeit, Push, Bierjunge) und darf erst
/// nach dem Commit laufen. Was nie festgeschrieben wurde, wird nie gemeldet.
#[must_use = "eine angelegte Nachricht muss nach dem Commit ausgeliefert werden"]
#[derive(Debug)]
pub struct Angelegt {
    row: MessageRow,
    /// `false`, wenn der Wiederholungsschlüssel schon eine Nachricht kannte –
    /// dann wurde nichts geschrieben und es gibt nichts zu melden.
    neu: bool,
    silent: bool,
    /// „Ohne Ton senden“: Die Mitteilung kommt, aber leise (kein Ton, keine
    /// Vibration). Ungelesen wird der Chat trotzdem – anders als `silent`,
    /// das gar keine Mitteilung schickt.
    ohne_ton: bool,
}

impl Angelegt {
    pub fn id(&self) -> Uuid {
        self.row.id
    }

    pub fn ist_neu(&self) -> bool {
        self.neu
    }

    /// Die Mitteilung leise zustellen (siehe `ohne_ton`).
    pub fn ohne_ton(mut self, ohne_ton: bool) -> Self {
        self.ohne_ton = ohne_ton;
        self
    }
}

/// Schreibt eine Nachricht samt Anhängen und Chat-Zeitstempel – nur in der
/// übergebenen Verbindung bzw. Transaktion, ohne jede Meldung nach außen.
///
/// Alle Schreibvorgänge gelten zusammen oder gar nicht, sobald der Aufrufer
/// sie in einer Transaktion bündelt (`create_message` tut das selbst).
pub async fn nachricht_anlegen(
    conn: &mut sqlx::PgConnection,
    input: NewMessage,
) -> AppResult<Angelegt> {
    nachricht_anlegen_im_strang(conn, input, None).await
}

/// Wie [`nachricht_anlegen`], als Antwort in einem Strang (`strang`).
///
/// Ohne Strang erbt eine Nachricht ihn von dem, worauf sie antwortet, wenn das
/// NUR im Strang steht: Die Antwort eines Bots oder die Abwesenheitsnotiz auf
/// eine Strang-Antwort gehört in denselben Strang und nicht in den Verlauf.
/// Die Wurzel prüft der Aufrufer (`strang::wurzel_pruefen`).
pub async fn nachricht_anlegen_im_strang(
    conn: &mut sqlx::PgConnection,
    input: NewMessage,
    strang: Option<strang::StrangZiel>,
) -> AppResult<Angelegt> {
    let body = input
        .body
        .as_ref()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    // Idempotency: a retried send returns the original message.
    if let Some(row) = schon_gesendet(&mut *conn, &input).await? {
        return Ok(Angelegt {
            row,
            neu: false,
            silent: input.silent,
            ohne_ton: false,
        });
    }

    /*
     * Wortfilter der Bots – VOR dem Schreiben und in derselben Transaktion.
     *
     * Ersetzen ist eine Umschreibung vor dem Speichern, kein nachträgliches
     * Bearbeiten: Der ursprüngliche Text steht nie in der Datenbank und geht
     * an niemanden hinaus. Blockieren lässt die ganze Nachricht scheitern
     * (der Wiederholungsschlüssel bleibt frei). Nur Texte von Menschen –
     * Bot-Nachrichten und Karten laufen nicht durch den Filter.
     */
    let mut metadata = input.metadata.clone();
    let body =
        if input.r#type == "text" && input.sender_id.is_some() && metadata.get("bot").is_none() {
            crate::services::bots::wortfilter_anwenden(
                &mut *conn,
                input.conversation_id,
                body,
                &mut metadata,
            )
            .await?
        } else {
            body
        };
    // Verschlüsselte Nachricht: Die Wortfilter-Bots lesen mit ihrem Schlüssel.
    let neuer_suchindex = if body.is_none()
        && input.r#type == "text"
        && input.sender_id.is_some()
        && metadata.get("bot").is_none()
    {
        crate::services::verschluesselung::bots::wortfilter_verschluesselt(
            &mut *conn,
            input.conversation_id,
            input.sender_id,
            &mut metadata,
        )
        .await?
    } else {
        None
    };

    let mut strang_id = strang.map(|ziel| ziel.wurzel);
    let mut im_verlauf = strang.is_none_or(|ziel| ziel.auch_im_chat);
    if let Some(reply_to_id) = input.reply_to_id {
        let exists: Option<(Uuid, Option<Uuid>, bool)> = sqlx::query_as(
            "select id, strang_id, im_verlauf from messages where id = $1 and conversation_id = $2",
        )
        .bind(reply_to_id)
        .bind(input.conversation_id)
        .fetch_optional(&mut *conn)
        .await?;
        let Some((_, zitat_strang, zitat_im_verlauf)) = exists else {
            return Err(AppError::bad_request(
                "Antwort bezieht sich auf eine unbekannte Nachricht",
            ));
        };
        if strang.is_none() && !zitat_im_verlauf {
            if let Some(wurzel) = zitat_strang {
                strang_id = Some(wurzel);
                im_verlauf = false;
            }
        }
    }

    let id = Uuid::now_v7();
    /*
     * `on conflict do nothing` für den Wiederholungsschlüssel.
     *
     * Die Abfrage oben fängt nur die Wiederholung, die NACH dem Original kommt.
     * Zwei gleichzeitige (die Outbox in zwei Tabs, ein Neuversuch, während der
     * erste noch läuft) sahen beide nichts, und der zweite scheiterte am
     * eindeutigen Index mit einem Fehler – der Client hielt die Nachricht für
     * nicht gesendet und versuchte es weiter. Jetzt wartet der zweite, bis der
     * erste festgeschrieben (oder zurückgerollt) ist, und bekommt die
     * Nachricht zurück, die gewonnen hat.
     */
    /*
     * Selbstlöschend: Der Ablauf hängt an der Einstellung des Chats IM
     * Augenblick des Schreibens – in derselben Anweisung gelesen, damit eine
     * gleichzeitige Änderung der Einstellung keine Nachricht „dazwischen“
     * ohne Ablauf durchlässt. Systemzeilen laufen nicht ab: Sie sagen, wer
     * die Einstellung geändert hat, und das soll stehen bleiben.
     */
    let row = sqlx::query_as::<_, MessageRow>(
        "insert into messages (id, conversation_id, sender_id, type, body, reply_to_id, metadata,
                               client_id, expires_at, strang_id, im_verlauf)
         values ($1, $2, $3, $4, $5, $6, $7, $8,
                 (select case when $4 <> 'system' and c.selbstloeschen_s is not null
                              then now() + make_interval(secs => c.selbstloeschen_s) end
                    from conversations c where c.id = $2),
                 $9, $10)
         on conflict (conversation_id, sender_id, client_id) where client_id is not null
           do nothing
         returning *",
    )
    .bind(id)
    .bind(input.conversation_id)
    .bind(input.sender_id)
    .bind(&input.r#type)
    .bind(&body)
    .bind(input.reply_to_id)
    .bind(&metadata)
    .bind(&input.client_id)
    .bind(strang_id)
    .bind(im_verlauf)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        let row = schon_gesendet(&mut *conn, &input).await?.ok_or_else(|| {
            AppError::internal("Nachricht mit diesem Schlüssel verschwand beim Senden")
        })?;
        return Ok(Angelegt {
            row,
            neu: false,
            silent: input.silent,
            ohne_ton: false,
        });
    };
    if let Some(token) = &neuer_suchindex {
        crate::services::verschluesselung::bots::suchindex_ablegen(&mut *conn, id, token).await?;
    }

    if !input.attachment_ids.is_empty() {
        let mut gewuenscht = input.attachment_ids.clone();
        gewuenscht.sort();
        gewuenscht.dedup();
        /*
         * Alle Anhänge oder keine Nachricht.
         *
         * Vorher band diese Anweisung, was sie fand, und überging den Rest
         * still: Ein Anhang, der noch hochlud (`pending`), wurde trotzdem auf
         * `ready` gesetzt – eine Nachricht mit einer Datei ohne Bytes –, und
         * ein fremder oder schon vergebener verschwand einfach aus der
         * Nachricht. Mit dem Wiederholungsschlüssel war das endgültig: Jeder
         * weitere Versuch bekam die unvollständige Nachricht zurück.
         *
         * Jetzt muss jeder genannte Anhang fertig, eigen und frei sein. Sonst
         * scheitert die ganze Nachricht (die Transaktion rollt zurück, der
         * Schlüssel bleibt frei), und der Client kann nach dem Hochladen
         * erneut senden.
         */
        let gebunden = sqlx::query(
            "update attachments
             set message_id = $1
             where id = any($2) and message_id is null and status = 'ready'
               and ($3::uuid is null or uploader_id = $3)",
        )
        .bind(id)
        .bind(&gewuenscht)
        .bind(input.sender_id)
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if gebunden != gewuenscht.len() as u64 {
            return Err(AppError::bad_request(
                "Mindestens ein Anhang ist nicht (fertig) hochgeladen oder schon vergeben",
            ));
        }
    }

    // Was nur im Strang steht, rückt den Chat in der Liste nicht nach oben –
    // seine Vorschauzeile zeigt es ja auch nicht.
    if im_verlauf {
        super::conversations::touch_conversation(&mut *conn, input.conversation_id).await?;
    }
    if let Some(wurzel) = strang_id {
        strang::teilnahme_nach_schreiben(&mut *conn, wurzel, input.sender_id, id, &metadata)
            .await?;
    }

    Ok(Angelegt {
        row,
        neu: true,
        silent: input.silent,
        ohne_ton: false,
    })
}

/// Meldet eine angelegte Nachricht – NACH dem Commit.
///
/// Echtzeit an alle, die sie sehen dürfen, Push (außer bei stummen) und der
/// Bierjunge-Auslöser. Eine Wiederholung (`neu == false`) meldet nichts: Das
/// Original wurde schon gemeldet, als es festgeschrieben wurde.
pub async fn ausliefern(state: &AppState, angelegt: Angelegt) -> AppResult<MessageDto> {
    let Angelegt {
        row,
        neu,
        silent,
        ohne_ton,
    } = angelegt;
    // WARUM der Absender des Zitierten: Bot-Nachrichten haben keinen
    // Absender, und `hydrate_messages` füllt das Zitat nur für einen
    // Betrachter, der es sehen darf – mit `nil` fehlte es im Echtzeit-
    // Ereignis einer Bot-„Antwort“ immer. Wer es nicht sehen darf, dem kürzt
    // `ausspielen` es trotzdem weg.
    let viewer = match (row.sender_id, row.reply_to_id) {
        (Some(absender), _) => absender,
        (None, Some(zitat)) => {
            sqlx::query_scalar::<_, Option<Uuid>>("select sender_id from messages where id = $1")
                .bind(zitat)
                .fetch_optional(&state.pool)
                .await?
                .flatten()
                .unwrap_or_else(Uuid::nil)
        }
        (None, None) => Uuid::nil(),
    };
    let message = hydrate_messages(state, vec![row], viewer)
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::internal("Nachricht konnte nicht geladen werden"))?;
    if !neu {
        return Ok(message);
    }

    // Eine frisch geschriebene Nachricht liegt hinter jeder Grenze, also
    // bekommt sie jedes Mitglied – das ZITAT darin aber nicht, wenn es älter
    // als der eigene Beitritt ist.
    let members = ausspielen(state, &message, Event::message_new).await?;

    if !silent {
        match message.strang_id.filter(|_| message.nur_im_strang) {
            // Nur im Strang: Mitteilung an die, die folgen oder erwähnt sind.
            Some(wurzel) => {
                let ziele = strang::mitteilung_an(&state.pool, &message, &members).await?;
                super::notify::notify_strang_nachricht(state, &message, &ziele, ohne_ton, wurzel)
                    .await;
            }
            None => {
                super::notify::notify_new_message_mit(state, &message, &members, ohne_ton).await
            }
        }
    }
    // Die Zusammenfassung an der Wurzel („5 Antworten · zuletzt 14:03“).
    if let Some(wurzel) = message.strang_id {
        strang::wurzel_melden(state, wurzel).await;
    }
    // Eine automatische Abwesenheitsantwort löst nichts weiter aus – weder
    // Pressen, Bots noch eine Antwort darauf (zwei Abwesende antworten sich nicht
    // gegenseitig), siehe `services::abwesenheit`.
    if super::abwesenheit::ist_automatisch(&message.metadata) {
        return Ok(message);
    }
    // „Bierjunge“ / „hängt“ im Text startet ein Pressen-Spiel (erst NACH dem
    // Ausspielen: Die Nachricht steht im Chat, bevor die Spielkarte folgt).
    // Nicht aus einem Strang heraus: Die Spielkarte stünde im Verlauf.
    if message.r#type == "text" && !message.nur_im_strang {
        super::bierjunge::nach_nachricht(state, &message).await;
    }
    // Bots (Befehle, Muster, Beitritte …) – im Hintergrund und nur für
    // Nachrichten von Menschen, siehe `bots::nach_nachricht_starten`.
    if message.r#type == "text" || message.r#type == "system" {
        super::bots::nach_nachricht_starten(state, &message);
    }
    super::abwesenheit::nach_nachricht_starten(state, &message);
    Ok(message)
}

/// Mehrere angelegte Nachrichten nach dem Commit melden. Ein Fehler bei einer
/// hält die übrigen nicht auf – geschrieben sind sie ohnehin.
pub async fn alle_ausliefern(state: &AppState, angelegte: Vec<Angelegt>) {
    for angelegt in angelegte {
        let id = angelegt.id();
        if let Err(fehler) = ausliefern(state, angelegt).await {
            tracing::warn!(%fehler, message_id = %id, "Nachricht festgeschrieben, Meldung gescheitert");
        }
    }
}

/// Wie [`alle_ausliefern`], gibt aber zurück, was ausgeliefert wurde – in
/// der Reihenfolge der Eingabe. Eine Nachricht, deren Meldung scheiterte,
/// fehlt im Ergebnis (geschrieben ist sie trotzdem).
pub async fn alle_ausliefern_mit_ergebnis(
    state: &AppState,
    angelegte: Vec<Angelegt>,
) -> Vec<MessageDto> {
    let mut fertig = Vec::with_capacity(angelegte.len());
    for angelegt in angelegte {
        let id = angelegt.id();
        match ausliefern(state, angelegt).await {
            Ok(nachricht) => fertig.push(nachricht),
            Err(fehler) => {
                tracing::warn!(%fehler, message_id = %id, "Nachricht festgeschrieben, Meldung gescheitert")
            }
        }
    }
    fertig
}

/// Creates a message, broadcasts it and triggers push notifications.
///
/// Feature modules (polls, calendar, games …) that write more than the
/// message itself use [`nachricht_anlegen`] in their own transaction and
/// [`ausliefern`] after the commit instead.
pub async fn create_message(state: &AppState, input: NewMessage) -> AppResult<MessageDto> {
    let mut tx = state.pool.begin().await?;
    let angelegt = nachricht_anlegen(&mut tx, input).await?;
    tx.commit().await?;
    ausliefern(state, angelegt).await
}

/// Die Nachricht, die unter diesem Wiederholungsschlüssel schon steht.
async fn schon_gesendet(
    conn: &mut sqlx::PgConnection,
    input: &NewMessage,
) -> AppResult<Option<MessageRow>> {
    let (Some(client_id), Some(sender_id)) = (input.client_id.as_ref(), input.sender_id) else {
        return Ok(None);
    };
    Ok(sqlx::query_as::<_, MessageRow>(
        "select * from messages
         where conversation_id = $1 and sender_id = $2 and client_id = $3
         limit 1",
    )
    .bind(input.conversation_id)
    .bind(sender_id)
    .bind(client_id)
    .fetch_optional(conn)
    .await?)
}

/// Was [`verweise_je_betrachter`] herausfindet.
pub struct Verweise {
    /// Die Nachricht mit UNgeschwärzten Verweisen.
    pub voll: MessageDto,
    /// Je Betrachter die Verweise, die er nicht sehen darf. Fehlt jemand,
    /// darf er alle sehen.
    pub verschlossen: HashMap<Uuid, std::collections::BTreeSet<Uuid>>,
    /// Für die Schwärzung: der Name einer Sammlung, in der das Bild liegt.
    pub sammlungen: HashMap<Uuid, String>,
    /// Je Betrachter die Anhänge, deren Freigabe die Besitzerin
    /// zurückgenommen hat („Freigabe zurückgezogen“ statt „fehlt“).
    pub zurueck: HashMap<Uuid, std::collections::BTreeSet<Uuid>>,
}

/**
 * Ein Verweis auf ein fremdes Bild: Wer keinen Zugriff hat, bekommt die
 * geschwärzte Fassung. Früher hiess das „je Empfänger neu hydrieren“ – gut
 * zehn Abfragen mal Gruppengrösse. Jetzt: die Anhänge einmal ungeschwärzt
 * laden, in EINER Abfrage fragen, wer welchen Verweis nicht sehen darf, und
 * mit [`schwaerzen_wie`] je Betrachter kürzen. Höchstens drei Abfragen, gleich
 * wie viele Betrachter.
 *
 * `nachricht` darf die Fassung irgendeines Betrachters sein (also selbst schon
 * geschwärzt); Reihenfolge und Auswahl der Anhänge (etwa ohne Vorschaubild der
 * Link-Vorschau) bleiben, wie sie sind.
 */
pub async fn verweise_je_betrachter(
    state: &AppState,
    nachricht: &MessageDto,
    betrachter: &[Uuid],
) -> AppResult<Verweise> {
    let mut ergebnis = Verweise {
        voll: nachricht.clone(),
        verschlossen: HashMap::new(),
        sammlungen: HashMap::new(),
        zurueck: HashMap::new(),
    };
    let verweise: Vec<Uuid> = nachricht
        .attachments
        .iter()
        .filter(|anhang| anhang.verweis)
        .map(|anhang| anhang.id)
        .collect();
    if nachricht.deleted_at.is_some() || verweise.is_empty() || betrachter.is_empty() {
        return Ok(ergebnis);
    }
    let roh: HashMap<Uuid, AttachmentDto> =
        sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = any($1)")
            .bind(&verweise)
            .fetch_all(&state.pool)
            .await?
            .iter()
            .map(|zeile| {
                (
                    zeile.id,
                    super::attachments::to_attachment_dto(zeile, &state.config),
                )
            })
            .collect();
    for anhang in &mut ergebnis.voll.attachments {
        if let Some(ungeschwaerzt) = roh.get(&anhang.id) {
            *anhang = ungeschwaerzt.clone();
        }
    }
    let paare =
        super::attachments::verschlossene_verweise(&state.pool, &verweise, betrachter).await?;
    let betroffen: Vec<Uuid> = paare.iter().map(|(anhang, _, _)| *anhang).collect();
    for (anhang, person, zurueck) in paare {
        ergebnis
            .verschlossen
            .entry(person)
            .or_default()
            .insert(anhang);
        if zurueck {
            ergebnis.zurueck.entry(person).or_default().insert(anhang);
        }
    }
    if !betroffen.is_empty() {
        ergebnis.sammlungen =
            super::attachments::sammlungen_der_bilder(&state.pool, &betroffen).await?;
    }
    Ok(ergebnis)
}

/// Schwärzt in `nachricht` die Anhänge aus `zu` (siehe [`Verweise`]); die
/// aus `zurueck` als „Freigabe zurückgezogen“.
pub fn schwaerzen_wie(
    nachricht: &mut MessageDto,
    zu: &std::collections::BTreeSet<Uuid>,
    zurueck: &std::collections::BTreeSet<Uuid>,
    sammlungen: &HashMap<Uuid, String>,
) {
    for anhang in &mut nachricht.attachments {
        if zurueck.contains(&anhang.id) {
            super::attachments::zurueckziehen(anhang);
        } else if zu.contains(&anhang.id) {
            super::attachments::schwaerzen(anhang, sammlungen.get(&anhang.id).cloned());
        }
    }
}

/// Eine Nachricht ausspielen – an die, die sie sehen dürfen, und jedem in der
/// Fassung, die ihm zusteht.
///
/// # Zwei Fehler, die hier zusammenkamen
///
/// Der Empfängerkreis war die blosse Mitgliederliste. Wird eine alte Nachricht
/// bearbeitet oder eine Karte neu ausgespielt, bekam ein Neuzugang den
/// vollständigen `MessageDto` über den Socket – Text, Absender, Zeitpunkt,
/// Anhänge. Die Liste in `modules::messages` filtert richtig; dieser Weg ging
/// daran vorbei.
///
/// Und die Fassung war die des Absenders. `hydrate_messages` füllt `reply_to`
/// genau dann, wenn DER ÜBERGEBENE Betrachter das Zitierte sehen darf.
/// Antwortet ein Altmitglied auf etwas von vor dem Beitritt, trug das Ereignis
/// das Zitat mit – die Absicherung im Zitat lief ins Leere, weil sie für den
/// falschen Betrachter gegriffen hatte.
///
/// # Warum wenige Fassungen genügen
///
/// Am Zitat und am Termin hängen die Grenzen, die sich zwischen den Empfängern
/// unterscheiden. Je Empfänger neu zu hydrieren hiesse, in einer Gruppe mit
/// zweihundert Leuten zweihundertmal dieselbe Nachricht zu laden. Stattdessen
/// wird einmal geladen und für die, denen das Zitat oder der Termin nicht
/// zusteht, gekürzt – dieselbe Blase, die auch eine gelöschte Nachricht zeigt.
async fn ausspielen(
    state: &AppState,
    message: &MessageDto,
    ereignis: impl Fn(&MessageDto) -> Event,
) -> AppResult<Vec<Uuid>> {
    let empfaenger =
        crate::services::verlauf::empfaenger_fuer_nachricht(&state.pool, message.id).await?;
    if empfaenger.is_empty() {
        return Ok(empfaenger);
    }

    let darf_zitat: Option<std::collections::HashSet<Uuid>> =
        match (message.reply_to.as_ref(), message.reply_to_id) {
            (Some(_), Some(id)) => Some(
                crate::services::verlauf::empfaenger_fuer_nachricht(&state.pool, id)
                    .await?
                    .into_iter()
                    .collect(),
            ),
            _ => None,
        };

    // Dasselbe beim Termin: `message.event` ist die Fassung des Absenders, und
    // wer nicht eingeladen ist, bekommt sie nicht – weder Titel und
    // Teilnehmerliste noch die Kennung. Ein Nicht-Eingeladener im Chat (später
    // beigetreten, nicht ausgewählt) sieht nur „Termin nicht verfügbar“.
    let darf_termin: Option<std::collections::HashSet<Uuid>> =
        message.event.as_ref().map(|termin| {
            termin
                .attendees
                .iter()
                .map(|teilnehmer| teilnehmer.user_id)
                .chain(termin.created_by)
                .collect()
        });

    // Eine Spielkarte trägt den Spielstand – und der unterscheidet sich je
    // Empfänger (Pressen: niemand sieht fremde Zeiten vor Rundenende). Die
    // Fassung des Absenders ginge hier an alle; deshalb kommt die Karte je
    // Person frisch aus der Partie.
    let spielkarten = match message.game.as_ref() {
        Some(spiel) => Some(super::games::sichten_fuer(state, spiel.id, &empfaenger).await?),
        None => None,
    };

    /*
     * Umfragekarten tragen die Umfrage in der Fassung DES ABSENDERS (eigene
     * Stimmen, bei anonymen Umfragen die Einzelstimmen, bei einem Quiz die
     * richtige Antwort). Das ging so an alle – die Auflösung eines Quiz also
     * auch an die, die noch nicht abgestimmt haben. Wie bei den Spielkarten:
     * einmal laden, je Empfänger aus denselben Zeilen rechnen.
     */
    let umfragen = match message.poll.as_ref() {
        Some(umfrage) => match super::polls::require_poll(state, umfrage.id).await {
            Ok(zeile) => {
                let (optionen, stimmen) =
                    super::polls::optionen_und_stimmen(state, umfrage.id).await?;
                Some(
                    empfaenger
                        .iter()
                        .map(|id| {
                            (
                                *id,
                                super::polls::to_poll_dto(&zeile, &optionen, &stimmen, *id),
                            )
                        })
                        .collect::<std::collections::HashMap<Uuid, crate::dto::PollDto>>(),
                )
            }
            Err(_) => None,
        },
        None => None,
    };

    /*
     * Kontaktkarte und einmal ansehbare Medien hängen am Betrachter (Profil
     * nach dessen Privatsphäre, „schon geöffnet“). Beide sind selten genug,
     * um je Empfänger frisch aufzubereiten – einfacher und sicher richtig.
     */
    if message.deleted_at.is_none()
        && (message.r#type == "contact" || ist_einmal(&message.metadata))
    {
        let zeile = require_message(&state.pool, message.id).await?;
        for id in &empfaenger {
            if let Some(mut eigene) = hydrate_messages(state, vec![zeile.clone()], *id)
                .await?
                .into_iter()
                .next()
            {
                if darf_zitat.as_ref().is_some_and(|kreis| !kreis.contains(id)) {
                    eigene.reply_to = None;
                }
                state.hub.publish(vec![*id], ereignis(&eigene)).await;
            }
        }
        return Ok(empfaenger);
    }

    // Verweise auf fremde Bilder: wer welchen nicht sehen darf, in einer
    // Abfrage für alle Empfänger (siehe `verweise_je_betrachter`).
    let Verweise {
        voll,
        verschlossen,
        sammlungen,
        zurueck,
    } = verweise_je_betrachter(state, message, &empfaenger).await?;
    let kein_verschluss = std::collections::BTreeSet::new();

    // Zwei Merkmale und das Verschlossene: wenige Fassungen. Einmal laden,
    // dann kürzen – nicht je Empfänger neu hydrieren.
    type Satz = std::collections::BTreeSet<Uuid>;
    let mut gruppen: std::collections::HashMap<(bool, bool, &Satz, &Satz), Vec<Uuid>> =
        std::collections::HashMap::new();
    for id in &empfaenger {
        let zitat = darf_zitat.as_ref().is_none_or(|kreis| kreis.contains(id));
        let termin = darf_termin.as_ref().is_none_or(|kreis| kreis.contains(id));
        let zu = verschlossen.get(id).unwrap_or(&kein_verschluss);
        let weg = zurueck.get(id).unwrap_or(&kein_verschluss);
        gruppen
            .entry((zitat, termin, zu, weg))
            .or_default()
            .push(*id);
    }
    for ((zitat, termin, zu, weg), ids) in gruppen {
        let mut gekuerzt = voll.clone();
        schwaerzen_wie(&mut gekuerzt, zu, weg, &sammlungen);
        if !zitat {
            gekuerzt.reply_to = None;
        }
        if !termin {
            gekuerzt.event = None;
            gekuerzt.metadata = json!({});
        }
        match (&spielkarten, &umfragen) {
            (Some(sichten), _) => {
                for id in ids {
                    let mut eigene = gekuerzt.clone();
                    eigene.game = sichten.get(&id).cloned();
                    state.hub.publish(vec![id], ereignis(&eigene)).await;
                }
            }
            (None, Some(sichten)) => {
                for id in ids {
                    let mut eigene = gekuerzt.clone();
                    eigene.poll = sichten.get(&id).cloned();
                    state.hub.publish(vec![id], ereignis(&eigene)).await;
                }
            }
            (None, None) => state.hub.publish(ids, ereignis(&gekuerzt)).await,
        }
    }
    Ok(empfaenger)
}

pub async fn publish_message_update(state: &AppState, message: &MessageDto) -> AppResult<()> {
    ausspielen(state, message, Event::message_updated).await?;
    Ok(())
}

/// Refreshes the chat card that belongs to an entity (poll, event, game).
pub async fn republish_message(
    state: &AppState,
    message_id: Option<Uuid>,
    viewer_id: Uuid,
) -> AppResult<()> {
    let Some(message_id) = message_id else {
        return Ok(());
    };
    if let Some(message) = load_message(state, message_id, viewer_id).await? {
        publish_message_update(state, &message).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eine_erinnerung_ist_eine_stumme_termin_karte_mit_festem_schluessel() {
        let chat = Uuid::from_u128(1);
        let ersteller = Uuid::from_u128(2);
        let termin = Uuid::from_u128(3);
        let zeile = Uuid::from_u128(4);
        let karte = NewMessage::erinnerung(chat, ersteller, termin, zeile, 2, "Grillen");

        assert_eq!(karte.r#type, "event");
        assert!(karte.silent, "die Mitteilung kommt gesondert, einmal");
        assert_eq!(karte.conversation_id, chat);
        assert_eq!(karte.sender_id, Some(ersteller));
        assert_eq!(karte.client_id, Some(format!("erinnerung:{zeile}")));
        assert_eq!(
            karte.body.as_deref(),
            Some("Erinnerung: Du hast noch nicht auf „Grillen“ geantwortet.")
        );
        assert_eq!(karte.metadata["eventId"], json!(termin));
        assert_eq!(karte.metadata["erinnerung"]["nummer"], json!(2));
    }

    #[test]
    fn eine_vorab_erinnerung_traegt_art_und_minuten() {
        let zeile = Uuid::from_u128(4);
        let karte = NewMessage::vorab_erinnerung(
            Uuid::from_u128(1),
            Uuid::from_u128(2),
            Uuid::from_u128(3),
            zeile,
            60,
            "Grillen",
        );
        assert_eq!(karte.r#type, "event");
        assert!(karte.silent);
        assert_eq!(karte.client_id, Some(format!("vorab:{zeile}")));
        assert_eq!(
            karte.body.as_deref(),
            Some("Erinnerung: „Grillen“ beginnt in 1 Stunde.")
        );
        assert_eq!(karte.metadata["erinnerung"]["art"], json!("vorab"));
        assert_eq!(karte.metadata["erinnerung"]["minuten"], json!(60));
        assert_eq!(karte.metadata["erinnerung"]["nummer"], json!(1));
    }

    #[test]
    fn der_schluessel_haengt_an_der_zeile_nicht_an_der_nummer() {
        let chat = Uuid::from_u128(1);
        let a = NewMessage::erinnerung(
            chat,
            Uuid::from_u128(2),
            Uuid::from_u128(3),
            Uuid::from_u128(4),
            1,
            "X",
        );
        // Dieselbe Nummer nach einer Wiedereinladung: andere Zeile, anderer Schlüssel.
        let b = NewMessage::erinnerung(
            chat,
            Uuid::from_u128(2),
            Uuid::from_u128(3),
            Uuid::from_u128(5),
            1,
            "X",
        );
        assert_ne!(a.client_id, b.client_id);
    }
}
