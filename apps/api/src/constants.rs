//! Shared limits and enumerations. The PWA validates against the same values
//! (`packages/shared/src/constants.ts`); the API is the authority.

pub const API_PREFIX: &str = "/api/v1";
pub const REALTIME_PATH: &str = "/ws";
pub const PROTOCOL_VERSION: u8 = 1;

/// Muss mit `MESSAGE_TYPES` im gemeinsamen Paket uebereinstimmen.
///
/// `rezept` ist ein Foto, dem seine Bearbeitung als Anweisung beiliegt statt
/// eingerechnet zu sein – siehe `rezept.ts` im Web-Fotoeditor.
pub const MESSAGE_TYPES: &[&str] = &[
    "text", "image", "video", "audio", "file", "sticker", "rezept", "poll", "event", "game",
    "system", "location", "contact", "gif", "dokument",
];

/// Wie lange nach dem Senden eine Nachricht bearbeitet werden darf, in
/// Minuten – wie bei WhatsApp. Danach steht sie fest: Eine Zusage, auf die sich
/// andere schon eingestellt haben, soll nicht still zur Absage werden. Der
/// Bearbeitungsverlauf macht frühere Fassungen trotzdem für alle sichtbar.
/// Gespiegelt in `LIMITS.bearbeitenFensterMin` im gemeinsamen Paket.
pub const BEARBEITEN_FENSTER_MIN: i64 = 15;
/// Wie lange „Für alle löschen“ bei eigenen Nachrichten geht, in Stunden.
/// Admins einer Gruppe dürfen fremde Nachrichten weiter ohne Frist entfernen
/// (Moderation). Gespiegelt in `LIMITS.loeschenFensterStd`.
pub const LOESCHEN_FENSTER_STD: i64 = 48;
/// Höchstens so viele Personen erwähnt eine Nachricht.
pub const ERWAEHNUNGEN_MAX: usize = 50;
/// Höchstens so viele angeheftete Nachrichten je Chat.
pub const ANGEHEFTET_MAX: i64 = 3;
/// Die erlaubten Lebensdauern selbstlöschender Nachrichten in Sekunden:
/// 24 Stunden, 7 Tage, 90 Tage. Feste Stufen statt freier Zahl – die
/// Oberfläche nennt sie beim Namen, und ein „3 Sekunden“-Chat wäre ein Spiel
/// mit dem Aufräumdienst, keine Einstellung.
pub const SELBSTLOESCHEN_STUFEN: &[i32] = &[86_400, 604_800, 7_776_000];
pub const ATTACHMENT_KINDS: &[&str] = &["image", "video", "audio", "file", "sticker"];
pub const CONVERSATION_TYPES: &[&str] = &["direct", "group"];
pub const MEMBER_ROLES: &[&str] = &["owner", "admin", "member"];
pub const RSVP_STATUSES: &[&str] = &["yes", "no", "maybe", "pending"];
pub const POLL_KINDS: &[&str] = &["choice", "date"];
pub const VOTE_VALUES: &[&str] = &["yes", "no", "maybe"];
pub const GAME_STATUSES: &[&str] = &["open", "active", "finished", "aborted"];

