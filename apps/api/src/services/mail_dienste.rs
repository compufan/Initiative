//! Die zeitgesteuerten Mail-Arten: Wochen-Zusammenfassung, Monatsabrechnung
//! der Ausgaben, Warnung „Platte fast voll“ und der Datenexport per Link.
//!
//! Im Stil der anderen Dienste (`services::erinnern`, `mail::dienst`):
//!
//! * **Genau einmal** je Person und Zeitraum über `mail_einmal` (Woche
//!   `IYYY-IW`, Monat `YYYY-MM` – in der Ortszeit der Person): Wer den
//!   Schlüssel zuerst einträgt, verschickt. Eintrag und Mail in EINER
//!   Transaktion – scheitert das Einreihen, ist auch der Schlüssel nicht
//!   vergeben, und der nächste Takt versucht es wieder.
//! * **Kein Nachholen über den Zeitraum hinaus**: Die Zusammenfassung kommt am
//!   gewählten Wochentag ab der gewählten Stunde; war der Dienst den ganzen
//!   Tag aus, fällt sie für diese Woche aus. Eine Wochenübersicht am Freitag
//!   statt am Montag wäre keine mehr.
//! * **Nichts Persönliches im Log**, nur Zahlen.
//!
//! Mehrere Instanzen dürfen laufen.

use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use uuid::Uuid;

use crate::error::AppResult;
use crate::mail::arten::{an, empfaenger, Empfaenger, ZEITZONE_VORGABE};
use crate::state::AppState;

const TAKT: Duration = Duration::from_secs(300);

/// Ab dieser Stunde (Ortszeit) am Monatsersten geht die Abrechnung raus.
const ABRECHNUNG_STUNDE: i32 = 9;

pub fn starten(state: AppState) {
    if !state.config.mail.aktiv() {
        return;
    }
    tokio::spawn(async move {
        // Nicht mitten in den Start hinein.
        tokio::time::sleep(Duration::from_secs(30)).await;
        loop {
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            let bilanz = durchgang(&state).await;
            if bilanz != Bilanz::default() {
                tracing::info!(?bilanz, "Mail-Dienste");
            }
            tokio::time::sleep(TAKT).await;
        }
    });
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct Bilanz {
    pub zusammenfassungen: usize,
    pub abrechnungen: usize,
    pub platte: usize,
    pub exporte: usize,
}

/// Ein Durchgang über alle Arten. Fehler werden protokolliert, nicht gereicht.
pub async fn durchgang(state: &AppState) -> Bilanz {
    let mut bilanz = Bilanz::default();
    match zusammenfassungen(state).await {
        Ok(n) => bilanz.zusammenfassungen = n,
        Err(fehler) => tracing::warn!(%fehler, "Zusammenfassungen gescheitert"),
    }
    match abrechnungen(state).await {
        Ok(n) => bilanz.abrechnungen = n,
        Err(fehler) => tracing::warn!(%fehler, "Monatsabrechnungen gescheitert"),
    }
    match platte_pruefen(state).await {
        Ok(n) => bilanz.platte = n,
        Err(fehler) => tracing::warn!(%fehler, "Plattenprüfung gescheitert"),
    }
    bilanz.exporte = exporte_erzeugen(state).await;
    aufraeumen(state).await;
    bilanz
}

/// Wer jetzt dran ist: Schalter an, bestätigte Adresse, und die Ortszeit
/// passt. `bedingung` bekommt `jetzt` (Ortszeit) und `m` (`settings.mail`).
async fn faellige(
    state: &AppState,
    schalter: &str,
    bedingung: &str,
    zeitraum: &str,
    art: &str,
) -> AppResult<Vec<(Uuid, String)>> {
    Ok(sqlx::query_as(&format!(
        "with k as (
           select u.id, u.settings -> 'mail' as m,
                  now() at time zone coalesce(
                    (select z.name from pg_timezone_names z
                      where z.name = u.settings -> 'mail' ->> 'zeitzone' limit 1), $2::text) as jetzt
             from users u
            where u.email is not null and u.email_bestaetigt_at is not null
              and coalesce((u.settings -> 'mail' ->> $1::text)::boolean, false))
         select k.id, {zeitraum} as zeitraum from k
          where {bedingung}
            and not exists (select 1 from mail_einmal e
                             where e.art = $3::text and e.user_id = k.id and e.zeitraum = {zeitraum})
          order by k.id
          limit 200"
    ))
    .bind(schalter)
    .bind(ZEITZONE_VORGABE)
    .bind(art)
    .fetch_all(&state.pool)
    .await?)
}

