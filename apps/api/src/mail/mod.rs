//! E-Mail: Einstellungen, Adressen prüfen, Tokens anlegen, Mails einreihen.
//!
//! Versendet wird über die HTTPS-API von Brevo (`dienst`). Die API statt SMTP,
//! weil `reqwest` schon im Projekt ist – SMTP bräuchte eine neue Abhängigkeit
//! und einen zweiten, länger offenen Verbindungsweg mit eigenem TLS-Aufbau.
//!
//! Der Ablauf ist überall derselbe: Der auslösende Vorgang (Registrierung,
//! Reset anfordern, Adresse ändern …) trägt die Mail in seiner eigenen
//! Transaktion in `mail_ausgang` ein. Erst der Dienst schickt sie ab. So geht
//! keine Mail verloren, wenn der Versand gerade hakt, und es geht keine raus
//! für einen Vorgang, der am Ende zurückgerollt wurde.

pub mod arten;
pub mod betrieb;
pub mod dienst;
pub mod vorlagen;

use std::collections::VecDeque;
use std::sync::{LazyLock, Mutex};

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

use crate::auth::password::{random_token, sha256_hex};
use crate::error::{AppError, AppResult};

/// Wohin Mails gehen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MailModus {
    /// Kein Versand; es wird auch nichts eingereiht.
    Aus,
    /// Entwicklung und Tests: Mails landen in einer Senke im Arbeitsspeicher
    /// (`senke_abholen`) statt im Netz. Im Log steht nur, DASS eine ging.
    Senke,
    /// Versand über die Brevo-API.
    Brevo,
}

#[derive(Debug, Clone)]
pub struct MailEinstellungen {
    pub modus: MailModus,
    pub api_key: Option<String>,
    /// Vorgabe `https://api.brevo.com/v3/smtp/email`; in Tests ein lokaler
    /// Server, der Brevo nachahmt.
    pub api_url: String,
    pub absender: String,
    pub absender_name: String,
    /// Ob die Registrierung eine Adresse verlangt (`REGISTRIERUNG_MAIL_PFLICHT`).
    ///
    /// Vorgabe: an in Produktion mit Versand. Aus in Entwicklung/Tests, damit
    /// die vielen Testabläufe, die `POST /auth/register` direkt aufrufen,
    /// nicht alle eine Adresse erfinden müssen. Die Oberfläche fragt sie
    /// immer ab.
    pub pflicht: bool,
    /// Angabe zum Mail-Dienstleister für die Datenschutzseite
    /// (`MAIL_DIENST_ANGABE`); ohne sie steht dort eine Vorgabe ohne Anschrift.
    pub dienst_angabe: Option<String>,
}

impl MailEinstellungen {
    /// Für Tests und als Rückfall: Senke, keine Pflicht.
    pub fn senke() -> Self {
        Self {
            modus: MailModus::Senke,
            api_key: None,
            api_url: BREVO_URL.into(),
            absender: "keine-antwort@localhost".into(),
            absender_name: "Initiative".into(),
            pflicht: false,
            dienst_angabe: None,
        }
    }

    pub fn aktiv(&self) -> bool {
        self.modus != MailModus::Aus
    }
}

pub const BREVO_URL: &str = "https://api.brevo.com/v3/smtp/email";

/// Wie lange ein Bestätigungslink gilt.
pub const BESTAETIGEN_STUNDEN: i64 = 48;
/// Wie lange ein Reset-Link gilt – kurz, er ist ein Generalschlüssel.
pub const ZURUECKSETZEN_STUNDEN: i64 = 1;

/// Grenzen der Warteschlange je Stunde. Sie greifen in der Datenbank und damit
/// über alle Instanzen und unabhängig von `RATE_LIMIT`: Wer über unsere App
/// fremde Postfächer zuschütten will, scheitert hier, auch wenn die Bremse an
/// den Endpunkten gerade aus ist.
const JE_EMPFAENGER_STUNDE: i64 = 8;
const JE_KONTO_STUNDE: i64 = 15;

