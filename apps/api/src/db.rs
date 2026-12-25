//! Database rows, mirroring `migrations/0001_init.sql`.
//!
//! Queries are written by hand with `sqlx::query_as` (no compile-time macros), so
//! the project builds without a live database – important for CI and Docker.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow)]
pub struct UserRow {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub password_hash: String,
    pub avatar_attachment_id: Option<Uuid>,
    pub calendar_token: String,
    pub settings: Value,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// Freiwillig, nur Tag und Monat (`MM-TT`, Migration 0050).
    #[sqlx(default)]
    pub geburtstag: Option<String>,
    /// Aktive Adresse, klein geschrieben (Migration 0057).
    #[sqlx(default)]
    pub email: Option<String>,
    #[sqlx(default)]
    pub email_bestaetigt_at: Option<DateTime<Utc>>,
    /// Beantragte neue Adresse, aktiv erst nach Bestätigung.
    #[sqlx(default)]
    pub email_neu: Option<String>,
    #[sqlx(default)]
    pub email_erinnern_ab: Option<DateTime<Utc>>,
    /// Spitzname im Profil (0065), Sichtbarkeit nach `privacy.spitzname`.
    #[sqlx(default)]
    pub spitzname: Option<String>,
    /// Abwesenheit (0075, `services::abwesenheit`): von/bis und der Text am Profil.
    #[sqlx(default)]
    pub abwesend_von: Option<DateTime<Utc>>,
    #[sqlx(default)]
    pub abwesend_bis: Option<DateTime<Utc>>,
    #[sqlx(default)]
    pub abwesend_text: Option<String>,
    /// Sprache der Oberfläche (0124): `auto`, `de`, `en` oder nie gewählt.
    #[sqlx(default)]
    pub sprache: Option<String>,
    #[sqlx(default)]
    pub sprache_geraet: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct RefreshTokenRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub token_hash: String,
    pub expires_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
    /// Die Kette, zu der der Token gehört (Migration 0039).
    pub sitzung_id: Option<Uuid>,
}

#[derive(Debug, Clone, FromRow)]
pub struct PushSubscriptionRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct ConversationRow {
    pub id: Uuid,
    pub r#type: String,
    pub title: Option<String>,
    pub avatar_attachment_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub last_message_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    /// Beschreibung der Gruppe (Migration 0037).
    pub description: Option<String>,
    /// Schalter der Gruppe: `nurAdminsSenden`, `nurAdminsInfo`, `langsamerModus`.
    pub settings: serde_json::Value,
}

#[derive(Debug, Clone, FromRow)]
pub struct ConversationMemberRow {
    pub conversation_id: Uuid,
    pub user_id: Uuid,
    pub role: String,
    pub nickname: Option<String>,
    /// Beiname nur in diesem Chat (0065), z. B. „die Schnelle“.
    #[sqlx(default)]
    pub beiname: Option<String>,
    /// Titel nur in diesem Chat (0065), als kleines Abzeichen.
    #[sqlx(default)]
    pub titel: Option<String>,
    pub last_read_message_id: Option<Uuid>,
    pub muted_until: Option<DateTime<Utc>>,
    pub archived: bool,
    pub joined_at: DateTime<Utc>,
    /// Ab wann diese Person den Verlauf sieht. `None` heisst: von Anfang an.
    pub sieht_ab: Option<DateTime<Utc>>,
    /// Langsamer Modus: wann diese Person zuletzt geschrieben hat (0037).
    pub zuletzt_gesendet: Option<DateTime<Utc>>,
    /// Angeheftet seit – die Reihenfolge der angehefteten Chats (0039).
    pub pinned_at: Option<DateTime<Utc>>,
    pub marked_unread: bool,
    /// „Chat leeren (für mich)“ bis hierhin; `sieht_ab` ist mitgezogen.
    pub cleared_until: Option<DateTime<Utc>>,
    /// Die Grenze vor dem Leeren – sie sehen die anderen Mitglieder.
    pub sieht_ab_vor_leeren: Option<DateTime<Utc>>,
    /// „Direktchat löschen (für mich)“: aus der Liste, bis Neues kommt.
    pub ausgeblendet: bool,
    /// `alle`, `erwaehnungen` oder `aus`.
    pub notify_level: String,
    pub notify_preview: bool,
    /// Persönliches je Chat (Hintergrund).
    pub settings: serde_json::Value,
}