/* ---------- Wochen-Zusammenfassung ---------------------------------------- */

#[derive(sqlx::FromRow)]
struct Ungelesen {
    name: Option<String>,
    anzahl: i64,
    vorschau: Option<String>,
    absender: Option<String>,
}

/// Ungelesenes je Chat, ohne stummgeschaltete, ausgeblendete und geleerte
/// Chats und ohne selbstlöschende und einmal ansehbare Nachrichten – die
/// sollen gerade nicht in einem Postfach landen.
async fn ungelesen(conn: &mut sqlx::PgConnection, user: Uuid) -> AppResult<Vec<Ungelesen>> {
    Ok(sqlx::query_as::<_, Ungelesen>(
        "select coalesce(c.title,
                         (select u.display_name from conversation_members o
                            join users u on u.id = o.user_id
                           where o.conversation_id = c.id and o.user_id <> $1 limit 1)) as name,
                count(m.id) as anzahl,
                (array_agg(m.body order by m.id desc)
                   filter (where m.type = 'text' and m.body is not null))[1] as vorschau,
                (array_agg(s.display_name order by m.id desc)
                   filter (where m.type = 'text' and m.body is not null))[1] as absender
           from conversation_members cm
           join conversations c on c.id = cm.conversation_id
           join messages m
             on m.conversation_id = cm.conversation_id
            and m.deleted_at is null
            and (m.sender_id is null or m.sender_id <> cm.user_id)
            and m.id > coalesce(cm.last_read_message_id,
                                '00000000-0000-0000-0000-000000000000'::uuid)
            and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
            and (cm.cleared_until is null or m.created_at > cm.cleared_until)
            and m.expires_at is null
            and m.type <> 'system'
            and coalesce(m.metadata ->> 'einmalAnsehen', 'false') <> 'true'
            and not (m.metadata ? 'importiert')
           left join users s on s.id = m.sender_id
          where cm.user_id = $1
            and (cm.muted_until is null or cm.muted_until <= now())
            and not cm.ausgeblendet
          group by c.id
          order by max(m.created_at) desc
          limit 20",
    )
    .bind(user)
    .fetch_all(&mut *conn)
    .await?)
}

fn zeile_zusammenfassung(eintrag: &Ungelesen, mit_vorschau: bool) -> String {
    let name = eintrag.name.as_deref().unwrap_or("Chat");
    let anzahl = if eintrag.anzahl == 1 {
        "1 neue Nachricht".to_string()
    } else {
        format!("{} neue Nachrichten", eintrag.anzahl)
    };
    match (&eintrag.vorschau, mit_vorschau) {
        (Some(text), true) => {
            let kurz: String = text.chars().take(80).collect();
            let mehr = if text.chars().count() > 80 { "…" } else { "" };
            let von = eintrag.absender.as_deref().unwrap_or("Jemand");
            format!("{name}: {anzahl} – zuletzt {von}: „{kurz}{mehr}“")
        }
        _ => format!("{name}: {anzahl}"),
    }
}

async fn zusammenfassungen(state: &AppState) -> AppResult<usize> {
    let liste = faellige(
        state,
        "zusammenfassung",
        "extract(isodow from k.jetzt) = coalesce((k.m ->> 'zusammenfassungTag')::int, 1)
           and extract(hour from k.jetzt) >= coalesce((k.m ->> 'zusammenfassungStunde')::int, 18)",
        "to_char(k.jetzt, 'IYYY-IW')",
        "zusammenfassung",
    )
    .await?;
    let mut gesendet = 0;
    for (user, woche) in liste {
        if zusammenfassung_senden(state, user, &woche).await? {
            gesendet += 1;
        }
    }
    Ok(gesendet)
}

