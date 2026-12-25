//! Configuration, read once from the environment at startup.

use std::time::Duration;

use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageDriver {
    Local,
    R2,
    S3,
}

/**
 * Was die kalte Ablage ist – oder dass es keine gibt.
 *
 * `Aus` ist die Voreinstellung und heisst: alles bleibt auf dem Server, wie
 * bisher. Wer nichts einstellt, bekommt also nicht versehentlich eine
 * Auslagerung, die er nicht wollte.
 */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KaltTreiber {
    Aus,
    /// Eine Hetzner Storage Box (oder irgendein SFTP-Ziel).
    Sftp,
    /**
     * Ein zweites Verzeichnis auf diesem Rechner.
     *
     * Klingt sinnlos – eine kalte Ablage, die genauso schnell ist wie die
     * warme? – und ist es nicht. Zwei Fälle:
     *
     *   * Wer eine zweite, grosse und langsame Platte hat (oder eine Storage
     *     Box per `sshfs` im Wirtssystem eingehängt, ausserhalb des
     *     Containers), bekommt die Auslagerung ohne jede Netzwerkschicht.
     *   * Die Prüfung. Der ganze Weg – markieren, kopieren, nachmessen,
     *     umschreiben, löschen, von drüben ausliefern – lässt sich damit
     *     durchspielen, ohne dass irgendwo eine echte Storage Box stehen
     *     muss. Ein Weg, der nur mit fremder Hardware prüfbar ist, wird nicht
     *     geprüft.
     */
    Lokal,
    /**
     * Ein S3-Eimer als kalte Ablage.
     *
     * Steht hier, weil es billig ist: Der S3-Treiber existiert bereits. Wer
     * statt einer Storage Box einen Object Storage hat – die beiden werden
     * leicht verwechselt –, trägt das ein und bekommt dieselbe Auslagerung
     * ohne eine Zeile neuen Code.
     */
    S3,
}

/// Wie die kalte Ablage über SFTP erreicht wird.
#[derive(Debug, Clone)]
pub struct SftpEinstellungen {
    pub wirt: String,
    pub hafen: u16,
    pub benutzer: String,
    pub schluesseldatei: String,
    /**
     * Der erwartete Fingerabdruck des Serverschlüssels, als
     * `SHA256:…`.
     *
     * Ohne ihn verbindet sich der Dienst trotzdem und schreibt den
     * vorgefundenen Abdruck ins Protokoll – damit man ihn eintragen KANN,
     * bevor man ihn kennt. Mit ihm kommt nur genau dieser eine Schlüssel
     * durch. Siehe `storage/sftp.rs`.
     */
    pub fingerabdruck: Option<String>,
    /// Das Verzeichnis auf der Box, unterhalb dessen alles liegt.
    pub pfad: String,
    /**
     * Wie viele SSH-Verbindungen für Umzug, Löschen und Aufräumen
     * (`KALT_SFTP_BULK_VERBINDUNGEN`, Vorgabe 1, höchstens 3).
     */
    pub bulk_verbindungen: usize,
    /**
     * Wie viele SSH-Verbindungen für Lesen/Videostrom
     * (`KALT_SFTP_LESE_VERBINDUNGEN`, Vorgabe 2, höchstens 6). 0 heisst: Leser
     * teilen sich die Bulk-Verbindung (die alte Betriebsart mit EINER
     * Verbindung).
     */
    pub lese_verbindungen: usize,
}

/// Obergrenze aller SFTP-Verbindungen zusammen. Eine Hetzner Storage Box
/// erlaubt 10 gleichzeitige; 8 lässt Luft für `sftp`/`rsync` von Hand und die
/// Sicherung (`deploy/vps/backup.sh`).
pub const SFTP_VERBINDUNGEN_MAX: usize = 8;

/**
 * `KALT_SFTP_BULK_VERBINDUNGEN` und `KALT_SFTP_LESE_VERBINDUNGEN` auswerten.
 *
 * Unbrauchbares fällt auf die Vorgabe (1 + 2) zurück, zu Grosses wird
 * begrenzt (je Art, und zusammen auf [`SFTP_VERBINDUNGEN_MAX`]; Bulk behält
 * seinen Anteil, die Leser verlieren).
 */
