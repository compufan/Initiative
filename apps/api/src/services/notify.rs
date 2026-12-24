//! Push notifications for chat activity.

use std::collections::{HashMap, HashSet};

use uuid::Uuid;

use crate::constants::{message_preview, truncate};
use crate::db::EventPlacementRow;
use crate::dto::{CalendarEventDto, MessageDto, PushPayload};
use crate::state::AppState;

#[derive(sqlx::FromRow)]
struct NotificationTarget {
    id: Uuid,
    settings: serde_json::Value,
    muted_until: Option<chrono::DateTime<chrono::Utc>>,
    /// Je Chat (Migration 0039): `alle`, `erwaehnungen` oder `aus`.
    notify_level: String,
    /// Je Chat: Text in der Mitteilung zeigen – zusätzlich zur Einstellung
    /// des Kontos; beide müssen an sein.
    notify_preview: bool,
    /// Abwesend mit „gesammelt“: der Takt in Stunden (`services::abwesenheit`).
    sammeln_takt: Option<i16>,
}

/// Push notification for a freshly created message.
pub async fn notify_new_message(state: &AppState, message: &MessageDto, member_ids: &[Uuid]) {
    notify_new_message_mit(state, message, member_ids, false).await;
}

/// Wie [`notify_new_message`]; mit `ohne_ton` kommt die Mitteilung leise
/// („Ohne Ton senden“): Sie erscheint, aber ohne Ton und Vibration. Das
/// Kennzeichen reist als `kind: "message-leise"` – der Service Worker zeigt
/// sie dann mit `silent: true`. Ein eigenes Feld in `PushPayload` hätte jede
/// Stelle berührt, die eine Mitteilung baut; die Art sagt ohnehin, was für
/// eine Mitteilung es ist.
pub async fn notify_new_message_mit(
    state: &AppState,
    message: &MessageDto,
    member_ids: &[Uuid],
    ohne_ton: bool,
) {
    // Der Tipp springt zur Nachricht selbst (`?m=`), nicht nur in den Chat.
    let adresse = format!("/chats/{}?m={}", message.conversation_id, message.id);
    nachricht_melden(state, message, member_ids, ohne_ton, adresse).await;
}

/// Eine Antwort, die nur im Strang steht: an `empfaenger` (wer folgt oder
/// erwähnt ist, siehe `messages::strang::mitteilung_an`) – mit denselben
/// Regeln wie jede Nachricht (stumm, Stufe, Einstellungen). Ein Tipp darauf
/// öffnet den Strang.
pub async fn notify_strang_nachricht(
    state: &AppState,
    message: &MessageDto,
    empfaenger: &[Uuid],
    ohne_ton: bool,
    wurzel: Uuid,
) {
    let adresse = format!(
        "/chats/{}?strang={wurzel}&m={}",
        message.conversation_id, message.id
    );
    nachricht_melden(state, message, empfaenger, ohne_ton, adresse).await;
}