pub const USERNAME_MIN: usize = 3;
pub const USERNAME_MAX: usize = 32;
pub const PASSWORD_MIN: usize = 8;
pub const PASSWORD_MAX: usize = 200;
pub const DISPLAY_NAME_MAX: usize = 64;
pub const BIO_MAX: usize = 280;
/// Spitzname (Profil), Beiname und Titel je Chat.
pub const KURZNAME_MAX: usize = 32;
pub const MESSAGE_BODY_MAX: usize = 8000;
/// Wie gross die Zusatzangaben (`metadata`) einer Nachricht vom Client sein
/// dürfen, als JSON gezählt. Was der Client legitim schickt (eine
/// Sticker-Kennung, ein Weiterleitungsbezug), sind ein paar Dutzend Byte;
/// vorher nahm der Server bis zur Grenze des Anfragekörpers (2 MB) alles an
/// und spielte es jedem Mitglied aus. Muss zu `messageMetadataMax` im
/// gemeinsamen Paket passen.
pub const MESSAGE_METADATA_MAX: usize = 4096;
/// Der Wiederholungsschutz-Schlüssel einer Nachricht (`clientId`) – wie
/// `eventClientIdMax`. Er steht in einem eindeutigen Index; ohne Grenze war
/// er so lang wie der Anfragekörper.
pub const MESSAGE_CLIENT_ID_MAX: usize = 64;
pub const CONVERSATION_TITLE_MAX: usize = 80;
pub const POLL_QUESTION_MAX: usize = 300;
pub const POLL_OPTION_MAX: usize = 120;
pub const POLL_OPTIONS_MAX: usize = 30;
pub const EVENT_TITLE_MAX: usize = 160;
pub const EVENT_DESCRIPTION_MAX: usize = 4000;
/// Wie lang der Ort eines Termins sein darf. Eine Adresse ist kurz; jede Karte
/// und jede Chatliste der Eingeladenen trägt den Ort mit, ohne Grenze trüge ein
/// Fremder Megabytes in fremde Chats.
pub const EVENT_LOCATION_MAX: usize = 300;
/// Wie lang der Wiederholungsschutz-Schlüssel beim Anlegen eines Termins sein darf.
pub const EVENT_CLIENT_ID_MAX: usize = 64;
/// Wie viele Personen ein Termin höchstens einlädt. Muss mit `EINLADUNGEN_MAX`
/// im gemeinsamen Paket übereinstimmen – der Client prüft vorab, der Server
/// entscheidet.
pub const EINLADUNGEN_MAX: usize = 200;
/// In wie viele Gruppenchats eine Einladung höchstens als Karte gestellt wird.
pub const EINLADUNG_GRUPPEN_MAX: usize = 10;
/// Wie viele Karten einer Einladung gleichzeitig zugestellt werden. Der
/// Verbindungsvorrat ist begrenzt, und andere Anfragen brauchen Luft.
pub const EINLADUNG_PARALLEL: usize = 4;
/// Erinnern an ausstehende Antworten: der kürzeste Abstand in Stunden.
///
/// Zwei Erinnerungen am Tag sind Nachfassen, mehr ist Belästigung – die Grenze
/// schützt den Empfänger, der auf die Einstellung keinen Einfluss hat. Gespiegelt
/// in `LIMITS` im gemeinsamen Paket (ein Test vergleicht beide Seiten).
pub const ERINNERN_NACH_STD_MIN: i32 = 12;
/// Der längste Abstand: dreissig Tage. Wer länger wartet, erinnert nicht mehr.
pub const ERINNERN_NACH_STD_MAX: i32 = 720;
/// Wie viele Erinnerungen eine Person je Termin höchstens bekommt – auch bei
/// „bis zum Termin“. Bei einem Abstand von einem Tag und einem Termin in
/// neunzig Tagen wären es sonst neunzig Nachrichten.
pub const ERINNERN_ANZAHL_MAX: i32 = 10;
/// In den letzten Stunden vor dem Beginn wird nicht mehr erinnert: Eine Bitte um
/// Antwort kurz vorher hilft der Planung nicht mehr, sie ist nur Lärm.
pub const ERINNERN_RESERVE_STD: i32 = 2;
/// Ganztägige Termine beginnen für das Erinnern zwölf Stunden vor `starts_at`:
/// Der Editor legt sie auf 12:00 Ortszeit, und zwölf Stunden früher ist der
/// Tagesbeginn des Erstellers, ohne dass der Server die Zeitzone kennt. Gilt für
/// beide Erinnerungsarten (ausstehende Antworten und „Erinnerung vor dem Termin“).
pub const ERINNERN_GANZTAG_BEZUG_STD: i32 = 12;
/// Wie lange nach ihrer Fälligkeit eine „Erinnerung vor dem Termin“ noch
/// gesendet wird, in Minuten. Nach einem Ausfall des Servers soll nicht eine
/// Stunde alte Erinnerung nachträglich eintreffen („beginnt in 10 Minuten“,
/// obwohl der Termin schon läuft).
pub const VORAB_NACHFRIST_MIN: i32 = 60;
pub const STICKER_PACK_NAME_MAX: usize = 60;

/**
 * Wie lang die Tonspur eines Stickers hoechstens sein darf, in Millisekunden.
 *
 * Acht Sekunden. Nicht aus technischer Not, sondern weil ein Sticker eine
 * Geste ist: Er wird angetippt, sagt etwas, und ist vorbei. Was laenger
 * dauert, ist eine Sprachnachricht, und dafuer gibt es eine.
 *
 * Die Zahl haelt ausserdem das Verhaeltnis gerade. Ohne sie haengt an einem
 * Sticker von 4 MB eine Tonspur von 40 MB – die Grenze fuer `audio` ist
 * 50 MB, und die gilt fuer Sprachnachrichten, nicht hierfuer.
 */
