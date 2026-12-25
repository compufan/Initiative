//! API payloads. Field names are camelCase to match the PWA's TypeScript types
//! in `packages/shared` – that package mirrors this file for the client.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use uuid::Uuid;

/// `nextCursor` in camelCase wie alles andere – hier fehlte die Angabe, und
/// der Client (`nextCursor`) sah nie einen Zeiger: Ältere Nachrichten liessen
/// sich nicht nachladen, und ein Sprung zu einem alten Zitat endete am Rand.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListResult<T> {
    pub items: Vec<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<Option<String>>,
}

impl<T> ListResult<T> {
    pub fn new(items: Vec<T>) -> Self {
        Self {
            items,
            next_cursor: None,
        }
    }

    pub fn paged(items: Vec<T>, next_cursor: Option<String>) -> Self {
        Self {
            items,
            next_cursor: Some(next_cursor),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserDto {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub bio: Option<String>,
    pub accent: String,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    /// Geburtstag (`MM-TT`) – nur für Kontakte sichtbar, siehe
    /// `privatsphaere::maskieren`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geburtstag: Option<String>,
    /// Spitzname aus dem Profil – nach `privacy.spitzname` gefiltert.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spitzname: Option<String>,
    /// „Im Urlaub bis 3.1.“ – nur solange die Abwesenheit läuft.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub abwesenheit: Option<AbwesenheitDto>,
}

/// Die öffentliche Seite einer Abwesenheit (ohne automatische Antwort).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AbwesenheitDto {
    pub bis: DateTime<Utc>,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfUserDto {
    #[serde(flatten)]
    pub user: UserDto,
    pub calendar_token: String,
    pub settings: Value,
    pub sprache: Option<String>,
    pub sprache_geraet: String,
    /// Nur für das eigene Konto – nie in `UserDto`.
    pub email: Option<String>,
    pub email_bestaetigt: bool,
    pub email_neu: Option<String>,
    pub email_erinnern_ab: Option<chrono::DateTime<chrono::Utc>>,
    /// Ob die App jetzt nach der Adresse fragen soll: keine hinterlegt, die
    /// Instanz verlangt eine (`mail.pflicht`), und „später“ ist vorbei.
    pub email_nachfragen: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthSession {
    /// Die Kette der Erneuerungs-Tokens – für den Medien-Keks, nicht für den
    /// Client (der findet sie im Zugriffstoken).
    #[serde(skip)]
    pub sitzung: Uuid,
    pub access_token: String,
    pub expires_in: i64,
    /// Fehlt, wenn der Client die Sitzung über den Keks führt (Kopf
    /// `X-Initiative-Sitzung`) und der Keks gesetzt werden konnte – dann
    /// soll kein Skript der Seite den Token je zu sehen bekommen. Ältere
    /// Clients ohne den Kopf bekommen ihn wie bisher (Übergangszeit).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    pub user: SelfUserDto,
    /// Wann das Passwort zuletzt über einen Admin-Code zurückgesetzt wurde –
    /// nur bei der ersten Anmeldung danach (`passwort_code::hinweis_abholen`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passwort_hinweis: Option<chrono::DateTime<chrono::Utc>>,
    /// Die Instanz, für die das Zugriffstoken gilt – nur mit `INSTANZEN=an`
    /// (`{ id, slug, name }`). Die App wechselt dorthin, wenn sie in einer
    /// anderen war.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instanz: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDto {
    pub id: Uuid,
    pub kind: String,
    pub mime: String,
    pub size: i64,
    pub file_name: Option<String>,
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub duration_ms: Option<i32>,
    pub waveform: Option<Vec<f32>>,
    pub preview_data_url: Option<String>,
    pub url: String,
    pub status: String,
    /**
     * `niedrig` | `normal` | `hoch` – wie ungern diese Datei ausgelagert wird.
     *
     * Steht am Anhang und nicht am Sammlungseintrag, obwohl man sie in einer
     * Sammlung einstellt: Es gibt die Datei nur einmal. Läge sie in zwei
     * Sammlungen mit verschiedener Priorität, müsste der Server entscheiden,
     * welche gilt – und was er auch entschiede, für eine der beiden Seiten
     * wäre es falsch.
     */
    pub prioritaet: String,
    /**
     * `lokal` | `wandert` | `fern` – wo die Bytes liegen.
     *
     * Die Oberfläche braucht das für einen einzigen, aber wichtigen Satz:
     * „liegt auf dem grossen Speicher, das dauert einen Moment länger". Ohne
     * ihn wirkt eine ausgelagerte Datei einfach nur langsam, und langsam ohne
     * Grund liest sich als kaputt.
     */
    pub ablage: String,
    pub created_at: DateTime<Utc>,
    /// Ein Verweis auf ein fremdes Bild (nicht vom Besitzer eingestellt).
    /// Dann hängt, was jemand sieht, von seinem eigenen Zugriff ab.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub verweis: bool,
    /// Der Betrachter hat keinen Zugriff: keine Vorschau, kein Name.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub freigabe_fehlt: bool,
    /// Für den Hinweis „nur für Mitglieder der Sammlung „X““.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sammlung_name: Option<String>,
    /// Die Besitzerin hat die Freigabe zurückgenommen (in diesem Chat, durch
    /// Sperre oder für diese Person – Migration 0090). Steht bei der
    /// Besitzerin an einer zurückgezogenen Fassung, bei allen anderen an der
    /// geschwärzten.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub zurueckgezogen: bool,
    /// Wem die Datei gehört – damit die Besitzerin „Wo ist diese Datei?“
    /// findet. Fehlt an geschwärzten Fassungen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub besitzer_id: Option<Uuid>,
    /// Eine bearbeitete Fassung: die Datei, aus der sie entstand (0113).
    /// Wie sie heisst und ob man sie sieht, sagt `/media/{id}/bearbeitung`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bearbeitet_aus: Option<Uuid>,
    /// Nur in der Sammlung eines Chats, nur an bearbeiteten Fassungen: im
    /// Chat geteilt (`true`) oder bisher nur bei der Bearbeiterin (`false`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub im_chat_geteilt: Option<bool>,
    /// Nur in „Bearbeitete Dateien“: die Gruppe (Ausgangsdatei am Anfang der
    /// Kette) und die Rolle darin – `quelle` oder `version`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bearbeitung_gruppe: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bearbeitung_rolle: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReactionDto {
    pub emoji: String,
    pub user_ids: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSnippet {
    pub id: Uuid,
    pub sender_id: Option<Uuid>,
    pub r#type: String,
    pub body: Option<String>,
    pub attachment_kind: Option<String>,
    pub deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDto {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub sender_id: Option<Uuid>,
    pub r#type: String,
    pub body: Option<String>,
    pub attachments: Vec<AttachmentDto>,
    pub reply_to_id: Option<Uuid>,
    pub reply_to: Option<MessageSnippet>,
    pub metadata: Value,
    pub reactions: Vec<ReactionDto>,
    pub client_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub edited_at: Option<DateTime<Utc>>,
    pub deleted_at: Option<DateTime<Utc>>,
    /// Selbstlöschend: Ab hier ist die Nachricht fort (der Client entfernt sie
    /// selbst, der Server räumt sie kurz danach weg).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<DateTime<Utc>>,
    /// Entities embedded by feature modules (see `services::expanders`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poll: Option<PollDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<CalendarEventDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game: Option<GameSessionDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sticker: Option<StickerDto>,
    /// Antwort in einem Strang: die Wurzel (siehe Migration 0106).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strang_id: Option<Uuid>,
    /// `false`: nur im Strang. Fehlt bei allem, was im Verlauf steht.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub nur_im_strang: bool,
    /// An einer Wurzel: Antworten, letzte Antwort, die letzten Antwortenden.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strang: Option<StrangDto>,
}

/// Was an der Wurzel eines Strangs steht – für alle Betrachter gleich.
/// Ungelesenes und „folge ich?“ hängen an der Person und kommen gesondert
/// (`GET /conversations/{id}/straenge`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StrangDto {
    pub antworten: i64,
    pub zuletzt_at: Option<DateTime<Utc>>,
    /// Die zuletzt Antwortenden, neueste zuerst, höchstens drei.
    pub teilnehmer: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMemberDto {
    pub user_id: Uuid,
    pub role: String,
    pub joined_at: DateTime<Utc>,
    pub nickname: Option<String>,
    /// Beiname in diesem Chat (z. B. „die Schnelle“).
    pub beiname: Option<String>,
    /// Titel in diesem Chat – ein kleines Abzeichen am Namen.
    pub titel: Option<String>,
    pub last_read_message_id: Option<Uuid>,
    /// Ab wann dieses Mitglied den Verlauf sieht; `None` heisst „von Anfang
    /// an". Steht für **alle** Mitglieder da, nicht nur für den Betrachter:
    /// Wer über einen Antrag abstimmen soll, muss sehen dürfen, wer heute
    /// innerhalb der Grenze steht und wer nicht. Aus `joined_at` allein liesse
    /// sich das nicht ableiten – nach einer Freigabe bleibt der Beitritt spät
    /// und die Grenze fällt trotzdem.
    pub sieht_ab: Option<DateTime<Utc>>,
    pub user: UserDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationDto {
    pub id: Uuid,
    pub r#type: String,
    pub title: Option<String>,
    pub avatar_url: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub members: Vec<ConversationMemberDto>,
    pub last_message: Option<MessageDto>,
    pub unread_count: i64,
    /// Ob vor der Grenze des Betrachters noch Nachrichten liegen, die er nicht
    /// sieht. Nur dann ist ein Antrag auf den Verlauf sinnvoll – `sieht_ab`
    /// allein steht auch beim Gründer, der nichts zu beantragen hat.
    pub verdeckter_verlauf: bool,
    pub muted_until: Option<DateTime<Utc>>,
    pub archived: bool,
    /// Beschreibung der Gruppe.
    pub description: Option<String>,
    /// Schalter der Gruppe – im Direktchat immer die Voreinstellung.
    pub settings: GruppenEinstellungen,
    /// Angeheftet seit; `None` heisst nicht angeheftet. Je Betrachter.
    pub pinned_at: Option<DateTime<Utc>>,
    /// „Als ungelesen markiert“ – ein Punkt in der Liste. Je Betrachter.
    pub marked_unread: bool,
    /// Bis hierhin geleert (für mich). Je Betrachter.
    pub cleared_until: Option<DateTime<Utc>>,
    /// Mitteilungen in diesem Chat: `alle`, `erwaehnungen` oder `aus`.
    pub notify_level: String,
    /// Ob Mitteilungen dieses Chats den Text zeigen.
    pub notify_preview: bool,
    /// Hintergrund dieses Chats als Vorlage (Kennung aus einer kleinen festen
    /// Auswahl, siehe `HINTERGRUENDE`) – für alle im Chat gleich. Ohne Vorlage
    /// und ohne Bild gilt das Hintergrundbild der Verwaltung (Migration 0111).
    pub hintergrund: Option<String>,
    /// Eigenes Hintergrundbild des Chats – schliesst eine Vorlage aus.
    pub hintergrund_bild: Option<HintergrundBildDto>,
    /// Selbstlöschende Nachrichten: Lebensdauer neuer Nachrichten in
    /// Sekunden; `None` heisst aus. Gilt für alle Mitglieder gleich.
    pub selbstloeschen_s: Option<i32>,
    /// Wie viele ungelesene Nachrichten mich erwähnen (auch „@alle“) – für das
    /// „@“ in der Chatliste. Je Betrachter.
    pub ungelesene_erwaehnungen: i64,
}

/// Das eigene Hintergrundbild eines Chats (Migration 0111).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HintergrundBildDto {
    pub anhang_id: Uuid,
    /// Ausgeliefert wie jeder Anhang – nur für die Mitglieder des Chats.
    pub url: String,
    /// Wie stark das Bild für die Lesbarkeit abgedunkelt wird, 0–80 Prozent.
    pub abdunkeln: i16,
}

/// Die Schalter einer Gruppe, gespeichert in `conversations.settings`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GruppenEinstellungen {
    /// Nur Admins (und der Besitzer) dürfen schreiben.
    #[serde(default)]
    pub nur_admins_senden: bool,
    /// Nur Admins dürfen Titel, Bild und Beschreibung ändern. Voreinstellung
    /// `true`: So war es vor diesem Schalter, und eine bestehende Gruppe soll
    /// sich nicht still öffnen.
    #[serde(default = "wahr")]
    pub nur_admins_info: bool,
    /// Langsamer Modus: Sekunden zwischen zwei Nachrichten je Mitglied; 0 aus.
    #[serde(default)]
    pub langsamer_modus: u32,
}

fn wahr() -> bool {
    true
}

impl Default for GruppenEinstellungen {
    fn default() -> Self {
        Self {
            nur_admins_senden: false,
            nur_admins_info: true,
            langsamer_modus: 0,
        }
    }
}

impl GruppenEinstellungen {
    /// Liest die gespeicherten Schalter; Unbekanntes oder Kaputtes gilt als
    /// Voreinstellung, damit ein Datenfehler niemandem Rechte gibt oder nimmt.
    pub fn aus(wert: &Value) -> Self {
        serde_json::from_value(wert.clone()).unwrap_or_default()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerDto {
    pub id: Uuid,
    pub pack_id: Uuid,
    pub pack_name: String,
    pub url: String,
    /// Adresse der Tonspur, falls der Sticker eine hat.
    pub ton_url: Option<String>,
    pub ton_dauer_ms: Option<i32>,
    pub emoji: Option<String>,
    pub width: i32,
    pub height: i32,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerPackDto {
    pub id: Uuid,
    pub name: String,
    pub owner_id: Option<Uuid>,
    pub cover_url: Option<String>,
    pub is_public: bool,
    pub installed: bool,
    pub sticker_count: usize,
    pub stickers: Vec<StickerDto>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollOptionDto {
    pub id: Uuid,
    pub label: String,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    pub position: i32,
    pub created_by: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollVoteDto {
    pub option_id: Uuid,
    pub user_id: Uuid,
    pub value: String,
    pub voted_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OptionTally {
    pub yes: i64,
    pub maybe: i64,
    pub no: i64,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollDto {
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
    pub options: Vec<PollOptionDto>,
    pub votes: Vec<PollVoteDto>,
    pub tally: HashMap<Uuid, OptionTally>,
    pub voter_count: usize,
    pub my_votes: Vec<PollVoteDto>,
    pub created_event_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    /// Quiz-Umfrage: Es gibt richtige Antworten.
    pub quiz: bool,
    /// Die Auflösung – nur für den, der abgestimmt hat, die Erstellerin und
    /// nach dem Ende. Sonst `None`: Vorher zu sehen, was richtig ist, machte
    /// aus dem Quiz ein Abschreiben.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aufloesung: Option<QuizAufloesung>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizAufloesung {
    pub richtig: Vec<Uuid>,
    pub erklaerung: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventAttendeeDto {
    pub user_id: Uuid,
    pub status: String,
    pub responded_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventDto {
    pub id: Uuid,
    pub conversation_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub all_day: bool,
    pub rrule: Option<String>,
    /// IANA-Zone, in deren Wanduhrzeit die Wiederholung läuft (`Europe/Berlin`).
    pub zeitzone: String,
    pub color: Option<String>,
    pub source_poll_id: Option<Uuid>,
    /// `planning` (Zeitpunkt wird noch abgestimmt), `confirmed` oder `cancelled`.
    pub status: String,
    /// Die laufende Terminfindung, solange `status` = `planning`.
    pub poll_id: Option<Uuid>,
    /// Die Sammlung mit den Dateien zu diesem Termin.
    pub collection_id: Option<Uuid>,
    pub attendees: Vec<EventAttendeeDto>,
    pub reminder_minutes: Vec<i32>,
    /// Zählt jede Änderung hoch, auch Zu- und Absagen. Wer zwei Fassungen
    /// desselben Termins hat, nimmt die mit dem höheren Stand: Rundrufe können
    /// einander überholen.
    pub stand: i64,
    /// Ob und wie an ausstehende Antworten erinnert wird; `null`: gar nicht.
    /// Alle Teilnehmer sehen es – wer erinnert wird, soll wissen, dass und wie
    /// oft. Wie oft jemand schon erinnert wurde, steht hier **nicht**
    /// (`ErinnernStandDto`, nur für den Ersteller).
    pub erinnern: Option<ErinnernDto>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Die Erinnerungs-Einstellung eines Termins.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErinnernDto {
    /// Stunden bis zur ersten Erinnerung und zwischen allen weiteren.
    pub nach_stunden: i32,
    /// Wie oft höchstens je Person; `null`: „bis zum Termin“ (höchstens zehn).
    pub anzahl: Option<i32>,
}

/// Wie weit das Erinnern eines Termins ist – nur für den Ersteller.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErinnernStandDto {
    /// Ob der Termin überhaupt erinnert.
    pub aktiv: bool,
    /// Die wirksame Obergrenze je Person (1 bis 10); 0, solange nicht aktiv.
    pub hoechstens: i32,
    /// Die noch Ausstehenden, die erinnert werden können.
    pub personen: Vec<ErinnerterDto>,
    /// Ausstehende, die **nicht** erinnert werden können: Ihnen wurde keine
    /// Einzelkarte zugestellt, oder einer der beiden hat den Einzelchat verlassen.
    pub ohne_einzelchat: Vec<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErinnerterDto {
    pub user_id: Uuid,
    /// Wie viele Erinnerungen als Nachricht angekommen sind.
    pub gesendet: i64,
    pub zuletzt_am: Option<DateTime<Utc>>,
}

/// Die Antwort auf Anlegen und Ändern eines Termins mit ausdrücklicher
/// Zustellung: der Termin selbst, dazu was daraus geworden ist.
///
/// Der Termin steht auf oberster Ebene (`flatten`), damit ältere App-Stände
/// dieselbe Antwort lesen wie bisher und den Rest ignorieren.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminAntwort {
    #[serde(flatten)]
    pub termin: CalendarEventDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zustellung: Option<ZustellungDto>,
}

/// Was aus einer Einladung geworden ist.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZustellungDto {
    /// Die Gruppenchats, in denen jetzt eine Karte steht.
    pub gruppen: Vec<GruppenKarteDto>,
    /// Karten in Einzelchats – ohne die schon früher zugestellten.
    pub einzelchats: i64,
    /// Davon Einzelchats, die dafür neu angelegt wurden.
    pub neue_einzelchats: i64,
    /// Gewünschte Gruppenchats, in denen nicht alle Mitglieder eingeladen sind.
    pub ausgelassen: Vec<AusgelassenDto>,
    /// Karten, die (noch) nicht zugestellt sind. `…/zustellung/nachliefern` holt sie nach.
    pub ausstehend: i64,
    /// Personen, die eine Benachrichtigung bekommen.
    pub benachrichtigt: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GruppenKarteDto {
    pub conversation_id: Uuid,
    /// Leer, solange die Nachricht noch nicht angelegt ist.
    pub nachricht_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AusgelassenDto {
    pub conversation_id: Uuid,
    /// Wer im Gruppenchat nicht eingeladen ist – höchstens fünf.
    pub fehlend: Vec<Uuid>,
}

/// Wo ein Termin steht: Grundlage für den Editor beim Bearbeiten.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZustellungStandDto {
    pub gruppen: Vec<GruppenKarteDto>,
    /// Wer schon eine Karte im Einzelchat hat.
    pub einzel_nutzer_ids: Vec<Uuid>,
    pub ausstehend: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePlayerDto {
    pub user_id: Uuid,
    pub seat: i32,
    pub joined_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSessionDto {
    pub id: Uuid,
    /// Leer bei einer Übung ohne Chat (Pressen gegen den Spiegel).
    pub conversation_id: Option<Uuid>,
    pub message_id: Option<Uuid>,
    pub game_key: String,
    pub status: String,
    pub players: Vec<GamePlayerDto>,
    pub state: Value,
    pub turn_user_id: Option<Uuid>,
    pub winner_user_ids: Vec<Uuid>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
    /// Uhr des Servers beim Ausliefern: Echtzeitspiele (Pressen) messen den
    /// gemeinsamen Beginn daran und schätzen daraus die Abweichung der eigenen Uhr.
    pub server_time: DateTime<Utc>,
    /// Pressen: die Strichmännchen der Spielenden (Benutzer-Kennung → Figur),
    /// wie sie sie in ihrem Konto eingestellt haben. Fehlt bei anderen Spielen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub figuren: Option<serde_json::Map<String, Value>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfoDto {
    pub key: String,
    pub name: String,
    pub description: String,
    pub emoji: String,
    pub min_players: usize,
    pub max_players: usize,
}

/// Payload delivered to the service worker. Keep it small (< 4 KB).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushPayload {
    pub title: String,
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<Uuid>,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionDto {
    pub id: Uuid,
    pub parent_id: Option<Uuid>,
    pub conversation_id: Option<Uuid>,
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    /// Was jemand darf, der im zugehörigen Chat ist: `none`, `view` oder `edit`.
    pub member_level: String,
    pub created_by: Option<Uuid>,
    /// Was **die abfragende Person** hier darf – die App richtet sich danach.
    pub my_level: String,
    /// Wie viele Dateien direkt darin liegen (ohne Unterordner).
    pub item_count: i64,
    /// `normal`, `chat` (die Sammlung eines Chats, Inhalt = Dateien des Chats)
    /// oder `eigene` („Meine Uploads“). Die beiden letzten lassen sich weder
    /// umbenennen noch löschen noch teilen.
    pub art: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionItemDto {
    pub id: Uuid,
    pub collection_id: Uuid,
    pub added_by: Option<Uuid>,
    pub title: Option<String>,
    pub note: Option<String>,
    /// Aus welcher Nachricht die Datei kam – für den Sprung zurück in den Chat.
    pub message_id: Option<Uuid>,
    pub sort_key: i32,
    pub my_level: String,
    pub attachment: AttachmentDto,
    /// Gilt der Eintrag für alle in der Sammlung? Sonst kann der Besitzer des
    /// Bildes ihn freigeben.
    pub freigegeben: bool,
    /// Wem das Bild gehört – nur er kann einen Eintrag freigeben.
    pub besitzer_id: Option<Uuid>,
    /// `eintrag` (abgelegt, lässt sich herausnehmen), `chat` (im Chat
    /// geschickt – kommt und geht mit der Nachricht) oder `eigene` (selbst
    /// hochgeladen). Bei den beiden letzten ist `id` die Kennung des Anhangs.
    pub herkunft: &'static str,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionGrantDto {
    pub id: Uuid,
    pub collection_id: Option<Uuid>,
    pub item_id: Option<Uuid>,
    pub user_id: Option<Uuid>,
    pub conversation_id: Option<Uuid>,
    pub level: String,
    pub granted_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

/// Ein Punkt in einer Notizliste.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventNoteItemDto {
    pub id: Uuid,
    pub text: String,
    pub position: i32,
    /// Wie viele müssen abhaken. 0 heisst: niemand muss.
    pub required_checks: i32,
    /// Wenn wahr, schlägt das die Zahl: alle Eingeladenen.
    pub required_all: bool,
    /// Namentlich Zugewiesene. Sind welche eingetragen, schlagen sie beides:
    /// Der Punkt ist erledigt, wenn genau diese abgehakt haben.
    pub assignee_ids: Vec<Uuid>,
    /// Wie viele es tatsächlich getan haben, und wer.
    pub checked_by: Vec<Uuid>,
    /// Ob **ich** abgehakt habe.
    pub checked_by_me: bool,
    /// Wie viele es sein müssten – „alle“ ist hier schon aufgelöst.
    pub needed: i32,
    /// Ob dieser Punkt erledigt ist.
    pub done: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventNoteDto {
    pub id: Uuid,
    pub event_id: Uuid,
    pub author_id: Option<Uuid>,
    pub title: Option<String>,
    pub body: String,
    /// `note` oder `list`. Bestimmt, was die App anbietet: Eine Textnotiz
    /// bekommt kein „Punkt hinzufügen“ und keine Regler für Rechte, die bei
    /// ihr ohnehin ohne Wirkung wären.
    pub kind: String,
    /// `author`, `members` oder `listed` – wer sie ändern darf.
    pub edit_scope: String,
    /// Wer Punkte hinzufügen darf (`author`, `members`, `listed`).
    pub add_scope: String,
    /// Wer abhaken darf – zusätzlich `nobody` für eine Liste zum Nachlesen.
    pub check_scope: String,
    /// Bei `listed`: wer namentlich darf. Je Recht eine eigene Liste.
    pub editor_ids: Vec<Uuid>,
    pub adder_ids: Vec<Uuid>,
    pub checker_ids: Vec<Uuid>,
    /// Ob **ich** darf – die App richtet sich danach, statt die Regeln
    /// nachzubauen. Zwei Auslegungen derselben Regel wären zwei
    /// Gelegenheiten, sie unterschiedlich falsch zu treffen.
    pub can_edit: bool,
    pub can_add: bool,
    pub can_check: bool,
    /// Die Punkte der Liste. Leer heisst: eine gewöhnliche Textnotiz.
    pub items: Vec<EventNoteItemDto>,
    pub position: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventAttachmentDto {
    pub id: Uuid,
    pub event_id: Uuid,
    pub added_by: Option<Uuid>,
    pub title: Option<String>,
    pub attachment: AttachmentDto,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseShareDto {
    pub user_id: Uuid,
    pub amount_cents: i64,
    pub settled_at: Option<DateTime<Utc>>,
    /// Wer den Haken gesetzt hat - der Schuldner (Meldung) oder der
    /// Auslegende (Bestaetigung).
    pub settled_by: Option<Uuid>,
    pub confirmed_at: Option<DateTime<Utc>>,
    pub confirmed_by: Option<Uuid>,
    /// Der Zustand in einem Wort, damit die Oberflaeche ihn nicht selbst
    /// zusammenreimen muss: `open`, `reported`, `confirmed` oder `closed`.
    pub status: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseDto {
    pub id: Uuid,
    pub conversation_id: Option<Uuid>,
    pub event_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub title: String,
    pub note: Option<String>,
    /// In Cent – Fließkomma wäre bei Geld die falsche Zahlenart.
    pub amount_cents: i64,
    pub currency: String,
    pub paid_by: Option<Uuid>,
    pub spent_at: DateTime<Utc>,
    /// `participants`, `conversation` oder `listed`.
    pub visibility: String,
    /// Bei `listed`: wer sie sehen darf.
    pub viewer_ids: Vec<Uuid>,
    /// Wem sie ausdrücklich verborgen bleibt – das Geschenk vor dem Beschenkten.
    pub hidden_from_ids: Vec<Uuid>,
    pub shares: Vec<ExpenseShareDto>,
    pub settled_at: Option<DateTime<Utc>>,
    /// Der schwaechste Zustand aller Anteile - eine Ausgabe ist erst
    /// abgeschlossen, wenn es jeder Anteil ist.
    pub status: &'static str,
    /// Ob **ich** sie ändern darf.
    pub can_edit: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Was zwei Personen einander schulden – aus Sicht des Abfragenden.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BalanceDto {
    pub user_id: Uuid,
    /// Positiv: diese Person schuldet mir. Negativ: ich schulde ihr.
    pub net_cents: i64,
    pub currency: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentProfileDto {
    pub user_id: Uuid,
    /// Nur der Name aus dem persönlichen PayPal.Me-Link – kein Geschäftskonto.
    pub paypal_me: Option<String>,
    pub iban: Option<String>,
    pub bic: Option<String>,
    pub account_holder: Option<String>,
    pub note: Option<String>,
}