async fn nachricht_melden(
    state: &AppState,
    message: &MessageDto,
    member_ids: &[Uuid],
    ohne_ton: bool,
    adresse: String,
) {
    let art = if ohne_ton { "message-leise" } else { "message" };
    if !state.push.enabled() {
        return;
    }
    let recipients: Vec<Uuid> = member_ids
        .iter()
        .copied()
        .filter(|id| Some(*id) != message.sender_id)
        .collect();
    if recipients.is_empty() {
        return;
    }

    let targets = match sqlx::query_as::<_, NotificationTarget>(
        "select u.id, u.settings, cm.muted_until, cm.notify_level, cm.notify_preview,
                case when u.abwesend_gesammelt and u.abwesend_von <= now()
                          and u.abwesend_bis > now()
                     then u.abwesend_takt_stunden end as sammeln_takt
         from users u
         join conversation_members cm on cm.user_id = u.id and cm.conversation_id = $1
         where u.id = any($2)",
    )
    .bind(message.conversation_id)
    .bind(&recipients)
    .fetch_all(&state.pool)
    .await
    {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(%error, "loading notification targets failed");
            return;
        }
    };

    // Wer den Chat gerade offen hat oder die Nachricht schon las, bekommt keine
    // Mitteilung – hier gleich, und unten noch einmal kurz vor dem Versand.
    let noch: HashSet<Uuid> = noch_ungelesen(
        &state.pool,
        message.conversation_id,
        message.id,
        &recipients,
    )
    .await
    .into_iter()
    .collect();

    let now = chrono::Utc::now();
    let mut with_preview: Vec<Uuid> = Vec::new();
    let mut without_preview: Vec<Uuid> = Vec::new();
    // Wer bei Bot-Nachrichten den Hinweis „🤖 Bot“ NICHT sehen will.
    let mut ohne_bot_hinweis: HashSet<Uuid> = HashSet::new();
    // Abwesende mit gesammelten Mitteilungen (Person, Takt).
    let mut sammeln: Vec<(Uuid, i16)> = Vec::new();

    for target in targets {
        if !noch.contains(&target.id) {
            continue;
        }
        // Eine persönliche @Erwähnung kommt auch in einem stummgeschalteten
        // Chat an – wie bei WhatsApp: Stumm heisst „nicht jede Nachricht“,
        // nicht „auch nicht, wenn jemand MICH meint“. „@alle“ gilt dafür
        // nicht (sonst hebelte ein Admin jede Stummschaltung aus), und die
        // Stufe „Aus“ bleibt aus.
        if target.muted_until.is_some_and(|until| until > now)
            && !persoenlich_erwaehnt(target.id, &message.metadata)
        {
            continue;
        }
        if !stufe_erlaubt(&target.notify_level, target.id, &message.metadata) {
            continue;
        }
        let (push_enabled, previews) = benachrichtigungen(&target.settings);
        if !push_enabled {
            continue;
        }
        if let Some(takt) = target.sammeln_takt {
            sammeln.push((target.id, takt));
        }
        if !bot_hinweis(&target.settings) {
            ohne_bot_hinweis.insert(target.id);
        }
        if previews && target.notify_preview {
            with_preview.push(target.id);
        } else {
            without_preview.push(target.id);
        }
    }

    // Abwesend, „gesammelt“: höchstens eine Mitteilung je Chat und Takt –
    // den Rest reicht `abwesenheit::durchgang` gebündelt nach.
    if !sammeln.is_empty() {
        let jetzt = super::abwesenheit::sammeln(state, message.conversation_id, &sammeln).await;
        let warten: HashSet<Uuid> = sammeln
            .iter()
            .map(|(id, _)| *id)
            .filter(|id| !jetzt.contains(id))
            .collect();
        with_preview.retain(|id| !warten.contains(id));
        without_preview.retain(|id| !warten.contains(id));
    }

    if with_preview.is_empty() && without_preview.is_empty() {
        return;
    }

    let sender_name = match message.sender_id {
        Some(sender_id) => {
            sqlx::query_as::<_, (String,)>("select display_name from users where id = $1")
                .bind(sender_id)
                .fetch_optional(&state.pool)
                .await
                .ok()
                .flatten()
                .map(|(name,)| name)
                .unwrap_or_else(|| crate::push::APP_TITEL.to_string())
        }
        None => crate::push::APP_TITEL.to_string(),
    };
    // Eine Bot-Nachricht hat keinen Absender, aber einen Namen – und trägt
    // standardmässig den Hinweis, dass sie von einem Bot kommt.
    let bot_name = message
        .metadata
        .get("bot")
        .and_then(|b| b.get("name"))
        .and_then(serde_json::Value::as_str)
        .map(String::from);
    let sender_name = bot_name.clone().unwrap_or(sender_name);

    let conversation = sqlx::query_as::<_, (Option<String>, String)>(
        "select title, type from conversations where id = $1",
    )
    .bind(message.conversation_id)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten();

    let title = match conversation {
        Some((Some(chat_title), kind)) if kind == "group" => {
            format!("{sender_name} · {chat_title}")
        }
        _ => sender_name,
    };

    // Ohne Formatierungsmarken: „*Treffen*“ liest sich in einer Mitteilung
    // als Treffen, und ein ||Spoiler|| bleibt verborgen.
    let klartext = message
        .body
        .as_deref()
        .map(crate::services::messages::formatierung::ohne_formatierung);
    // Verschlüsselt: der Geheimtext, den der Service Worker öffnet.
    let preview =
        crate::services::verschluesselung::push_vorschau(&message.metadata, message.sender_id)
            .unwrap_or_else(|| {
                truncate(
                    &message_preview(
                        &message.r#type,
                        klartext.as_deref(),
                        message.deleted_at.is_some(),
                    ),
                    140,
                )
            });

    // Gesendet wird im Hintergrund. Hier stand ein `await` auf jeden Versand:
    // `create_message` – und damit die Anfrage „Nachricht senden“ – wartete,
    // bis jeder Push-Dienst jedes Empfängers geantwortet hatte, nacheinander
    // und mit fünfzehn Sekunden Frist je Gerät. Ein einziger träger Endpunkt
    // hielt den Absender so lange fest; in einer grossen Gruppe summierte es
    // sich zu Sekunden für jede Nachricht.
    let mut ziele: Vec<(Vec<Uuid>, PushPayload)> = Vec::new();
    // Bei Bot-Nachrichten zwei Fassungen: mit Hinweis (Voreinstellung) und
    // ohne – für die, die ihn in den Einstellungen abgeschaltet haben.
    if bot_name.is_some() && !with_preview.is_empty() {
        let (ohne, mit): (Vec<Uuid>, Vec<Uuid>) = std::mem::take(&mut with_preview)
            .into_iter()
            .partition(|id| ohne_bot_hinweis.contains(id));
        if !ohne.is_empty() {
            ziele.push((
                ohne,
                PushPayload {
                    title: title.clone(),
                    body: preview.clone(),
                    tag: Some(format!("conversation:{}", message.conversation_id)),
                    url: adresse.clone(),
                    conversation_id: Some(message.conversation_id),
                    message_id: Some(message.id),
                    kind: art.to_string(),
                },
            ));
        }
        with_preview = mit;
    }
    if !with_preview.is_empty() {
        let payload = PushPayload {
            title: if bot_name.is_some() {
                format!("🤖 Bot: {title}")
            } else {
                title.clone()
            },
            body: preview,
            tag: Some(format!("conversation:{}", message.conversation_id)),
            url: adresse.clone(),
            conversation_id: Some(message.conversation_id),
            message_id: Some(message.id),
            kind: art.to_string(),
        };
        ziele.push((with_preview, payload));
    }

    if !without_preview.is_empty() {
        let payload = PushPayload {
            title: crate::push::APP_TITEL.to_string(),
            body: "Neue Nachricht".to_string(),
            tag: Some(format!("conversation:{}", message.conversation_id)),
            url: adresse.clone(),
            conversation_id: Some(message.conversation_id),
            message_id: Some(message.id),
            kind: art.to_string(),
        };
        ziele.push((without_preview, payload));
    }
    // Mit Frist: In den ersten Sekunden meldet ein offener Chat die Nachricht
    // als gelesen. Danach wird noch einmal geprüft, wer sie wirklich noch nicht
    // gesehen hat – nur die bekommen die Mitteilung.
    let frist = state.push.verzoegerung();
    if frist.is_zero() {
        state.push.im_hintergrund(state.pool.clone(), ziele);
        return;
    }
    let push = state.push.clone();
    let pool = state.pool.clone();
    let chat = message.conversation_id;
    let nachricht = message.id;
    tokio::spawn(async move {
        tokio::time::sleep(frist).await;
        let alle: Vec<Uuid> = ziele
            .iter()
            .flat_map(|(ids, _)| ids.iter().copied())
            .collect();
        let uebrig: HashSet<Uuid> = noch_ungelesen(&pool, chat, nachricht, &alle)
            .await
            .into_iter()
            .collect();
        let ziele: Vec<(Vec<Uuid>, PushPayload)> = ziele
            .into_iter()
            .map(|(ids, payload)| {
                (
                    ids.into_iter()
                        .filter(|id| uebrig.contains(id))
                        .collect::<Vec<Uuid>>(),
                    payload,
                )
            })
            .filter(|(ids, _)| !ids.is_empty())
            .collect();
        if !ziele.is_empty() {
            push.im_hintergrund(pool, ziele);
        }
    });
}