pub const TON_MAX_MS: i32 = 8_000;
pub const STICKERS_PER_PACK_MAX: i64 = 120;

pub const COLLECTION_NAME_MAX: usize = 120;
pub const COLLECTION_DESCRIPTION_MAX: usize = 2000;
pub const COLLECTION_ITEM_TITLE_MAX: usize = 200;
pub const COLLECTION_ITEM_NOTE_MAX: usize = 2000;
/// Wie tief Ordner ineinander liegen dürfen.
///
/// Nicht aus Prinzip begrenzt, sondern weil jede Ebene die Rechte-Abfrage
/// länger macht – und weil eine Sammlung sonst über einen Umweg ihr eigener
/// Elternordner werden könnte.
pub const COLLECTION_DEPTH_MAX: i32 = 8;
pub const COLLECTION_LEVELS: &[&str] = &["view", "edit", "own"];
pub const COLLECTION_MEMBER_LEVELS: &[&str] = &["none", "view", "edit"];
pub const ATTACHMENTS_PER_MESSAGE: usize = 10;
pub const MESSAGE_PAGE_SIZE: i64 = 50;
pub const MESSAGE_PAGE_SIZE_MAX: i64 = 100;
pub const PREVIEW_DATA_URL_MAX: usize = 32_000;

pub const TYPING_TTL_MS: i64 = 6000;
pub const HEARTBEAT_INTERVAL_SECS: u64 = 25;

/// Upload ceilings per attachment kind, in bytes.
/**
 * Die Grenze für den Weg in EINER Anfrage (`/media/uploads/{id}/data` bzw. die
 * signierte Adresse) – je Art.
 *
 * Dieser Weg puffert die ganze Datei im Arbeitsspeicher (siehe
 * `UPLOAD_BODY_LIMIT` in `modules/media.rs`), deshalb bleibt er klein. Was
 * grösser ist, geht in Stücken (`modules/stuecke.rs`) und hat seine Grenze in
 * [`max_stueck_upload_bytes`].
 */
pub fn max_upload_bytes(kind: &str) -> i64 {
    match kind {
        "image" => 25 * 1024 * 1024,
        "video" => 200 * 1024 * 1024,
        "audio" => 50 * 1024 * 1024,
        // Vier statt zwei Megabyte, seit ein Sticker sich bewegen darf.
        // Muss mit LIMITS.maxUploadBytes.sticker im gemeinsamen Paket
        // übereinstimmen – der Client prüft vorab, der Server entscheidet.
        "sticker" => 4 * 1024 * 1024,
        _ => 100 * 1024 * 1024,
    }
}

/**
 * Wie gross eine Datei oder ein Video beim Hochladen in Stücken werden darf:
 * 4 GiB.
 *
 * Vorgabe für `UPLOAD_MAX_BYTES` – die Einstellung gewinnt. Muss mit
 * `LIMITS.maxUploadBytes.file`/`.video` im gemeinsamen Paket übereinstimmen
 * (ein Test unten vergleicht beide Seiten): Der Client prüft vorab, damit
 * niemand eine halbe Stunde hochlädt, um dann abgewiesen zu werden.
 *
 * Warum 4 GiB und nicht mehr: Das ist die Grenze, bis zu der jedes Telefon
 * eine Datei noch sicher aus der Galerie herausreicht (FAT32-Erbe, iOS-
 * Dateiauswahl), und ein Film in Handyqualität passt hinein. Bild und Ton
 * bleiben bei ihren alten Grenzen – ein Foto von 4 GiB gibt es nicht.
 */
pub const GROSS_UPLOAD_MAX: i64 = 4 * 1024 * 1024 * 1024;

/**
 * Wie gross ein Stück ist: 8 MiB.
 *
 * Klein genug, dass ein abgerissenes Stück auf Mobilfunk nur Sekunden kostet
 * und der Server je Anfrage nichts Nennenswertes hält; gross genug, dass ein
 * Video von 4 GiB nicht 4000 Anfragen braucht (es sind 512). Gespiegelt in
 * `LIMITS.stueckGroesse`.
 */