pub fn sftp_verbindungen(bulk: Option<&str>, lese: Option<&str>) -> (usize, usize) {
    let lesen = |roh: Option<&str>, vorgabe: usize, max: usize, min: usize| {
        roh.and_then(|w| w.trim().parse::<usize>().ok())
            .unwrap_or(vorgabe)
            .clamp(min, max)
    };
    let bulk = lesen(bulk, 1, 3, 1);
    let lese = lesen(lese, 2, 6, 0).min(SFTP_VERBINDUNGEN_MAX - bulk);
    (bulk, lese)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegistrationMode {
    Open,
    Invite,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RealtimeBus {
    Memory,
    Postgres,
}

#[derive(Debug, Clone)]
pub struct S3Config {
    pub endpoint: Option<String>,
    pub region: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub path_style: bool,
    pub public_base_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct VapidConfig {
    pub public_key: String,
    pub private_key: String,
    pub subject: String,
}

/// Gruppenanrufe über einen LiveKit-Medienserver (siehe `services::gruppenanrufe`).
#[derive(Debug, Clone)]
pub struct LivekitConfig {
    /// Wohin sich die Geräte verbinden (`wss://domain/livekit`).
    pub url: String,
    /// Wohin die API selbst spricht (Stummschalten, Entfernen). Vorgabe:
    /// dieselbe Adresse über Caddy (`https://domain/livekit`).
    pub api_url: String,
    pub api_key: String,
    pub api_secret: String,
}

impl LivekitConfig {
    /// Nur vollständig: Ohne Adresse, Schlüssel UND Geheimnis gibt es keine
    /// Gruppenanrufe – die App zeigt dann einen Hinweis statt eines Knopfs,
    /// der ins Leere führt.
    pub fn aus(
        url: Option<String>,
        api_url: Option<String>,
        api_key: Option<String>,
        api_secret: Option<String>,
    ) -> Option<Self> {
        let leer = |wert: Option<String>| {
            wert.map(|w| w.trim().to_string())
                .filter(|w| !w.is_empty() && !ist_platzhalter(w))
        };
        let url = leer(url)?.trim_end_matches('/').to_string();
        let api_key = leer(api_key)?;
        let api_secret = leer(api_secret)?;
        let api_url = leer(api_url)
            .map(|w| w.trim_end_matches('/').to_string())
            .unwrap_or_else(|| {
                url.replacen("wss://", "https://", 1)
                    .replacen("ws://", "http://", 1)
            });
        Some(Self {
            url,
            api_url,
            api_key,
            api_secret,
        })
    }
}

/// Betreiberangaben für die Datenschutzerklärung.
#[derive(Debug, Clone)]
pub struct Operator {
    pub name: String,
    pub email: String,
    pub address: Option<String>,
    /// Wer den Server betreibt, auf dem das hier läuft.
    ///
    /// Steht bewusst in der Umgebung und nicht im Quelltext: Das Repo
    /// enthält zwei vollständige Betriebsarten – einen eigenen Server mit
    /// Docker und Caddy sowie den älteren Weg über fremde Dienste. Welche
    /// davon läuft, weiß nur die Installation selbst. Eine fest
    /// einkompilierte Anbieterliste war hier schon einmal falsch: Sie nannte
    /// vier Anbieter weiter, nachdem der Umzug auf den eigenen Server
    /// längst vollzogen war.
    pub hosting: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub environment: String,
    pub host: String,
    pub port: u16,
    pub log_level: String,

    pub database_url: String,
    /// Verbindung für den LISTEN/NOTIFY-Kanal. Muss **direkt** sein: Pooler wie
    /// Neons `-pooler`-Endpunkt oder PgBouncer im Transaction-Mode unterstützen
    /// LISTEN/NOTIFY nicht, Realtime bliebe sonst stumm.
    pub realtime_database_url: String,
    pub database_pool_max: u32,

    pub jwt_secret: String,
    pub access_token_ttl: Duration,
    pub refresh_token_ttl: Duration,

    pub public_app_url: String,
    pub public_api_url: String,
    /**
     * Verlangen die Medienrouten eine Anmeldung?
     *
     * Vorgabe an. Der Schalter ist da, weil diese Prüfung an der heissesten
     * Stelle der App sitzt: Geht in einer Installation etwas schief, soll sie
     * sich ohne neue Fassung wieder öffnen lassen – lieber Bilder mit der
     * alten Schwäche als eine App ohne Bilder.
     *
     * Aus ist sie ausserdem dort zwangsläufig, wo der Keks nicht ankommen
     * kann: App und API auf fremden Stellen ohne TLS. Siehe `medienkeks`.
     */
    pub media_auth: bool,
    /// Ob und wohin ausgelagert wird – siehe [`KaltTreiber`].
    pub kalt_treiber: KaltTreiber,
    pub kalt_sftp: Option<SftpEinstellungen>,
    /// Das Verzeichnis der kalten Ablage bei `KALT_TREIBER=lokal`.
    pub kalt_lokal_dir: String,
    /// Ab wie viel Gigabyte app-eigener Daten ausgelagert wird.
    pub kalt_grenze_gb: i64,
    /// Ab wie viel Gigabyte auch Wichtiges drankommt.
    pub kalt_grenze_hoch_gb: i64,
    /**
     * Notfallpuffer in Bytes (`KALT_NOTFALL_PUFFER_GB`, Vorgabe 8, erlaubt 1 bis
     * 512): Wie viel die warme Platte ÜBER Reserve und offene Uploads hinaus
     * frei haben soll, bevor der Auslagerungsdienst ausserhalb der Schwelle
     * aktiv wird (siehe `auslagern::platzbedarf`). Bei einer kleinen Platte
     * (z. B. 80 GB) sind 8 GiB zu viel, bei grossen Videos zu wenig.
     */
    pub kalt_notfall_puffer_bytes: i64,
    /**
     * Rückholen häufig gelesener ferner Dateien: Zeitfenster in Tagen
     * (`KALT_RUECKHOLEN_TAGE`, Vorgabe 14, 1 bis 365) und Zahl der Zugriffe
     * darin (`KALT_RUECKHOLEN_ZUGRIFFE`, Vorgabe 5; 0 schaltet es ab).
     */
    pub kalt_rueckholen_tage: i64,
    pub kalt_rueckholen_zugriffe: i64,
    /// Wie oft der Erinnerungsdienst nach Fälligem sieht, in Sekunden; 0
    /// schaltet ihn aus. Der Dienst klemmt den Wert auf 30 bis 3600 (siehe
    /// `services::erinnern::takt`).
    pub erinnern_takt_s: u64,
    pub cors_origins: Vec<String>,
    /**
     * Ob `X-Forwarded-For` geglaubt werden darf.
     *
     * Nur einschalten, wenn wirklich ein Proxy davorsteht und die API sonst
     * von aussen nicht erreichbar ist. Sonst schreibt sich jeder Angreifer
     * seine eigene Adresse in die Kopfzeile und läuft an jeder Bremse vorbei –
     * schlimmer noch: er kann die Adresse eines anderen eintragen und den
     * aussperren.
     *
     * Genommen wird der **letzte** Eintrag der Kette. Caddy hängt die Adresse
     * an, die es selbst gesehen hat; alles davor kann der Absender frei
     * erfinden.
     */
    pub trust_proxy: bool,
    /**
     * Ob die Ratenbremse greift. Vorgabe: ja.
     *
     * Zum Abschalten gibt es genau einen guten Grund: die Browser-Tests. Sie
     * legen zwei Dutzend Konten in zwei Minuten an, und zwar alle von
     * derselben Adresse – für die Bremse nicht von einem Angriff zu
     * unterscheiden. Dass sie wirkt, prüfen die Tests in `tests/bremse.rs`,
     * dort ist sie an.
     *
     * Im Betrieb gehört das **nicht** ausgeschaltet.
     */
    pub rate_limit: bool,
    /**
     * ICE-Server für 1:1-Anrufe (WebRTC), siehe `docs/DEPLOYMENT.md` („coturn“).
     *
     * `STUN_URLS` und `TURN_URLS` sind kommagetrennte Listen
     * (`stun:turn.example.org:3478`, `turn:turn.example.org:3478?transport=udp`,
     * `turns:turn.example.org:5349`). `TURN_SECRET` ist das gemeinsame
     * Geheimnis mit coturn (`use-auth-secret`, `static-auth-secret`): Daraus
     * stellt `GET /anrufe/ice` zeitlich begrenzte Zugangsdaten aus – das
     * Geheimnis selbst verlässt den Server nie.
     *
     * Ohne Angaben gibt es keine ICE-Server: Anrufe gehen dann nur, wo sich
     * die Geräte direkt erreichen (gleiches Netz). Bewusst kein öffentlicher
     * STUN-Server als Vorgabe – der erführe bei jedem Anruf die Adressen
     * beider Seiten.
     */
    pub stun_urls: Vec<String>,
    pub turn_urls: Vec<String>,
    pub turn_secret: Option<String>,
    /**
     * Gruppenanrufe (LiveKit): `LIVEKIT_URL` (öffentlich, `wss://…/livekit`),
     * `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, optional `LIVEKIT_API_URL`
     * (intern, Vorgabe aus `LIVEKIT_URL`). Fehlt etwas: keine Gruppenanrufe,
     * 1:1-Anrufe bleiben unberührt. Siehe docs/DEPLOYMENT.md.
     */
    pub livekit: Option<LivekitConfig>,
    /**
     * Der Name, an den Passkeys gebunden werden – die „Relying Party ID“.
     *
     * Ohne Angabe ist es der Hostname aus `PUBLIC_APP_URL`. Das ist bequem und
     * für den Anfang richtig, aber es ist eine Entscheidung, die sich später
     * **nicht** mehr korrigieren lässt: Ein Passkey gilt genau für den Namen,
     * unter dem er angelegt wurde.
     *
     * Wer die App unter `app.beispiel.de` betreibt und hier `beispiel.de`
     * einträgt, kann sie später auf `beispiel.de` oder `neu.beispiel.de`
     * verschieben, ohne dass jemand seinen Schlüssel verliert. Wer nichts
     * einträgt, ist an `app.beispiel.de` gebunden – für immer.
     *
     * Erlaubt ist nur ein Name, der auf den Hostnamen der App passt (er selbst
     * oder eine seiner übergeordneten Ebenen). Alles andere lehnen die Geräte
     * ab, und zwar erst beim Anlegen des ersten Schlüssels.
     */
    pub webauthn_rp_id: Option<String>,

    pub registration_mode: RegistrationMode,
    pub invite_codes: Vec<String>,
    /// Passwort, mit dem ein angemeldetes Konto den Admin-Modus einschaltet.
    /// Bewusst nur serverseitig: Es steht weder im Repository noch im
    /// Frontend-Bundle. Ohne gesetztes Passwort ist der Admin-Modus komplett
    /// abgeschaltet – niemand kann ihn dann aktivieren.
    pub admin_password: Option<String>,
    /// Mailversand (Brevo), Registrierungspflicht der Adresse – siehe `mail`.
    pub mail: crate::mail::MailEinstellungen,
    /// Geheimnis für `POST /api/v1/betrieb/meldung` (`BETRIEB_GEHEIMNIS`):
    /// Sicherungsskripte auf dem Host melden damit einen Fehlschlag, den die
    /// Admins per Mail erfahren. Ohne (oder kürzer als 24 Zeichen) ist der
    /// Endpunkt aus und antwortet 404.
    pub betrieb_geheimnis: Option<String>,
    /// Ab wie viel Prozent Belegung die Admins „Platte fast voll“ bekommen
    /// (`PLATTE_WARNUNG_PROZENT`, Vorgabe 90, höchstens einmal am Tag).
    pub platte_warnung_prozent: u8,

    pub storage_driver: StorageDriver,
    pub local_storage_dir: String,
    /**
     * Hochladen in Stücken (`modules/stuecke.rs`).
     *
     * `upload_max_bytes`: Grenze je Datei/Video (`UPLOAD_MAX_BYTES`, Vorgabe
     * 4 GiB = `GROSS_UPLOAD_MAX`). Bild und Ton behalten ihre festen Grenzen.
     *
     * `upload_offen_max_bytes`: Wie viel EIN Konto gleichzeitig in offenen
     * Sitzungen halten darf (`UPLOAD_OFFEN_MAX_BYTES`, Vorgabe 8 GiB). Ohne
     * diese Bremse legt jemand zehn Sitzungen à 4 GiB an und die Platte ist
     * reserviert, ohne dass ein Byte geflossen ist.
     *
     * `upload_teile_dir`: Wo die halbfertigen Dateien liegen
     * (`UPLOAD_TEILE_DIR`). Vorgabe beim lokalen Speicher `<LOCAL_STORAGE_DIR>/.teile`
     * – dasselbe Dateisystem, damit der Abschluss ein `rename` ist und kein
     * Kopieren von Gigabytes. Sonst das Temp-Verzeichnis des Systems; im
     * Container ist `/tmp` aber ein kleines tmpfs (64 MB), dort also
     * unbedingt ein Volume angeben.
     *
     * `upload_platte_reserve_bytes`: Was auf der Platte nach allen offenen
     * Sitzungen mindestens frei bleiben muss (`UPLOAD_PLATTE_RESERVE_BYTES`,
     * Vorgabe 1 GiB). Eine volle Platte reisst Postgres mit.
     *
     * `upload_sitzung_stunden`: Nach so vielen Stunden ohne Bewegung gilt eine
     * Sitzung als verwaist (`UPLOAD_SITZUNG_STUNDEN`, Vorgabe 24).
     */
    pub upload_max_bytes: i64,
    pub upload_offen_max_bytes: i64,
    pub upload_teile_dir: String,
    pub upload_platte_reserve_bytes: i64,
    pub upload_sitzung_stunden: i64,
    pub s3: Option<S3Config>,
    pub signed_url_ttl: Duration,

    /**
     * Schlüssel, mit dem hochgeladene Dateien im Ruhezustand verschlüsselt
     * werden – 32 Bytes, base64.
     *
     * Ohne Angabe liegen die Dateien wie bisher im Klartext. Mit Angabe wird
     * alles Neue verschlüsselt abgelegt; was vorher da war, bleibt lesbar
     * (siehe `storage::tresor`).
     *
     * **Der Schlüssel gehört nicht in dieselbe Sicherung wie die Dateien.**
     * Genau das ist der Sinn der Sache: Eine abhandengekommene Sicherung soll
     * niemandem nützen. Liegt der Schlüssel daneben, ist die Verschlüsselung
     * ein Placebo.
     *
     * **Und er darf nicht verloren gehen.** Es gibt keine Hintertür. Ohne den
     * Schlüssel sind alle damit abgelegten Dateien endgültig weg.
     *
     * Erzeugen: `initiative-api --generate-media-key`
     */
    pub media_key: Option<[u8; 32]>,

    /// Das VAPID-Paar aus der Umgebung. Fehlt es, holt `PushService` beim
    /// Start eines aus der Datenbank (oder legt eines an) – Push ist damit
    /// ohne Handarbeit an; die Umgebung hat nur Vorrang.
    pub vapid: Option<VapidConfig>,
    /// Kontakt für die Push-Dienste (`sub` im VAPID-Token), auch für ein
    /// selbst erzeugtes Paar.
    pub vapid_subject: String,
    /// Nur einer der beiden Schlüssel gesetzt: ein Fehler beim Einrichten,
    /// den der Server beim Start laut meldet, statt still ein eigenes Paar zu
    /// nehmen, ohne dass es jemand merkt.
    pub vapid_unvollstaendig: bool,
    pub realtime_bus: RealtimeBus,
    /// Wer die App betreibt – für die Datenschutzerklärung.
    ///
    /// Ohne diese Angaben ist die Seite unvollständig, und sie sagt das auch
    /// deutlich: Art. 13 DSGVO verlangt Namen und Kontakt des
    /// Verantwortlichen. Eine Erklärung ohne ihn erfüllt ihren Zweck nicht.
    pub operator: Option<Operator>,
    /// Betreiber-Variablen, in denen noch ein Beispielwert aus `.env.example`
    /// steht – sie gelten als nicht gesetzt (siehe [`ist_platzhalter`]).
    pub platzhalter: Vec<&'static str>,
    /// Wer die Kaltablage (`KALT_TREIBER`) betreibt und wo sie steht – für die
    /// Datenschutzseite, wie `Operator::hosting` für den Server selbst.
    pub kalt_hosting: Option<String>,
    pub run_migrations: bool,
    /// Einmal-Schalter (`MIGRATIONS_REPAIR=1`): Gleicht die Prüfsummen bereits
    /// ausgeführter Migrationen an die mitgelieferten Dateien an. Bewusst kein
    /// Dauerzustand – siehe `crate::migrate`.
    pub repair_migrations: bool,
    /// Commit, aus dem dieses Abbild gebaut wurde. Wird in der App angezeigt.
    pub git_sha: String,
    /// `HEALTH_DETAILS=1`: `/healthz` und `/readyz` nennen auch ohne
    /// Anmeldung Datenbankfehler, Startproblem, Speicher, Bus und Zahl der
    /// Verbindungen. Ohne den Schalter sieht das nur ein Admin – öffentlich
    /// gibt es Status und Version (siehe `app::zustand`).
    pub health_details: bool,
    /// Photon-kompatible Ortssuche (`GEO_URL`), siehe `modules/orte.rs`. Leer: aus.
    pub geo_url: String,
    /// Länder, deren Treffer bei der Ortssuche vorn stehen (`GEO_BEVORZUGT`, ISO-Codes).
    pub geo_bevorzugt: Vec<String>,
    /// Ein selbst betriebenes LibreTranslate (`UEBERSETZEN_URL`), siehe
    /// `modules/uebersetzen.rs`. Leer: Übersetzen ist aus. Bewusst ohne
    /// Vorgabe auf einen öffentlichen Dienst – Nachrichtentexte gehen nicht
    /// an Dritte.
    pub uebersetzen_url: String,
    /// Der Dienst `zusammenfasser` für Protokolle (`ZUSAMMENFASSEN_URL`,
    /// `modules/zusammenfassen.rs`). Leer: Die App bietet es nicht an.
    pub zusammenfassen_url: String,
    /// Der Dienst `office` (Collabora Online) im Netz der Dienste
    /// (`OFFICE_URL`, `modules/office.rs`). Leer: keine Office-Dateien
    /// bearbeiten.
    pub office_url: String,
    /// Dieselbe Stelle, wie sie der Browser erreicht (`OFFICE_ADRESSE`). Eine
    /// eigene Herkunft (eigener Port), damit der Editor nicht an die
    /// Anmeldung der App kommt.
    pub office_adresse: String,
    /// Wie Collabora diese API erreicht (`OFFICE_WOPI`).
    pub office_wopi: String,
    /// Der Inhaltsdienst für die Kontextsuche (`INHALT_URL`, deploy/inhalt).
    /// Leer: Inhalte werden nicht erfasst; die Suche fällt auf Namen, Datum
    /// und schon erfassten Volltext zurück (`services::inhalt`).
    pub inhalt_url: String,
    /// Gleichzeitige Aufträge an den Inhaltsdienst (`INHALT_PARALLEL`, 1–8).
    pub inhalt_parallel: usize,
    /// Stunden (Europe/Berlin), in denen ältere Dateien nachgeholt werden
    /// (`INHALT_NACHT`, `von-bis`, Vorgabe `1-6`). Neue Uploads sofort.
    pub inhalt_nacht: (u32, u32),
    /// Pause zwischen zwei Dateien von der Storage Box (`INHALT_KALT_PAUSE_S`).
    pub inhalt_kalt_pause_s: u64,
    /// GIPHY-Schlüssel (`GIPHY_API_KEY`), siehe `modules/gifs.rs`. Leer: Die
    /// GIF-Suche ist aus. Der Schlüssel geht an angemeldete Geräte, denn GIPHY
    /// verlangt, dass Suche und Medien direkt vom Gerät abgerufen werden.
    pub giphy_api_key: String,
    /// Höchste Altersfreigabe der Treffer (`GIPHY_RATING`: g, pg, pg-13, r).
    /// Ohne Angabe liefert GIPHY alles – deshalb hier die Vorgabe `pg-13`.
    pub giphy_rating: String,
    /**
     * Mehrere getrennte Instanzen auf einem Server (`INSTANZEN=an`, Vorgabe
     * aus). Aus heisst: alles genau wie bisher – eine Instanz, keine
     * Auswahl, keine zusätzlichen Kopfzeilen. Siehe `crate::instanzen`.
     */
    pub instanzen: bool,
    /**
     * Die Kennung (Slug) der Instanz, zu der DIESE Fassung der Einstellungen
     * gehört – `None` bei der ersten Instanz und bei ausgeschaltetem Schalter.
     *
     * Jede Instanz bekommt eine eigene Kopie der Einstellungen
     * (`instanzen::Instanzen::bauen`). Links, die der Server baut (Mails,
     * Medien, Kalender-Abo, Bot-Adressen), tragen damit `?instanz=<slug>` und
     * führen in die richtige Instanz; bei der ersten bleiben sie wie bisher.
     */
    pub instanz_marke: Option<String>,
}

fn var(key: &str) -> Option<String> {
    match std::env::var(key) {
        Ok(value) if !value.trim().is_empty() => Some(value.trim().to_string()),
        _ => None,
    }
}

/**
 * Steht hier noch ein Beispielwert statt einer echten Angabe?
 *
 * WARUM: Wer `.env.example` kopiert und die auskommentierten Zeilen nur
 * einkommentiert, hat „Vorname Nachname, Strasse 1, 12345 Ort“ auf einer
 * Datenschutzseite stehen, die vollständig aussieht. Eine Lücke, die die
 * Seite als Lücke meldet, ist besser als ein Platzhalter, der als Angabe
 * durchgeht. Spitze Klammern (`<Anbieter GmbH>`) stehen in keiner echten
 * Anschrift; sie markieren in den Beispielen, was zu ersetzen ist.
 */
pub fn ist_platzhalter(wert: &str) -> bool {
    let wert = wert.trim().trim_matches(|z| z == '"' || z == '\'');
    let klein = wert.to_lowercase();
    const BEISPIELE: [&str; 4] = [
        "vorname nachname",
        "strasse 1, 12345 ort",
        "straße 1, 12345 ort",
        "du@example.com",
    ];
    BEISPIELE.contains(&klein.as_str())
        || (wert.contains('<') && wert.contains('>'))
        || klein.ends_with("@example.com")
        || klein.ends_with("@example.org")
}

/// Eine Betreiberangabe – leer und Platzhalter gelten gleich: nicht gesetzt.
fn angabe(key: &'static str, platzhalter: &mut Vec<&'static str>) -> Option<String> {
    let wert = var(key)?;
    if ist_platzhalter(&wert) {
        platzhalter.push(key);
        return None;
    }
    Some(wert)
}

/**
 * Mailversand aus der Umgebung.
 *
 * Mit `BREVO_API_KEY` wird über Brevo gesendet, sonst in Entwicklung in die
 * Senke im Arbeitsspeicher und in Produktion gar nicht. `MAIL_MODUS` kann das
 * ausdrücklich festlegen. Die Senke in Produktion ist ein Startfehler: Sie
 * hält Reset-Links im Speicher, statt sie zuzustellen.
 */
fn mail_einstellungen(
    is_production: bool,
    platzhalter: &mut Vec<&'static str>,
) -> Result<crate::mail::MailEinstellungen, AppError> {
    use crate::mail::{MailEinstellungen, MailModus, BREVO_URL};
    let api_key = var("BREVO_API_KEY")
        .filter(|wert| !ist_platzhalter(wert))
        .filter(|wert| {
            // Ein SMTP-Schlüssel taugt nicht für die HTTP-API. Nicht am Start
            // scheitern (die App soll laufen), sondern laut sagen, was fehlt.
            let smtp = wert.starts_with("xsmtpsib-");
            if smtp {
                tracing::error!(
                    "BREVO_API_KEY ist ein SMTP-Schlüssel (xsmtpsib-…) – gebraucht wird ein \
                     API-Schlüssel (xkeysib-…) aus Brevo → SMTP & API → API Keys. Mailversand bleibt aus."
                );
            }
            !smtp
        });
    let modus = match var("MAIL_MODUS").as_deref() {
        Some("brevo") => MailModus::Brevo,
        Some("senke") => MailModus::Senke,
        Some("aus") => MailModus::Aus,
        Some(anderes) => {
            return Err(AppError::config(format!(
                "MAIL_MODUS kennt nur brevo, senke oder aus – nicht {anderes}"
            )))
        }
        None if api_key.is_some() => MailModus::Brevo,
        None if is_production => MailModus::Aus,
        None => MailModus::Senke,
    };
    if is_production && modus == MailModus::Senke {
        return Err(AppError::config(
            "MAIL_MODUS=senke ist in Produktion nicht erlaubt",
        ));
    }
    let absender = var("MAIL_ABSENDER").filter(|wert| !ist_platzhalter(wert));
    if modus == MailModus::Brevo && (api_key.is_none() || absender.is_none()) {
        return Err(AppError::config(
            "Mailversand über Brevo braucht BREVO_API_KEY und MAIL_ABSENDER (eine bei Brevo bestätigte Absenderadresse)",
        ));
    }
    Ok(MailEinstellungen {
        modus,
        api_key,
        api_url: var_or("BREVO_API_URL", BREVO_URL),
        absender: absender.unwrap_or_else(|| "keine-antwort@localhost".into()),
        absender_name: var_or("MAIL_ABSENDER_NAME", "Initiative"),
        pflicht: flag(
            "REGISTRIERUNG_MAIL_PFLICHT",
            is_production && modus == MailModus::Brevo,
        ),
        dienst_angabe: angabe("MAIL_DIENST_ANGABE", platzhalter),
    })
}

fn var_or(key: &str, fallback: &str) -> String {
    var(key).unwrap_or_else(|| fallback.to_string())
}

fn flag(key: &str, fallback: bool) -> bool {
    match var(key) {
        Some(value) => matches!(
            value.to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        ),
        None => fallback,
    }
}

fn number<T: std::str::FromStr>(key: &str, fallback: T) -> T {
    var(key)
        .and_then(|value| value.parse().ok())
        .unwrap_or(fallback)
}

/// Vorgabe des Notfallpuffers in GiB.
pub const NOTFALL_PUFFER_VORGABE_GB: i64 = 8;

/**
 * `KALT_NOTFALL_PUFFER_GB` auswerten.
 *
 * Ein unbrauchbarer Wert ist ein harter Startfehler und kein stiller
 * Rückfall: 0 oder ein Tippfehler schaltete den Puffer unbemerkt ab, und
 * die Platte liefe wieder voll, ohne dass es je aufgefallen wäre.
 */
pub fn notfall_puffer_bytes(roh: Option<String>) -> Result<i64, AppError> {
    let Some(roh) = roh else {
        return Ok(NOTFALL_PUFFER_VORGABE_GB << 30);
    };
    let gb: i64 = roh.trim().parse().map_err(|_| {
        AppError::config(format!(
            "KALT_NOTFALL_PUFFER_GB=\"{roh}\" ist keine ganze Zahl (erlaubt 1 bis 512)"
        ))
    })?;
    if !(1..=512).contains(&gb) {
        return Err(AppError::config(format!(
            "KALT_NOTFALL_PUFFER_GB={gb} liegt ausserhalb von 1 bis 512"
        )));
    }
    Ok(gb << 30)
}

fn list(key: &str) -> Vec<String> {
    var(key)
        .map(|value| {
            value
                .split(',')
                .map(|entry| entry.trim().to_string())
                .filter(|entry| !entry.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn trim_slash(value: String) -> String {
    value.trim_end_matches('/').to_string()
}

impl Config {
    /// Reads the process environment. `.env` is loaded first when present.
    pub fn from_env() -> Result<Self, AppError> {
        let environment = var_or("NODE_ENV", "development");
        let is_production = environment == "production";

        let database_url =
            var("DATABASE_URL").ok_or_else(|| AppError::config("DATABASE_URL ist erforderlich"))?;

        let jwt_secret = match var("JWT_SECRET") {
            Some(secret) if secret.len() >= 16 => secret,
            Some(_) => {
                return Err(AppError::config(
                    "JWT_SECRET muss mindestens 16 Zeichen lang sein",
                ))
            }
            None if is_production => {
                return Err(AppError::config(
                    "JWT_SECRET muss in Produktion gesetzt sein (openssl rand -base64 48)",
                ))
            }
            // Development fallback: a random secret invalidates tokens on restart.
            None => crate::auth::password::random_token(32),
        };

        let storage_driver = match var_or("STORAGE_DRIVER", "local")
            .to_ascii_lowercase()
            .as_str()
        {
            "r2" => StorageDriver::R2,
            "s3" => StorageDriver::S3,
            "local" => StorageDriver::Local,
            other => {
                return Err(AppError::config(format!(
                    "Unbekannter STORAGE_DRIVER: {other}"
                )))
            }
        };

        let s3 = if storage_driver == StorageDriver::Local {
            None
        } else {
            let bucket = var("S3_BUCKET")
                .ok_or_else(|| AppError::config("S3_BUCKET ist für R2/S3 erforderlich"))?;
            let access_key_id = var("S3_ACCESS_KEY_ID")
                .ok_or_else(|| AppError::config("S3_ACCESS_KEY_ID ist für R2/S3 erforderlich"))?;
            let secret_access_key = var("S3_SECRET_ACCESS_KEY").ok_or_else(|| {
                AppError::config("S3_SECRET_ACCESS_KEY ist für R2/S3 erforderlich")
            })?;
            let endpoint = var("S3_ENDPOINT");
            if storage_driver == StorageDriver::R2 && endpoint.is_none() {
                return Err(AppError::config(
                    "STORAGE_DRIVER=r2 benötigt S3_ENDPOINT (https://<account-id>.r2.cloudflarestorage.com)",
                ));
            }
            Some(S3Config {
                endpoint,
                region: var_or("S3_REGION", "auto"),
                bucket,
                access_key_id,
                secret_access_key,
                path_style: flag("S3_FORCE_PATH_STYLE", true),
                public_base_url: var("S3_PUBLIC_BASE_URL").map(trim_slash),
            })
        };

        /*
         * Wer die Push-Dienste im Zweifel anschreiben sollen.
         *
         * Vorrang hat `VAPID_SUBJECT`. Sonst die Adresse des Betreibers, sonst
         * die öffentliche Adresse der App, wenn sie HTTPS ist – beides echte
         * Kontakte. `mailto:admin@example.com` nur als letzter Rückfall: Apple
         * nimmt Tokens mit einem Kontakt, der offensichtlich keiner ist,
         * nicht immer an (`BadJwtToken`), und dann kommt auf iPhones nichts an.
         */
        let vapid_subject = var("VAPID_SUBJECT").unwrap_or_else(|| {
            if let Some(email) = var("OPERATOR_EMAIL").filter(|wert| !ist_platzhalter(wert)) {
                return format!("mailto:{email}");
            }
            let app = trim_slash(var_or("PUBLIC_APP_URL", "http://localhost:5173"));
            if app.starts_with("https://") {
                return app;
            }
            "mailto:admin@example.com".to_string()
        });
        let (vapid_oeffentlich, vapid_privat) = (var("VAPID_PUBLIC_KEY"), var("VAPID_PRIVATE_KEY"));
        let vapid_unvollstaendig = vapid_oeffentlich.is_some() != vapid_privat.is_some();
        let vapid = match (vapid_oeffentlich, vapid_privat) {
            (Some(public_key), Some(private_key)) => Some(VapidConfig {
                public_key,
                private_key,
                subject: vapid_subject.clone(),
            }),
            _ => None,
        };

        let mut platzhalter: Vec<&'static str> = Vec::new();
        Ok(Self {
            environment,
            host: var_or("HOST", "0.0.0.0"),
            port: number("PORT", 8080u16),
            log_level: var_or("LOG_LEVEL", "info"),

            realtime_database_url: var("REALTIME_DATABASE_URL")
                .unwrap_or_else(|| crate::realtime::bus::direct_url(&database_url)),
            database_url,
            database_pool_max: number("DATABASE_POOL_MAX", 10u32),

            jwt_secret,
            access_token_ttl: Duration::from_secs(number("ACCESS_TOKEN_TTL", 900u64)),
            refresh_token_ttl: Duration::from_secs(
                number("REFRESH_TOKEN_TTL_DAYS", 60u64) * 24 * 60 * 60,
            ),

            public_app_url: trim_slash(var_or("PUBLIC_APP_URL", "http://localhost:5173")),
            public_api_url: trim_slash(var_or("PUBLIC_API_URL", "http://localhost:8080")),
            media_auth: flag("MEDIA_AUTH", true),

            /*
             * Die kalte Ablage. Ohne `KALT_TREIBER` bleibt alles, wie es war.
             */
            kalt_treiber: match var("KALT_TREIBER").as_deref() {
                Some("sftp") => KaltTreiber::Sftp,
                Some("lokal") => KaltTreiber::Lokal,
                Some("s3") => KaltTreiber::S3,
                Some("aus") | None => KaltTreiber::Aus,
                Some(anderes) => {
                    return Err(AppError::config(format!(
                        "KALT_TREIBER kennt nur sftp, lokal, s3 oder aus – nicht {anderes}"
                    )))
                }
            },
            kalt_sftp: var("KALT_SFTP_WIRT").map(|wirt| {
                let verbindungen = sftp_verbindungen(
                    var("KALT_SFTP_BULK_VERBINDUNGEN").as_deref(),
                    var("KALT_SFTP_LESE_VERBINDUNGEN").as_deref(),
                );
                SftpEinstellungen {
                    wirt,
                    hafen: var("KALT_SFTP_HAFEN")
                        .and_then(|h| h.parse().ok())
                        // Port 23 und nicht 22: Auf einer Storage Box ist 22
                        // nur zum Schieben da, 23 kann alles und gilt als
                        // der schnellere.
                        .unwrap_or(23),
                    benutzer: var_or("KALT_SFTP_BENUTZER", ""),
                    schluesseldatei: var_or("KALT_SFTP_SCHLUESSEL", "/root/.ssh/storagebox_key"),
                    fingerabdruck: var("KALT_SFTP_FINGERABDRUCK"),
                    pfad: trim_slash(var_or("KALT_SFTP_PFAD", "initiative")),
                    bulk_verbindungen: verbindungen.0,
                    lese_verbindungen: verbindungen.1,
                }
            }),
            /*
             * Ab wie viel app-eigener Belegung ausgelagert wird.
             *
             * Einstellbar, weil 256 GB kein Naturgesetz sind – wer eine
             * grössere Platte hat, will die Grenze woanders.
             */
            kalt_lokal_dir: var_or("KALT_LOKAL_DIR", "./.data/kalt"),
            kalt_grenze_gb: var("KALT_GRENZE_GB")
                .and_then(|g| g.parse().ok())
                .unwrap_or(100),
            kalt_grenze_hoch_gb: var("KALT_GRENZE_HOCH_GB")
                .and_then(|g| g.parse().ok())
                .unwrap_or(120),
            kalt_notfall_puffer_bytes: notfall_puffer_bytes(var("KALT_NOTFALL_PUFFER_GB"))?,
            kalt_rueckholen_tage: number("KALT_RUECKHOLEN_TAGE", 14i64).clamp(1, 365),
            kalt_rueckholen_zugriffe: number("KALT_RUECKHOLEN_ZUGRIFFE", 5i64).clamp(0, 10_000),
            erinnern_takt_s: number(
                "ERINNERN_TAKT_S",
                crate::services::erinnern::TAKT_VORGABE_S,
            ),
            cors_origins: list("CORS_ORIGINS").into_iter().map(trim_slash).collect(),

            trust_proxy: flag("TRUST_PROXY", false),
            rate_limit: flag("RATE_LIMIT", true),
            stun_urls: list("STUN_URLS"),
            turn_urls: list("TURN_URLS"),
            turn_secret: var("TURN_SECRET").filter(|geheim| !geheim.trim().is_empty()),
            livekit: LivekitConfig::aus(
                var("LIVEKIT_URL"),
                var("LIVEKIT_API_URL"),
                var("LIVEKIT_API_KEY"),
                var("LIVEKIT_API_SECRET"),
            ),
            webauthn_rp_id: var("WEBAUTHN_RP_ID"),

            // Ein unbekannter Wert ist ein harter Startfehler, kein stiller
            // Rueckfall auf "offen". Bisher machte ein Tippfehler - `Invite`
            // statt `invite` - die Registrierung fuer jeden auf, ohne dass es
            // irgendwo aufgefallen waere. Bei einer Einstellung mit dieser
            // Tragweite ist ein Fehlstart die freundlichere Antwort.
            // `STORAGE_DRIVER` macht es weiter oben schon genauso.
            registration_mode: match var_or("REGISTRATION_MODE", "open").as_str() {
                "open" => RegistrationMode::Open,
                "invite" => RegistrationMode::Invite,
                "closed" => RegistrationMode::Closed,
                anderes => {
                    return Err(AppError::config(format!(
                        "REGISTRATION_MODE=\"{anderes}\" ist unbekannt - erlaubt sind open, invite, closed (klein geschrieben)"
                    )))
                }
            },
            invite_codes: list("INVITE_CODES"),
            admin_password: var("ADMIN_PASSWORD").filter(|value| value.len() >= 8),
            mail: mail_einstellungen(is_production, &mut platzhalter)?,
            betrieb_geheimnis: var("BETRIEB_GEHEIMNIS")
                .filter(|wert| !ist_platzhalter(wert) && wert.trim().len() >= 24)
                .map(|wert| wert.trim().to_string()),
            platte_warnung_prozent: number("PLATTE_WARNUNG_PROZENT", 90u8).clamp(50, 99),

            storage_driver,
            local_storage_dir: var_or("LOCAL_STORAGE_DIR", "./.data/uploads"),
            upload_max_bytes: number("UPLOAD_MAX_BYTES", crate::constants::GROSS_UPLOAD_MAX)
                .max(1),
            upload_offen_max_bytes: number("UPLOAD_OFFEN_MAX_BYTES", 8i64 * 1024 * 1024 * 1024)
                .max(1),
            upload_teile_dir: var("UPLOAD_TEILE_DIR").unwrap_or_else(|| {
                if storage_driver == StorageDriver::Local {
                    format!(
                        "{}/.teile",
                        trim_slash(var_or("LOCAL_STORAGE_DIR", "./.data/uploads"))
                    )
                } else {
                    std::env::temp_dir()
                        .join("initiative-teile")
                        .to_string_lossy()
                        .into_owned()
                }
            }),
            upload_platte_reserve_bytes: number("UPLOAD_PLATTE_RESERVE_BYTES", 1i64 << 30).max(0),
            upload_sitzung_stunden: number("UPLOAD_SITZUNG_STUNDEN", 24i64).clamp(1, 24 * 14),
            media_key: match var("MEDIA_KEY") {
                None => None,
                Some(roh) => Some(media_key_lesen(&roh)?),
            },
            s3,
            signed_url_ttl: Duration::from_secs(number("SIGNED_URL_TTL", 3600u64)),

            vapid,
            vapid_subject,
            vapid_unvollstaendig,
            realtime_bus: match var_or("REALTIME_BUS", "postgres").as_str() {
                "memory" => RealtimeBus::Memory,
                _ => RealtimeBus::Postgres,
            },
            operator: angabe("OPERATOR_NAME", &mut platzhalter)
                .zip(angabe("OPERATOR_EMAIL", &mut platzhalter))
                .map(|(name, email)| Operator {
                    name,
                    email,
                    address: angabe("OPERATOR_ADDRESS", &mut platzhalter),
                    hosting: angabe("OPERATOR_HOSTING", &mut platzhalter),
                }),
            kalt_hosting: angabe("KALT_HOSTING", &mut platzhalter),
            platzhalter,
            run_migrations: var("RUN_MIGRATIONS").as_deref() != Some("false"),
            repair_migrations: flag("MIGRATIONS_REPAIR", false),
            health_details: flag("HEALTH_DETAILS", false),
            git_sha: var("GIT_SHA")
                .map(|value| value.chars().take(7).collect())
                .unwrap_or_else(|| "unbekannt".to_string()),
            geo_url: var_or("GEO_URL", "https://photon.komoot.io/api/"),
            uebersetzen_url: trim_slash(var_or("UEBERSETZEN_URL", "").trim().to_string()),
            zusammenfassen_url: trim_slash(var_or("ZUSAMMENFASSEN_URL", "").trim().to_string()),
            office_url: trim_slash(var_or("OFFICE_URL", "").trim().to_string()),
            office_adresse: {
                let app = trim_slash(var_or("PUBLIC_APP_URL", "http://localhost:5173"));
                trim_slash(var_or("OFFICE_ADRESSE", &format!("{app}:8443")).trim().to_string())
            },
            office_wopi: trim_slash(var_or("OFFICE_WOPI", "http://api:8080").trim().to_string()),
            inhalt_url: trim_slash(var_or("INHALT_URL", "").trim().to_string()),
            inhalt_parallel: number("INHALT_PARALLEL", 1usize).clamp(1, 8),
            inhalt_nacht: {
                let roh = var_or("INHALT_NACHT", "1-6");
                let mut teile = roh.split('-').map(|t| t.trim().parse::<u32>().ok());
                match (teile.next().flatten(), teile.next().flatten()) {
                    (Some(von), Some(bis)) if von < 24 && bis <= 24 => (von, bis),
                    _ => (1, 6),
                }
            },
            inhalt_kalt_pause_s: number("INHALT_KALT_PAUSE_S", 20u64).min(3600),
            giphy_api_key: var_or("GIPHY_API_KEY", ""),
            giphy_rating: {
                let wert = var_or("GIPHY_RATING", "pg-13").to_lowercase();
                // Ein Tippfehler soll nicht still „alles“ heissen.
                if ["g", "pg", "pg-13", "r"].contains(&wert.as_str()) {
                    wert
                } else {
                    "pg-13".to_string()
                }
            },
            instanzen: matches!(
                var("INSTANZEN")
                    .unwrap_or_default()
                    .to_ascii_lowercase()
                    .as_str(),
                "an" | "1" | "true" | "yes" | "ja" | "on"
            ),
            instanz_marke: None,
            geo_bevorzugt: {
                let eintraege = list("GEO_BEVORZUGT");
                if eintraege.is_empty() {
                    vec!["DE".into(), "AT".into(), "CH".into()]
                } else {
                    eintraege.into_iter().map(|c| c.to_uppercase()).collect()
                }
            },
        })
    }

    pub fn is_production(&self) -> bool {
        self.environment == "production"
    }

    /// Ob die UMGEBUNG ein Paar vorgibt. Ob Push wirklich an ist, weiss nur
    /// `PushService::enabled` – ohne Vorgabe kommt das Paar aus der Datenbank.
    pub fn push_enabled(&self) -> bool {
        self.vapid.is_some()
    }

    /// Absolute URL of an attachment, used in every DTO.
    pub fn media_url(&self, attachment_id: &uuid::Uuid) -> String {
        self.mit_instanz(format!(
            "{}/api/v1/media/{attachment_id}",
            self.public_api_url
        ))
    }

    /**
     * Ein Link in die App (`PUBLIC_APP_URL` + Pfad), bei einer weiteren
     * Instanz unter `/i/<slug>`. `pfad` beginnt mit `/` oder ist leer.
     */
    pub fn app_link(&self, pfad: &str) -> String {
        self.mit_instanz(format!("{}{pfad}", self.public_app_url))
    }

    /// Wie [`Config::app_link`], für Adressen der API (`PUBLIC_API_URL`).
    pub fn api_link(&self, pfad: &str) -> String {
        self.mit_instanz(format!("{}{pfad}", self.public_api_url))
    }

    /**
     * Hängt die Instanz an eine fertige Adresse – vor einem `#…`, mit `?`
     * oder `&`, je nachdem, ob schon eine Abfrage dasteht. Ohne Instanz
     * (Schalter aus) kommt die Adresse unverändert zurück.
     */
    pub fn mit_instanz(&self, adresse: String) -> String {
        match &self.instanz_marke {
            // Auch die erste App hat ihren eigenen Pfad – nur so öffnet Android
            // einen Link aus einer Mail in ihr.
            None if self.instanzen && crate::instanzen::ist_app_adresse(&adresse) => {
                crate::instanzen::marke_anhaengen(&adresse, crate::instanzen::ERSTE_SLUG)
            }
            None => adresse,
            Some(slug) => crate::instanzen::marke_anhaengen(&adresse, slug),
        }
    }
}

/// Liest den Medienschlüssel aus der Umgebung – 32 Bytes, base64.
///
/// Ein falscher Schlüssel muss den Start abbrechen und nicht etwa dazu führen,
/// dass die App ohne Verschlüsselung weiterläuft: Sonst schaltet ein Tippfehler
/// in der `.env` den Schutz lautlos ab, und man merkt es erst, wenn die Daten
/// schon eine Weile im Klartext auf der Platte liegen.
fn media_key_lesen(roh: &str) -> Result<[u8; 32], AppError> {
    use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
    use base64::Engine;

    let roh = roh.trim();
    let bytes = STANDARD
        .decode(roh)
        .or_else(|_| URL_SAFE_NO_PAD.decode(roh))
        .map_err(|_| {
            AppError::config(
                "MEDIA_KEY ist kein gültiges base64 – erzeugen mit: initiative-api --generate-media-key",
            )
        })?;
    let laenge = bytes.len();
    bytes.try_into().map_err(|_| {
        AppError::config(format!(
            "MEDIA_KEY muss 32 Bytes lang sein, hier sind es {laenge} – erzeugen mit: initiative-api --generate-media-key"
        ))
    })
}

#[cfg(test)]
mod media_key_tests {
    use super::media_key_lesen;
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    #[test]
    fn ein_richtiger_schluessel_wird_angenommen() {
        let roh = STANDARD.encode([9u8; 32]);
        assert_eq!(media_key_lesen(&roh).expect("gültig"), [9u8; 32]);
    }

    #[test]
    fn ein_zu_kurzer_schluessel_bricht_den_start_ab() {
        // Der wahrscheinliche Fehler: jemand tippt eine Passphrase hinein.
        let fehler = media_key_lesen(&STANDARD.encode(b"geheim")).expect_err("muss scheitern");
        assert!(format!("{fehler}").contains("32 Bytes"), "{fehler}");
    }

    #[test]
    fn kein_base64_bricht_den_start_ab() {
        assert!(media_key_lesen("mein super geheimes passwort!!").is_err());
    }

    #[test]
    fn leerzeichen_am_rand_stoeren_nicht() {
        // Beim Kopieren aus dem Terminal hängt schnell ein Zeilenumbruch dran.
        let roh = format!("  {}\n", STANDARD.encode([1u8; 32]));
        assert_eq!(media_key_lesen(&roh).expect("gültig"), [1u8; 32]);
    }
}

#[cfg(test)]
mod sftp_verbindungen_tests {
    use super::sftp_verbindungen;

    #[test]
    fn vorgabe_ist_ein_bulk_und_zwei_leser_zusammen_hoechstens_vier() {
        let (b, l) = sftp_verbindungen(None, None);
        assert_eq!((b, l), (1, 2));
        assert!(b + l <= 4);
    }

    #[test]
    fn zu_grosses_wird_begrenzt_und_unsinn_faellt_auf_die_vorgabe() {
        assert_eq!(sftp_verbindungen(Some("99"), Some("99")), (3, 5));
        assert_eq!(sftp_verbindungen(Some("0"), Some("x")), (1, 2));
        assert_eq!(sftp_verbindungen(Some("2"), Some("0")), (2, 0));
        let (b, l) = sftp_verbindungen(Some("3"), Some("6"));
        assert!(b + l <= 8);
    }
}

#[cfg(test)]
mod notfall_puffer_tests {
    use super::*;

    #[test]
    fn der_notfallpuffer_hat_eine_vorgabe_und_grenzen() {
        assert_eq!(notfall_puffer_bytes(None).unwrap(), 8i64 << 30);
        assert_eq!(
            notfall_puffer_bytes(Some("20".into())).unwrap(),
            20i64 << 30
        );
        for schlecht in ["0", "-3", "513", "viel", ""] {
            assert!(
                notfall_puffer_bytes(Some(schlecht.into())).is_err(),
                "{schlecht} wurde angenommen"
            );
        }
    }
}

#[cfg(test)]
mod platzhalter_tests {
    use super::ist_platzhalter;

    #[test]
    fn beispielwerte_aus_der_vorlage_gelten_als_nicht_gesetzt() {
        for wert in [
            "Vorname Nachname",
            "\"Strasse 1, 12345 Ort\"",
            "du@example.com",
            "Der Server steht bei der <Anbieter GmbH>, <Anschrift>, in Deutschland.",
        ] {
            assert!(ist_platzhalter(wert), "{wert}");
        }
    }

    #[test]
    fn echte_angaben_bleiben() {
        for wert in [
            "Tim Kasper",
            "Alicenstraße 3, 64293 Darmstadt",
            "tim@kasper.de",
        ] {
            assert!(!ist_platzhalter(wert), "{wert}");
        }
    }
}
