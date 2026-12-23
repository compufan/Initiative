//! Die Mail-Arten jenseits von Bestätigung und Reset: Sicherheitshinweise,
//! Termine, Zusammenfassung, Ausgaben, Verwaltung, Konto.
//!
//! Hier liegen nur die gemeinsamen Bausteine – wer bekommt eine Mail (nur
//! bestätigte Adressen, Einstellung je Konto unter `settings.mail`), in
//! welcher Ortszeit, und „genau einmal“ / „höchstens alle n Stunden“ in der
//! Datenbank. Ausgelöst wird an den Stellen, die den Vorgang selbst
//! ausführen, in deren Transaktion (`docs/ARCHITECTURE.md`, Atomarität).

use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{einreihen, MailEinstellungen, NeueMail};
use crate::error::AppResult;
use crate::services::users::merge_settings;

/// Rückfall, wenn ein Konto noch keine Zeitzone hinterlegt hat. Der Server
/// kennt sonst keine – die Oberfläche schreibt die des Browsers mit.
pub const ZEITZONE_VORGABE: &str = "Europe/Berlin";

/// Ein Empfänger mit bestätigter Adresse.
#[derive(Debug, Clone)]
pub struct Empfaenger {
    pub user_id: Uuid,
    pub email: String,
    pub name: String,
    /// `settings.mail` mit Vorgaben aufgefüllt.
    pub mail: Value,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub vorschau: bool,
}

impl Empfaenger {
    pub fn schalter(&self, name: &str) -> bool {
        self.mail
            .get(name)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }
    pub fn zeitzone(&self) -> &str {
        self.mail
            .get("zeitzone")
            .and_then(Value::as_str)
            .unwrap_or(ZEITZONE_VORGABE)
    }
}

#[derive(sqlx::FromRow)]
struct EmpfaengerZeile {
    id: Uuid,
    email: String,
    display_name: String,
    settings: Value,
    last_seen_at: Option<DateTime<Utc>>,
}

fn aus_zeile(zeile: EmpfaengerZeile) -> Empfaenger {
    let settings = merge_settings(&zeile.settings);
    Empfaenger {
        user_id: zeile.id,
        email: zeile.email,
        name: zeile.display_name,
        mail: settings.get("mail").cloned().unwrap_or(Value::Null),
        last_seen_at: zeile.last_seen_at,
        vorschau: settings["notifications"]["previews"]
            .as_bool()
            .unwrap_or(true),
    }
}

/// Die Konten unter `ids`, die eine BESTÄTIGTE Adresse haben. Wer keine hat,
/// fehlt einfach – an unbestätigte Adressen geht nie etwas ausser dem
/// Bestätigungslink selbst.
pub async fn empfaenger(conn: &mut sqlx::PgConnection, ids: &[Uuid]) -> AppResult<Vec<Empfaenger>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let zeilen = sqlx::query_as::<_, EmpfaengerZeile>(
        "select id, email, display_name, settings, last_seen_at from users
          where id = any($1) and email is not null and email_bestaetigt_at is not null
          order by id",
    )
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    Ok(zeilen.into_iter().map(aus_zeile).collect())
}

/// Alle Server-Admins mit bestätigter Adresse und eingeschalteter
/// Verwaltungs-Mail.
pub async fn admins(conn: &mut sqlx::PgConnection) -> AppResult<Vec<Empfaenger>> {
    let ids: Vec<Uuid> = sqlx::query_scalar("select id from users where is_admin")
        .fetch_all(&mut *conn)
        .await?;
    Ok(empfaenger(conn, &ids)
        .await?
        .into_iter()
        .filter(|e| e.schalter("verwaltung"))
        .collect())
}

/**
 * Wer Betriebsmeldungen bekommt (Platte, Sicherung, Storage Box): die Admins,
 * die das Admin-Passwort kennen. Gibt es weitere Instanzen, sind Admins der
 * ersten, die nur für sie ernannt wurden, nicht dabei – der Server geht sie
 * nichts an. Ohne weitere Instanzen ist das dieselbe Liste wie [`admins`].
 */
pub async fn betriebs_admins(conn: &mut sqlx::PgConnection) -> AppResult<Vec<Empfaenger>> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select u.id from users u
          where u.is_admin
            and (not exists (select 1 from konten.instanzen where id <> 1)
                 or exists (select 1 from konten.globale_admins g where g.konto_id = u.id))",
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(empfaenger(conn, &ids)
        .await?
        .into_iter()
        .filter(|e| e.schalter("verwaltung"))
        .collect())
}

const WOCHENTAGE: [&str; 7] = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