#[derive(Debug, Clone, FromRow)]
pub struct MessageRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub sender_id: Option<Uuid>,
    pub r#type: String,
    pub body: Option<String>,
    pub reply_to_id: Option<Uuid>,
    pub metadata: Value,
    pub client_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub edited_at: Option<DateTime<Utc>>,
    pub deleted_at: Option<DateTime<Utc>>,
    /// Selbstlöschende Nachrichten (Migration 0045): danach räumt der Dienst
    /// sie weg. `default`, damit Abfragen mit eigener Spaltenliste weiter passen.
    #[sqlx(default)]
    pub expires_at: Option<DateTime<Utc>>,
    /// Antwortstrang (Migration 0106): die Wurzel, zu der diese Antwort gehört.
    #[sqlx(default)]
    pub strang_id: Option<Uuid>,
    /// `false`: nur im Strang, nicht im Hauptverlauf. `Option`, damit eine
    /// Abfrage mit eigener Spaltenliste (ohne die Spalte) nicht „nur im
    /// Strang“ meldet – siehe [`MessageRow::im_verlauf`].
    #[sqlx(default, rename = "im_verlauf")]
    pub im_verlauf_spalte: Option<bool>,
}

impl MessageRow {
    /// Steht die Nachricht im Hauptverlauf? Ohne Angabe: ja.
    pub fn im_verlauf(&self) -> bool {
        self.im_verlauf_spalte.unwrap_or(true)
    }

    /// Eine Antwort, die nur im Strang steht.
    pub fn nur_im_strang(&self) -> bool {
        self.strang_id.is_some() && !self.im_verlauf()
    }
}

#[derive(Debug, Clone, FromRow)]
pub struct AttachmentRow {
    pub id: Uuid,
    pub message_id: Option<Uuid>,
    pub uploader_id: Option<Uuid>,
    pub kind: String,
    pub mime: String,
    pub size: i64,
    pub file_name: Option<String>,
    pub storage_key: String,
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub duration_ms: Option<i32>,
    pub waveform: Option<Value>,
    pub preview_data_url: Option<String>,
    pub status: String,
    pub created_at: DateTime<Utc>,
    /// `lokal` | `wandert` | `fern` – siehe Migration 0018.
    pub ablage: String,
    /// `niedrig` | `normal` | `hoch` – wie ungern diese Datei ausgelagert wird.
    pub prioritaet: String,
    pub ausgelagert_at: Option<DateTime<Utc>>,
    /// Bei einer weitergegebenen Datei: das Original. Siehe Migration 0020.
    pub quelle_id: Option<Uuid>,
    /// Wem das Bild gehört – über alle Fassungen hinweg (Migration 0066).
    #[sqlx(default)]
    pub besitzer_id: Option<Uuid>,
    /// Öffnet diese Fassung ihren Chat? `false` = blosser Verweis eines
    /// anderen auf ein fremdes Bild (Migration 0066).
    #[sqlx(default)]
    pub gewaehrt: bool,
    /// Die Freigabe dieser Fassung in ihrem Chat ist zurückgezogen (0090).
    #[sqlx(default)]
    pub zurueckgezogen_at: Option<DateTime<Utc>>,
    /// Zählt mit, wenn der Inhalt in der App bearbeitet wurde (0132).
    #[sqlx(default)]
    pub fassung: i32,
    /// Eine bearbeitete Fassung: aus welcher Datei sie entstand (0113).
    #[sqlx(default)]
    pub bearbeitet_aus: Option<Uuid>,
}

#[derive(Debug, Clone, FromRow)]
pub struct ReactionRow {
    pub message_id: Uuid,
    pub user_id: Uuid,
    pub emoji: String,
}

#[derive(Debug, Clone, FromRow)]
pub struct StickerPackRow {
    pub id: Uuid,
    pub owner_id: Option<Uuid>,
    pub name: String,
    pub cover_sticker_id: Option<Uuid>,
    pub is_public: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, FromRow)]
pub struct StickerRow {
    pub id: Uuid,
    pub pack_id: Uuid,
    pub attachment_id: Uuid,
    /// Optionale Tonspur – siehe Migration 0022.
    pub ton_attachment_id: Option<Uuid>,
    /// Ihre Laenge, absichtlich doppelt gehalten (spart der Tastatur einen Verbund).
    pub ton_dauer_ms: Option<i32>,
    pub emoji: Option<String>,
    pub width: i32,
    pub height: i32,
    pub position: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, FromRow)]
pub struct PollRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub message_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub kind: String,
    pub question: String,
    pub description: Option<String>,
    pub multiple: bool,
    pub anonymous: bool,
    pub allow_add_options: bool,
    pub closes_at: Option<DateTime<Utc>>,
    pub closed_at: Option<DateTime<Utc>>,
    pub created_event_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    /// Quiz-Umfrage (Migration 0047).
    #[sqlx(default)]
    pub quiz: bool,
    #[sqlx(default)]
    pub erklaerung: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