/// Die Zusammenfassung für eine Person und Woche – genau einmal: `false`,
/// wenn sie für diese Woche schon beansprucht war oder es nichts gab.
pub async fn zusammenfassung_senden(state: &AppState, user: Uuid, woche: &str) -> AppResult<bool> {
    let mut tx = state.pool.begin().await?;
    if !crate::mail::arten::einmal(&mut tx, "zusammenfassung", user, woche).await? {
        return Ok(false);
    }
    let Some(ziel) = empfaenger(&mut tx, &[user]).await?.pop() else {
        tx.commit().await?;
        return Ok(false);
    };
    let chats = ungelesen(&mut tx, user).await?;
    let mut gesendet = false;
    if !chats.is_empty() {
        // Vorschau nur, wenn die Person sie auch in Mitteilungen will und
        // nicht ausdrücklich nur Anzahlen gewählt hat.
        let mit_vorschau = ziel.vorschau && !ziel.schalter("zusammenfassungNurAnzahl");
        let anzahl: i64 = chats.iter().map(|c| c.anzahl).sum();
        let zeilen: Vec<String> = chats
            .iter()
            .map(|c| zeile_zusammenfassung(c, mit_vorschau))
            .collect();
        let chat_text = if chats.len() == 1 {
            "einem Chat".to_string()
        } else {
            format!("{} Chats", chats.len())
        };
        gesendet = an(
            &mut tx,
            &state.config.mail,
            &ziel,
            "zusammenfassung",
            json!({ "anzahl": anzahl, "chats": chat_text, "zeilen": zeilen, "pfad": "/chats" }),
            None,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(gesendet)
}

/* ---------- Monatsabrechnung der Ausgaben ---------------------------------- */

const MONATE: [&str; 12] = [
    "Januar",
    "Februar",
    "März",
    "April",
    "Mai",
    "Juni",
    "Juli",
    "August",
    "September",
    "Oktober",
    "November",
    "Dezember",
];

fn waehrung(cents: i64, code: &str) -> String {
    crate::services::expenses::format_betrag(cents, code)
}

async fn abrechnung_zeilen(
    conn: &mut sqlx::PgConnection,
    ziel: &Empfaenger,
) -> AppResult<Vec<String>> {
    let mut zeilen = Vec::new();
    for (chat, salden) in crate::services::expenses::salden_je_chat(conn, ziel.user_id).await? {
        let chat_name: String = match chat {
            Some(id) => sqlx::query_scalar(
                "select coalesce(c.title,
                         (select u.display_name from conversation_members o
                            join users u on u.id = o.user_id
                           where o.conversation_id = c.id and o.user_id <> $2 limit 1), 'Chat')
                   from conversations c where c.id = $1",
            )
            .bind(id)
            .bind(ziel.user_id)
            .fetch_optional(&mut *conn)
            .await?
            .unwrap_or_else(|| "Chat".into()),
            None => "Ohne Chat".into(),
        };
        let ids: Vec<Uuid> = salden.iter().map(|s| s.user_id).collect();
        let namen: Vec<(Uuid, String)> =
            sqlx::query_as("select id, display_name from users where id = any($1)")
                .bind(&ids)
                .fetch_all(&mut *conn)
                .await?;
        let name_von = |id: Uuid| {
            namen
                .iter()
                .find(|(n, _)| *n == id)
                .map(|(_, name)| name.clone())
                .unwrap_or_else(|| "Gelöschtes Konto".into())
        };
        for saldo in salden {
            let betrag = waehrung(saldo.net_cents, &saldo.currency);
            zeilen.push(if saldo.net_cents > 0 {
                format!(
                    "{chat_name}: {} schuldet dir {betrag}",
                    name_von(saldo.user_id)
                )
            } else {
                format!(
                    "{chat_name}: Du schuldest {} {betrag}",
                    name_von(saldo.user_id)
                )
            });
        }
    }
    Ok(zeilen)
}

async fn abrechnungen(state: &AppState) -> AppResult<usize> {
    // Am Monatsersten ab neun Uhr – für den gerade beendeten Monat.
    let liste = faellige(
        state,
        "ausgaben",
        &format!(
            "extract(day from k.jetzt) = 1 and extract(hour from k.jetzt) >= {ABRECHNUNG_STUNDE}"
        ),
        "to_char(k.jetzt - interval '1 day', 'YYYY-MM')",
        "ausgaben",
    )
    .await?;
    let mut gesendet = 0;
    for (user, monat) in liste {
        if abrechnung_senden(state, user, &monat).await? {
            gesendet += 1;
        }
    }
    Ok(gesendet)
}

/// Die Monatsabrechnung für eine Person und einen Monat (`YYYY-MM`) – genau
/// einmal, und nur wenn etwas offen ist.
pub async fn abrechnung_senden(state: &AppState, user: Uuid, monat: &str) -> AppResult<bool> {
    let mut tx = state.pool.begin().await?;
    if !crate::mail::arten::einmal(&mut tx, "ausgaben", user, monat).await? {
        return Ok(false);
    }
    let Some(ziel) = empfaenger(&mut tx, &[user]).await?.pop() else {
        tx.commit().await?;
        return Ok(false);
    };
    let zeilen = abrechnung_zeilen(&mut tx, &ziel).await?;
    let mut gesendet = false;
    if !zeilen.is_empty() {
        let monat_text = monat
            .split_once('-')
            .and_then(|(jahr, m)| {
                let index: usize = m.parse().ok()?;
                Some(format!("{} {jahr}", MONATE.get(index.checked_sub(1)?)?))
            })
            .unwrap_or_else(|| monat.to_string());
        gesendet = an(
            &mut tx,
            &state.config.mail,
            &ziel,
            "ausgaben_monat",
            json!({ "monat": monat_text, "zeilen": zeilen, "pfad": "/ausgaben" }),
            None,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(gesendet)
}

/* ---------- Platte fast voll ---------------------------------------------- */

/// (belegt in Prozent, frei in Bytes) für den Pfad – wie `df`.
#[cfg(unix)]
pub fn belegung(pfad: &str) -> Option<(u8, u64)> {
    let c = std::ffi::CString::new(pfad).ok()?;
    // SAFETY: `statvfs` schreibt nur in die übergebene Struktur; der Pfad ist
    // ein gültiger, nullterminierter C-String.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    let gesamt = st.f_blocks as u128 * st.f_frsize as u128;
    let frei_root = st.f_bfree as u128 * st.f_frsize as u128;
    let frei = st.f_bavail as u128 * st.f_frsize as u128;
    let benutzt = gesamt.saturating_sub(frei_root);
    let nutzbar = benutzt + frei;
    if nutzbar == 0 {
        return None;
    }
    Some((((benutzt * 100) / nutzbar) as u8, frei as u64))
}

#[cfg(not(unix))]
pub fn belegung(_pfad: &str) -> Option<(u8, u64)> {
    None
}

fn gib(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1_000_000_000.0)
}

async fn platte_pruefen(state: &AppState) -> AppResult<usize> {
    // Die Platte gehört dem Server, nicht einer Instanz: Nur die erste
    // meldet sie (an die globalen Admins, siehe `mail::arten`).
    if !state.instanz.ist_erste() {
        return Ok(0);
    }
    let schwelle = state.config.platte_warnung_prozent;
    let mut schlimmste: Option<(u8, u64)> = None;
    for pfad in [
        &state.config.local_storage_dir,
        &state.config.upload_teile_dir,
    ] {
        if let Some((belegt, frei)) = belegung(pfad) {
            if schlimmste.is_none_or(|(b, _)| belegt > b) {
                schlimmste = Some((belegt, frei));
            }
        }
    }
    let Some((belegt, frei)) = schlimmste.filter(|(belegt, _)| *belegt >= schwelle) else {
        return Ok(0);
    };
    crate::mail::arten::betrieb_melden(
        &state.pool,
        &state.config.mail,
        "platte",
        24,
        "betrieb_platte",
        json!({ "belegt": belegt, "frei": gib(frei), "schwelle": schwelle }),
    )
    .await
}

/* ---------- Datenexport per Link ------------------------------------------ */

/// Offene Exporte erzeugen, Link-Token anlegen und die Mail einreihen – alles
/// in einer Transaktion je Export. Beansprucht mit `skip locked`, damit zwei
/// Instanzen nicht denselben Export bauen.
pub async fn exporte_erzeugen(state: &AppState) -> usize {
    let mut fertig = 0;
    loop {
        // Welcher Export gerade dran ist – scheitert er, wird nur er als
        // fehlgeschlagen markiert, statt alle späteren dauerhaft zu blockieren
        // (der älteste offene käme sonst bei jedem Durchgang wieder zuerst).
        let mut beansprucht: Option<Uuid> = None;
        let ergebnis: AppResult<bool> = async {
            let mut tx = state.pool.begin().await?;
            let Some((id, user)): Option<(Uuid, Uuid)> = sqlx::query_as(
                "select id, user_id from datenexporte where status = 'offen'
                  order by created_at limit 1 for update skip locked",
            )
            .fetch_optional(&mut *tx)
            .await?
            else {
                return Ok(false);
            };
            beansprucht = Some(id);
            let Some(ziel) = empfaenger(&mut tx, &[user]).await?.pop() else {
                sqlx::query("update datenexporte set status = 'fehlgeschlagen' where id = $1")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
                tx.commit().await?;
                return Ok(true);
            };
            let inhalt = crate::modules::users::export_daten(&state.pool, user).await?;
            let token =
                crate::mail::token_anlegen(&mut tx, user, "datenexport", &ziel.email, 24).await?;
            sqlx::query(
                "update datenexporte set status = 'fertig', inhalt = $2, token_id = $3,
                        fertig_at = now()
                  where id = $1",
            )
            .bind(id)
            .bind(&inhalt)
            .bind(token)
            .execute(&mut *tx)
            .await?;
            // Ältere, noch nicht abgeholte Exporte sind mit dem neuen Token
            // ohnehin tot (`token_anlegen` entwertet sie) – gleich leeren.
            sqlx::query(
                "update datenexporte set status = 'abgeholt', inhalt = null
                  where user_id = $1 and id <> $2 and status = 'fertig'",
            )
            .bind(user)
            .bind(id)
            .execute(&mut *tx)
            .await?;
            crate::mail::einreihen(
                &mut tx,
                &state.config.mail,
                crate::mail::NeueMail {
                    user_id: Some(user),
                    an: &ziel.email,
                    vorlage: "datenexport",
                    werte: json!({ "name": ziel.name }),
                    token_id: Some(token),
                    anhaenge: Vec::new(),
                },
            )
            .await?;
            tx.commit().await?;
            Ok(true)
        }
        .await;
        match ergebnis {
            Ok(true) => fertig += 1,
            Ok(false) => break,
            Err(fehler) => {
                tracing::warn!(%fehler, "Datenexport nicht erzeugt");
                let Some(id) = beansprucht else { break };
                let markiert = sqlx::query(
                    "update datenexporte set status = 'fehlgeschlagen'
                      where id = $1 and status = 'offen'",
                )
                .bind(id)
                .execute(&state.pool)
                .await;
                if markiert.is_err() {
                    break;
                }
            }
        }
    }
    fertig
}

async fn aufraeumen(state: &AppState) {
    // Nicht abgeholte Exporte nach 24 Stunden leeren, alle Zeilen nach einer
    // Woche weg; „genau einmal“-Schlüssel nach einem Vierteljahr.
    let _ = sqlx::query(
        "update datenexporte set status = 'abgeholt', inhalt = null
          where status = 'fertig' and fertig_at < now() - interval '24 hours'",
    )
    .execute(&state.pool)
    .await;
    let _ = sqlx::query("delete from datenexporte where created_at < now() - interval '7 days'")
        .execute(&state.pool)
        .await;
    let _ = sqlx::query("delete from mail_einmal where created_at < now() - interval '100 days'")
        .execute(&state.pool)
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vorschau_nur_wenn_gewollt() {
        let eintrag = Ungelesen {
            name: Some("Familie".into()),
            anzahl: 3,
            vorschau: Some("Wer bringt den Kuchen mit?".into()),
            absender: Some("Anna".into()),
        };
        assert_eq!(
            zeile_zusammenfassung(&eintrag, true),
            "Familie: 3 neue Nachrichten – zuletzt Anna: „Wer bringt den Kuchen mit?“"
        );
        assert_eq!(
            zeile_zusammenfassung(&eintrag, false),
            "Familie: 3 neue Nachrichten"
        );
    }

    #[test]
    fn fremde_waehrung_traegt_ihren_code() {
        assert_eq!(waehrung(1230, "EUR"), "12,30 €");
        assert_eq!(waehrung(-500, "CHF"), "5,00 CHF");
    }
}