/// Wie lange eine Meldung „Chat sichtbar“ gilt, ohne erneuert zu werden.
///
/// Der Client wiederholt sie alle `CHAT_SICHTBAR_ERNEUERN_MS` (15 s). Friert
/// ein iPhone die App ein, ohne dass der Abschied ankommt, verfällt die
/// Meldung nach dieser Frist von selbst – ab dann kommen wieder Mitteilungen.
pub const CHAT_OFFEN_SEKUNDEN: i64 = 35;

/// Diese Leitung hat `chat` gerade vor Augen.
pub async fn chat_offen_melden(pool: &sqlx::PgPool, verbindung: Uuid, user_id: Uuid, chat: Uuid) {
    let ergebnis = sqlx::query(
        "insert into chat_offen (verbindung, user_id, conversation_id, bis)
         values ($1, $2, $3, now() + make_interval(secs => $4))
         on conflict (verbindung) do update
           set conversation_id = excluded.conversation_id, bis = excluded.bis",
    )
    .bind(verbindung)
    .bind(user_id)
    .bind(chat)
    .bind(CHAT_OFFEN_SEKUNDEN as f64)
    .execute(pool)
    .await;
    if let Err(fehler) = ergebnis {
        tracing::warn!(%fehler, "Chat-offen-Meldung nicht gespeichert");
        return;
    }
    // Abgelaufenes räumt die nächste Meldung mit ab; die Tabelle bleibt klein.
    let _ = sqlx::query("delete from chat_offen where bis < now() - interval '1 minute'")
        .execute(pool)
        .await;
}

/// Diese Leitung hat keinen Chat mehr vor Augen (Hintergrund, Chatliste, zu).
pub async fn chat_zu_melden(pool: &sqlx::PgPool, verbindung: Uuid) {
    if let Err(fehler) = sqlx::query("delete from chat_offen where verbindung = $1")
        .bind(verbindung)
        .execute(pool)
        .await
    {
        tracing::warn!(%fehler, "Chat-offen-Meldung nicht entfernt");
    }
}

/// Von `kandidaten` die, die eine Mitteilung zu `nachricht` noch brauchen:
/// Mitglied, Lesemarke noch davor und der Chat nicht gerade offen.
///
/// Wer die Nachricht gelesen hat (`last_read_message_id` ≥ Kennung, UUIDv7 ist
/// zeitlich geordnet) oder den Chat in diesem Augenblick offen hat, bekommt
/// nichts – bei Fehlern der Abfrage dagegen alle, denn eine überzählige
/// Mitteilung ist besser als eine verlorene.
pub async fn noch_ungelesen(
    pool: &sqlx::PgPool,
    chat: Uuid,
    nachricht: Uuid,
    kandidaten: &[Uuid],
) -> Vec<Uuid> {
    if kandidaten.is_empty() {
        return Vec::new();
    }
    match sqlx::query_scalar::<_, Uuid>(
        "select cm.user_id
           from conversation_members cm
          where cm.conversation_id = $1
            and cm.user_id = any($2)
            and (cm.last_read_message_id is null or cm.last_read_message_id < $3)
            -- Eine Antwort im Strang hat ihre eigene Lesemarke.
            and not exists (
              select 1 from messages m
                join strang_teilnahmen t on t.strang_id = m.strang_id
               where m.id = $3 and t.user_id = cm.user_id and t.gelesen_bis >= m.id)
            and not exists (
              select 1 from chat_offen o
               where o.user_id = cm.user_id
                 and o.conversation_id = cm.conversation_id
                 and o.bis > now())",
    )
    .bind(chat)
    .bind(kandidaten)
    .bind(nachricht)
    .fetch_all(pool)
    .await
    {
        Ok(zeilen) => zeilen,
        Err(fehler) => {
            tracing::warn!(%fehler, "Lesestand für die Mitteilung nicht geprüft");
            kandidaten.to_vec()
        }
    }
}

/// Generic helper for modules (your turn, poll closed, event reminder …).
///
/// Im Hintergrund, aus demselben Grund wie bei Nachrichten: Ein Zug im Spiel
/// soll nicht auf den Push-Dienst des Gegners warten.
pub async fn notify_users(state: &AppState, user_ids: &[Uuid], payload: &PushPayload) {
    if !state.push.enabled() || user_ids.is_empty() {
        return;
    }
    state.push.im_hintergrund(
        state.pool.clone(),
        vec![(user_ids.to_vec(), payload.clone())],
    );
}

/// Was jemand für Mitteilungen eingestellt hat: (Push an, Vorschau an).
/// Beides ist ohne Angabe an.
/// Lässt die Stufe eines Chats diese Mitteilung durch?
///
/// „Nur @Erwähnungen“ prüft `metadata.mentions` (Kennungen als Text). Solange
/// keine Nachricht das Feld trägt, wirkt die Stufe wie „Aus“ – die Oberfläche
/// sagt das dazu.
pub fn stufe_erlaubt(stufe: &str, person: Uuid, metadata: &serde_json::Value) -> bool {
    match stufe {
        "aus" => false,
        // „@alle“ (nur Admins, gebremst) zählt hier als Erwähnung jedes
        // Mitglieds – dafür ist es da.
        "erwaehnungen" => {
            persoenlich_erwaehnt(person, metadata)
                || metadata.get("mentionsAlle") == Some(&serde_json::Value::Bool(true))
        }
        _ => true,
    }
}

