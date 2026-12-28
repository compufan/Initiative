//! Datenschutzerklärung und Impressum – als Seiten, nicht als Anhang.
//!
//! Sie liegen beim Server und nicht in der PWA, damit sie auch ohne Anmeldung
//! und ohne installierte App erreichbar sind. Wer wissen will, was mit seinen
//! Daten geschieht, soll dafür nicht erst ein Konto anlegen müssen. § 5 DDG
//! verlangt für das Impressum ausdrücklich „leicht erkennbar, unmittelbar
//! erreichbar und ständig verfügbar“ – das schliesst eine Seite hinter einer
//! Anmeldung aus.
//!
//! # Warum so viel davon aus der Konfiguration kommt
//!
//! Weil eine Erklärung, die etwas anderes behauptet als die Software tut,
//! schlechter ist als gar keine: Sie sieht aus, als sei sie geprüft worden.
//! Genau das war hier der Fall. Der Absatz „Wo die Daten liegen“ nannte vier
//! fremde Anbieter weiter, obwohl der Umzug auf einen eigenen Server im
//! selben Repo schon vollzogen war.
//!
//! Deshalb steht hier so wenig fest einkompiliert wie möglich. Was die
//! Installation über sich selbst weiß – wo Dateien liegen, ob sie
//! verschlüsselt sind, ob Benachrichtigungen überhaupt eingerichtet sind, wie
//! lange eine Sitzung gilt –, das liest diese Seite zur Laufzeit aus der
//! Konfiguration, statt es zu behaupten.
//!
//! **Betreiberangaben füllt die Konfiguration**: `OPERATOR_NAME`,
//! `OPERATOR_ADDRESS`, `OPERATOR_EMAIL` und `OPERATOR_HOSTING` (für die
//! Kaltablage `KALT_HOSTING`). Fehlen sie oder steht darin noch ein
//! Beispielwert aus `.env.example`, sagen die Seiten das deutlich, statt eine
//! Lücke zu verstecken.

use axum::extract::{Query, State};
use axum::http::{header, HeaderMap};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use axum::Router;

use crate::config::{KaltTreiber, RegistrationMode, StorageDriver};
use crate::sprache::Sprache;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/datenschutz", get(datenschutz))
        .route("/impressum", get(impressum))
}