pub struct PollOptionRow {
    pub id: Uuid,
    pub poll_id: Uuid,
    pub label: Option<String>,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    pub position: i32,
    pub created_by: Option<Uuid>,
    /// Im Quiz: eine richtige Antwort (Migration 0047).
    #[sqlx(default)]
    pub richtig: bool,
}

#[derive(Debug, Clone, FromRow)]
pub struct PollVoteRow {
    pub poll_id: Uuid,
    pub option_id: Uuid,
    pub user_id: Uuid,
    pub value: String,
    pub voted_at: DateTime<Utc>,
}

#[derive(Debug, Clone, FromRow)]
pub struct CalendarEventRow {
    pub id: Uuid,
    pub conversation_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub message_id: Option<Uuid>,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub all_day: bool,
    pub rrule: Option<String>,
    /// IANA-Zone, in deren Wanduhrzeit `rrule` läuft (`migrations/0072_termin_zeitzone.sql`).
    pub zeitzone: String,
    pub color: Option<String>,
    pub reminder_minutes: Value,
    pub source_poll_id: Option<Uuid>,
    /// `planning`, `confirmed` oder `cancelled` (`migrations/0005_events.sql`).
    pub status: String,
    /// Die Umfrage, mit der der Zeitpunkt gefunden wird.
    pub poll_id: Option<Uuid>,
    /// Die Sammlung mit den Dateien zu diesem Termin.
    pub collection_id: Option<Uuid>,
    /// Zählt jede Änderung hoch, auch Zu- und Absagen (`migrations/0023_einladen.sql`).
    pub stand: i64,
    /// Wiederholungsschutz beim Anlegen: derselbe Schlüssel, derselbe Termin.
    pub client_id: Option<String>,
    /// Stunden bis zur ersten Erinnerung an Ausstehende und zwischen den
    /// folgenden. Leer: aus (`migrations/0024_erinnern.sql`).
    pub erinnern_nach_std: Option<i32>,
    /// Wie oft höchstens je Person; leer bei eingeschaltetem Erinnern heisst
    /// „bis zum Termin“ (der Server deckelt auch das).
    pub erinnern_anzahl: Option<i16>,
    /// Seit wann die Einstellung gilt – der Anker der Uhr.
    pub erinnern_seit: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, FromRow)]
pub struct EventAttendeeRow {
    pub event_id: Uuid,
    pub user_id: Uuid,
    pub status: String,
    pub responded_at: Option<DateTime<Utc>>,
    /// Wann diese Person eingeladen wurde – Bezugspunkt fürs Erinnern.
    pub eingeladen_am: DateTime<Utc>,
}

/// Wo ein Termin als Karte steht (`migrations/0023_einladen.sql`).
///
/// `art` ist `gruppe` (Karte im Gruppenchat) oder `einzel` (Karte im
/// Einzelchat zwischen Ersteller und `user_id`). `message_id` ist leer, solange
/// die Nachricht noch nicht angelegt ist.
#[derive(Debug, Clone, FromRow)]
pub struct EventPlacementRow {
    pub id: Uuid,
    pub event_id: Uuid,
    pub conversation_id: Uuid,
    pub message_id: Option<Uuid>,
    pub art: String,
    pub user_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, FromRow)]
pub struct GameSessionRow {
    pub id: Uuid,
    /// Leer bei einer Übung ohne Chat (Pressen gegen den Spiegel).
    pub conversation_id: Option<Uuid>,
    pub message_id: Option<Uuid>,
    pub game_key: String,
    pub status: String,
    pub state: Value,
    pub players: Value,
    pub turn_user_id: Option<Uuid>,
    pub winner_user_ids: Value,
    pub version: i32,
    pub created_by: Option<Uuid>,
    /// Nur bei einer Übung ohne Chat: wem sie gehört (sonst darf sie niemand sehen).
    pub besitzer_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Reads a `jsonb` array of integers (reminder minutes).
pub fn json_to_i32_vec(value: &Value) -> Vec<i32> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_i64().map(|number| number as i32))
                .collect()
        })
        .unwrap_or_default()
}

/// Reads a `jsonb` array of floats (voice message waveform).
pub fn json_to_f32_vec(value: &Value) -> Vec<f32> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_f64().map(|number| number as f32))
                .collect()
        })
        .unwrap_or_default()
}