/// Steht diese Person in `metadata.mentions`?
pub fn persoenlich_erwaehnt(person: Uuid, metadata: &serde_json::Value) -> bool {
    metadata
        .get("mentions")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|liste| {
            liste
                .iter()
                .filter_map(serde_json::Value::as_str)
                .any(|id| Uuid::parse_str(id).is_ok_and(|id| id == person))
        })
}

/// Will diese Person den Hinweis an Bot-Nachrichten sehen? (Voreinstellung ja.)
fn bot_hinweis(settings: &serde_json::Value) -> bool {
    settings
        .get("botHinweis")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true)
}

fn benachrichtigungen(settings: &serde_json::Value) -> (bool, bool) {
    let settings = super::users::merge_settings(settings);
    let notifications = settings.get("notifications");
    let schalter = |name: &str| {
        notifications
            .and_then(|value| value.get(name))
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true)
    };
    // Absender und Text braucht nur, wer nicht „nichts“ gewählt hat; „nur
    // der Name“ kürzt den Text später beim Versand (`push::inhalt`).
    (
        schalter("push"),
        crate::push::inhalt::stufe(&settings) != crate::push::inhalt::Stufe::Nichts,
    )
}

/* ---------- Termine --------------------------------------------------------- */

/// Welcher Chat trägt die Einladungs-Mitteilung einer Person?
///
/// Der Einzelchat, sonst der erste Gruppenchat mit Karte – aber nie einer,
/// den die Person stummgeschaltet hat. Sind alle stumm, kommt keine:
/// Wer alles stummgeschaltet hat, will es so, und die Einladung steht trotzdem
/// in der Karte und im Kalender.
///
/// Rein, damit sich die Auswahl ohne Push-Dienst prüfen lässt.
pub fn push_ziel(einzel: Option<Uuid>, gruppen: &[Uuid], stumm: &HashSet<Uuid>) -> Option<Uuid> {
    einzel
        .into_iter()
        .chain(gruppen.iter().copied())
        .find(|chat| !stumm.contains(chat))
}

#[derive(sqlx::FromRow)]
struct PersonEinstellung {
    id: Uuid,
    settings: serde_json::Value,
    conversation_id: Option<Uuid>,
    muted_until: Option<chrono::DateTime<chrono::Utc>>,
}

/// Schickt die Einladungs-Mitteilung: genau **eine** je Person, gleich in wie
/// vielen Chats ihre Karte steht.
///
/// Die Doppelung im Bestand kam daher, dass jede Karte eine eigene Nachricht
/// ist und `create_message` für jede benachrichtigt – mit Kennzeichen je Chat,
/// also zwei Mitteilungen auf dem Gerät. Darum sind Einladungskarten stumm
/// (`NewMessage::einladung`), und hier wird einmal gewählt, über welchen Chat
/// die Person angesprochen wird (`push_ziel`).
///
/// `personen`: wer eingeladen wurde (nicht der Ersteller). `karten`: die
/// Karten, die dabei zugestellt wurden, mit Nachricht. Wer keine Karte hat,
/// bekommt keine Einladungs-Mitteilung – er findet den Termin im Kalender.
///
/// Liefert, wie vielen Personen eine Mitteilung ging. Ist der Push nicht
/// eingerichtet, ist das null; gesendet wird im Hintergrund, die Anfrage wartet
/// nicht darauf.
pub async fn benachrichtige_einladung(
    state: &AppState,
    termin: &CalendarEventDto,
    absender: Uuid,
    personen: &[Uuid],
    karten: &[EventPlacementRow],
) -> usize {
    if !state.push.enabled() || personen.is_empty() || karten.is_empty() {
        return 0;
    }

    // Je Person die Kandidaten: erst der Einzelchat, dann die Gruppenchats mit
    // Karte, in der Reihenfolge, in der sie zugestellt wurden.
    let gruppen: Vec<Uuid> = karten
        .iter()
        .filter(|karte| karte.art == "gruppe")
        .map(|karte| karte.conversation_id)
        .collect();
    let mut in_gruppen: HashMap<Uuid, HashSet<Uuid>> = HashMap::new();
    if !gruppen.is_empty() {
        match sqlx::query_as::<_, (Uuid, Uuid)>(
            "select conversation_id, user_id from conversation_members
              where conversation_id = any($1) and user_id = any($2)",
        )
        .bind(&gruppen)
        .bind(personen)
        .fetch_all(&state.pool)
        .await
        {
            Ok(zeilen) => {
                for (chat, person) in zeilen {
                    in_gruppen.entry(person).or_default().insert(chat);
                }
            }
            Err(fehler) => {
                tracing::warn!(%fehler, "Gruppenmitglieder für die Einladung nicht geladen");
                return 0;
            }
        }
    }
    let einzel_von: HashMap<Uuid, Uuid> = karten
        .iter()
        .filter(|karte| karte.art == "einzel")
        .filter_map(|karte| karte.user_id.map(|person| (person, karte.conversation_id)))
        .collect();
    let nachricht_in: HashMap<Uuid, Uuid> = karten
        .iter()
        .filter_map(|karte| karte.message_id.map(|id| (karte.conversation_id, id)))
        .collect();

    let alle_chats: Vec<Uuid> = karten.iter().map(|karte| karte.conversation_id).collect();
    let zeilen = match sqlx::query_as::<_, PersonEinstellung>(
        "select u.id, u.settings, cm.conversation_id, cm.muted_until
           from users u
           left join conversation_members cm
             on cm.user_id = u.id and cm.conversation_id = any($2)
          where u.id = any($1)",
    )
    .bind(personen)
    .bind(&alle_chats)
    .fetch_all(&state.pool)
    .await
    {
        Ok(zeilen) => zeilen,
        Err(fehler) => {
            tracing::warn!(%fehler, "Empfänger der Einladung nicht geladen");
            return 0;
        }
    };

    let jetzt = chrono::Utc::now();
    let mut einstellung: HashMap<Uuid, (bool, bool)> = HashMap::new();
    let mut stumm: HashMap<Uuid, HashSet<Uuid>> = HashMap::new();
    for zeile in &zeilen {
        einstellung
            .entry(zeile.id)
            .or_insert_with(|| benachrichtigungen(&zeile.settings));
        if let (Some(chat), Some(bis)) = (zeile.conversation_id, zeile.muted_until) {
            if bis > jetzt {
                stumm.entry(zeile.id).or_default().insert(chat);
            }
        }
    }

    let name = anzeigename(state, absender).await;
    let leer = HashSet::new();
    let mut ziele: Vec<(Vec<Uuid>, PushPayload)> = Vec::new();
    let mut angesprochen = 0usize;
    for person in personen {
        let Some((push_an, vorschau)) = einstellung.get(person).copied() else {
            continue;
        };
        if !push_an {
            continue;
        }
        let gruppenchats: Vec<Uuid> = gruppen
            .iter()
            .copied()
            .filter(|chat| {
                in_gruppen
                    .get(person)
                    .is_some_and(|dabei| dabei.contains(chat))
            })
            .collect();
        let Some(chat) = push_ziel(
            einzel_von.get(person).copied(),
            &gruppenchats,
            stumm.get(person).unwrap_or(&leer),
        ) else {
            continue;
        };
        let (titel, text) = if vorschau {
            (
                name.clone(),
                truncate(&format!("📅 Einladung: {}", termin.title), 140),
            )
        } else {
            (
                crate::push::APP_TITEL.to_string(),
                "Neue Einladung".to_string(),
            )
        };
        ziele.push((
            vec![*person],
            PushPayload {
                title: titel,
                body: text,
                tag: Some(format!("termin:{}", termin.id)),
                // Zur Karte des Termins im Chat (dort wird zu- oder
                // abgesagt); ohne Karte zum Termin selbst.
                url: termin_ziel(termin.id, Some(chat), nachricht_in.get(&chat).copied()),
                conversation_id: Some(chat),
                message_id: nachricht_in.get(&chat).copied(),
                kind: "event".to_string(),
            },
        ));
        angesprochen += 1;
    }

    if !ziele.is_empty() {
        state.push.im_hintergrund(state.pool.clone(), ziele);
    }
    angesprochen
}