/// „Mo, 24.08.2026, 10:00 Uhr“ in der Zeitzone des Empfängers. In der
/// Datenbank gerechnet, weil `chrono` ohne Zusatz-Crate keine Zeitzonen
/// kennt; eine unbekannte Zone fällt auf die Vorgabe zurück, statt die
/// Transaktion des Aufrufers mit einem Fehler abzubrechen.
pub async fn ortszeit(
    conn: &mut sqlx::PgConnection,
    zeitpunkt: DateTime<Utc>,
    zeitzone: &str,
    mit_uhrzeit: bool,
) -> AppResult<String> {
    let (tag, datum, uhr): (i32, String, String) = sqlx::query_as(
        "with z as (select coalesce((select name from pg_timezone_names where name = $2 limit 1), $3) as n)
         select extract(isodow from $1 at time zone z.n)::int,
                to_char($1 at time zone z.n, 'DD.MM.YYYY'),
                to_char($1 at time zone z.n, 'HH24:MI')
           from z",
    )
    .bind(zeitpunkt)
    .bind(zeitzone)
    .bind(ZEITZONE_VORGABE)
    .fetch_one(&mut *conn)
    .await?;
    let tag = WOCHENTAGE[((tag - 1).clamp(0, 6)) as usize];
    Ok(if mit_uhrzeit {
        format!("{tag}, {datum}, {uhr} Uhr")
    } else {
        format!("{tag}, {datum}")
    })
}

/// Eine Mail an genau ein Konto – falls es eine bestätigte Adresse hat und,
/// mit `schalter`, die Einstellung `settings.mail.<schalter>` an ist.
/// `name` und (falls nicht gesetzt) `zeit` kommen automatisch dazu.
pub async fn an_konto(
    conn: &mut sqlx::PgConnection,
    einstellungen: &MailEinstellungen,
    user_id: Uuid,
    vorlage: &'static str,
    werte: Value,
    schalter: Option<&str>,
) -> AppResult<bool> {
    if !einstellungen.aktiv() {
        return Ok(false);
    }
    let Some(ziel) = empfaenger(conn, &[user_id]).await?.into_iter().next() else {
        return Ok(false);
    };
    if schalter.is_some_and(|s| !ziel.schalter(s)) {
        return Ok(false);
    }
    an(conn, einstellungen, &ziel, vorlage, werte, None).await
}

/// Eine Mail an einen geladenen Empfänger.
pub async fn an(
    conn: &mut sqlx::PgConnection,
    einstellungen: &MailEinstellungen,
    ziel: &Empfaenger,
    vorlage: &'static str,
    werte: Value,
    anhaenge: Option<Vec<super::Anhang>>,
) -> AppResult<bool> {
    let mut werte = if werte.is_object() { werte } else { json!({}) };
    if werte.get("zeit").is_none() {
        werte["zeit"] = json!(ortszeit(conn, Utc::now(), ziel.zeitzone(), true).await?);
    }
    werte["name"] = json!(ziel.name);
    einreihen(
        conn,
        einstellungen,
        NeueMail {
            user_id: Some(ziel.user_id),
            an: &ziel.email,
            vorlage,
            werte,
            token_id: None,
            anhaenge: anhaenge.unwrap_or_default(),
        },
    )
    .await
}

/// „Höchstens alle `stunden` Stunden“ – über alle Instanzen. `true` heisst:
/// diesmal darf gemeldet werden (und die Frist beginnt neu).
pub async fn drossel(
    conn: &mut sqlx::PgConnection,
    schluessel: &str,
    stunden: i32,
) -> AppResult<bool> {
    let frei: Option<i32> = sqlx::query_scalar(
        "insert into mail_drossel (schluessel, zuletzt_at) values ($1, now())
         on conflict (schluessel) do update set zuletzt_at = now()
          where mail_drossel.zuletzt_at < now() - make_interval(hours => $2)
         returning 1",
    )
    .bind(schluessel)
    .bind(stunden)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(frei.is_some())
}

/// „Genau einmal“ je Art, Person und Zeitraum (Woche, Monat). `true` nur für
/// den, der den Schlüssel zuerst einträgt.
pub async fn einmal(
    conn: &mut sqlx::PgConnection,
    art: &str,
    user_id: Uuid,
    zeitraum: &str,
) -> AppResult<bool> {
    let neu = sqlx::query(
        "insert into mail_einmal (art, user_id, zeitraum) values ($1, $2, $3)
         on conflict do nothing",
    )
    .bind(art)
    .bind(user_id)
    .bind(zeitraum)
    .execute(&mut *conn)
    .await?;
    Ok(neu.rows_affected() > 0)
}