pub fn json_to_uuid_vec(value: &Value) -> Vec<Uuid> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str())
                .filter_map(|item| Uuid::parse_str(item).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// Ein Ordner in „Dateien & Sammlungen“ (`migrations/0004_collections.sql`).
#[derive(Debug, Clone, FromRow)]
pub struct CollectionRow {
    pub id: Uuid,
    pub parent_id: Option<Uuid>,
    pub conversation_id: Option<Uuid>,
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    pub member_level: String,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
    /// `normal`, `chat` (die Sammlung eines Chats) oder `eigene` („Meine
    /// Uploads“) – Migration 0074.
    pub art: String,
}

/// Eine Datei in einer Sammlung.
#[derive(Debug, Clone, FromRow)]
pub struct CollectionItemRow {
    pub id: Uuid,
    pub collection_id: Uuid,
    pub attachment_id: Uuid,
    pub added_by: Option<Uuid>,
    pub title: Option<String>,
    pub note: Option<String>,
    pub message_id: Option<Uuid>,
    pub sort_key: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
    /// Gilt für alle in der Sammlung (Migration 0068), sonst nur für die beim
    /// Ablegen festgehaltenen Personen.
    pub freigegeben: bool,
}

/// Ein ausdrücklich vergebenes Recht an einer Sammlung oder einer Datei.
#[derive(Debug, Clone, FromRow)]
pub struct CollectionGrantRow {
    pub id: Uuid,
    pub collection_id: Option<Uuid>,
    pub item_id: Option<Uuid>,
    pub user_id: Option<Uuid>,
    pub conversation_id: Option<Uuid>,
    pub level: String,
    pub granted_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

/// Wo eine Umfrage überall auftaucht (`migrations/0005_events.sql`).
#[derive(Debug, Clone, FromRow)]
pub struct PollPlacementRow {
    pub id: Uuid,
    pub poll_id: Uuid,
    pub conversation_id: Uuid,
    pub message_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

/// Eine Notiz an einem Termin, mit eigenen Änderungsrechten.
#[derive(Debug, Clone, FromRow)]
pub struct EventNoteRow {
    pub id: Uuid,
    pub event_id: Uuid,
    pub author_id: Option<Uuid>,
    pub title: Option<String>,
    pub body: String,
    /// `note` oder `list`. Frueher wurde das an der Punktzahl abgelesen –
    /// eine leere Liste war damit nicht von einer Textnotiz zu unterscheiden.
    pub kind: String,
    pub edit_scope: String,
    /// Wer Punkte hinzufuegen darf, und wer abhaken darf. Bei einer Liste
    /// sind das drei verschiedene Fragen – siehe Migration 0010.
    pub add_scope: String,
    pub check_scope: String,
    pub position: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Ein Punkt in einer Notizliste.
#[derive(Debug, Clone, FromRow)]
pub struct EventNoteItemRow {
    pub id: Uuid,
    pub note_id: Uuid,
    pub text: String,
    pub position: i32,
    /// Wie viele muessen abhaken. 0 heisst: niemand muss.
    pub required_checks: i32,
    /// Schlaegt die Zahl: alle Eingeladenen, auch die von morgen.
    pub required_all: bool,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Ein Dokument an einem Termin.
#[derive(Debug, Clone, FromRow)]
pub struct EventAttachmentRow {
    pub id: Uuid,
    pub event_id: Uuid,
    pub attachment_id: Uuid,
    pub added_by: Option<Uuid>,
    pub title: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// Eine Ausgabe (`migrations/0006_expenses.sql`).
#[derive(Debug, Clone, FromRow)]
pub struct ExpenseRow {
    pub id: Uuid,
    pub conversation_id: Option<Uuid>,
    pub event_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub title: String,
    pub note: Option<String>,
    pub amount_cents: i64,
    pub currency: String,
    pub paid_by: Option<Uuid>,
    pub spent_at: DateTime<Utc>,
    pub visibility: String,
    pub settled_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, FromRow)]
pub struct ExpenseShareRow {
    pub expense_id: Uuid,
    pub user_id: Uuid,
    pub amount_cents: i64,
    pub settled_at: Option<DateTime<Utc>>,
    /// Wer abgehakt hat. Der Schuldner selbst meldet, der Auslegende
    /// bestaetigt - das ist nicht dasselbe und soll unterscheidbar bleiben.
    pub settled_by: Option<Uuid>,
    /// Gegenzeichnung der anderen Seite. Erst damit ist der Anteil
    /// abgeschlossen.
    pub confirmed_at: Option<DateTime<Utc>>,
    pub confirmed_by: Option<Uuid>,
}

/// Wie jemandem Geld zurueckgegeben werden kann.
#[derive(Debug, Clone, FromRow)]
pub struct PaymentProfileRow {
    pub user_id: Uuid,
    pub paypal_me: Option<String>,
    pub iban: Option<String>,
    pub bic: Option<String>,
    pub account_holder: Option<String>,
    pub note: Option<String>,
    pub updated_at: DateTime<Utc>,
}