/// Was an einem Termin geschehen ist, das die Eingeladenen angeht.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminAnlass {
    Geaendert(Aenderung),
    Abgesagt,
    Geloescht,
}

/// Was an Zeit und Ort geändert wurde.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Aenderung {
    Zeit,
    Ort,
    ZeitUndOrt,
}

impl Aenderung {
    pub fn text(self) -> &'static str {
        match self {
            Aenderung::Zeit => "Zeit geändert",
            Aenderung::Ort => "Ort geändert",
            Aenderung::ZeitUndOrt => "Zeit und Ort geändert",
        }
    }
}

/// Mitteilung über eine Änderung, Absage oder Löschung – an die, die es angeht.
///
/// Anders als die Einladung läuft sie nicht über einen Chat: Es gibt keine
/// Karte, auf die sie zeigt, also zählt keine Stummschaltung eines Chats, nur
/// die Einstellung der Person. Der Text kennt keine Uhrzeit – der Server kennt
/// keine Zeitzone, und die Karte formatiert im Gerät.
///
/// Das gleiche `tag` ersetzt eine frühere Mitteilung zum selben Termin: Eine
/// Änderung verdrängt die Einladung, statt sich zu stapeln.
///
/// Liefert, wie vielen Personen eine Mitteilung ging.
pub async fn benachrichtige_termin(
    state: &AppState,
    termin: &CalendarEventDto,
    ausloeser: Uuid,
    anlass: TerminAnlass,
    empfaenger: &[Uuid],
) -> usize {
    if !state.push.enabled() || empfaenger.is_empty() {
        return 0;
    }
    let zeilen = match sqlx::query_as::<_, (Uuid, serde_json::Value)>(
        "select id, settings from users where id = any($1)",
    )
    .bind(empfaenger)
    .fetch_all(&state.pool)
    .await
    {
        Ok(zeilen) => zeilen,
        Err(fehler) => {
            tracing::warn!(%fehler, "Empfänger der Terminmitteilung nicht geladen");
            return 0;
        }
    };

    let name = anzeigename(state, ausloeser).await;
    let (text, url) = match anlass {
        TerminAnlass::Geaendert(aenderung) => (
            format!("📅 {} – {}", termin.title, aenderung.text()),
            format!("/kalender/termin/{}", termin.id),
        ),
        TerminAnlass::Abgesagt => (
            format!("📅 Abgesagt: {}", termin.title),
            format!("/kalender/termin/{}", termin.id),
        ),
        TerminAnlass::Geloescht => (
            format!("📅 Entfällt: {}", termin.title),
            "/kalender".to_string(),
        ),
    };
    // Ohne Vorschau steht nur, dass sich etwas getan hat – nicht was.
    let ohne_vorschau = "Terminänderung";

    let mut ziele: Vec<(Vec<Uuid>, PushPayload)> = Vec::new();
    let mut angesprochen = 0usize;
    for (person, settings) in zeilen {
        let (push_an, vorschau) = benachrichtigungen(&settings);
        if !push_an {
            continue;
        }
        let (titel, body) = if vorschau {
            (name.clone(), truncate(&text, 140))
        } else {
            (
                crate::push::APP_TITEL.to_string(),
                ohne_vorschau.to_string(),
            )
        };
        ziele.push((
            vec![person],
            PushPayload {
                title: titel,
                body,
                tag: Some(format!("termin:{}", termin.id)),
                url: url.clone(),
                conversation_id: None,
                message_id: None,
                kind: "event".to_string(),
            },
        ));
        angesprochen += 1;
    }
    if !ziele.is_empty() {
        state.push.im_hintergrund(state.pool.clone(), ziele);
    }
    angesprochen
}