/// Getrimmt, klein geschrieben, plausibel geformt – oder ein Feldfehler.
///
/// Kein vollständiger RFC-5322-Prüfer: Der würde Adressen wie `"a b"@x`
/// zulassen, die kein Mensch hat und die nur Ärger machen. Ob es das Postfach
/// gibt, zeigt ohnehin erst der Bestätigungslink.
pub fn email_normalisieren(roh: &str) -> AppResult<String> {
    let fehler =
        || AppError::validation(vec![("email", "keine gültige E-Mail-Adresse".to_string())]);
    let adresse = roh.trim().to_lowercase();
    if adresse.len() < 3 || adresse.len() > 254 {
        return Err(fehler());
    }
    let (lokal, domain) = adresse.split_once('@').ok_or_else(fehler)?;
    if lokal.is_empty() || lokal.len() > 64 || domain.contains('@') {
        return Err(fehler());
    }
    let verboten = |z: char| z.is_whitespace() || z.is_control() || "<>()[],;:\"\\".contains(z);
    if lokal.chars().any(verboten)
        || lokal.starts_with('.')
        || lokal.ends_with('.')
        || lokal.contains("..")
    {
        return Err(fehler());
    }
    let teile: Vec<&str> = domain.split('.').collect();
    if teile.len() < 2
        || teile.iter().any(|teil| {
            teil.is_empty()
                || teil.starts_with('-')
                || teil.ends_with('-')
                || !teil.chars().all(|z| z.is_alphanumeric() || z == '-')
        })
    {
        return Err(fehler());
    }
    Ok(adresse)
}

/// `t***@beispiel.de` – für Hinweise an die alte Adresse und fürs Log.
pub fn maskieren(adresse: &str) -> String {
    match adresse.split_once('@') {
        Some((lokal, domain)) => {
            let erstes: String = lokal.chars().take(1).collect();
            format!("{erstes}***@{domain}")
        }
        None => "***".into(),
    }
}

/// Einen Link-Token anlegen. Frühere offene Tokens desselben Zwecks werden im
/// selben Schritt entwertet: Gilt immer nur der neueste Link, kann ein alter,
/// irgendwo liegen gebliebener nichts mehr anrichten.
///
/// Der gespeicherte Hash gehört zunächst zu einem Zufallswert, den niemand
/// kennt. Den echten Token erzeugt erst der Versand (`dienst`) – so steht der
/// Klartext nie in einer Tabelle, auch nicht kurz in der Warteschlange.
pub async fn token_anlegen(
    conn: &mut sqlx::PgConnection,
    user_id: Uuid,
    zweck: &str,
    email: &str,
    stunden: i64,
) -> AppResult<Uuid> {
    sqlx::query(
        "update email_tokens set verbraucht_at = now()
          where user_id = $1 and zweck = $2 and verbraucht_at is null",
    )
    .bind(user_id)
    .bind(zweck)
    .execute(&mut *conn)
    .await?;
    let id = Uuid::now_v7();
    sqlx::query(
        "insert into email_tokens (id, user_id, zweck, email, token_hash, gueltig_bis)
         values ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))",
    )
    .bind(id)
    .bind(user_id)
    .bind(zweck)
    .bind(email)
    .bind(sha256_hex(&random_token(32)))
    .bind(stunden as i32)
    .execute(&mut *conn)
    .await?;
    Ok(id)
}

/// Ob ein Datenbankfehler ein verletzter eindeutiger Index ist – etwa zwei
/// Konten, die gleichzeitig dieselbe Adresse beanspruchen.
pub fn eindeutig_verletzt(fehler: &sqlx::Error) -> bool {
    matches!(fehler, sqlx::Error::Database(db) if db.code().as_deref() == Some("23505"))
}

/// Ein Anhang, etwa eine `.ics`-Einladung. `inhalt` sind die rohen Bytes.
pub struct Anhang {
    pub name: String,
    pub typ: String,
    pub inhalt: Vec<u8>,
}

/// Eine Mail für die Warteschlange – der eine Weg für JEDE Mail der App.
///
/// Neue Mail-Arten (Sicherheitshinweise, Termin-Einladungen, Zusammenfassungen)
/// brauchen nur eine Vorlage in `vorlagen.rs` und einen Aufruf von
/// [`einreihen`] in der Transaktion des auslösenden Vorgangs.
pub struct NeueMail<'a> {
    pub user_id: Option<Uuid>,
    pub an: &'a str,
    /// Name einer Vorlage aus `vorlagen.rs`.
    pub vorlage: &'static str,
    /// Platzhalterwerte (`{{name}}` …), nie Geheimnisse.
    pub werte: Value,
    /// Mit Link: der Token aus [`token_anlegen`].
    pub token_id: Option<Uuid>,
    pub anhaenge: Vec<Anhang>,
}