/// Eine Betriebsmeldung an alle Admins (Platte, Sicherung, Storage Box) –
/// gedrosselt je `schluessel`. Gibt die Zahl der eingereihten Mails zurück.
pub async fn betrieb_melden(
    pool: &sqlx::PgPool,
    einstellungen: &MailEinstellungen,
    schluessel: &str,
    stunden: i32,
    vorlage: &'static str,
    werte: Value,
) -> AppResult<usize> {
    if !einstellungen.aktiv() {
        return Ok(0);
    }
    let mut tx = pool.begin().await?;
    if !drossel(&mut tx, schluessel, stunden).await? {
        return Ok(0);
    }
    let mut anzahl = 0;
    for admin in betriebs_admins(&mut tx).await? {
        if an(&mut tx, einstellungen, &admin, vorlage, werte.clone(), None).await? {
            anzahl += 1;
        }
    }
    if anzahl == 0 {
        // Niemand erreichbar (kein Admin mit bestätigter Adresse): die Drossel
        // nicht setzen, sonst verschluckt sie die nächste echte Meldung.
        tracing::warn!(
            schluessel,
            "Betriebsmeldung: kein Admin mit bestätigter E-Mail-Adresse"
        );
        return Ok(0);
    }
    tx.commit().await?;
    tracing::info!(schluessel, anzahl, "Betriebsmeldung an Admins eingereiht");
    Ok(anzahl)
}

/// „Firefox auf Linux“ – die grobe Geräteklasse aus dem `User-Agent`.
///
/// Absichtlich ohne Versionen und Gerätemodell: Es geht darum, ein neues
/// Gerät zu bemerken, nicht darum, jemanden wiederzuerkennen. Ein Browser-
/// Update löst so keine Mail aus.
pub fn geraet_klasse(ua: &str) -> String {
    let browser = if ua.contains("Edg/") || ua.contains("EdgA/") || ua.contains("EdgiOS/") {
        "Edge"
    } else if ua.contains("OPR/") || ua.contains("Opera") {
        "Opera"
    } else if ua.contains("SamsungBrowser/") {
        "Samsung Internet"
    } else if ua.contains("Firefox/") || ua.contains("FxiOS/") {
        "Firefox"
    } else if ua.contains("Chrome/") || ua.contains("CriOS/") || ua.contains("Chromium/") {
        "Chrome"
    } else if ua.contains("Safari/") {
        "Safari"
    } else {
        "Unbekannter Browser"
    };
    let plattform = if ua.contains("iPhone") {
        "iPhone"
    } else if ua.contains("iPad") {
        "iPad"
    } else if ua.contains("Android") {
        "Android"
    } else if ua.contains("Windows") {
        "Windows"
    } else if ua.contains("CrOS") {
        "ChromeOS"
    } else if ua.contains("Mac OS X") || ua.contains("Macintosh") {
        "macOS"
    } else if ua.contains("Linux") {
        "Linux"
    } else {
        "unbekanntem System"
    };
    format!("{browser} auf {plattform}")
}

/// Eine neue Sitzung: Ist das Gerät unbekannt und kennt das Konto schon
/// mindestens ein anderes, geht ein Sicherheitshinweis raus. Das allererste
/// Gerät (Registrierung, erstes Anmelden nach Einführung) lernt still.
pub async fn anmeldung_pruefen(
    pool: &sqlx::PgPool,
    einstellungen: &MailEinstellungen,
    user_id: Uuid,
    user_agent: Option<&str>,
) -> AppResult<bool> {
    let geraet = geraet_klasse(user_agent.unwrap_or(""));
    let mut tx = pool.begin().await?;
    let (neu, andere): (bool, i64) = sqlx::query_as(
        "with vorher as (select count(*) as n from bekannte_geraete where user_id = $1),
              rein as (
                insert into bekannte_geraete (user_id, geraet) values ($1, $2)
                on conflict (user_id, geraet) do update set zuletzt_at = now()
                returning (xmax = 0) as neu)
         select rein.neu, vorher.n from rein, vorher",
    )
    .bind(user_id)
    .bind(&geraet)
    .fetch_one(&mut *tx)
    .await?;
    let mut gemeldet = false;
    if neu && andere > 0 {
        gemeldet = an_konto(
            &mut tx,
            einstellungen,
            user_id,
            "sicherheit_anmeldung",
            json!({ "geraet": geraet, "pfad": "/profil/einstellungen#geraete" }),
            None,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(gemeldet)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geraete_werden_grob_erkannt() {
        assert_eq!(
            geraet_klasse("Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"),
            "Firefox auf Linux"
        );
        assert_eq!(
            geraet_klasse("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"),
            "Safari auf iPhone"
        );
        assert_eq!(
            geraet_klasse("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0"),
            "Edge auf Windows"
        );
        assert_eq!(
            geraet_klasse("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36"),
            "Chrome auf Android"
        );
        assert_eq!(
            geraet_klasse(""),
            "Unbekannter Browser auf unbekanntem System"
        );
        // Nur die Version unterscheidet sich: dasselbe Gerät.
        assert_eq!(
            geraet_klasse("Mozilla/5.0 (X11; Linux x86_64) Chrome/125.0 Safari/537.36"),
            geraet_klasse("Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0 Safari/537.36")
        );
    }
}