/// Eine Erinnerung, die zugestellt wurde – und an wen eine Mitteilung gehen soll.
#[derive(Debug, Clone)]
pub struct Erinnert {
    pub termin_id: Uuid,
    pub titel: String,
    pub person: Uuid,
    /// Der Einzelchat, in dem die Erinnerung steht.
    pub chat: Uuid,
    /// Die Karte der Erinnerung.
    pub nachricht: Uuid,
}

/// Was an eine erinnerte Person geht – oder nichts.
///
/// Rein, damit sich Auswahl und Wortlaut ohne Push-Dienst prüfen lassen. Es
/// gelten die Einstellungen der Person wie überall: Push aus oder der Einzelchat
/// stummgeschaltet heisst keine Mitteilung (die Karte steht trotzdem im Chat),
/// ohne Vorschau steht weder Termin noch Ersteller darin.
///
/// Titel „Initiative“ und nicht der Name des Erstellers: Die Mitteilung kommt von
/// der App, nicht von einer Person – eine automatische Mitteilung soll kein
/// Gesicht tragen. Das `tag` ist das der Einladung: Auf dem Gerät steht höchstens
/// **eine** Mitteilung je Termin, die aber erneut klingelt.
pub fn erinnerung_mitteilung(
    erinnert: &Erinnert,
    push_an: bool,
    vorschau: bool,
    stumm: bool,
) -> Option<PushPayload> {
    if !push_an || stumm {
        return None;
    }
    let text = if vorschau {
        truncate(&super::erinnern::erinnerungstext(&erinnert.titel), 140)
    } else {
        "Erinnerung an einen Termin".to_string()
    };
    Some(PushPayload {
        title: crate::push::APP_TITEL.to_string(),
        body: text,
        tag: Some(format!("termin:{}", erinnert.termin_id)),
        url: termin_ziel(
            erinnert.termin_id,
            Some(erinnert.chat),
            Some(erinnert.nachricht),
        ),
        conversation_id: Some(erinnert.chat),
        message_id: Some(erinnert.nachricht),
        kind: "event".to_string(),
    })
}

/// Schickt die Mitteilungen zu den Erinnerungen eines Durchgangs: **eine** je
/// Erinnerung, mit **einer** Abfrage für alle Personen.
///
/// Die Karte ist stumm angelegt (`NewMessage::erinnerung`), sonst käme
/// `notify_new_message` mit „📅 Termin“ und dem Kennzeichen des Chats dazu.
///
/// Liefert, wie vielen Erinnerungen eine Mitteilung folgt. Ist der Push nicht
/// eingerichtet, ist das null; gesendet wird im Hintergrund.
pub async fn benachrichtige_erinnerungen(state: &AppState, erinnert: &[Erinnert]) -> usize {
    if !state.push.enabled() || erinnert.is_empty() {
        return 0;
    }
    let personen: Vec<Uuid> = erinnert.iter().map(|eintrag| eintrag.person).collect();
    let chats: Vec<Uuid> = erinnert.iter().map(|eintrag| eintrag.chat).collect();
    let zeilen = match sqlx::query_as::<_, PersonEinstellung>(
        "select u.id, u.settings, cm.conversation_id, cm.muted_until
           from users u
           left join conversation_members cm
             on cm.user_id = u.id and cm.conversation_id = any($2)
          where u.id = any($1)",
    )
    .bind(&personen)
    .bind(&chats)
    .fetch_all(&state.pool)
    .await
    {
        Ok(zeilen) => zeilen,
        Err(fehler) => {
            tracing::warn!(%fehler, "Empfänger der Erinnerungen nicht geladen");
            return 0;
        }
    };

    let jetzt = chrono::Utc::now();
    let mut einstellung: HashMap<Uuid, (bool, bool)> = HashMap::new();
    let mut stumm: HashSet<(Uuid, Uuid)> = HashSet::new();
    for zeile in &zeilen {
        einstellung
            .entry(zeile.id)
            .or_insert_with(|| benachrichtigungen(&zeile.settings));
        if let (Some(chat), Some(bis)) = (zeile.conversation_id, zeile.muted_until) {
            if bis > jetzt {
                stumm.insert((zeile.id, chat));
            }
        }
    }

    let ziele: Vec<(Vec<Uuid>, PushPayload)> = erinnert
        .iter()
        .filter_map(|eintrag| {
            let (push_an, vorschau) = einstellung.get(&eintrag.person).copied()?;
            let ist_stumm = stumm.contains(&(eintrag.person, eintrag.chat));
            erinnerung_mitteilung(eintrag, push_an, vorschau, ist_stumm)
                .map(|payload| (vec![eintrag.person], payload))
        })
        .collect();
    let angesprochen = ziele.len();
    if !ziele.is_empty() {
        state.push.im_hintergrund(state.pool.clone(), ziele);
    }
    angesprochen
}

/// Eine „Erinnerung vor dem Termin“, die gesendet wurde – und an wen die
/// Mitteilung gehen soll.
#[derive(Debug, Clone)]
pub struct VorabErinnert {
    pub termin_id: Uuid,
    pub titel: String,
    pub minuten: i32,
    pub person: Uuid,
    /// Der Einzelchat mit der Karte; leer, wenn es keinen gibt (dann nur Push).
    pub chat: Option<Uuid>,
    pub nachricht: Option<Uuid>,
}

/// Was an eine Person vor dem Termin geht – oder nichts.
///
/// Rein, wie [`erinnerung_mitteilung`]: Push aus oder der Chat der Karte
/// stummgeschaltet heisst keine Mitteilung; ohne Vorschau steht weder Titel noch
/// Zeitangabe darin. Der Titel wird vor dem Zusammensetzen gekürzt, damit bei
/// einem langen Titel nicht das „beginnt in …“ abgeschnitten wird. Ohne Karte
/// führt der Link zum Termin, mit Karte in den Chat; das `tag` ist je Termin.
pub fn vorab_mitteilung(
    erinnert: &VorabErinnert,
    push_an: bool,
    vorschau: bool,
    stumm: bool,
) -> Option<PushPayload> {
    if !push_an || stumm {
        return None;
    }
    let text = if vorschau {
        format!(
            "{} beginnt in {}",
            truncate(&erinnert.titel, 100),
            super::vorab::vorlauf_text(erinnert.minuten)
        )
    } else {
        "Erinnerung an einen Termin".to_string()
    };
    Some(PushPayload {
        title: crate::push::APP_TITEL.to_string(),
        body: text,
        tag: Some(format!("termin:{}", erinnert.termin_id)),
        url: termin_ziel(erinnert.termin_id, erinnert.chat, erinnert.nachricht),
        conversation_id: erinnert.chat,
        message_id: erinnert.nachricht,
        kind: "event".to_string(),
    })
}