/// In die Warteschlange – in der Transaktion des Aufrufers.
///
/// `false`, wenn nichts eingereiht wurde: Mail aus, oder die Grenze je
/// Empfänger/Konto ist erreicht. Der Aufrufer antwortet trotzdem wie immer –
/// ein Angreifer soll an der Antwort nicht ablesen, dass er gebremst wird.
pub async fn einreihen(
    conn: &mut sqlx::PgConnection,
    einstellungen: &MailEinstellungen,
    mail: NeueMail<'_>,
) -> AppResult<bool> {
    if !einstellungen.aktiv() {
        return Ok(false);
    }
    let (je_empfaenger, je_konto): (i64, i64) = sqlx::query_as(
        "select count(*) filter (where empfaenger = $1),
                count(*) filter (where $2::uuid is not null and user_id = $2)
           from mail_ausgang
          where created_at > now() - interval '1 hour'
            and (empfaenger = $1 or ($2::uuid is not null and user_id = $2))",
    )
    .bind(mail.an)
    .bind(mail.user_id)
    .fetch_one(&mut *conn)
    .await?;
    if je_empfaenger >= JE_EMPFAENGER_STUNDE || je_konto >= JE_KONTO_STUNDE {
        tracing::warn!(
            an = %maskieren(mail.an),
            vorlage = mail.vorlage,
            "Mail nicht eingereiht: Grenze je Stunde erreicht"
        );
        return Ok(false);
    }
    // Die Sprache zum Zeitpunkt des Einreihens: Beim Versand kann das Konto
    // schon fort sein (Löschbestätigung).
    let mut werte = mail.werte;
    if let Some(werte) = werte.as_object_mut() {
        let sprache: Option<String> = sqlx::query_scalar(&format!(
            "select {} from users where id = $1 or ($1 is null and email = $2) limit 1",
            crate::sprache::SPALTE
        ))
        .bind(mail.user_id)
        .bind(mail.an)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(sprache) = sprache.filter(|s| s != "de") {
            werte.insert("sprache".into(), Value::String(sprache));
        }
    }
    sqlx::query(
        "insert into mail_ausgang (id, user_id, empfaenger, vorlage, werte, token_id, anhaenge)
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::now_v7())
    .bind(mail.user_id)
    .bind(mail.an)
    .bind(mail.vorlage)
    .bind(werte)
    .bind(mail.token_id)
    .bind(anhaenge_json(&mail.anhaenge))
    .execute(&mut *conn)
    .await?;
    Ok(true)
}

fn anhaenge_json(anhaenge: &[Anhang]) -> Value {
    use base64::Engine as _;
    Value::Array(
        anhaenge
            .iter()
            .map(|a| {
                serde_json::json!({
                    "name": a.name,
                    "typ": a.typ,
                    "inhalt": base64::engine::general_purpose::STANDARD.encode(&a.inhalt),
                })
            })
            .collect(),
    )
}

/// Eine Mail, die in der Senke gelandet ist.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SenkenMail {
    pub an: String,
    pub vorlage: String,
    pub betreff: String,
    pub text: String,
    pub html: String,
    pub link: Option<String>,
    /// Namen der Anhänge.
    pub anhaenge: Vec<String>,
    pub zeit: DateTime<Utc>,
}

static SENKE: LazyLock<Mutex<VecDeque<SenkenMail>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

pub(crate) fn senke_ablegen(mail: SenkenMail) {
    if let Ok(mut senke) = SENKE.lock() {
        // Begrenzt: Ein lange laufender Entwicklungsserver soll nicht wachsen.
        if senke.len() >= 500 {
            senke.pop_front();
        }
        senke.push_back(mail);
    }
}

/// Alle Mails der Senke an diese Adresse, älteste zuerst (Tests).
pub fn senke_abholen(an: &str) -> Vec<SenkenMail> {
    let an = an.trim().to_lowercase();
    SENKE
        .lock()
        .map(|senke| senke.iter().filter(|m| m.an == an).cloned().collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adressen_werden_vereinheitlicht_und_geprueft() {
        assert_eq!(
            email_normalisieren("  Tim.K@Beispiel.DE ").unwrap(),
            "tim.k@beispiel.de"
        );
        assert!(email_normalisieren("a+b@sub.beispiel.de").is_ok());
        for schlecht in [
            "",
            "ohne-at",
            "@beispiel.de",
            "a@",
            "a@b",
            "a@@b.de",
            "a b@c.de",
            "a@b..de",
            ".a@b.de",
            "a@-b.de",
            "a@b.de>",
        ] {
            assert!(email_normalisieren(schlecht).is_err(), "{schlecht}");
        }
    }

    #[test]
    fn maskiert_wird_nur_der_lokale_teil() {
        assert_eq!(maskieren("tim@kasper.de"), "t***@kasper.de");
    }
}