pub const STUECK_GROESSE: i64 = 8 * 1024 * 1024;

/// Die Grenze beim Hochladen in Stücken. `gross` ist `UPLOAD_MAX_BYTES`.
pub fn max_stueck_upload_bytes(kind: &str, gross: i64) -> i64 {
    match kind {
        "video" | "file" => gross,
        anderes => max_upload_bytes(anderes),
    }
}

/// Allowed MIME types per kind; an empty list means "anything" (`file`).
pub fn allowed_mime(kind: &str) -> &'static [&'static str] {
    match kind {
        "image" => &[
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/gif",
            "image/avif",
            "image/heic",
        ],
        "video" => &[
            "video/mp4",
            "video/webm",
            "video/quicktime",
            "video/x-matroska",
        ],
        "audio" => &[
            "audio/webm",
            "audio/ogg",
            "audio/mpeg",
            "audio/mp4",
            "audio/aac",
            "audio/wav",
        ],
        // GIF für bewegte Sticker – siehe `ALLOWED_MIME` im gemeinsamen Paket.
        "sticker" => &["image/webp", "image/png", "image/gif"],
        _ => &[],
    }
}

const ACCENTS: [&str; 10] = [
    "#f97316", "#ef4444", "#ec4899", "#a855f7", "#6366f1", "#0ea5e9", "#14b8a6", "#22c55e",
    "#eab308", "#78716c",
];

/// Deterministic avatar colour. Must stay byte-for-byte compatible with
/// `accentFor` in `packages/shared/src/schemas/user.ts` so client and server
/// render the same placeholder.
pub fn accent_for(id: &str) -> &'static str {
    let mut hash: u32 = 0;
    for character in id.chars() {
        hash = hash.wrapping_mul(31).wrapping_add(character as u32);
    }
    ACCENTS[(hash as usize) % ACCENTS.len()]
}

/// One-line preview used in chat lists and push notifications.
pub fn message_preview(message_type: &str, body: Option<&str>, deleted: bool) -> String {
    if deleted {
        return "Nachricht gelöscht".to_string();
    }
    match message_type {
        "image" => "📷 Foto".to_string(),
        "video" => "🎬 Video".to_string(),
        "audio" => "🎤 Sprachnachricht".to_string(),
        "file" => "📎 Datei".to_string(),
        "sticker" => "🌟 Sticker".to_string(),
        "rezept" => "📷 Foto mit Bearbeitung".to_string(),
        "poll" => "📊 Umfrage".to_string(),
        "event" => "📅 Termin".to_string(),
        "game" => "🎮 Spiel".to_string(),
        "location" => "📍 Standort".to_string(),
        "contact" => "👤 Kontakt".to_string(),
        "gif" => "🎞️ GIF".to_string(),
        "dokument" => "📝 Dokument".to_string(),
        _ => match body.map(str::trim) {
            Some(text) if !text.is_empty() => text.to_string(),
            _ => "Nachricht".to_string(),
        },
    }
}

pub fn truncate(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    let mut result: String = value.chars().take(max.saturating_sub(1)).collect();
    result.push('…');
    result
}

#[cfg(test)]
mod gemeinsam_tests {
    /*
     * Die Upload-Grenzen stehen zweimal: hier und im gemeinsamen Paket. Der
     * Client prüft vorab – liefe er mit einer anderen Zahl, lüde jemand eine
     * halbe Stunde lang hoch, um am Ende abgewiesen zu werden (oder bekäme
     * eine Datei verboten, die der Server nähme).
     */
    #[test]
    fn grosse_grenzen_stimmen_mit_dem_gemeinsamen_paket_ueberein() {
        let quelle = include_str!("../../../packages/shared/src/constants.ts");
        assert_eq!(super::GROSS_UPLOAD_MAX, 4 * 1024 * 1024 * 1024);
        assert!(
            quelle.contains("video: 4 * 1024 * 1024 * 1024")
                && quelle.contains("file: 4 * 1024 * 1024 * 1024"),
            "LIMITS.maxUploadBytes.video/.file müssen 4 GiB sein wie GROSS_UPLOAD_MAX"
        );
        assert_eq!(super::STUECK_GROESSE, 8 * 1024 * 1024);
        assert!(
            quelle.contains("stueckGroesse: 8 * 1024 * 1024"),
            "LIMITS.stueckGroesse muss STUECK_GROESSE sein"
        );
    }
}