/// Schickt die Mitteilungen zu den Erinnerungen vor dem Termin: **eine** je
/// Person und Erinnerung, mit **einer** Abfrage für alle Personen.
///
/// Die Karte ist stumm angelegt (`NewMessage::vorab_erinnerung`). Liefert, wie
/// vielen Erinnerungen eine Mitteilung folgt; gesendet wird im Hintergrund.
pub async fn benachrichtige_vorab(state: &AppState, erinnert: &[VorabErinnert]) -> usize {
    if !state.push.enabled() || erinnert.is_empty() {
        return 0;
    }
    let personen: Vec<Uuid> = erinnert.iter().map(|eintrag| eintrag.person).collect();
    let chats: Vec<Uuid> = erinnert.iter().filter_map(|eintrag| eintrag.chat).collect();
    let zeilen = match sqlx::query_as::<_, PersonEinstellung>(
        "select u.id, u.settings, cm.conversation_id, cm.muted_until
           from users u
           left join conversation_members cm
             on cm.user_id = u.id and cm.conversation_id = any($2)
          where u.id = any($1)",
    )
    .bind(&personen)
    .bind(&chats)
    .fetch_all(&state.pool)
    .await
    {
        Ok(zeilen) => zeilen,
        Err(fehler) => {
            tracing::warn!(%fehler, "Empfänger der Erinnerungen vor dem Termin nicht geladen");
            return 0;
        }
    };

    let jetzt = chrono::Utc::now();
    let mut einstellung: HashMap<Uuid, (bool, bool)> = HashMap::new();
    let mut stumm: HashSet<(Uuid, Uuid)> = HashSet::new();
    for zeile in &zeilen {
        einstellung
            .entry(zeile.id)
            .or_insert_with(|| benachrichtigungen(&zeile.settings));
        if let (Some(chat), Some(bis)) = (zeile.conversation_id, zeile.muted_until) {
            if bis > jetzt {
                stumm.insert((zeile.id, chat));
            }
        }
    }

    let ziele: Vec<(Vec<Uuid>, PushPayload)> = erinnert
        .iter()
        .filter_map(|eintrag| {
            let (push_an, vorschau) = einstellung.get(&eintrag.person).copied()?;
            let ist_stumm = eintrag
                .chat
                .is_some_and(|chat| stumm.contains(&(eintrag.person, chat)));
            vorab_mitteilung(eintrag, push_an, vorschau, ist_stumm)
                .map(|payload| (vec![eintrag.person], payload))
        })
        .collect();
    let angesprochen = ziele.len();
    if !ziele.is_empty() {
        state.push.im_hintergrund(state.pool.clone(), ziele);
    }
    angesprochen
}

/// Wohin der Tipp auf eine Termin-Mitteilung führt: zur Karte im Chat
/// (`?m=`, dort wird geantwortet), sonst zum Termin.
pub fn termin_ziel(termin: Uuid, chat: Option<Uuid>, karte: Option<Uuid>) -> String {
    match (chat, karte) {
        (Some(chat), Some(karte)) => format!("/chats/{chat}?m={karte}"),
        (Some(chat), None) => format!("/chats/{chat}"),
        _ => format!("/kalender/termin/{termin}"),
    }
}