/// Macht fremden Text für HTML unschädlich.
///
/// Die Betreiberangaben kommen aus der Umgebung. Das ist zwar keine
/// Nutzereingabe, aber ein `&` im Firmennamen soll die Seite trotzdem nicht
/// zerlegen, und ein `<script>` in einer falsch gesetzten Variablen erst
/// recht nicht.
fn sicher(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

struct Angaben {
    name: String,
    anschrift: String,
    email: String,
    hosting: Option<String>,
    fehlt: bool,
    /// Variablen, in denen noch ein Beispielwert stand (`config::ist_platzhalter`).
    platzhalter: Vec<&'static str>,
}

fn angaben(state: &AppState) -> Angaben {
    let betreiber = state.config.operator.as_ref();
    Angaben {
        name: betreiber
            .map(|a| sicher(&a.name))
            .unwrap_or_else(|| "— noch nicht eingetragen —".into()),
        anschrift: betreiber
            .and_then(|a| a.address.as_deref())
            .map(sicher)
            .unwrap_or_else(|| "— noch nicht eingetragen —".into()),
        email: betreiber
            .map(|a| sicher(&a.email))
            .unwrap_or_else(|| "— noch nicht eingetragen —".into()),
        hosting: betreiber.and_then(|a| a.hosting.as_deref()).map(sicher),
        fehlt: betreiber.is_none(),
        platzhalter: state.config.platzhalter.clone(),
    }
}

fn warnung(a: &Angaben, seite: &str) -> String {
    let mut text = String::new();
    if a.fehlt {
        text.push_str(&format!(
            r#"<p class="warn">Diese Seite ist noch unvollständig: Es fehlen Name, Anschrift und
        E-Mail des Betreibers. Ohne sie erfüllt {seite}. Zu setzen als
        <code>OPERATOR_NAME</code>, <code>OPERATOR_ADDRESS</code>,
        <code>OPERATOR_EMAIL</code> und <code>OPERATOR_HOSTING</code>.</p>"#
        ));
    }
    if !a.platzhalter.is_empty() {
        let namen = a
            .platzhalter
            .iter()
            .map(|name| format!("<code>{name}</code>"))
            .collect::<Vec<_>>()
            .join(", ");
        text.push_str(&format!(
            r#"<p class="warn">In {namen} steht noch ein Beispielwert aus der Vorlage
        (etwa „Vorname Nachname“ oder „&lt;Anbieter GmbH&gt;“). Er gilt als nicht gesetzt und
        erscheint deshalb hier nicht.</p>"#
        ));
    }
    text
}

/// Wie die Gemeinschaft heisst, deren Seite das ist. Der Betreiber ist für alle
/// Instanzen derselbe, der Name nicht. Scheitert die Abfrage, bleibt es beim
/// Namen der Software – die Seite muss immer erscheinen.
async fn instanz_name(state: &AppState) -> String {
    if state.instanzen.an {
        if let Ok(Some(zeile)) = state.instanzen.zeile(state.instanz.id).await {
            return sicher(&zeile.name);
        }
    }
    "Initiative".into()
}

/// Das Gerüst beider Seiten – ein Stil, eine Kopfzeile, ein Fusszeilenhinweis.
fn rahmen(state: &AppState, sprache: Sprache, name: &str, titel: &str, inhalt: &str) -> Response {
    // Der andere Verweis soll in derselben Instanz und Sprache bleiben.
    let weg = |pfad: &str, sprache: &str| {
        let mut adresse = state.config.mit_instanz(pfad.to_string());
        if !sprache.is_empty() {
            adresse.push(if adresse.contains('?') { '&' } else { '?' });
            adresse.push_str("sprache=");
            adresse.push_str(sprache);
        }
        sicher(&adresse)
    };
    let marke = if sprache == Sprache::En { "en" } else { "" };
    let mut html = seite(
        &weg("/datenschutz", marke),
        &weg("/impressum", marke),
        name,
        titel,
        inhalt,
    );
    if sprache == Sprache::En {
        let deutsch = weg(
            if titel == "Impressum" {
                "/impressum"
            } else {
                "/datenschutz"
            },
            "de",
        );
        // Übersetzt wird die fertige Seite, damit es nur EINEN Text zu pflegen
        // gibt; was keine Übersetzung hat, bleibt deutsch stehen.
        html = crate::sprache::seite_englisch(&html).0.replacen(
            "</nav>",
            &format!(
                "</nav>\n<p class=\"merk\">This is a convenience translation. Only the \
                 <a href=\"{deutsch}\">German version</a> is legally binding.</p>"
            ),
            1,
        );
    }
    (
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        Html(html),
    )
        .into_response()
}

#[derive(serde::Deserialize)]
struct Wahl {
    sprache: Option<String>,
}

/// `?sprache=` aus der App, sonst die Sprache des Browsers.
fn gewaehlt(wahl: &Wahl, kopf: &HeaderMap) -> Sprache {
    match wahl.sprache.as_deref() {
        Some(code) => Sprache::aus_code(code),
        None => Sprache::aus_kopf(kopf),
    }
}

fn seite(
    weg_datenschutz: &str,
    weg_impressum: &str,
    name: &str,
    titel: &str,
    inhalt: &str,
) -> String {
    format!(
        r##"<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>{titel} – {name}</title>
<style>
  :root {{ color-scheme: light dark; }}
  body {{ font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         line-height: 1.6; max-width: 44rem; margin: 0 auto; padding: 2rem 1.25rem 5rem; }}
  h1 {{ font-size: 1.6rem; }}
  h2 {{ font-size: 1.15rem; margin-top: 2.2rem; }}
  code {{ background: rgba(127,127,127,.18); padding: .1em .35em; border-radius: .25em; }}
  .warn {{ background: rgba(220,38,38,.12); border-left: 3px solid #dc2626;
           padding: .75rem 1rem; border-radius: .3rem; }}
  .merk {{ background: rgba(127,127,127,.12); border-left: 3px solid rgba(127,127,127,.5);
           padding: .75rem 1rem; border-radius: .3rem; }}
  table {{ border-collapse: collapse; width: 100%; margin: 1rem 0; }}
  th, td {{ text-align: left; padding: .45rem .6rem; border-bottom: 1px solid rgba(127,127,127,.3);
            vertical-align: top; font-size: .95rem; }}
  .muted {{ opacity: .75; font-size: .9rem; }}
  nav a {{ margin-right: 1rem; }}
</style>
</head>
<body>
<nav class="muted"><a href="{weg_datenschutz}">Datenschutz</a><a href="{weg_impressum}">Impressum</a></nav>
{inhalt}
<p class="muted">Diese Seite beschreibt den tatsächlichen Stand der Software. Sie
ist keine Rechtsberatung.</p>
</body>
</html>"##
    )
}

async fn impressum(
    State(state): State<AppState>,
    Query(wahl): Query<Wahl>,
    kopf: HeaderMap,
) -> Response {
    let app = instanz_name(&state).await;
    let inhalt = impressum_seite(&angaben(&state), &app);
    rahmen(&state, gewaehlt(&wahl, &kopf), &app, "Impressum", &inhalt)
}

fn impressum_seite(a: &Angaben, app: &str) -> String {
    let hinweis = warnung(a, "sie § 5 DDG nicht");
    format!(
        r##"<h1>Impressum</h1>
{hinweis}

<h2>Angaben nach § 5 DDG</h2>
<p>{name}<br>{anschrift}</p>
<p>E-Mail: {email}</p>

<h2>Verantwortlich für den Inhalt</h2>
<p>{name}, Anschrift wie oben.</p>

<h2>Was das hier ist</h2>
<p>{app} ist eine selbst betriebene App für einen kleinen Kreis –
Nachrichten, Kalender, gemeinsame Ausgaben, Umfragen und ein paar Spiele. Der
Quelltext ist offen und steht unter der MIT-Lizenz. Die verwendete fremde
Software ist in der App unter <em>Profil → Einstellungen → Über → Verwendete
Software</em> vollständig aufgeführt.</p>

<h2>Streitbeilegung</h2>
<p>Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren
vor einer Verbraucherschlichtungsstelle teilzunehmen.</p>"##,
        app = app,
        name = a.name,
        anschrift = a.anschrift,
        email = a.email,
    )
}

/// Was die Installation über sich weiss – alles, was der Text nicht fest
/// behaupten darf. Getrennt vom Zustand, damit sich die Seite ohne Datenbank
/// prüfen lässt.
/// Biometrische Daten (Art. 9 DSGVO): was `services::inhalt::gesicht` tut.
fn gesichter_abschnitt(private_gruppen: bool) -> String {
    let privat = if private_gruppen {
        "<p><strong>Private Gesichtergruppen</strong> sind hier eingeschaltet: Mitglieder dürfen \
         auch Gesichter anderer Leute für sich benennen. Dann speichert der Server auch deren \
         Beschreibung. Sehen kann eine solche Gruppe nur, wer sie angelegt hat; sie wird anderen \
         nicht vorgeschlagen. Möchtest du das für dein Gesicht nicht, schreib uns – wir löschen \
         es.</p>\n"
    } else {
        ""
    };
    format!(
        "<h2>Personen auf Fotos und in Videos</h2>\n<p>Unter Einstellungen → „Ich auf Fotos“ \
         kannst du einwilligen, dass dein Konto mit Gesichtsdaten verknüpft wird. Voreingestellt \
         ist das aus. Nur dann speichern wir Zahlenreihen, die dein Gesicht beschreiben \
         (biometrische Daten), vergleichen sie auf unserem eigenen Server mit den Gesichtern auf \
         nicht verschlüsselten Fotos und in Videos und merken uns, wo du vermutlich zu sehen \
         bist, damit die Suche dich findet. Das Foto, auf dem du dein Gesicht zeigst, bewahren wir nicht \
         auf. Deinen Namen sieht dort, wer die Datei öffnen darf; du bestätigst oder lehnst ab. \
         Rechtsgrundlage ist deine ausdrückliche Einwilligung (Art. 6 Abs. 1 lit. a und Art. 9 \
         Abs. 2 lit. a DSGVO). Sie ist freiwillig; du kannst sie dort jederzeit widerrufen, dann \
         löschen wir alles davon sofort. Ebenso verschwinden die Gesichtsdaten zu einer Datei, sobald sie \
         gelöscht, verschlüsselt, in den Tresor gelegt oder von der Kontextsuche ausgenommen \
         wird, und alle deine Gesichtsdaten mit deinem Konto. In deinem Datenexport stehen sie mit drin.</p>\n\
         <p>Zusätzlich kannst du dort erlauben, dass <strong>andere Mitglieder</strong> dein Gesicht auf Fotos, die sie öffnen dürfen, deinem Konto zuordnen. Auch das ist aus, bis du gesondert einwilligst. Eine solche Zuordnung ist nur ein Vorschlag mit dem Namen dessen, der sie gemacht hat: Eine Beschreibung des Gesichts speichern wir erst, wenn du sie selbst bestätigst. Ablehnen kannst du sie immer, auch wenn du die Datei nicht öffnen darfst, und mit dem Ausschalten verschwinden alle unbestätigten.</p>\n\
         <p>Wer nicht eingewilligt hat, wird nicht erkannt: Gibt es hier eingewilligte Mitglieder, \
         sucht das Programm zwar alle Gesichter im Bild und vergleicht sie, verwirft das Ergebnis aber sofort. Übrig \
         bleibt nur, wie viele Gesichter zu sehen sind.</p>\n{privat}\
         <p>Unabhängig davon können Mitglieder von Hand eintragen, wer auf einem Bild ist. Das ist \
         keine Gesichtserkennung. Bist du so markiert, kannst du dich in denselben \
         Einstellungen selbst entfernen; niemand anderes kann dich dort dann wieder eintragen.</p>\n"
    )
}

struct Lage {
    /// Name der Instanz, schon für HTML gesichert.
    app: String,
    angaben: Angaben,
    dateien: String,
    verschluesselt: bool,
    push_bereit: bool,
    sitzung_tage: u64,
    registrierung: RegistrationMode,
    r2: bool,
    /// `Some`, wenn eine Kaltablage eingerichtet ist: deren Beschreibung
    /// (`KALT_HOSTING`), sofern eingetragen.
    kalt: Option<Option<String>>,
    turn: bool,
    stun: Vec<String>,
    /// Ob der eigene Übersetzer-Dienst eingetragen ist (`UEBERSETZEN_URL`).
    uebersetzen: bool,
    /// Ob Geräte Sprachpakete für das Übersetzen auf dem Gerät bekommen.
    uebersetzen_geraet: bool,
    /// Ob Protokolle zusammengefasst werden können (`ZUSAMMENFASSEN_URL`).
    zusammenfassen: bool,
    office: bool,
    /// Ob der Inhaltsdienst für „Nach Inhalt suchen“ eingetragen ist (`INHALT_URL`).
    inhaltssuche: bool,
    /// Private Gesichtergruppen erlaubt (Stufe 4 der Inhaltssuche).
    private_gesichter: bool,
    /// Ob ein GIPHY-Schlüssel eingetragen ist (`GIPHY_API_KEY`).
    gifs: bool,
    /// Wer die Mails zustellt, wenn über Brevo versendet wird
    /// (`MAIL_DIENST_ANGABE` oder die Vorgabe); `None` ohne Versand.
    mail_dienst: Option<String>,
}

/// Nur der Rechnername einer `stun:`/`turn:`-Adresse – ohne Anmeldedaten,
/// Hafen oder Parameter.
fn rechner(adresse: &str) -> String {
    let ohne_schema = adresse.split_once(':').map_or(adresse, |(_, rest)| rest);
    let ohne_konto = ohne_schema.rsplit('@').next().unwrap_or(ohne_schema);
    let name = ohne_konto
        .split(['?', '/'])
        .next()
        .unwrap_or(ohne_konto)
        .rsplit_once(':')
        .map_or(ohne_konto, |(name, _)| name);
    sicher(name)
}

async fn datenschutz(
    State(state): State<AppState>,
    Query(wahl): Query<Wahl>,
    kopf: HeaderMap,
) -> Response {
    let config = &state.config;
    let dateien = match config.storage_driver {
        StorageDriver::Local => "auf demselben Server, im Dateisystem".to_string(),
        StorageDriver::S3 | StorageDriver::R2 => {
            let ort = config
                .s3
                .as_ref()
                .and_then(|s3| s3.endpoint.as_deref())
                .map(sicher)
                .unwrap_or_else(|| "einem S3-kompatiblen Speicher".into());
            format!("in einem Objektspeicher unter <code>{ort}</code>")
        }
    };
    let mut stun: Vec<String> = config.stun_urls.iter().map(|a| rechner(a)).collect();
    stun.dedup();
    let lage = Lage {
        app: instanz_name(&state).await,
        angaben: angaben(&state),
        dateien,
        verschluesselt: config.media_key.is_some(),
        push_bereit: state.push.bereit(&state.pool).await,
        sitzung_tage: config.refresh_token_ttl.as_secs() / 86_400,
        registrierung: config.registration_mode,
        r2: matches!(config.storage_driver, StorageDriver::R2),
        kalt: (!matches!(config.kalt_treiber, KaltTreiber::Aus))
            .then(|| config.kalt_hosting.as_deref().map(sicher)),
        turn: !config.turn_urls.is_empty() && config.turn_secret.is_some(),
        stun,
        uebersetzen: !config.uebersetzen_url.is_empty(),
        uebersetzen_geraet: crate::modules::uebersetzen::geraet::an(),
        zusammenfassen: !config.zusammenfassen_url.is_empty(),
        office: !config.office_url.is_empty(),
        inhaltssuche: !config.inhalt_url.is_empty(),
        private_gesichter: sqlx::query_scalar("select private_gruppen from gesicht_einstellungen")
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten()
            .unwrap_or(false),
        gifs: !config.giphy_api_key.is_empty(),
        mail_dienst: (config.mail.modus == crate::mail::MailModus::Brevo).then(|| {
            config
                .mail
                .dienst_angabe
                .as_deref()
                .map(sicher)
                .unwrap_or_else(|| "Brevo (Sendinblue SAS, Paris, Frankreich)".into())
        }),
    };
    rahmen(
        &state,
        gewaehlt(&wahl, &kopf),
        &lage.app,
        "Datenschutz",
        &datenschutz_seite(&lage),
    )
}

fn datenschutz_seite(lage: &Lage) -> String {
    let a = &lage.angaben;
    let hinweis = warnung(a, "sie Artikel 13 der Datenschutz-Grundverordnung nicht");

    /*
     * Was diese Installation über sich selbst weiß.
     *
     * Jede dieser Zeilen stand hier vorher als feste Behauptung im Text – und
     * mindestens eine davon war falsch. Jetzt kommen sie aus derselben
     * Konfiguration, nach der sich auch die Software richtet. Damit können
     * Text und Verhalten nicht mehr auseinanderlaufen.
     */
    let dateien = &lage.dateien;
    let verschluesselt = if lage.verschluesselt {
        "Sie liegen dort <strong>verschlüsselt</strong> (AES-256-GCM, ein eigener Schlüssel je \
         Datei). Wer die Dateien in die Hand bekäme, ohne den Schlüssel zu haben, kann sie nicht \
         lesen. Der Schlüssel liegt in der Konfiguration des Servers; wer den Server selbst \
         übernimmt, hat ihn also auch."
    } else {
        "Sie liegen dort <strong>unverschlüsselt</strong>. Wer Zugriff auf den Speicher hat, kann \
         sie ansehen. (Die Verschlüsselung ist eingebaut und wird eingeschaltet, sobald \
         <code>MEDIA_KEY</code> gesetzt ist.)"
    };
    let push = if lage.push_bereit {
        "eingerichtet"
    } else {
        "auf diesem Server nicht eingerichtet – es werden keine Benachrichtigungen verschickt"
    };
    let tage = lage.sitzung_tage;
    let einladung = match lage.registrierung {
        RegistrationMode::Open => "Ein Konto kann jeder anlegen, der die Adresse kennt.",
        RegistrationMode::Invite => "Ein Konto kann nur anlegen, wer einen Einladungscode hat.",
        RegistrationMode::Closed => {
            "Neue Konten legt zurzeit nur der Betreiber an; die Selbstregistrierung ist zu."
        }
    };
    /*
     * Der Satz zum Drittland haengt am Speicherort und darf nicht pauschal
     * dastehen. Cloudflare R2 gehoert einem US-Unternehmen; wer es einstellt,
     * uebermittelt in ein Drittland, und die Erklaerung muss das sagen.
     */
    let drittland = if lage.r2 {
        "Der Dateispeicher ist Cloudflare R2. Cloudflare ist ein US-Unternehmen; die \
         Übermittlung stützt sich auf dessen Zertifizierung im EU-US Data Privacy Framework \
         und auf Standardvertragsklauseln. Die zweite Übermittlung ausserhalb der EU sind \
         Push-Benachrichtigungen – siehe unten."
    } else {
        "Eine Übermittlung in Länder ausserhalb der EU findet dabei nicht statt. Die einzige \
         Ausnahme sind Push-Benachrichtigungen – siehe unten."
    };
    let hosting = a.hosting.clone().unwrap_or_else(|| {
        "<em>— nicht eingetragen. Zu setzen als <code>OPERATOR_HOSTING</code>, damit hier steht, \
         wer den Server wirklich betreibt. —</em>"
            .to_string()
    });
    /*
     * Die Kaltablage ist ein zweiter Ort, an dem Dateien liegen können – und
     * damit ein zweiter Anbieter. Steht sie an, gehört sie in „Wo die Daten
     * liegen“; ist sie aus, wäre jeder Satz darüber falsch.
     */
    let kalt = match &lage.kalt {
        None => String::new(),
        Some(beschreibung) => {
            let wo = beschreibung.clone().unwrap_or_else(|| {
                "<em>— nicht eingetragen. Zu setzen als <code>KALT_HOSTING</code>, damit hier \
                 steht, wer diesen Speicher betreibt und wo er steht. —</em>"
                    .to_string()
            });
            let schutz = if lage.verschluesselt {
                "Auch dort liegen sie verschlüsselt, mit denselben Schlüsseln; der Speicher \
                 selbst bekommt nur Geheimtext zu sehen."
            } else {
                "Sie liegen dort so wie auf dem Server – also unverschlüsselt."
            };
            format!(
                "<p><strong>Kaltablage.</strong> Wird der Platz auf dem Server knapp, verschiebt \
                 er Dateien, die länger niemand angesehen hat, in einen zweiten Speicher \
                 (per SFTP, etwa eine Storage Box); oft angesehene holt er zurück. In der App \
                 merkst du davon nur, dass so eine Datei beim ersten Öffnen etwas länger lädt. \
                 {wo}</p><p>{schutz} Für das Zurückholen zählt der Server je Datei und Tag, wie \
                 oft sie geöffnet wurde – ohne festzuhalten, von wem. Diese Zähler fallen nach \
                 400 Tagen weg.</p>"
            )
        }
    };
    /*
     * Übersetzen nur beschreiben, was eingerichtet ist – und genau so, wie es
     * läuft: auf dem Gerät nichts an niemanden, auf dem Server nur für
     * seltene Sprachen, eigener Dienst, Zwischenspeicher nur im
     * Arbeitsspeicher.
     */
    let geraet = if lage.uebersetzen_geraet {
        "<p><strong>Auf deinem Gerät:</strong> Lädst du in den Einstellungen ein \
         Sprachpaket herunter, übersetzt dein Gerät selbst (mit der Übersetzungstechnik aus \
         Firefox). Der Text verlässt dabei dein Gerät nicht – weder zu uns noch zu sonst \
         jemandem. Die Sprachpakete holt unser Server einmalig bei Mozilla und gibt sie dir \
         weiter; Mozilla erfährt dadurch nichts über dich. Unser Server sieht nur, welches \
         Sprachpaket dein Konto herunterlädt, nie einen Nachrichtentext. Die Pakete liegen \
         im Speicher deines Browsers, bis du sie entfernst.</p>\n"
            .to_string()
    } else {
        String::new()
    };
    let server = if lage.uebersetzen {
        format!(
            "<p><strong>Auf unserem Server:</strong> Nur für Sprachen, die dein Gerät nicht \
             kann (etwa Irisch), oder wenn dein Gerät gar nicht selbst übersetzen kann, geht \
             der Text an ein Übersetzungsprogramm, das <strong>auf unserem eigenen \
             Server</strong> läuft. Der Text geht an keinen fremden Dienst und verlässt den \
             Server nicht. Übersetzt wird nur, was du ohnehin sehen darfst, ohne Formatierung \
             und mit verdeckten Spoilern. Dein Gerät schickt die von ihm erkannte \
             Ausgangssprache mit. Das Ergebnis merkt sich der Server höchstens {stunden} \
             Stunden im Arbeitsspeicher, damit dieselbe Nachricht nicht zweimal übersetzt \
             werden muss; es wird nicht in die Datenbank geschrieben und ist nach einem \
             Neustart fort. Das Übersetzungsprogramm selbst speichert keine Texte.</p>\n",
            stunden = crate::modules::uebersetzen::GUELTIG.as_secs() / 3600,
        )
    } else {
        String::new()
    };
    /*
     * Inhaltssuche: nur, wenn der Dienst eingerichtet ist – mit der
     * Namensnennung, die die Ortsliste (CC BY 4.0) verlangt.
     */
    let inhaltssuche = if lage.inhaltssuche {
        "<h2>Nach Inhalt suchen</h2>\n<p>Damit die Dateisuche auch den Inhalt findet, liest \
         ein Programm <strong>auf unserem eigenen Server</strong> den Text von PDFs und \
         Dokumenten (gescannte Seiten per Texterkennung) und in Fotos, berechnet aus Texten, Fotos \
         und einzelnen Bildern aus Videos eine Bedeutungsbeschreibung – eine Zahlenreihe, mit \
         der sich „grüner Hut“ mit dem vergleichen lässt, was zu sehen ist – und ordnet die \
         GPS-Daten von Fotos und Videos dem nächsten Ort zu. Was in Audiodateien, \
         Sprachnachrichten und Videos gesprochen wird, schreibt es mit (je Aufnahme höchstens die \
         ersten drei Stunden); wer spricht, wird nicht erkannt. Gesichter erkennt es nur wieder, \
         wenn jemand für sich selbst zugestimmt hat (nächster Abschnitt). Nichts \
         davon geht an einen fremden Dienst. Gespeichert werden der erkannte Text und die Mitschrift, diese \
         Beschreibung (bei Aufnahmen mit der Stelle, nicht das Bild oder der Ton selbst) und der Ortsname in der Datenbank deiner Instanz; gefunden wird eine \
         Datei nur von Personen, die sie ohnehin öffnen dürfen. Dateien, die du „von der \
         Kontextsuche ausnimmst“, werden nicht erfasst, schon Erfasstes wird gelöscht. \
         Verschlüsselte Dateien und Dateien im Tresor liest der Server nie. Wird eine Datei \
         gelöscht, verschwinden auch ihre Inhaltsdaten. Ortsnamen: GeoNames \
         (geonames.org), Lizenz CC BY 4.0.</p>\n"
            .to_string()
            + &gesichter_abschnitt(lage.private_gesichter)
    } else {
        String::new()
    };
    let zusammenfassung = if lage.zusammenfassen {
        "<p><strong>Zusammenfassung eines Protokolls.</strong> Wer den Entwurf hat, kann ihn von \
         einem Sprachmodell zusammenfassen lassen, das <strong>auf unserem eigenen Server</strong> \
         läuft. Angeboten wird das nur, wenn alle beim Zustimmen darauf hingewiesen wurden, und nie \
         in verschlüsselten Anrufen und Chats. Der Text des Entwurfs und das Ergebnis liegen nur im \
         Arbeitsspeicher, höchstens 30 Minuten nach dem Ende; danach oder nach dem Abholen sind sie \
         fort. Nichts davon geht an einen fremden Dienst, und das Modell lernt nicht daraus. Die \
         Zusammenfassung kann falsch sein; ein Mensch prüft sie, bevor sie im Chat steht. \
         Entscheidungen über Personen trifft sie nicht.</p>\n"
    } else {
        ""
    };
    let office = if lage.office {
        "<h2>Word, Excel und PowerPoint</h2>\n<p>Öffnest du eine solche Datei in der App, \
         verarbeitet sie der Editor <strong>auf unserem eigenen Server</strong>; sie geht an keinen \
         fremden Dienst. Wer die Datei gerade mit dir offen hat, sieht deinen Namen und was du \
         änderst. Gespeichert werden der neue Stand, wer zuletzt geändert hat und wann, dazu bis zu \
         20 frühere Stände; sie verschwinden zusammen mit der Datei. Verschlüsselte Dateien lassen \
         sich so nicht öffnen, weil der Server sie nicht lesen kann.</p>\n\n"
    } else {
        ""
    };
    // Gesprochen wird nur auf dem Gerät (`apps/web/src/lib/vorlesen`).
    let vorlesen = if crate::modules::uebersetzen::sprache_zu_text::an() {
        "<h2>Vorlesen</h2>\n<p>Lässt du dir etwas vorlesen, spricht dein Gerät selbst. Der Text \
         verlässt es dabei nicht. Die Stimmen holt unser Server einmalig bei Hugging Face und \
         gibt sie dir weiter; Hugging Face erfährt dadurch nichts über dich. Unser Server sieht \
         nur, welche Stimme dein Konto herunterlädt, nicht, was oder wann sie vorliest. Für \
         Sprachen ohne eigene Stimme nimmt die App eine deines Geräts, aber nur eine, die laut \
         Browser ohne Internet spricht.</p>\n\n"
    } else {
        ""
    };
    let uebersetzen = if lage.uebersetzen || lage.uebersetzen_geraet {
        format!(
            "<h2>Nachrichten übersetzen</h2>\n<p>„Übersetzen“ im Menü einer Nachricht \
             übersetzt nur, wenn du darauf tippst; automatisch übersetzt wird nichts.</p>\n\
             {geraet}{server}\n"
        )
    } else {
        String::new()
    };
    /*
     * GIF-Suche nur beschreiben, wenn sie eingerichtet ist – und ehrlich:
     * GIPHY verbietet Proxys (siehe `modules/gifs.rs`), also sieht GIPHY die
     * Adresse des Geräts. Das muss hier stehen, nicht verschwiegen werden.
     */
    let gifs = if lage.gifs {
        "<h2>GIF-Suche (GIPHY)</h2>\n<p>Die GIF-Suche nutzt den Dienst <strong>GIPHY</strong> \
         (GIPHY, Inc., New York, USA – ein Unternehmen von Shutterstock). Öffnest du die \
         GIF-Auswahl, fragt <strong>dein Gerät direkt</strong> bei GIPHY nach Trends und \
         deinen Suchbegriffen und lädt die Vorschaubilder von dort. GIPHY erhält dabei deine \
         IP-Adresse, die Suchbegriffe, die Art deines Browsers und unseren App-Schlüssel – \
         über unseren Server leiten dürfen wir das nach den Bedingungen von GIPHY nicht. \
         Die Daten gehen damit in die USA, ein Land ausserhalb der EU; es gilt die \
         Datenschutzerklärung von GIPHY. Wir schicken GIPHY keine Namen, keine Konto-Kennung \
         und keine Nutzungsstatistik (die freiwilligen „Analytics“-Meldungen senden wir \
         nicht).</p>\n<p>Schickst du ein GIF, stehen in der Nachricht nur seine Kennung, \
         der Titel, die Masse und die Adressen bei GIPHY; die Datei selbst legen wir nicht \
         auf unserem Server ab. Wer das GIF im Chat sieht, lädt es ebenfalls direkt von \
         GIPHY. Suchergebnisse speichert unser Server nicht.</p>\n<p>Abschalten: In den \
         Einstellungen (Privatsphäre) unter „GIF-Suche anzeigen“. Dann zeigt die App keine \
         GIF-Auswahl, und empfangene GIFs werden erst geladen, wenn du darauf tippst – vorher \
         erfährt GIPHY nichts von dir. Rechtsgrundlage ist deine Einwilligung durch das \
         Benutzen der Funktion (Art. 6 Abs. 1 lit. a DSGVO).</p>\n\n"
    } else {
        ""
    };
    /*
     * E-Mail: Wer zustellt, steht nur da, wenn wirklich über Brevo versendet
     * wird – sonst verlässt keine Mail den Server, und einen Dienstleister zu
     * nennen, der nichts bekommt, wäre falsch.
     */
    let mail_versand = match &lage.mail_dienst {
        Some(dienst) => format!(
            "Zugestellt werden die Mails über den Versanddienst <strong>{dienst}</strong> als \
             Auftragsverarbeiter (Art. 28 DSGVO). Er erhält dafür deine Adresse, Betreff und \
             Inhalt der Mail und verarbeitet sie in der EU. Er speichert Zustellprotokolle \
             nach seinen eigenen Fristen."
        ),
        None => "Auf diesem Server ist derzeit kein Versanddienst eingerichtet; es verlassen \
                 keine Mails den Server."
            .to_string(),
    };
    let mail_abschnitt = format!(
        "<h2>E-Mails</h2>\n<p>Wir schreiben dir nur, wenn es dein Konto betrifft: den Link zum \
         Bestätigen deiner Adresse, den Link zum Zurücksetzen des Passworts und Hinweise wie \
         „Dein Passwort wurde geändert“, „Deine Adresse soll geändert werden“ oder „Ein Admin \
         hat einen Notfall-Code erstellt“. <strong>Keine Werbung, keine Newsletter, keine \
         Weitergabe.</strong> {mail_versand}</p>\n<p>Die Links sind zufällig und gelten nur \
         einmal – zum Bestätigen 48 Stunden, zum Zurücksetzen eine Stunde. Gespeichert ist nur \
         ein Prüfwert davon; der Link selbst entsteht erst beim Versenden und steht in keiner \
         Tabelle. Jede Mail wartet bis zum Versand in einer Warteschlange auf unserem Server; \
         danach bleiben dort nur Empfänger, Art und Zustellstatus, 30 Tage lang, damit wir \
         Zustellprobleme erkennen und niemanden mit Mails überschütten.</p>\n         <p><strong>Welche Mails es gibt und was du einstellen kannst</strong> (Einstellungen → \
         E-Mails; Mails gehen nur an eine <em>bestätigte</em> Adresse):</p>\n<ul>\n         <li><strong>Sicherheitshinweise</strong> – neue Anmeldung auf einem bisher unbekannten \
         Gerät, Passwort oder Adresse geändert, Passkey hinzugefügt oder entfernt, zweiter Faktor \
         ein- oder ausgeschaltet, Ersatzcode benutzt oder neu erzeugt. Immer an, \
         nicht abschaltbar: Sie schützen dein Konto (Art. 6 Abs. 1 lit. b und Art. 32 DSGVO). \
         Ein „Gerät“ ist dabei nur die grobe Angabe Browser und System (etwa „Firefox auf \
         Linux“), gespeichert mit erstem und letztem Auftreten, bis du dein Konto löschst – \
         keine IP-Adresse, kein Standort, kein Geräte-Fingerabdruck.</li>\n         <li><strong>Termine</strong> – Einladung mit Kalenderdatei (.ics), Änderung und Absage, \
         wahlweise immer oder nur, wenn du seit 7 Tagen nicht in der App warst; dazu auf Wunsch \
         die Erinnerung vor dem Termin. Vorgabe: aus.</li>\n         <li><strong>Wöchentliche Zusammenfassung</strong> ungelesener Nachrichten zur gewählten \
         Zeit – nur wenn es Ungelesenes gibt, ohne stummgeschaltete oder geleerte Chats und ohne \
         selbstlöschende oder einmal ansehbare Nachrichten; mit Textvorschau nur, wenn du \
         Vorschauen auch in Mitteilungen erlaubst, sonst nur Anzahlen. Vorgabe: aus.</li>\n         <li><strong>Ausgaben</strong> – am Monatsersten die offenen Beträge je Chat. Vorgabe: aus.</li>\n         <li><strong>Verwaltung</strong> (nur Admins) – neue Meldung (ohne Inhalt), \
         Beitrittsanfrage, Platte fast voll, gescheiterte Sicherung, Storage Box nicht \
         erreichbar. Abschaltbar.</li>\n         <li><strong>Konto</strong> – der Link zu deinem Datenexport (24 Stunden, einmal, nur \
         angemeldet abrufbar; der Export liegt bis dahin in unserer \
         Datenbank und wird nach dem Abruf oder spätestens nach 24 Stunden gelöscht) und nach \
         dem Löschen deines Kontos eine letzte Bestätigung an die zuletzt bestätigte Adresse; \
         danach speichern wir die Adresse nicht weiter.</li>\n</ul>\n         <p>Rechtsgrundlage für Termine, Zusammenfassung, Ausgaben und Bot-Mails ist deine \
         Einwilligung durch das Einschalten (Art. 6 Abs. 1 lit. a DSGVO), jederzeit widerrufbar \
         über denselben Schalter oder den Link in jeder Mail; für Verwaltungsmails das \
         berechtigte Interesse am sicheren Betrieb (Art. 6 Abs. 1 lit. f DSGVO); für Export und \
         Löschbestätigung deine Rechte aus Art. 15, 17 und 20 DSGVO (Art. 6 Abs. 1 lit. c).</p>\n\n"
    );
    let turn = if lage.turn {
        "Kommt keine direkte Verbindung zustande (etwa hinter strengen Firmen- oder \
         Mobilfunk-Netzen), läuft der Strom über einen Vermittlungsserver (TURN), den der \
         Betreiber dieser App stellt. Ton und Bild bleiben dabei verschlüsselt; der \
         Vermittlungsserver sieht nur die IP-Adressen beider Seiten und wie viele Daten \
         fliessen."
    } else {
        "Ein Vermittlungsserver (TURN) ist auf diesem Server nicht eingerichtet; ohne direkte \
         Verbindung kommt ein Anruf nicht zustande."
    };
    let stun = if lage.stun.is_empty() {
        String::new()
    } else {
        format!(
            " Damit die Geräte ihre Adresse im Netz herausfinden, fragen sie beim \
             Verbindungsaufbau einen STUN-Dienst ({}); der sieht dabei deine IP-Adresse, aber \
             nichts vom Gespräch.",
            lage.stun.join(", ")
        )
    };

    format!(
        r##"<h1>Datenschutz</h1>
{hinweis}

<h2>Wer verantwortlich ist</h2>
<p>{name}<br>{anschrift}<br>{email}</p>
<p>Ein Datenschutzbeauftragter ist nicht bestellt. Bei Fragen zum Datenschutz wende
dich bitte direkt an diese Adresse.</p>

<h2>Worum es hier geht</h2>
<p>{app} ist eine selbst betriebene App für einen kleinen Kreis. Es gibt
<strong>keine Werbung, keine Analyse-Werkzeuge, kein Tracking</strong> und keine
Weitergabe an Dritte zu Werbezwecken. Die Seite lädt von sich aus nichts von
fremden Servern – keine Schriftart, kein Symbol, kein Zählpixel. Es wird nichts
gespeichert, was die App nicht zum Funktionieren braucht.</p>
<p>Es gibt <strong>eine</strong> Ausnahme, und sie schaltest du selbst ein: das
Streamen auf einen Chromecast. Solange du das nicht tust, gilt der Satz oben
ohne Einschränkung. Was dabei geschieht, steht weiter unten unter
„Streamen auf einen Fernseher". Bei Anrufen gehen Ton und Bild direkt zwischen
den Geräten – was das bedeutet, steht unter „Anrufe".</p>

<h2>Was du angeben musst – und was nicht</h2>
<p>Für ein Konto brauchen wir drei Dinge: einen Benutzernamen, ein Passwort und eine
E-Mail-Adresse. {einladung}</p>
<p><strong>Wozu die E-Mail-Adresse:</strong> zum Anmelden (statt des Benutzernamens),
um sie einmal per Link zu bestätigen, um ein vergessenes Passwort zurückzusetzen und
für Sicherheitshinweise zu deinem Konto. Bestätigt werden muss sie, weil nur eine
Adresse, die nachweislich dir gehört, ein Passwort zurücksetzen darf – ein Tippfehler
würde sonst Reset-Links an Fremde schicken. Andere Mitglieder sehen deine Adresse nicht,
auch die Verwaltung nicht (sie sieht nur, ob eine bestätigte Adresse da ist). Konten aus
der Zeit vor der E-Mail-Pflicht werden einmal danach gefragt.</p>
<p>Alles andere ist freiwillig: Anzeigename, Profilbild, „Über mich“,
Zahlungsangaben, Benachrichtigungen, Kalender-Abo, Anmeldung per Passkey, zweiter Faktor
(Authenticator-App). Lässt du
davon etwas weg, funktioniert die betreffende Sache nicht – das Konto und der Rest
der App schon.</p>
<p><strong>Passwort vergessen?</strong> Auf der Anmeldeseite bekommst du einen Link an
deine bestätigte Adresse. Die Antwort dort ist immer dieselbe, ob es die Adresse gibt
oder nicht. Nach dem Zurücksetzen sind alle deine Geräte abgemeldet, und an deine
Adresse geht ein Hinweis.</p>
<p><strong>Kein Zugriff mehr auf deine E-Mails?</strong> Dann bleibt ein Notfallweg:
Du meldest dich bei einem Admin dieser Instanz. Er prüft persönlich, dass du es bist –
im Gespräch oder per Rückfrage über einen ihm bekannten Kontakt – und erzeugt erst dann
einen <strong>Einmal-Code</strong>. Dabei muss er bestätigen, dass er die Identität
geprüft hat, und eine Begründung eintragen; festgehalten wird, wer wann für wen mit
welcher Begründung einen Code erzeugt, zurückgezogen oder eingelöst hat. An deine
hinterlegte Adresse geht eine Benachrichtigung (ohne den Code). Mit dem Code setzt du am
Anmeldebildschirm selbst ein neues Passwort; der Admin erfährt es nicht. Er gilt 24
Stunden und nur einmal, gespeichert ist nur ein Prüfwert. Danach sind alle Geräte
abgemeldet, und bei der nächsten Anmeldung zeigt dir die App, dass und wann das
geschah. So wird nur nach Prüfung zurückgesetzt, und alles bleibt nachvollziehbar – das
ist die „angemessene Sicherheit“, die Art. 32 DSGVO verlangt. Die Kehrseite: Ein Admin
könnte so ein Konto übernehmen – du merkst es aber an der Benachrichtigung und daran,
dass dein altes Passwort nicht mehr geht.</p>

<h2>Was gespeichert wird</h2>
<table>
<tr><th>Was</th><th>Wozu</th><th>Wie lange</th></tr>
<tr><td>Benutzername, Anzeigename, Passwort (nur als Prüfwert, nie im Klartext)</td>
    <td>Damit du dich anmelden kannst und andere dich erkennen. Anzeigename, Benutzername und Profilbild sehen alle Mitglieder, etwa beim Anlegen einer Gruppe</td>
    <td>Bis du dein Konto löschst</td></tr>
<tr><td>E-Mail-Adresse, ob und wann sie bestätigt wurde, eine beantragte neue Adresse</td>
    <td>Anmelden, Passwort zurücksetzen, Sicherheitshinweise (siehe „E-Mails“)</td>
    <td>Bis du sie änderst oder dein Konto löschst</td></tr>
<tr><td>Links zum Bestätigen und Zurücksetzen (nur als Prüfwert); Mail-Warteschlange
        (Empfänger, Art, Zustellstatus)</td>
    <td>Die Links prüfen; Zustellung, Wiederholung, Schutz vor Mail-Fluten</td>
    <td>Links bis zum Einlösen oder Ablauf und höchstens eine Woche danach; die
        Warteschlange 30 Tage nach dem Versand</td></tr>
<tr><td>Geburtstag (nur Tag und Monat, freiwillig)</td>
    <td>Damit Kontakte und Geburtstags-Bots daran denken</td>
    <td>Bis du ihn entfernst oder dein Konto löschst</td></tr>
<tr><td>Profilbild, „Über mich“, Farbe</td>
    <td>Damit man dich in der Liste wiedererkennt</td>
    <td>Bis du sie änderst oder dein Konto löschst</td></tr>
<tr><td>Nachrichten, Bilder, Videos, Sprachnachrichten, Dateien, Termine, Umfragen,
        Spielstände, gemeinsame Ausgaben</td>
    <td>Das ist der Dienst selbst</td>
    <td>Bis du sie löschst oder dein Konto</td></tr>
<tr><td>Bearbeitungsverlauf: bei jeder Änderung einer Nachricht der Text davor</td>
    <td>Damit alle im Chat sehen können, was geändert wurde – eine Zusage soll sich nicht
        unbemerkt in eine Absage verwandeln lassen. <strong>Den alten Text sehen alle
        Mitglieder des Chats.</strong></td>
    <td>Bis die Nachricht für alle gelöscht wird</td></tr>
<tr><td>Erwähnungen (@Name, @alle) – wer in einer Nachricht erwähnt wurde</td>
    <td>Damit der Chat dir ungelesene Erwähnungen zeigt</td>
    <td>Mit der Nachricht</td></tr>
<tr><td>Entwürfe: was du in einen Chat getippt, aber nicht abgeschickt hast, samt der
        Nachricht, auf die du antwortest</td>
    <td>Damit der Entwurf auf all deinen Geräten weitergeht. Nur du siehst ihn.</td>
    <td>Bis du ihn abschickst oder leerst, den Chat verlässt oder dein Konto löschst</td></tr>
<tr><td>Gespeicherte Nachrichten (Stern)</td>
    <td>Deine Merkliste; nur du siehst sie</td>
    <td>Bis du den Stern entfernst oder die Nachricht verschwindet</td></tr>
<tr><td>Reaktionen, Tippanzeige, „zuletzt gesehen“</td>
    <td>Damit ein Gespräch sich wie eines anfühlt</td>
    <td>„Zuletzt gesehen“ wird laufend überschrieben; die Tippanzeige wird gar nicht
        gespeichert, sondern nur weitergereicht</td></tr>
<tr><td>Zustell- und Lesestand: bis zu welcher Nachricht deine Geräte den Verlauf
        empfangen und du ihn gelesen hast – und <strong>wann</strong> das jeweils war</td>
    <td>Für die Haken (zugestellt, gelesen) und die Nachrichteninfo, in der die
        Absenderin einer Nachricht sieht, wann sie bei wem ankam und gelesen wurde (siehe
        unten, was davon abschaltbar ist)</td>
    <td>Jedes Vorrücken bleibt als Zeile stehen, bis du den Chat verlässt, er gelöscht
        wird oder dein Konto</td></tr>
<tr><td>„Chat offen“: welchen Chat ein Gerät gerade auf dem Bildschirm hat</td>
    <td>Damit du für einen Chat, den du gerade liest, keine Benachrichtigung bekommst</td>
    <td>Verfällt nach etwa 35 Sekunden ohne Erneuerung und wird dann gelöscht</td></tr>
<tr><td>Zahlungsangaben, wenn du sie hinterlegst (PayPal.Me-Name, IBAN, BIC,
        Kontoinhaber, Notiz)</td>
    <td>Damit dir andere aus der Gruppe Geld zurückschicken können, ohne jedes Mal
        zu fragen</td>
    <td>Bis du sie löschst oder dein Konto</td></tr>
<tr><td>Anmelde-Sitzungen (Browserkennung des Geräts, Anmeldezeit, zuletzt aktiv)</td>
    <td>Damit du angemeldet bleibst und unter „Einstellungen → Geräte“ siehst, wo
        du angemeldet bist, und einzelne oder alle anderen Geräte abmelden kannst</td>
    <td>{tage} Tage ohne Nutzung; der Eintrag selbst wird spätestens eine Woche
        danach entfernt</td></tr>
<tr><td>Passkeys, wenn du welche anlegst (öffentlicher Schlüssel, Kennung, Zähler)</td>
    <td>Anmelden ohne Passwort</td>
    <td>Bis du den Passkey oder dein Konto löschst</td></tr>
<tr><td>Zweiter Faktor, wenn du ihn einschaltest: das Geheimnis für die
        Authenticator-App (verschlüsselt), der Zeitschritt des zuletzt benutzten Codes,
        die Ersatzcodes (nur als Prüfwert) und ob sie benutzt sind; während der
        Anmeldung für höchstens fünf Minuten eine Anfrage mit der Zahl der Versuche</td>
    <td>Schutz deines Kontos, wenn jemand dein Passwort kennt. Kein fremder Dienst ist
        beteiligt – der QR-Code entsteht auf unserem Server, die App rechnet offline</td>
    <td>Bis du ihn abschaltest oder dein Konto löschst; beim Notfall-Code vom Admin wird
        er mit entfernt</td></tr>
<tr><td>Notfall-Code vom Admin (nur als Prüfwert) und das Protokoll dazu (wer, wann,
        für wen, was, mit welcher Begründung)</td>
    <td>Zurück ins Konto ohne Zugriff auf die E-Mails (siehe oben); Nachvollziehbarkeit</td>
    <td>Der Code bis zum Einlösen, Zurückziehen oder nach 24 Stunden ungültig; das
        Protokoll bis das Konto gelöscht wird</td></tr>
<tr><td>Kalender-Kennung für das Abo</td>
    <td>Damit dein Kalenderprogramm die Termine ohne Anmeldung abholen kann</td>
    <td>Bis du dein Konto löschst</td></tr>
<tr><td>Push-Abonnement (Adresse beim Push-Dienst deines Browsers, Schlüssel)</td>
    <td>Nur wenn du Benachrichtigungen erlaubst</td>
    <td>Bis du sie abschaltest</td></tr>
<tr><td>Deine Privatsphäre-Einstellungen und weitere Einstellungen (auch deine Figur im
        Spiel „Pressen“), Einstellungen je Chat (stumm, Mitteilungen, Vorschau,
        angeheftet, Ordner, Hintergrund, „geleert bis“)</td>
    <td>Damit sie auf allen deinen Geräten gelten. Deine Pressen-Figur sehen die
        Mitspielenden einer Partie.</td>
    <td>Bis du sie änderst, den Chat verlässt oder dein Konto löschst</td></tr>
<tr><td>Spiel „Pressen“: jeder gewertete Lauf (Zeiten, Menge, Gegner)</td>
    <td>Für deine Statistik; die Zeilen liest nur dein Konto</td>
    <td>Bis du dein Konto löschst</td></tr>
<tr><td>Anrufe: wer wen wann angerufen hat, ob mit Video, ob angenommen, Dauer</td>
    <td>Für die Zeile „Anruf, 3 Min.“ bzw. „verpasst“ im Chat</td>
    <td>Bis der Chat gelöscht wird; die Systemzeile im Chat wie jede Nachricht</td></tr>
<tr><td>Anrufe: die technischen Verbindungsbeschreibungen (SDP) beider Geräte – sie
        können IP-Adressen enthalten</td>
    <td>Nur für den Verbindungsaufbau</td>
    <td>Bis der Anruf endet (aufgelegt, abgelehnt, verpasst, besetzt) – dann werden sie
        im selben Schritt gelöscht; was liegen bleibt, spätestens nach zwei Stunden</td></tr>
<tr><td>Prüfsumme (SHA-256) einer in Stücken hochgeladenen Datei</td>
    <td>Um beim Umziehen und beim Prüfen des Speichers zu erkennen, ob eine Datei heil
        ist</td>
    <td>Mit der Datei</td></tr>
<tr><td>Wen du blockiert hast</td>
    <td>Damit die Sperre wirkt (siehe unten)</td>
    <td>Bis du die Person freigibst oder eines der Konten gelöscht wird</td></tr>
<tr><td>Meldungen (Grund, dein Freitext, bei einer Nachricht deren Text, wie du ihn
        beim Melden sahst; wer gemeldet hat und wen)</td>
    <td>Damit die Verwaltung Missbrauch nachgehen kann</td>
    <td>Bis die Verwaltung sie löscht; wird ein Konto gelöscht, bleibt die Meldung ohne
        dessen Namen bestehen</td></tr>
<tr><td>Einladungslinks einer Gruppe und Beitrittsanfragen</td>
    <td>Damit Admins Leute per Link einladen und Anfragen annehmen können</td>
    <td>Bis der Link zurückgezogen wird oder die Gruppe verschwindet</td></tr>
</table>

<h2>Worauf sich das stützt</h2>
<table>
<tr><th>Verarbeitung</th><th>Rechtsgrundlage</th></tr>
<tr><td>Konto, E-Mail-Adresse und die Mails zum Konto, Anmeldung, angemeldet bleiben,
        Passwort zurücksetzen, Notfall-Code vom Admin</td>
    <td>Art. 6 Abs. 1 lit. b DSGVO – Erfüllung des Nutzungsvertrags</td></tr>
<tr><td>Chats, Dateien, Termine, Umfragen, Ausgaben, Spiele, Anrufe – der Dienst selbst,
        samt Entwürfen, Stern-Liste, Bearbeitungsverlauf, Erwähnungen, Zustell- und
        Lesestand, „Chat offen“ und Chat-Export</td>
    <td>Art. 6 Abs. 1 lit. b DSGVO</td></tr>
<tr><td>Freiwilliges: Profilbild, „Über mich“, Zahlungsangaben, Kalender-Abo, Passkeys,
        zweiter Faktor</td>
    <td>Art. 6 Abs. 1 lit. a DSGVO – deine Einwilligung, jederzeit widerrufbar,
        indem du die Angabe löschst</td></tr>
<tr><td>Push-Benachrichtigungen</td>
    <td>Art. 6 Abs. 1 lit. a DSGVO – die Erlaubnis erteilst du im Browser</td></tr>
<tr><td>Meldungen und ihre Bearbeitung durch die Verwaltung; Protokoll der
        Passwort-Codes</td>
    <td>Art. 6 Abs. 1 lit. f DSGVO – berechtigtes Interesse aller Mitglieder an einem
        Dienst ohne Belästigung und ohne unbemerkte Kontoübernahme</td></tr>
<tr><td>Begrenzung der Anmeldeversuche, Protokolle, Prüfsummen, Zugriffszähler der
        Kaltablage, Sicherungen</td>
    <td>Art. 6 Abs. 1 lit. f DSGVO – berechtigtes Interesse an einem Betrieb, der
        nicht überrannt wird und keine Daten verliert</td></tr>
</table>

<h2>Wer was von dir zu sehen bekommt</h2>
<p>Das ist der Abschnitt, der in einer App unter Freunden am ehesten überrascht.</p>
<ul>
<li><strong>Deine Nachrichten, Bilder und Dateien</strong> sehen die Mitglieder des
jeweiligen Chats. Dafür sind sie da. Bearbeitest du eine Nachricht, sehen sie auch,
was vorher dastand.</li>
<li><strong>Dein Profil ist für alle Konten dieser Instanz sichtbar</strong>, nicht nur
für deine Chatpartner: <strong>Anzeigename, Profilbild und „Über mich“</strong> kann
jedes angemeldete Konto sehen, und wer deinen Namen kennt, findet dich über die
Personensuche. Schreib in „Über mich“ also nur, was alle lesen dürfen. Ausgenommen
sind nur Leute, die du blockierst: Sie sehen weder Bild noch „Über mich“.
<em>Wann du zuletzt da warst</em>, sieht nur, wem du es unter
„Einstellungen → Privatsphäre“ erlaubst (alle, Kontakte – also wer mit dir einen Chat
teilt – oder niemand).</li>
<li><strong>Dein Online-Status</strong> wird denen gemeldet, mit denen du mindestens
einen Chat teilst – es sei denn, du stellst ihn auf „niemand“.</li>
<li><strong>Dein Lesestand</strong> geht an die Mitglieder eines Chats, sobald du
den Verlauf bis unten gelesen hast; die Absenderin einer Nachricht sieht in deren Info
auch, <em>wann</em> sie bei dir ankam und wann du sie gelesen hast. Im Direktchat kannst
du die Lesebestätigungen abschalten; das gilt gegenseitig – du siehst dann auch die der
anderen nicht. Die Zustellung bleibt sichtbar, und in Gruppen bleiben auch die
Lesebestätigungen an. Ebenso gegenseitig abschaltbar ist die Tipp-Anzeige. Gefiltert
wird auf dem Server: Wer etwas nicht sehen soll, bekommt es gar nicht erst
geschickt.</li>
<li><strong>Wen du blockierst</strong>, der kann dir im Direktchat nicht mehr
schreiben, dich nicht in Gruppen holen, findet dich nicht in der Personensuche und
sieht weder dein Bild noch „Über mich“, deinen Online-Status, „zuletzt online“ oder ob
du tippst. Die Person wird über die Sperre nicht benachrichtigt. In gemeinsamen Gruppen
bleibt ihr beide Mitglied.</li>
<li><strong>Die Verwaltung</strong> (Konten mit Adminrechten) sieht die Liste aller
Konten mit Benutzername, Anzeigename, Anmeldedatum und „zuletzt gesehen“, kann Konten
entfernen und Passwort-Codes ausstellen (siehe oben). Nachrichten sieht sie dadurch
nicht.</li>
<li><strong>Wenn du jemanden meldest</strong>, sieht die Verwaltung dieser Instanz
die Meldung samt Grund, Freitext und – bei einer Nachricht – deren Text. Die
gemeldete Person erfährt nicht, wer sie gemeldet hat.</li>
<li><strong>Über einen Einladungslink</strong> sieht, wer ihn hat, vor dem Beitritt
nur Name, Bild, Beschreibung und Mitgliederzahl der Gruppe – keine Nachrichten und
keine Mitglieder. Nach dem Beitritt sieht man den Verlauf ab dem Beitritt.</li>
<li><strong>„Chat leeren“ und „für mich löschen“</strong> wirken nur bei dir: Die
anderen behalten den Verlauf, und sie erfahren nicht, dass du geleert hast.</li>
<li><strong>Ein Chat-Export</strong> enthält den Verlauf samt Namen und, wenn gewählt,
den Medien. Jedes Mitglied kann einen machen; was es danach mit der Datei tut, liegt
bei ihm.</li>
<li><strong>Deine Zahlungsangaben sieht jeder</strong>, mit dem du mindestens eine
Ausgabengruppe teilst – dafür sind sie gedacht, aber es ist gut, es zu wissen,
bevor man eine IBAN einträgt.</li>
<li><strong>In einer „anonymen“ Umfrage</strong> wird deine Stimme dem Konto
zugeordnet gespeichert. Die App zeigt sie den anderen nicht, aber sie ist in der
Datenbank vorhanden – „anonym“ heisst hier <em>nicht sichtbar</em>, nicht
<em>nicht gespeichert</em>.</li>
</ul>

<h2>Dein Tresor</h2>
<p>Jede Person hat unter „Dateien“ einen <strong>Tresor</strong>. Was dort liegt, wird
auf deinem Gerät verschlüsselt, bevor es hochgeht – auch Dateiname und Vorschaubild.
Der Betreiber dieser Instanz speichert nur Geheimtext und kann ihn nicht lesen; auch die
Verwaltung sieht weder Inhalte noch Dateinamen, nur wie viel Platz dein Tresor belegt.
Der Tresor lässt sich nicht teilen, und keine Suche findet etwas darin. Setzt du ein
Tresor-Passwort oder einen Passkey, liegt der Schlüssel nur noch in damit verschlossenen
Hüllen auf dem Server; hinterlegst du dabei keinen Wiederherstellungsschlüssel, ist der
Inhalt verloren, wenn du Passwort und Passkeys verlierst.</p>
<p class="merk"><strong>Rechtswidrige Inhalte sind auch im Tresor verboten.</strong> Erhält
der Betreiber einen begründeten Hinweis auf rechtswidrige Inhalte, kann die Verwaltung
deinen Tresor sperren (kein Hoch- und Herunterladen) oder löschen – hineinsehen kann sie
dabei nicht. Jede solche Maßnahme braucht einen Grund, wird protokolliert und dir per
E-Mail und Mitteilung bekannt gegeben.</p>

<h2>In verschlüsselten Dateien suchen</h2>
<p>Verschlüsselte Dateien kann der Server nicht lesen und damit auch nicht durchsuchen.
Schaltest du in den Einstellungen „Verschlüsselte Dateien auf diesem Gerät erfassen“ ein
(voreingestellt ist das aus), liest <strong>dein Gerät</strong> die Dateien, zu denen du
Zugang hast: Text aus Dokumenten und Scans, mit den Modellen, die du dafür selbst lädst,
auch die Bedeutung von Texten, was auf Bildern zu sehen ist und was gesprochen wird.
Text, Mitschrift und Beschreibungen verlassen das Gerät nur verschlüsselt, mit dem
Schlüssel der Datei. Für Wörter bekommt der Server unkenntliche Kennungen, die er ohne den
Schlüssel des Chats oder der Sammlung nicht zurückrechnen kann. <strong>Sehen kann er</strong>:
welches Konto welche Datei wann erfasst hat, ob nach Text, Bild oder Ton, wie viele Stücke
und Kennungen es sind und wie gross die Stücke ungefähr sind, und ob dieselbe Kennung im selben
Chat oder in derselben Sammlung mehrmals vorkommt oder gesucht wird – nicht, welches Wort
dahintersteht.</p>
<p>Damit das Gerät suchen kann, hält es diese Stücke verschlüsselt vor, getrennt je
Konto; beim Abmelden werden sie gelöscht. Suchst du mit „Nach Inhalt suchen“, geht dein
<strong>Suchtext</strong> wie bei jeder Suche an unseren Server – ausser du hast „Suche in
unverschlüsselten Inhalten auf dem Server“ ausgeschaltet. Fehlt deinem Gerät ein
Modell, rechnet der Server auch die Beschreibung des Suchtextes aus; die App sagt es
dann dazu. Verglichen wird trotzdem auf deinem Gerät. Tresordateien und Dateien, die du von
der Kontextsuche ausnimmst, werden nie erfasst. Gesichter werden in verschlüsselten
Dateien nicht gesucht.</p>

<h2>Bilder und Dateien: nur für die, die sie sehen dürfen</h2>
<p>Ein Anhang ist nur für angemeldete Konten abrufbar, und zwar nur für die, die ihn
sehen dürfen: die Mitglieder des Chats, in dem er liegt, bzw. wer Zugriff auf die
Sammlung oder den Termin hat. Profilbilder sieht jedes angemeldete Konto. Wer einen Chat verlässt, verliert den Zugriff auf dessen Dateien. Dein
Browser weist sich dabei mit einem eigenen Keks aus, der nur für Dateien gilt und für
Skripte der Seite unsichtbar ist.</p>
<p>Zwei Ausnahmen mit Adresse auf Zeit: Für das Abspielen auf einem Fernseher stellt
die App eine Adresse aus, die sechs Stunden gilt, und ein Chat-Export ist fünf Minuten
lang unter einer eigenen Adresse abholbar. Der Export wird beim Herunterladen
zusammengestellt und nicht auf dem Server abgelegt.</p>
<p class="merk"><strong>Was mit Fotos und Videos geschieht.</strong> Fotos werden vor
dem Senden neu berechnet; dabei fallen die eingebetteten Zusatzdaten weg,
einschliesslich des Aufnahmeorts. Aus Videos im MP4- oder MOV-Format entfernt die App vor
dem Hochladen die Zusatzdaten (Ort, Aufnahmezeit, Kameraangaben), ohne das Video neu zu
berechnen. Gelingt das bei einer Datei nicht – etwa bei einem ungewöhnlichen Format –,
geht sie unverändert hoch. <strong>Als „Datei“ verschickte Bilder gehen unverändert
hoch</strong> – mit allen Zusatzdaten, unter Umständen auch dem Aufnahmeort.</p>
<p>Löschst du eine Nachricht <strong>für alle</strong>, verschwinden Text, Anhänge und
Bearbeitungsverlauf aus der Datenbank; die Datei selbst wird innerhalb weniger Minuten
auch aus dem Speicher entfernt (auch aus der Kaltablage). In Sicherungen kann sie noch
eine Weile weiterbestehen – siehe „Sicherungen“.</p>

<h2>Was der Server mitschreibt</h2>
<p>Jeder Aufruf hinterlässt eine Zeile im Protokoll des Webservers: Zeitpunkt,
aufgerufene Adresse, Antwortcode, Browserkennung und die IP-Adresse. Das ist
nötig, um Störungen und Angriffe überhaupt bemerken zu können. Die Protokolle
werden nach Grösse umgewälzt und nach spätestens sieben Tagen gelöscht. Daneben
schreibt die App ein Betriebsprotokoll (Fehler, Start, sicherheitsrelevante Vorgänge
mit der Kennung des Kontos); es wird nach Grösse umgewälzt.</p>
<p>Getrennt davon zählt die App Anmeldeversuche je IP-Adresse und je Konto, um
Passwortraten zu bremsen. Diese Zähler stehen nur im Arbeitsspeicher, laufen nach
Minuten ab und werden nirgends gespeichert.</p>

<h2>Wo die Daten liegen</h2>
<p>{hosting}</p>
<p>Hochgeladene Dateien liegen {dateien}. {verschluesselt}</p>
{kalt}
<p>{drittland}</p>

<h2>Sicherungen</h2>
<p>Für den Betrieb auf einem eigenen Server liegt der App ein Sicherungsskript bei. Wird
es benutzt, gilt: Jede Stunde wird die Datenbank gesichert. Ist dafür ein öffentlicher
Schlüssel hinterlegt, wird der Abzug sofort verschlüsselt (age) – der Server kann
Sicherungen dann schreiben, aber nicht lesen; der private Schlüssel liegt beim
Betreiber. Diese Abzüge bleiben 48 Stunden auf dem Server. Einmal am Tag gehen Datenbank
und hochgeladene Dateien zusätzlich verschlüsselt (restic) an einen zweiten Ort, den der
Betreiber festlegt. Dort werden sie gestaffelt aufbewahrt: die letzten 24 Stunden,
7 Tage, 5 Wochen und 12 Monate. Optional wird auch die Kaltablage an einen zweiten Ort
gespiegelt; dort gelöschte Dateien verschwinden nach 30 Tagen.</p>
<p>Das heisst: <strong>Was du löschst, kann in Sicherungen noch bis zu etwa einem Jahr
vorhanden sein.</strong> Zurückgespielt wird eine Sicherung nur, um nach einem Schaden
den Betrieb wiederherzustellen.</p>

<h2>Push-Benachrichtigungen</h2>
<p>Sie sind {push}.</p>
<p>Wenn du sie erlaubst, läuft die Zustellung technisch bedingt über den Push-Dienst
des Herstellers deines Browsers (etwa Google, Mozilla, Apple, Microsoft oder Samsung).
Der <strong>Inhalt ist dabei verschlüsselt</strong> und für den Dienst nicht lesbar –
er sieht nur, dass etwas für dein Gerät vorliegt. Unterschrieben werden die
Benachrichtigungen mit einem Schlüsselpaar, das auf diesem Server liegt. Diese Dienste
sitzen zum Teil in den USA, also ausserhalb der EU; es entstehen dort Metadaten darüber,
wann für dein Gerät etwas anliegt. Welchen Dienst dein Gerät benutzt, entscheidet dein
Browser, nicht wir – wir haben mit ihnen keinen Vertrag und können auch keinen
schliessen. Grundlage ist deine Einwilligung (Art. 6 Abs. 1 lit. a, Art. 49 Abs. 1
lit. a DSGVO). Du kannst sie jederzeit in den Einstellungen zurücknehmen.</p>
<p>Damit sich klären lässt, warum eine Mitteilung nicht ankam, hält unser Server sieben
Tage lang fest, wann er dir eine geschickt hat, an welches deiner Geräte, zu welchem Chat
und ob sie dort ankam – ohne ihren Inhalt. In der App siehst nur du diese Liste
(Einstellungen, Benachrichtigungen).</p>

<h2>Anrufe</h2>
<p>Bei einem Anruf vermittelt unser Server nur den Verbindungsaufbau. Ton und Bild gehen
verschlüsselt (WebRTC) <strong>direkt zwischen den beiden Geräten</strong>. Dabei
erfahren die beiden Gesprächspartner technisch bedingt gegenseitig ihre IP-Adressen.
{turn}{stun}</p>
<p>Gespeichert wird der Anruf selbst (wer, wann, ob mit Video, ob angenommen, Dauer).
Die Verbindungsbeschreibungen beider Geräte, die IP-Adressen enthalten können, liegen
nur während des Verbindungsaufbaus und des Gesprächs bei uns und werden gelöscht, sobald
der Anruf endet – spätestens nach zwei Stunden. Die Verbindungskandidaten (ICE) leitet
der Server nur weiter und speichert sie nicht. Ton und Bild werden nicht aufgezeichnet.</p>
<p><strong>Untertitel im Anruf.</strong> Schaltest du sie für deine Stimme ein, wandelt
<strong>dein Gerät</strong> dein eigenes Mikrofon in Text um – nur deines, nie die
Stimmen der anderen, und nur solange du nicht stumm bist. Der Text geht mit dem Anruf an
die anderen Teilnehmenden, auf demselben Weg wie Ton und Bild; unser Server speichert ihn
nicht und wertet ihn nicht aus. Übersetzt werden Untertitel nur auf dem Gerät der
lesenden Person. Grundlage ist deine Einwilligung (Art. 6 Abs. 1 lit. a DSGVO); du
nimmst sie zurück, indem du die Untertitel ausschaltest.</p>
<p><strong>Protokoll eines Anrufs.</strong> Eine Person im Anruf kann ein Protokoll
vorschlagen. Mitgeschrieben wird erst, wenn <strong>alle Anwesenden</strong> – auch
Dazugeholte, die nicht im Chat sind – ausdrücklich zugestimmt haben; kommt jemand dazu,
ruht es bis zu dessen Zustimmung. Das Gerät jeder Person wandelt nur die eigene Stimme in
Text um und schickt ihn an das Gerät, das das Protokoll führt. Dort liegt der Entwurf nur
im Arbeitsspeicher. Ton wird nicht aufgezeichnet. Du kannst deine Zustimmung während des
Anrufs jederzeit zurückziehen: Dann endet das Protokoll für alle, und auf Wunsch werden
deine Zeilen aus dem Entwurf gelöscht. Stellt die Person den Entwurf in den Chat, ist er
eine Nachricht wie jede andere – mit denselben Regeln für Speichern und Löschen und für
alle im Chat lesbar; sonst wird er verworfen. Grundlage ist die Einwilligung aller
(Art. 6 Abs. 1 lit. a DSGVO, siehe auch § 201 StGB).</p>
<p><strong>Genaueres Protokoll mit unserem Server.</strong> Wer das Protokoll vorschlägt,
kann zusätzlich darum bitten, dass unser eigener Server beim Umwandeln hilft. Das ist eine
<strong>eigene Zustimmung</strong>: Nur wenn alle Anwesenden auch ihr zustimmen, schickt
jedes Gerät den Ton der eigenen Sätze – nie die Stimmen der anderen – während des laufenden
Protokolls an unseren Server. Dort wandelt ihn ein Programm im Arbeitsspeicher in Text um,
schickt den Text an dasselbe Gerät zurück und verwirft beides sofort. Der Ton und der Text
werden dabei nicht gespeichert, nicht protokolliert, nicht zum Erkennen von Personen benutzt
und an niemanden weitergegeben. Wer nur dem Protokoll auf den Geräten zustimmt, hat keinen
Nachteil; der Server bleibt dann für alle aussen vor. In Ende-zu-Ende-verschlüsselten
Anrufen und Chats gibt es diese Hilfe nicht. Zurücknehmen kannst du die Zustimmung wie die
zum Protokoll. Grundlage ist die Einwilligung aller (Art. 6 Abs. 1 lit. a DSGVO).</p>
{zusammenfassung}
<h2>Kalender-Abo</h2>
<p>Wenn du die Kalender-Adresse in Google Kalender, iCloud oder Outlook einträgst,
holt <strong>deren Server</strong> die Termine regelmässig bei uns ab – mit Titel,
Beschreibung, Ort und Zeit. Die Adresse enthält eine geheime Kennung und ist ohne
Anmeldung abrufbar, damit Kalenderprogramme überhaupt damit umgehen können. Wer sie
weitergibt, gibt seinen Kalender weiter. Du kannst sie in den Einstellungen neu
erzeugen lassen.</p>

<h2>Andere Kalender in der App</h2>
<p>Du kannst Termine aus Google Kalender, iCloud, Outlook und ähnlichen hier anzeigen
lassen. Dafür trägst du selbst eine Adresse ein; <strong>unser Server</strong> holt den
Kalender dort stündlich ab und speichert die Adresse und die Termine (Titel, Zeit, Ort,
Beschreibung) der letzten 31 und der nächsten 400 Tage. Der Anbieter sieht dabei,
dass unser Server diesen Kalender abruft, nicht aber deine IP-Adresse. In der App sieht diese Termine niemand ausser
dir; wer den Server betreibt, könnte sie technisch lesen. Entfernst du den Kalender oder
löschst dein Konto, ist beides sofort gelöscht (in Sicherungen, bis diese ablaufen).</p>

<h2>Karten-Links</h2>
<p>Steht bei einem Termin ein Ort, erkennt die App Adressen und Koordinaten im Text
<strong>in deinem Gerät</strong> und macht daraus einen Link. Dabei geht nichts an uns
oder an Dritte. Erst wenn du den Link antippst und eine Karten-App wählst, wird die
Adresse an diese App beziehungsweise ihren Dienst übergeben (Apple, Google,
Microsoft/Bing, Waze, die OpenStreetMap Foundation oder die Karten-App deines
Android-Geräts). Dann gelten deren Bedingungen; wir haben mit ihnen keinen Vertrag und
können keinen schliessen. Wir laden keine Karten und keine Vorschaubilder. Welche App
du gewählt hast, merkt sich nur dein Gerät.</p>

<h2>Ortssuche beim Tippen</h2>
<p>Im Feld „Ort“ schlägt die App beim Tippen Adressen und Orte vor. Dazu schickt
<strong>unser Server</strong> den getippten Text (nicht dein Gerät, nicht dein Name und
nicht deine Adresse im Netz) an einen Suchdienst auf Basis von OpenStreetMap-Daten
(Photon). Bei einem Text, der wie ein Link oder eine Koordinate aussieht, geschieht das
nicht. Der Dienst sieht nur unseren Server. Wir speichern die Suchtexte nicht dauerhaft,
merken uns die Treffer aber zehn Minuten im Arbeitsspeicher. Der Betreiber kann die
Suche abschalten; dann bleibt das Feld ein Textfeld.</p>

<h2>Link-Vorschauen</h2>
<p>Link-Vorschauen sind <strong>ausgeschaltet</strong>, bis du sie in den Einstellungen
(Privatsphäre) einschaltest. Dann holt <strong>unser Server</strong> – nicht dein Gerät –
Titel, Beschreibung und Vorschaubild einer Seite, deren Link du gerade schreibst. Die
Seite sieht dabei nur unseren Server, nicht dich und nicht die Empfänger. Abgerufen
werden nur öffentliche Adressen, höchstens 512 KB Text in höchstens fünf Sekunden, ohne
Skripte und ohne Kekse. Das Vorschaubild legen wir verkleinert in unserem Speicher ab;
Titel und Text stehen in deiner Nachricht. Wer sie öffnet, lädt nichts von der fremden
Seite. Ohne die Einstellung erzeugt niemand eine Vorschau für deine Links.</p>

{uebersetzen}{vorlesen}{office}{inhaltssuche}{gifs}{mail_abschnitt}<h2>Standort teilen</h2>
<p>Teilst du deinen Standort, bestimmt ihn dein Gerät (mit deiner Erlaubnis) und schickt
Koordinaten und Genauigkeit in die Nachricht. Für die Adresse fragt unser Server den
Suchdienst der Ortssuche mit einem auf etwa zehn Meter gerundeten Punkt. Eine Karte von
einem fremden Server laden wir nicht. Ein Live-Standort läuft nur, solange die App offen
und sichtbar ist, und endet spätestens nach 15 bzw. 60 Minuten; gespeichert bleibt nur
die letzte Position, kein Weg.</p>

<h2>Selbstlöschende und einmal ansehbare Nachrichten</h2>
<p>Ist in einem Chat „Selbstlöschende Nachrichten“ eingestellt, löschen wir neue
Nachrichten samt Anhängen nach Ablauf der Zeit vom Server. Einmal ansehbare Fotos und
Videos liefern wir jeder Person genau einmal aus und vermerken, wer sie geöffnet hat.
Beides schützt nicht vor Kopien: Die Nachrichten sind nicht Ende-zu-Ende verschlüsselt,
und Bildschirmfotos lassen sich im Web nicht verhindern.</p>

<h2>Geplante Nachrichten</h2>
<p>Planst du eine Nachricht, speichern wir Text, Anhänge und Zeitpunkt (samt der
Zeitzone deines Geräts, nur zur Anzeige), bis sie gesendet ist. Bis dahin siehst nur du
sie.</p>

<h2>Bots</h2>
<p>Admins einer Gruppe (im Einzelchat beide) können Bots einrichten: Regeln, die
Nachrichten schicken, Umfragen anlegen, Wörter filtern oder zählen. Ein Bot ist kein
Konto und kein fremder Dienst – er läuft auf diesem Server, ohne fremden Code. Jede
Nachricht eines Bots ist als solche gekennzeichnet; welche Bots ein Chat hat, sehen
alle Mitglieder in der Chat-Info.</p>
<p>Gespeichert werden die Regeln, was ein Bot sich merken soll (Zähler, Anmeldelisten
mit Namen, Antworten auf seine Fragen) und ein Protokoll der letzten 50 Läufe. Ein
Wortfilter prüft Nachrichten, bevor sie gespeichert werden; ersetzt er ein Wort, wird
der ursprüngliche Text nie gespeichert. Mit dem Bot oder dem Chat wird alles gelöscht;
Nachrichten des Bots bleiben im Verlauf wie andere auch. Rechtsgrundlage ist dieselbe
wie für den Chat selbst (Art. 6 Abs. 1 lit. b DSGVO).</p>
<p><strong>Webhooks:</strong> Ein Bot kann eine geheime Adresse haben, an die ein anderer
Dienst Meldungen schickt (etwa einen Spielstand). Was dort ankommt, landet als
Nachricht im Chat; der Absender-Dienst erfährt über den Chat nichts. Aufrufe eines Bots
nach aussen gehen nur an Adressen, die der Betreiber ausdrücklich freigegeben hat –
ohne Freigabe gar keine. Dabei erfährt das Ziel den Text der Meldung, den Namen des
Bots und die Kennung des Chats, aber keine Namen von Mitgliedern, sofern die Regel sie
nicht in den Text schreibt.</p>
<p><strong>E-Mails von Bots:</strong> Ein Bot kann Mitgliedern des Chats eine E-Mail
schicken – nur an Mitglieder mit bestätigter Adresse, nie an eine frei eingegebene
Adresse, höchstens 10 je Bot und 3 je Person und Tag. Die Mail nennt den Bot und den
Chat; deine Adresse sieht dabei niemand. Unter Einstellungen → E-Mails schaltest du
„E-Mails von Bots“ jederzeit ab. Versand und Speicherdauer wie bei allen Mails (siehe
oben).</p>
<p><strong>Geburtstag:</strong> Du kannst im Profil freiwillig Tag und Monat deines
Geburtstags eintragen (kein Jahr). Sehen können ihn alle, mit denen du einen Chat
teilst; ein Geburtstags-Bot in einer deiner Gruppen nennt dann an diesem Tag deinen
Namen. Löschen kannst du ihn jederzeit im Profil.</p>

<h2>Was auf deinem Gerät bleibt</h2>
<p>Die App legt in deinem Browser ab: einen kurzlebigen Zugangstoken (im lokalen
Speicher des Browsers), zwei Kekse – einen zum Verlängern der Anmeldung und einen für
Dateien, beide für Skripte der Seite unsichtbar –, deine noch nicht gesendeten
Nachrichten, einen Zwischenspeicher der Chats für den Betrieb ohne Netz, deine
Einstellungen und <strong>die zuletzt angesehenen Bilder und Videos</strong>. Dieser
Medienspeicher hält höchstens 300 Dateien bzw. 300 MB; was am längsten nicht angesehen
wurde, fliegt zuerst raus, und Dateien über 50 MB kommen gar nicht erst hinein.
Geleert wird alles beim Abmelden und mit „Offline-Daten löschen“ in den
Einstellungen.</p>
<p>Das alles ist für den Dienst erforderlich, den du angefordert hast – deshalb gibt
es hier kein Einwilligungsbanner. Ein Tracker, für den man eines bräuchte, ist nicht
vorhanden.</p>

<h2>Die Modelle für Bildbearbeitung</h2>
<p>Freistellen und Tiefenschärfe im Foto-Editor benutzen kleine KI-Modelle. Sie
werden von <strong>unserem eigenen Server</strong> geladen – nicht von einem fremden
Dienst – und rechnen danach vollständig <strong>in deinem Gerät</strong>. Deine
Bilder verlassen es dabei nicht; es werden keine Bilddaten an uns oder an Dritte
gesendet. Jedes Modell ist einzeln abschaltbar und die grösseren sind von Haus aus
aus, weil sie beim ersten Benutzen einen Download kosten.</p>

<h2>Streamen auf einen Fernseher</h2>
<p>Es gibt zwei Wege, ein Foto oder Video auf einen Fernseher zu bringen, und sie
unterscheiden sich datenschutzrechtlich deutlich.</p>
<p><strong>Der Weg ohne Dritte.</strong> Am Fernseher wird im Browser eine Seite
dieser App geöffnet, die einen Code anzeigt; den tippst du am Telefon ein. Dabei
verlässt nichts diesen Server. Dasselbe gilt für das Streamen über die eingebauten
Schnittstellen deines Browsers (Remote Playback in Chrome, AirPlay in Safari) –
auch dort ist kein Dritter beteiligt.</p>
<p><strong>Der Weg über Google Cast.</strong> Für einen Chromecast braucht der
Browser ein Skript von Google. Es wird von <code>www.gstatic.com</code> geladen,
und dabei erfährt Google:</p>
<ul>
  <li>deine IP-Adresse,</li>
  <li>die Kennung deines Browsers und deines Betriebssystems,</li>
  <li>je nach Einstellung deines Browsers die Adresse der Seite, von der aus
      geladen wurde.</li>
</ul>
<p>Empfänger ist Google Ireland Limited beziehungsweise Google LLC; eine
Übermittlung in Drittländer ist dabei nicht ausgeschlossen. <strong>Die Fotos und
Videos selbst gehen nicht über Google.</strong> Der Fernseher holt sie direkt von
diesem Server; das Skript stellt nur die Verbindung zwischen Telefon und Gerät
her.</p>
<p>Dieses Skript wird <strong>nicht beim Öffnen der App geladen</strong>, sondern
erst, wenn du das Streamen über Google einmal ausdrücklich erlaubst. Bis dahin
findet keine Übermittlung statt. Rechtsgrundlage ist dann Art. 6 Abs. 1 lit. a
DSGVO (deine Einwilligung); du kannst sie in den Einstellungen jederzeit für die
Zukunft widerrufen, womit das Skript nicht mehr geladen wird. Die beiden Wege
oben stehen dir unabhängig davon offen.</p>
<p>Unabhängig von dieser App spricht dein Chromecast mit Google, und dein Browser
tut es ebenfalls. Darauf haben wir keinen Einfluss.</p>
<p><em>Google Cast is a trademark of Google LLC.</em></p>

<h2>Was andere über dich eintragen</h2>
<p>Nicht alles, was hier über dich steht, kommt von dir. Wer dich in eine Gruppe
holt, dich erwähnt, dich bei einer Ausgabe als Beteiligten einträgt oder dich zu einem
Termin einlädt, legt damit Daten über dich an, die wir nicht bei dir erhoben haben
(Art. 14 DSGVO). Du siehst all das in der App und kannst dort widersprechen, es
ändern lassen oder die Gruppe verlassen.</p>

<h2>Deine Rechte</h2>
<p>Du kannst Auskunft verlangen (Art. 15), deine Daten mitnehmen (Art. 20), sie
berichtigen (Art. 16) oder löschen lassen (Art. 17), die Verarbeitung einschränken
(Art. 18) und der Verarbeitung widersprechen (Art. 21).</p>
<p><strong>Zwei davon erledigst du selbst, sofort</strong>, unter
Profil → Einstellungen → Deine Daten: <em>Meine Daten herunterladen</em> gibt dir
alles als Datei, <em>Konto löschen</em> löscht es. Für alles Übrige genügt eine
Nachricht an die oben genannte Adresse.</p>

<h2>Widerspruchsrecht (Art. 21 DSGVO)</h2>
<p>Gegen die Verarbeitung, die wir auf ein berechtigtes Interesse stützen – das sind
die Begrenzung der Anmeldeversuche, die Protokolle, die Prüfsummen und Zugriffszähler,
die Sicherungen, das Protokoll der Passwort-Codes und die Bearbeitung von Meldungen –,
kannst du jederzeit Widerspruch einlegen, aus Gründen, die sich aus deiner besonderen
Situation ergeben.</p>

<h2>Beschwerderecht (Art. 77 DSGVO)</h2>
<p>Du kannst dich bei jeder Datenschutz-Aufsichtsbehörde beschweren, insbesondere bei
der deines Wohnorts. Für uns zuständig ist:</p>
<p>Der Hessische Beauftragte für Datenschutz und Informationsfreiheit<br>
Postfach 31 63, 65021 Wiesbaden<br>
Hausanschrift: Gustav-Stresemann-Ring 1, 65189 Wiesbaden<br>
Telefon: +49 611 1408-0<br>
E-Mail: poststelle@datenschutz.hessen.de</p>

<h2>Automatisierte Entscheidungen</h2>
<p>Es findet keine automatisierte Entscheidungsfindung im Sinne des Art. 22 DSGVO
statt und es wird kein Profiling betrieben. Die App bewertet dich nicht und legt kein
Profil deines Verhaltens an. Automatisch läuft hier nur Handwerk: Eine Bremse zählt
Anmeldeversuche, Ausgaben werden auf Wunsch gleichmässig geteilt, selten angesehene
Dateien wandern in die Kaltablage, und ein Push-Abonnement wird nach mehreren
Fehlversuchen entfernt.</p>

<h2>Was beim Löschen geschieht</h2>
<p>Dein Konto und alles, was daran hängt, wird entfernt – Profil, Sitzungen,
Entwürfe, Sterne, Einstellungen, Pressen-Läufe. Was du in Chats geschrieben hast,
bleibt bei den anderen stehen, aber ohne deinen Namen – sonst rissen deine Nachrichten
Löcher in fremde Gespräche. Wenn du auch deine Texte entfernt haben willst, lösche sie
vorher im Chat. In Sicherungen bleibt das Gelöschte, bis sie ablaufen (siehe
„Sicherungen“).</p>

<h2>Verwendete fremde Software</h2>
<p>Diese App benutzt Bibliotheken, Rechenwerke und Modelle von anderen. Welche das
sind, mit Rechteinhaber und Lizenz, steht in der App unter
<em>Profil → Einstellungen → Über → Verwendete Software</em>.</p>"##,
        app = lage.app,
        name = a.name,
        anschrift = a.anschrift,
        email = a.email,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lage() -> Lage {
        Lage {
            app: "Initiative".into(),
            angaben: Angaben {
                name: "Tim Kasper".into(),
                anschrift: "Alicenstraße 3, 64293 Darmstadt".into(),
                email: "tim@kasper.de".into(),
                hosting: Some("Hetzner, Deutschland".into()),
                fehlt: false,
                platzhalter: Vec::new(),
            },
            dateien: "auf demselben Server, im Dateisystem".into(),
            verschluesselt: true,
            push_bereit: true,
            sitzung_tage: 30,
            registrierung: RegistrationMode::Invite,
            r2: false,
            kalt: None,
            turn: false,
            stun: Vec::new(),
            uebersetzen: false,
            uebersetzen_geraet: false,
            zusammenfassen: false,
            office: false,
            inhaltssuche: false,
            private_gesichter: false,
            gifs: false,
            mail_dienst: None,
        }
    }

    /// Jeder Absatz beider Seiten hat eine englische Fassung – in jeder Lage
    /// der Installation. Angaben des Betreibers bleiben, wie er sie schrieb.
    #[test]
    fn die_englische_fassung_ist_vollstaendig() {
        let mut fehlend = std::collections::BTreeSet::new();
        let mut benutzt = String::new();
        for n in 0..64u32 {
            let an = |bit: u32| n >> bit & 1 == 1;
            let mut l = lage();
            l.verschluesselt = an(0);
            l.push_bereit = an(1);
            l.r2 = an(2);
            l.uebersetzen = an(3);
            l.uebersetzen_geraet = an(4);
            l.inhaltssuche = an(5);
            l.zusammenfassen = an(3);
            l.office = an(3);
            l.gifs = an(0);
            l.turn = an(1);
            l.private_gesichter = an(2);
            l.kalt = match (an(3), an(4)) {
                (true, _) => Some(Some("Speicherhaus".into())),
                (_, true) => Some(None),
                _ => None,
            };
            l.mail_dienst = an(5).then(|| "Postamt".to_string());
            l.angaben.hosting = an(4).then(|| "1234".to_string());
            if an(3) {
                let leer = || "— noch nicht eingetragen —".to_string();
                l.angaben.fehlt = true;
                l.angaben.name = leer();
                l.angaben.anschrift = leer();
                l.angaben.email = leer();
            } else {
                // Nur Ziffern: Eigene Angaben zählen nicht als deutscher Text.
                l.angaben.name = "1".into();
                l.angaben.anschrift = "2".into();
                l.angaben.email = "3".into();
            }
            if an(2) {
                l.angaben.platzhalter = vec!["OPERATOR_NAME", "OPERATOR_EMAIL"];
            }
            l.stun = if an(1) {
                vec!["stun.example.org".into()]
            } else {
                vec![]
            };
            l.registrierung = match (an(0), an(3)) {
                (true, _) => RegistrationMode::Open,
                (_, true) => RegistrationMode::Invite,
                _ => RegistrationMode::Closed,
            };
            for (titel, inhalt) in [
                ("Datenschutz", datenschutz_seite(&l)),
                ("Impressum", impressum_seite(&l.angaben, &l.app)),
            ] {
                let html = seite("/datenschutz", "/impressum", &l.app, titel, &inhalt);
                let (neu, offen) = crate::sprache::seite_englisch(&html);
                assert!(neu.contains("<html lang=\"en\">"));
                benutzt.push_str(&neu);
                fehlend.extend(offen);
            }
        }
        assert_eq!(
            fehlend.into_iter().collect::<Vec<_>>(),
            Vec::<String>::new()
        );
        assert!(benutzt.contains("on the same server, in the file system"));
    }

    #[test]
    fn veraltete_aussagen_sind_fort() {
        let seite = datenschutz_seite(&lage());
        for falsch in [
            "Lesestand und „zuletzt gesehen“ werden laufend überschrieben",
            "keine Obergrenze",
            "Videos gehen unverändert",
            "bleibt vorerst im Speicher",
            "<strong>ohne Anmeldung</strong>",
            "ausser über eine andere\nangemeldete Sitzung oder einen Passkey.",
        ] {
            assert!(!seite.contains(falsch), "steht noch da: {falsch}");
        }
        for richtig in [
            "Anzeigename, Profilbild und „Über mich“</strong> kann\njedes angemeldete Konto",
            "Einmal-Code</strong>",
            "300 Dateien bzw. 300 MB",
            "Bearbeitungsverlauf",
            "Entwürfe",
            "direkt zwischen den beiden Geräten",
            "bis zu etwa einem Jahr",
        ] {
            assert!(seite.contains(richtig), "fehlt: {richtig}");
        }
        assert!(
            !seite.contains("class=\"warn\""),
            "vollständige Angaben: keine Warnung"
        );
        assert!(
            !seite.contains("Kaltablage.</strong>"),
            "ohne KALT_TREIBER kein Absatz"
        );
    }

    #[test]
    fn platzhalter_werden_als_luecke_gemeldet() {
        let mut l = lage();
        l.angaben.platzhalter = vec!["OPERATOR_ADDRESS"];
        let seite = datenschutz_seite(&l);
        assert!(seite.contains("class=\"warn\""));
        assert!(seite.contains("<code>OPERATOR_ADDRESS</code>"));
    }

    #[test]
    fn kaltablage_nennt_betreiber_oder_luecke() {
        let mut l = lage();
        l.kalt = Some(None);
        let seite = datenschutz_seite(&l);
        assert!(seite.contains("<code>KALT_HOSTING</code>"));
        assert!(seite.contains("Auch dort liegen sie verschlüsselt"));
        l.kalt = Some(Some("Storage Box bei Hetzner, Finnland".into()));
        l.verschluesselt = false;
        let seite = datenschutz_seite(&l);
        assert!(seite.contains("Storage Box bei Hetzner, Finnland"));
        assert!(seite.contains("unverschlüsselt"));
    }

    #[test]
    fn anrufe_folgen_der_konfiguration() {
        let mut l = lage();
        assert!(datenschutz_seite(&l).contains("nicht eingerichtet; ohne direkte"));
        l.turn = true;
        l.stun = vec![rechner("stun:turn.example.org:3478")];
        let seite = datenschutz_seite(&l);
        assert!(seite.contains("Betreiber dieser App stellt"));
        assert!(seite.contains("STUN-Dienst (turn.example.org)"));
    }

    #[test]
    fn gifs_nur_wenn_eingerichtet_und_ehrlich() {
        let mut l = lage();
        assert!(!datenschutz_seite(&l).contains("GIPHY"));
        l.gifs = true;
        let seite = datenschutz_seite(&l);
        assert!(seite.contains("<h2>GIF-Suche (GIPHY)</h2>"));
        assert!(seite.contains("IP-Adresse"));
        assert!(seite.contains("USA"));
        assert!(seite.contains("GIF-Suche anzeigen"));
    }

    #[test]
    fn uebersetzen_nur_wenn_eingerichtet() {
        let mut l = lage();
        assert!(!datenschutz_seite(&l).contains("Nachrichten übersetzen"));
        l.uebersetzen = true;
        let seite = datenschutz_seite(&l);
        assert!(seite.contains("<h2>Nachrichten übersetzen</h2>"));
        assert!(seite.contains("auf unserem eigenen Server"));
        assert!(seite.contains("höchstens 24 Stunden im Arbeitsspeicher"));
        assert!(!seite.contains("Auf deinem Gerät"));

        // Nur das Gerät: nichts verlässt es, kein Wort vom Server-Weg.
        l.uebersetzen = false;
        l.uebersetzen_geraet = true;
        let seite = datenschutz_seite(&l);
        assert!(seite.contains("Der Text verlässt dabei dein Gerät nicht"));
        assert!(!seite.contains("Auf unserem Server:"));
    }

    #[test]
    fn bots_webhooks_und_geburtstag_stehen_drin() {
        let seite = datenschutz_seite(&lage());
        assert!(seite.contains("<h2>Bots</h2>"));
        assert!(seite.contains("Webhooks:"));
        assert!(seite.contains("Geburtstag (nur Tag und Monat, freiwillig)"));
        assert!(seite.contains("E-Mails von Bots:"));
    }

    #[test]
    fn rechnername_ohne_hafen_und_konto() {
        assert_eq!(rechner("stun:stun.l.google.com:19302"), "stun.l.google.com");
        assert_eq!(
            rechner("turns:nutzer@turn.example.org:5349?transport=tcp"),
            "turn.example.org"
        );
        assert_eq!(rechner("stun:example.net"), "example.net");
    }

    #[test]
    fn email_und_notfallweg_stehen_drin_und_brevo_nur_mit_versand() {
        let ohne = datenschutz_seite(&lage());
        assert!(ohne.contains("<h2>E-Mails</h2>"));
        assert!(ohne.contains("Sicherheitshinweise</strong>"));
        assert!(ohne.contains("Art. 6 Abs. 1 lit. a DSGVO"));
        assert!(ohne.contains("Art. 32 DSGVO"));
        assert!(!ohne.contains("fragen wir nicht ab"));
        assert!(!ohne.contains("Brevo"));
        let mit = datenschutz_seite(&Lage {
            mail_dienst: Some("Brevo (Sendinblue SAS, Paris, Frankreich)".into()),
            ..lage()
        });
        assert!(mit.contains("Brevo (Sendinblue SAS"));
        assert!(mit.contains("Auftragsverarbeiter"));
    }

    #[test]
    fn gesichter_stehen_nur_mit_inhaltsdienst_darin() {
        assert!(!datenschutz_seite(&lage()).contains("Art. 9"));
        let mit = |private_gesichter| {
            datenschutz_seite(&Lage {
                inhaltssuche: true,
                private_gesichter,
                ..lage()
            })
        };
        assert!(mit(false).contains("Art. 9"));
        assert!(!mit(false).contains("Private Gesichtergruppen"));
        assert!(mit(true).contains("Private Gesichtergruppen"));
    }
}