async fn anzeigename(state: &AppState, person: Uuid) -> String {
    sqlx::query_as::<_, (String,)>("select display_name from users where id = $1")
        .bind(person)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .map(|(name,)| name)
        .unwrap_or_else(|| crate::push::APP_TITEL.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(nummer: u128) -> Uuid {
        Uuid::from_u128(nummer)
    }

    fn stumm(chats: &[u128]) -> HashSet<Uuid> {
        chats.iter().map(|nummer| chat(*nummer)).collect()
    }

    #[test]
    fn der_einzelchat_geht_vor_der_gruppe() {
        let ziel = push_ziel(Some(chat(1)), &[chat(2), chat(3)], &stumm(&[]));
        assert_eq!(ziel, Some(chat(1)));
    }

    #[test]
    fn ein_stummer_einzelchat_weicht_auf_die_gruppe_aus() {
        let ziel = push_ziel(Some(chat(1)), &[chat(2), chat(3)], &stumm(&[1]));
        assert_eq!(ziel, Some(chat(2)));
    }

    #[test]
    fn sind_alle_stumm_kommt_keine_mitteilung() {
        let ziel = push_ziel(Some(chat(1)), &[chat(2)], &stumm(&[1, 2]));
        assert_eq!(ziel, None);
    }

    #[test]
    fn ohne_einzelchat_zaehlt_die_erste_nicht_stumme_gruppe_in_auswahlreihenfolge() {
        let ziel = push_ziel(None, &[chat(5), chat(4), chat(6)], &stumm(&[5]));
        assert_eq!(ziel, Some(chat(4)));
    }

    #[test]
    fn ohne_jede_karte_kommt_keine_mitteilung() {
        assert_eq!(push_ziel(None, &[], &stumm(&[])), None);
    }

    #[test]
    fn die_stufe_je_chat() {
        let ich = Uuid::from_u128(7);
        let leer = serde_json::json!({});
        assert!(stufe_erlaubt("alle", ich, &leer));
        assert!(!stufe_erlaubt("aus", ich, &leer));
        assert!(
            !stufe_erlaubt("erwaehnungen", ich, &leer),
            "ohne Erwähnung still"
        );
        let erwaehnt = serde_json::json!({ "mentions": [ich.to_string()] });
        assert!(stufe_erlaubt("erwaehnungen", ich, &erwaehnt));
        let andere = serde_json::json!({ "mentions": [Uuid::from_u128(8).to_string()] });
        assert!(!stufe_erlaubt("erwaehnungen", ich, &andere));
        let alle = serde_json::json!({ "mentionsAlle": true });
        assert!(
            stufe_erlaubt("erwaehnungen", ich, &alle),
            "@alle meint mich auch"
        );
        assert!(!stufe_erlaubt("aus", ich, &erwaehnt), "Aus bleibt aus");
        assert!(persoenlich_erwaehnt(ich, &erwaehnt));
        assert!(
            !persoenlich_erwaehnt(ich, &alle),
            "@alle ist keine persönliche Erwähnung"
        );
    }

    #[test]
    fn die_einstellungen_gelten_ohne_angabe_als_an() {
        assert_eq!(benachrichtigungen(&serde_json::json!({})), (true, true));
        assert_eq!(
            benachrichtigungen(&serde_json::json!({
                "notifications": { "push": false, "previews": false }
            })),
            (false, false)
        );
    }

    fn erinnert() -> Erinnert {
        Erinnert {
            termin_id: chat(7),
            titel: "Grillen".to_string(),
            person: chat(2),
            chat: chat(3),
            nachricht: chat(4),
        }
    }

    #[test]
    fn die_erinnerung_zeigt_mit_vorschau_den_termin_und_nennt_nie_einen_namen() {
        let payload = erinnerung_mitteilung(&erinnert(), true, true, false).expect("Mitteilung");
        assert_eq!(payload.title, "Initiative");
        assert_eq!(
            payload.body,
            "Erinnerung: Du hast noch nicht auf „Grillen“ geantwortet."
        );
        assert_eq!(payload.kind, "event");
        assert_eq!(payload.tag, Some(format!("termin:{}", chat(7))));
        assert_eq!(payload.url, format!("/chats/{}?m={}", chat(3), chat(4)));
        assert_eq!(payload.conversation_id, Some(chat(3)));
        assert_eq!(payload.message_id, Some(chat(4)));
    }

    #[test]
    fn ohne_vorschau_steht_weder_termin_noch_titel_darin() {
        let payload = erinnerung_mitteilung(&erinnert(), true, false, false).expect("Mitteilung");
        assert_eq!(payload.body, "Erinnerung an einen Termin");
        assert!(!payload.body.contains("Grillen"));
        assert_eq!(payload.title, "Initiative");
    }

    #[test]
    fn push_aus_oder_ein_stummer_chat_heisst_keine_mitteilung() {
        assert!(erinnerung_mitteilung(&erinnert(), false, true, false).is_none());
        assert!(erinnerung_mitteilung(&erinnert(), true, true, true).is_none());
    }

    #[test]
    fn ein_langer_titel_wird_gekuerzt() {
        let mut lang = erinnert();
        lang.titel = "x".repeat(300);
        let payload = erinnerung_mitteilung(&lang, true, true, false).expect("Mitteilung");
        assert_eq!(payload.body.chars().count(), 140);
        assert!(payload.body.ends_with('…'));
    }

    fn vorab() -> VorabErinnert {
        VorabErinnert {
            termin_id: chat(7),
            titel: "Grillen".to_string(),
            minuten: 60,
            person: chat(2),
            chat: Some(chat(3)),
            nachricht: Some(chat(4)),
        }
    }

    #[test]
    fn die_vorab_erinnerung_nennt_titel_und_vorlauf_und_fuehrt_in_den_chat() {
        let payload = vorab_mitteilung(&vorab(), true, true, false).expect("Mitteilung");
        assert_eq!(payload.title, "Initiative");
        assert_eq!(payload.body, "Grillen beginnt in 1 Stunde");
        assert_eq!(payload.tag, Some(format!("termin:{}", chat(7))));
        assert_eq!(payload.url, format!("/chats/{}?m={}", chat(3), chat(4)));
        assert_eq!(payload.conversation_id, Some(chat(3)));
        assert_eq!(payload.message_id, Some(chat(4)));
    }

    #[test]
    fn ohne_karte_fuehrt_die_vorab_erinnerung_zum_termin() {
        let mut ohne = vorab();
        ohne.chat = None;
        ohne.nachricht = None;
        let payload = vorab_mitteilung(&ohne, true, true, false).expect("Mitteilung");
        assert_eq!(payload.url, format!("/kalender/termin/{}", chat(7)));
        assert_eq!(payload.conversation_id, None);
        assert_eq!(payload.message_id, None);
    }

    #[test]
    fn die_vorab_erinnerung_achtet_auf_vorschau_push_und_stummschaltung() {
        let ohne_vorschau = vorab_mitteilung(&vorab(), true, false, false).expect("Mitteilung");
        assert_eq!(ohne_vorschau.body, "Erinnerung an einen Termin");
        assert!(vorab_mitteilung(&vorab(), false, true, false).is_none());
        assert!(vorab_mitteilung(&vorab(), true, true, true).is_none());
    }

    #[test]
    fn bei_langem_titel_bleibt_der_vorlauf_lesbar() {
        let mut lang = vorab();
        lang.titel = "x".repeat(300);
        let payload = vorab_mitteilung(&lang, true, true, false).expect("Mitteilung");
        assert!(
            payload.body.ends_with("beginnt in 1 Stunde"),
            "{}",
            payload.body
        );
        assert!(payload.body.chars().count() <= 140);
    }

    #[test]
    fn die_aenderungstexte() {
        assert_eq!(Aenderung::Zeit.text(), "Zeit geändert");
        assert_eq!(Aenderung::Ort.text(), "Ort geändert");
        assert_eq!(Aenderung::ZeitUndOrt.text(), "Zeit und Ort geändert");
    }
}
