//! Dienstpläne im Wechsel: Putz-, Fahr- oder Thekendienst rotiert von selbst.
//!
//! # Die Regeln
//!
//! * **Sehen** darf einen Plan, wer Mitglied seines Chats ist – sonst 404.
//! * **Anlegen** wie eine Nachricht (`senden_erlaubt`). **Bearbeiten und
//!   Löschen**: Ersteller und Admins des Chats, die Dienstplan-Verwaltung
//!   (Ämter, [`darf_verwalten`]). Eine Pause setzen darf auch die Person selbst.
//! * **Tauschen**: Wer einen (noch nicht begonnenen) Dienst hat, bietet ihn
//!   allen an („Wer übernimmt?“) oder fragt eine Person – auf Wunsch gegen
//!   einen Dienst von ihr. Annehmen kann bei einem offenen Angebot jede
//!   Person des Plans, die an dem Tag nicht ohnehin dran ist; bei einer
//!   Anfrage nur die Gefragte. Der Verlauf bleibt stehen.
//! * **Erledigt**: die Diensthabenden, Ersteller und Admins.
//!
//! # Die Verteilung ([`auswaehlen`])
//!
//! Zählbasiert statt starrer Reihenfolge: Dran ist, wer am seltensten gedient
//! hat, bei Gleichstand wer am längsten nicht dran war, dann die Reihenfolge
//! im Plan. Ohne Pausen und Tausche ist das genau Reihum; wer pausiert,
//! abwesend ist (`users.abwesend_*`) oder einen Dienst abgegeben hat, holt
//! danach auf – wer einen übernommen hat, ist dafür später seltener dran. Wer
//! neu dazukommt, startet beim kleinsten Stand der anderen (`ausgleich`).
//!
//! # Einplanen ([`planen`])
//!
//! Eingeplant (Tabelle `dienste`) sind die vergangenen Dienste – sie zählen –
//! und die nächsten [`HORIZONT`]. Begonnene und getauschte Dienste stehen
//! fest; alle anderen künftigen rechnet `planen` jedes Mal neu aus und
//! schreibt nur, was sich geändert hat. Damit folgen sie von selbst einer
//! neuen Pause, Abwesenheit, Person oder einem neuen Rhythmus, und eine
//! schon verschickte Erinnerung kommt für einen unveränderten Dienst nicht
//! noch einmal. Wer plant, sperrt die Zeile des Plans: Planen, Tauschen und
//! Bearbeiten laufen je Plan nacheinander (auch über mehrere Instanzen).
//!
//! Die Reihe selbst kommt aus [`crate::recurrence`] – dieselbe Wiederholung in
//! der Wanduhrzeit der Zeitzone wie bei Terminen, auch über die Zeitumstellung –
//! oder aus den Vorkommen einer verknüpften Terminserie.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Duration as StdDuration;

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, Utc, Weekday};
use serde::Serialize;
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::constants::truncate;
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::recurrence::{self, Occurrence};
use crate::state::AppState;

pub const NAME_MAX: usize = 80;
pub const PERSONEN_MAX: usize = 100;
/// So viele künftige Dienste stehen eingeplant (und in der Übersicht).
pub const HORIZONT: usize = 8;
pub const ARTEN: &[&str] = &["taeglich", "woechentlich", "monatlich", "termine"];
/// Höchstens „alle 8 Wochen“.
pub const WOCHEN_MAX: u32 = 8;
/// Wie weit vor dem Anlegen ein Dienst begonnen haben darf, um noch zu zählen
/// (der laufende Dienst beim Anlegen).
const RUECKBLICK_TAGE: i64 = 70;
/// Karten zu Diensten, die länger als das begonnen haben, kommen nicht mehr
/// (nach einem Ausfall keine Flut).
const KARTE_NACHFRIST_STD: i64 = 12;
const STAPEL: i64 = 200;
const TAKT: StdDuration = StdDuration::from_secs(60);
const ERSTER_DURCHGANG: StdDuration = StdDuration::from_secs(45);

/* ---------- Reine Regeln --------------------------------------------------- */

/// Die Regel zum gewählten Rhythmus. `wochentage` sind ICS-Kürzel (`MO`…`SU`);
/// ohne Angabe gilt der Wochentag des Beginns. Monatlich gilt der Tag des
/// Beginns („am 15.“).
pub fn regel_bauen(
    art: &str,
    wochentage: &[String],
    alle_n_wochen: u32,
) -> AppResult<Option<String>> {
    const TAGE: [&str; 7] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
    match art {
        "taeglich" => Ok(Some("FREQ=DAILY".into())),
        "monatlich" => Ok(Some("FREQ=MONTHLY".into())),
        "termine" => Ok(None),
        "woechentlich" => {
            if !(1..=WOCHEN_MAX).contains(&alle_n_wochen) {
                return Err(AppError::bad_request("Alle 1 bis 8 Wochen."));
            }
            let mut teile = vec!["FREQ=WEEKLY".to_string()];
            if alle_n_wochen > 1 {
                teile.push(format!("INTERVAL={alle_n_wochen}"));
            }
            let gewaehlt: HashSet<String> = wochentage
                .iter()
                .map(|t| t.trim().to_ascii_uppercase())
                .collect();
            if gewaehlt.iter().any(|t| !TAGE.contains(&t.as_str())) {
                return Err(AppError::bad_request("Unbekannter Wochentag."));
            }
            let tage: Vec<&str> = TAGE
                .iter()
                .copied()
                .filter(|t| gewaehlt.contains(*t))
                .collect();
            if !tage.is_empty() {
                teile.push(format!("BYDAY={}", tage.join(",")));
            }
            Ok(Some(teile.join(";")))
        }
        _ => Err(AppError::bad_request("Unbekannter Rhythmus.")),
    }
}

/// Eine Person, wie die Verteilung sie sieht.
#[derive(Debug, Clone)]
pub struct Kandidat {
    pub id: Uuid,
    pub position: i32,
    /// Gediente Dienste plus Ausgleich.
    pub stand: i64,
    pub zuletzt: Option<DateTime<Utc>>,
    pub verfuegbar: bool,
}

/// Wer den nächsten Dienst hat: die `plaetze` Verfügbaren mit dem kleinsten
/// Stand, bei Gleichstand wer am längsten nicht dran war (nie = zuerst), dann
/// die Reihenfolge im Plan. Sind weniger verfügbar, bleiben Plätze frei.
pub fn auswaehlen(kandidaten: &[Kandidat], plaetze: usize) -> Vec<Uuid> {
    let mut frei: Vec<&Kandidat> = kandidaten.iter().filter(|k| k.verfuegbar).collect();
    frei.sort_by(|a, b| {
        a.stand
            .cmp(&b.stand)
            .then(a.zuletzt.cmp(&b.zuletzt))
            .then(a.position.cmp(&b.position))
            .then(a.id.cmp(&b.id))
    });
    frei.into_iter().take(plaetze).map(|k| k.id).collect()
}

/// Liegt `zeit` in [von, bis)? Ohne `bis` bis auf Weiteres; ohne `von` nie.
pub fn im_zeitraum(
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
    zeit: DateTime<Utc>,
) -> bool {
    match von {
        Some(von) => von <= zeit && bis.is_none_or(|bis| zeit < bis),
        None => false,
    }
}

/// „Diese Woche“, „Heute“ … – für die Karte zu Beginn.
pub fn zeitraum_text(art: &str) -> &'static str {
    match art {
        "taeglich" => "Heute",
        "woechentlich" => "Diese Woche",
        "monatlich" => "Diesen Monat",
        _ => "Diesmal",
    }
}

fn wochentag(tag: Weekday) -> &'static str {
    match tag {
        Weekday::Mon => "Mo",
        Weekday::Tue => "Di",
        Weekday::Wed => "Mi",
        Weekday::Thu => "Do",
        Weekday::Fri => "Fr",
        Weekday::Sat => "Sa",
        Weekday::Sun => "So",
    }
}

/// „Do 12.3., 09:00“ in der Zone des Plans.
pub fn zeit_text(zeit: DateTime<Utc>, zeitzone: &str) -> String {
    let lokal = zeit.with_timezone(&recurrence::zeitzone_von(zeitzone));
    format!(
        "{} {}.{}., {}",
        wochentag(lokal.weekday()),
        lokal.day(),
        lokal.month(),
        lokal.format("%H:%M")
    )
}

/// Datum (`JJJJ-MM-TT`) und Uhrzeit (`HH:MM`) in der Zone als Zeitpunkt.
pub fn lokal_zeitpunkt(datum: &str, uhrzeit: &str, zeitzone: &str) -> AppResult<DateTime<Utc>> {
    let tag = NaiveDate::parse_from_str(datum.trim(), "%Y-%m-%d")
        .map_err(|_| AppError::bad_request("Datum als JJJJ-MM-TT."))?;
    let zeit = NaiveTime::parse_from_str(uhrzeit.trim(), "%H:%M")
        .map_err(|_| AppError::bad_request("Uhrzeit als HH:MM."))?;
    recurrence::lokal_zu_utc(&recurrence::zeitzone_von(zeitzone), tag.and_time(zeit))
        .ok_or_else(|| AppError::bad_request("Ungültiger Zeitpunkt."))
}

/* ---------- Zeilen und DTOs ------------------------------------------------ */

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct PlanRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub created_by: Option<Uuid>,
    pub name: String,
    pub art: String,
    pub rrule: Option<String>,
    pub event_id: Option<Uuid>,
    pub beginn: DateTime<Utc>,
    pub ende: Option<DateTime<Utc>>,
    pub zeitzone: String,
    pub plaetze: i16,
    pub erinnern_std: Option<i16>,
    pub karte: bool,
    /// Verwaltet von einem Amt (wer es gerade hat), Migration 0108.
    pub verwaltung_amt_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const PLAN_SPALTEN: &str =
    "id, conversation_id, created_by, name, art, rrule, event_id, beginn, ende,
    zeitzone, plaetze, erinnern_std, karte, verwaltung_amt_id, created_at, updated_at";

#[derive(Debug, Clone, sqlx::FromRow)]
struct TeilnehmerRow {
    user_id: Uuid,
    position: i32,
    ausgleich: i32,
    pause_von: Option<DateTime<Utc>>,
    pause_bis: Option<DateTime<Utc>>,
    abwesend_von: Option<DateTime<Utc>>,
    abwesend_bis: Option<DateTime<Utc>>,
}

impl TeilnehmerRow {
    fn verfuegbar(&self, zeit: DateTime<Utc>) -> bool {
        !im_zeitraum(self.pause_von, self.pause_bis, zeit)
            && !(self.abwesend_von.is_some()
                && self.abwesend_bis.is_some()
                && im_zeitraum(self.abwesend_von, self.abwesend_bis, zeit))
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct DienstRow {
    id: Uuid,
    beginn: DateTime<Utc>,
    ende: DateTime<Utc>,
    getauscht: bool,
    erledigt_at: Option<DateTime<Utc>>,
    erledigt_von: Option<Uuid>,
    personen: Vec<Uuid>,
}

const DIENST_SPALTEN: &str = "d.id, d.beginn, d.ende, d.getauscht, d.erledigt_at, d.erledigt_von,
    coalesce((select array_agg(dp.user_id order by dp.user_id) from dienst_personen dp
               where dp.dienst_id = d.id), '{}'::uuid[]) as personen";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersonDto {
    pub user_id: Uuid,
    pub position: i32,
    pub pause_von: Option<DateTime<Utc>>,
    pub pause_bis: Option<DateTime<Utc>>,
    /// Bis wann die Person abwesend ist, falls gerade (Profil).
    pub abwesend_bis: Option<DateTime<Utc>>,
    /// Wie viele Dienste sie schon hatte (begonnene).
    pub anzahl: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DienstDto {
    pub id: Uuid,
    pub dienstplan_id: Uuid,
    pub beginn: DateTime<Utc>,
    pub ende: DateTime<Utc>,
    pub personen: Vec<Uuid>,
    pub getauscht: bool,
    pub erledigt_at: Option<DateTime<Utc>>,
    pub erledigt_von: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, PartialEq, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TauschDto {
    pub id: Uuid,
    pub dienstplan_id: Uuid,
    pub dienst_id: Option<Uuid>,
    pub dienst_beginn: DateTime<Utc>,
    pub von: Uuid,
    pub an: Option<Uuid>,
    pub gegen_dienst_id: Option<Uuid>,
    pub gegen_beginn: Option<DateTime<Utc>>,
    pub status: String,
    pub angenommen_von: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub entschieden_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DienstplanDto {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub created_by: Option<Uuid>,
    pub name: String,
    pub art: String,
    pub rrule: Option<String>,
    pub rhythmus_text: String,
    pub event_id: Option<Uuid>,
    pub event_titel: Option<String>,
    pub beginn: DateTime<Utc>,
    pub ende: Option<DateTime<Utc>>,
    pub zeitzone: String,
    pub plaetze: i16,
    pub erinnern_std: Option<i16>,
    pub karte: bool,
    pub personen: Vec<PersonDto>,
    /// Der laufende Dienst (falls) und die nächsten [`HORIZONT`].
    pub dienste: Vec<DienstDto>,
    /// Die letzten Dienste, neueste zuerst.
    pub verlauf: Vec<DienstDto>,
    /// Offene Tausche und die letzten entschiedenen.
    pub tausche: Vec<TauschDto>,
    pub verwaltung_amt_id: Option<Uuid>,
    pub darf_bearbeiten: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

fn dienst_dto(plan: Uuid, d: DienstRow) -> DienstDto {
    DienstDto {
        id: d.id,
        dienstplan_id: plan,
        beginn: d.beginn,
        ende: d.ende,
        personen: d.personen,
        getauscht: d.getauscht,
        erledigt_at: d.erledigt_at,
        erledigt_von: d.erledigt_von,
    }
}

pub fn rhythmus_text(plan: &PlanRow, event_titel: Option<&str>) -> String {
    if plan.art == "termine" {
        return match event_titel {
            Some(t) => format!("an den Terminen „{t}“"),
            None => "an Terminen (Serie gelöscht)".into(),
        };
    }
    let mut text = recurrence::describe_rrule(plan.rrule.as_deref()).unwrap_or_default();
    if let Some(tage) = plan
        .rrule
        .as_deref()
        .and_then(|r| r.split(';').find_map(|t| t.strip_prefix("BYDAY=")))
    {
        let namen: Vec<&str> = tage
            .split(',')
            .map(|t| match t {
                "MO" => "Mo",
                "TU" => "Di",
                "WE" => "Mi",
                "TH" => "Do",
                "FR" => "Fr",
                "SA" => "Sa",
                _ => "So",
            })
            .collect();
        text = format!("{text} ({})", namen.join(", "));
    }
    let lokal = plan
        .beginn
        .with_timezone(&recurrence::zeitzone_von(&plan.zeitzone));
    if plan.art == "monatlich" {
        text = format!("{text} am {}.", lokal.day());
    }
    format!("{text}, {} Uhr", lokal.format("%H:%M"))
}

/* ---------- Laden und Rechte ----------------------------------------------- */

pub async fn plan_laden(pool: &PgPool, id: Uuid) -> AppResult<PlanRow> {
    sqlx::query_as::<_, PlanRow>(&format!(
        "select {PLAN_SPALTEN} from dienstplaene where id = $1"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("Dienstplan nicht gefunden"))
}

/// Mitglied? Sonst 404. Liefert, ob die Person dort Admin ist.
pub async fn mitglied(pool: &PgPool, chat: Uuid, person: Uuid) -> AppResult<bool> {
    let rolle: Option<String> = sqlx::query_scalar(
        "select role from conversation_members where conversation_id = $1 and user_id = $2",
    )
    .bind(chat)
    .bind(person)
    .fetch_optional(pool)
    .await?;
    match rolle {
        Some(r) => Ok(r != "member"),
        None => Err(AppError::not_found("Dienstplan nicht gefunden")),
    }
}

/// Sichtbar (Mitglied) – und ob die Person bearbeiten darf.
pub async fn sichtbar(pool: &PgPool, id: Uuid, person: Uuid) -> AppResult<(PlanRow, bool)> {
    let plan = plan_laden(pool, id).await?;
    let admin = mitglied(pool, plan.conversation_id, person).await?;
    let darf = darf_verwalten(pool, &plan, person, admin).await?;
    Ok((plan, darf))
}

/// Bearbeiten dürfen Ersteller und Admins, jedes Amt mit dem Bündel
/// „dienstplan“ (Dienstplan-Verwaltung, `services::aemter`) und – hat der Plan
/// seine Verwaltung einem Amt gegeben – wer dieses Amt gerade hat.
pub async fn darf_verwalten(
    pool: &PgPool,
    plan: &PlanRow,
    person: Uuid,
    admin: bool,
) -> AppResult<bool> {
    use crate::services::aemter;
    if admin || plan.created_by == Some(person) {
        return Ok(true);
    }
    if aemter::hat_recht(
        pool,
        plan.conversation_id,
        person,
        aemter::Recht::Dienstplan,
    )
    .await?
    {
        return Ok(true);
    }
    match plan.verwaltung_amt_id {
        Some(amt) => aemter::haelt(pool, amt, person).await,
        None => Ok(false),
    }
}

/// Nur Mitglieder des Chats können im Plan stehen.
pub async fn personen_pruefen(pool: &PgPool, chat: Uuid, personen: &[Uuid]) -> AppResult<()> {
    if personen.is_empty() {
        return Err(AppError::bad_request("Mindestens eine Person."));
    }
    if personen.len() > PERSONEN_MAX {
        return Err(AppError::bad_request("Zu viele Personen."));
    }
    let n: i64 = sqlx::query_scalar(
        "select count(*) from conversation_members where conversation_id = $1 and user_id = any($2)",
    )
    .bind(chat)
    .bind(personen)
    .fetch_one(pool)
    .await?;
    if n as usize != personen.len() {
        return Err(AppError::bad_request(
            "Im Dienstplan können nur Mitglieder des Chats stehen.",
        ));
    }
    Ok(())
}

pub fn eindeutig(personen: &[Uuid]) -> Vec<Uuid> {
    let mut gesehen = HashSet::new();
    personen
        .iter()
        .copied()
        .filter(|p| gesehen.insert(*p))
        .collect()
}

async fn teilnehmer(conn: &mut PgConnection, plan: Uuid) -> AppResult<Vec<TeilnehmerRow>> {
    // Abwesenheit (`users.abwesend_*`, Migration 0075): wer an dem Tag
    // abwesend ist, wird übersprungen wie bei einer Pause.
    //
    // Nur heutige Mitglieder des Chats: Wer ihn verlässt, bleibt sonst in
    // `dienstplan_personen` stehen und bekäme weiter Dienste – ohne Push
    // (`mitteilen` fragt die Mitgliedschaft), aber mit Namen auf der Karte,
    // und der Dienst bliebe unbesetzt. Kommt die Person zurück, ist sie mit
    // ihrem alten Stand wieder dabei.
    Ok(sqlx::query_as::<_, TeilnehmerRow>(
        "select p.user_id, p.position, p.ausgleich, p.pause_von, p.pause_bis,
                u.abwesend_von, u.abwesend_bis
           from dienstplan_personen p
           join users u on u.id = p.user_id
           join dienstplaene d on d.id = p.dienstplan_id
           join conversation_members cm on cm.conversation_id = d.conversation_id
                                       and cm.user_id = p.user_id
          where p.dienstplan_id = $1
          order by p.position, p.user_id",
    )
    .bind(plan)
    .fetch_all(&mut *conn)
    .await?)
}

async fn dienste_laden(conn: &mut PgConnection, plan: Uuid) -> AppResult<Vec<DienstRow>> {
    Ok(sqlx::query_as::<_, DienstRow>(&format!(
        "select {DIENST_SPALTEN} from dienste d where d.dienstplan_id = $1 order by d.beginn"
    ))
    .bind(plan)
    .fetch_all(&mut *conn)
    .await?)
}

/* ---------- Einplanen ------------------------------------------------------ */

/// Beginn, Ende, Regel und Zone einer Terminserie.
type TerminZeile = (DateTime<Utc>, DateTime<Utc>, Option<String>, String);

/// Vorkommen der Reihe ab `ab` (Beginn und Ende je Dienst). Bei einer
/// Wiederholung endet ein Dienst, wo der nächste beginnt.
async fn reihe(
    conn: &mut PgConnection,
    plan: &PlanRow,
    ab: DateTime<Utc>,
) -> AppResult<Vec<(DateTime<Utc>, DateTime<Utc>)>> {
    let bis = ab + Duration::days(366 * 5);
    let mut aus: Vec<(DateTime<Utc>, DateTime<Utc>)> = if plan.art == "termine" {
        let Some(termin) = plan.event_id else {
            return Ok(Vec::new());
        };
        let zeile: Option<TerminZeile> = sqlx::query_as(
            "select starts_at, ends_at, rrule, zeitzone from calendar_events
              where id = $1 and deleted_at is null",
        )
        .bind(termin)
        .fetch_optional(&mut *conn)
        .await?;
        let Some((start, ende, rrule, zone)) = zeile else {
            return Ok(Vec::new());
        };
        recurrence::expand_occurrences(start, ende, rrule.as_deref(), &zone, ab, bis)
            .into_iter()
            .filter(|o| o.starts_at >= ab)
            .map(|o| {
                (
                    o.starts_at,
                    o.ends_at.max(o.starts_at + Duration::minutes(1)),
                )
            })
            .collect()
    } else {
        let vorkommen: Vec<Occurrence> = recurrence::expand_occurrences(
            plan.beginn,
            plan.beginn,
            plan.rrule.as_deref(),
            &plan.zeitzone,
            ab,
            bis,
        );
        let starts: Vec<DateTime<Utc>> = vorkommen
            .iter()
            .map(|o| o.starts_at)
            .filter(|s| *s >= ab)
            .collect();
        starts
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let ende = starts.get(i + 1).copied().unwrap_or(*s + Duration::days(1));
                (*s, ende)
            })
            .collect()
    };
    if let Some(ende) = plan.ende {
        aus.retain(|(s, _)| *s <= ende);
    }
    Ok(aus)
}

/// Plant die Dienste eines Plans (siehe Moduldoku). Läuft in der Transaktion
/// des Aufrufers und sperrt den Plan. Liefert, ob sich etwas geändert hat.
///
/// `neu`: Der Plan selbst wurde geändert (Personen, Rhythmus, Plätze, Pause) –
/// alle künftigen, nicht getauschten Dienste werden neu verteilt. Sonst (Takt,
/// Ansehen, nach einem Tausch) bleiben eingeplante Dienste stehen, solange sie
/// gültig sind: Ein Tausch zwischen zweien verschiebt nicht die Dienste der
/// anderen. Ersetzt wird nur, was nicht mehr geht (Abwesenheit, Person nicht
/// mehr im Plan), und angehängt, was in den Horizont rückt – dort wirkt der
/// Zählstand und gleicht Tausche und Ausfälle aus.
pub async fn planen(
    conn: &mut PgConnection,
    plan_id: Uuid,
    jetzt: DateTime<Utc>,
    neu: bool,
) -> AppResult<bool> {
    let plan = sqlx::query_as::<_, PlanRow>(&format!(
        "select {PLAN_SPALTEN} from dienstplaene where id = $1 for update"
    ))
    .bind(plan_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::not_found("Dienstplan nicht gefunden"))?;
    let leute = teilnehmer(conn, plan.id).await?;
    let nach_id: HashMap<Uuid, &TeilnehmerRow> = leute.iter().map(|t| (t.user_id, t)).collect();
    let alle = dienste_laden(conn, plan.id).await?;

    let letzter_vergangener = alle
        .iter()
        .filter(|d| d.beginn <= jetzt)
        .map(|d| d.beginn)
        .max();
    let ab = letzter_vergangener.unwrap_or(plan.created_at - Duration::days(RUECKBLICK_TAGE));
    let reihe = reihe(conn, &plan, ab).await?;
    let in_reihe: HashMap<DateTime<Utc>, DateTime<Utc>> = reihe.iter().copied().collect();

    // Fest: begonnen – oder getauscht und noch gültig – oder (ohne `neu`)
    // eingeplant und noch gültig.
    let fest = |d: &DienstRow| {
        if d.beginn <= jetzt {
            return true;
        }
        let gueltig = in_reihe.get(&d.beginn) == Some(&d.ende)
            && d.personen.iter().all(|p| nach_id.contains_key(p));
        if d.getauscht {
            return gueltig;
        }
        !neu && gueltig
            && d.personen.len() == plan.plaetze.max(1) as usize
            && d.personen
                .iter()
                .all(|p| nach_id.get(p).is_some_and(|t| t.verfuegbar(d.beginn)))
    };
    enum Platz {
        Fest(Vec<Uuid>),
        Neu(DateTime<Utc>),
    }
    let mut plaetze: BTreeMap<DateTime<Utc>, Platz> = BTreeMap::new();
    for d in alle.iter().filter(|d| fest(d)) {
        plaetze.insert(d.beginn, Platz::Fest(d.personen.clone()));
    }
    let mut kuenftige = 0usize;
    let mut naechster: Option<DateTime<Utc>> = None;
    for (s, e) in &reihe {
        if *s > jetzt {
            if kuenftige >= HORIZONT {
                break;
            }
            kuenftige += 1;
            naechster = naechster.or(Some(*s));
        } else if *e <= plan.created_at || letzter_vergangener.is_some_and(|l| *s <= l) {
            continue;
        }
        plaetze.entry(*s).or_insert(Platz::Neu(*e));
    }

    // Durchrechnen: Stand und „zuletzt“ je Person, Platz für Platz.
    let mut stand: HashMap<Uuid, i64> = leute
        .iter()
        .map(|t| (t.user_id, i64::from(t.ausgleich)))
        .collect();
    let mut zuletzt: HashMap<Uuid, DateTime<Utc>> = HashMap::new();
    let mut soll: BTreeMap<DateTime<Utc>, (DateTime<Utc>, Vec<Uuid>)> = BTreeMap::new();
    for (beginn, platz) in &plaetze {
        let personen = match platz {
            Platz::Fest(p) => p.clone(),
            Platz::Neu(ende) => {
                let kandidaten: Vec<Kandidat> = leute
                    .iter()
                    .map(|t| Kandidat {
                        id: t.user_id,
                        position: t.position,
                        stand: stand.get(&t.user_id).copied().unwrap_or(0),
                        zuletzt: zuletzt.get(&t.user_id).copied(),
                        verfuegbar: t.verfuegbar(*beginn),
                    })
                    .collect();
                let mut gewaehlt = auswaehlen(&kandidaten, plan.plaetze.max(1) as usize);
                gewaehlt.sort();
                soll.insert(*beginn, (*ende, gewaehlt.clone()));
                gewaehlt
            }
        };
        for p in personen {
            *stand.entry(p).or_insert(0) += 1;
            zuletzt.insert(p, *beginn);
        }
    }

    // Abgleich: Unveränderte bleiben (samt Erinnerung), der Rest wird ersetzt.
    let mut loeschen = Vec::new();
    for d in alle.iter().filter(|d| !fest(d)) {
        match soll.get(&d.beginn) {
            Some((ende, p)) if *p == d.personen && *ende == d.ende => {
                soll.remove(&d.beginn);
            }
            _ => loeschen.push(d.id),
        }
    }
    let geaendert = !loeschen.is_empty() || !soll.is_empty();
    if !loeschen.is_empty() {
        sqlx::query(
            "update dienst_tausche set status = 'verfallen', entschieden_at = $2
              where status = 'offen' and (dienst_id = any($1) or gegen_dienst_id = any($1))",
        )
        .bind(&loeschen)
        .bind(jetzt)
        .execute(&mut *conn)
        .await?;
        sqlx::query("delete from dienste where id = any($1)")
            .bind(&loeschen)
            .execute(&mut *conn)
            .await?;
    }
    for (beginn, (ende, personen)) in soll {
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into dienste (id, dienstplan_id, beginn, ende) values ($1, $2, $3, $4)",
        )
        .bind(id)
        .bind(plan.id)
        .bind(beginn)
        .bind(ende)
        .execute(&mut *conn)
        .await?;
        sqlx::query(
            "insert into dienst_personen (dienst_id, user_id) select $1, unnest($2::uuid[])",
        )
        .bind(id)
        .bind(&personen)
        .execute(&mut *conn)
        .await?;
    }
    // Spätestens zum nächsten Beginn neu planen – und stündlich, damit eine
    // frisch eingetragene Abwesenheit vor der Erinnerung ankommt.
    let stuendlich = jetzt + Duration::hours(1);
    let naechste = naechster.map_or(stuendlich, |n| n.min(stuendlich));
    sqlx::query("update dienstplaene set naechste_planung = $2 where id = $1")
        .bind(plan.id)
        .bind(naechste)
        .execute(&mut *conn)
        .await?;
    Ok(geaendert)
}

/// Plant in eigener Transaktion.
pub async fn planen_einzeln(pool: &PgPool, plan: Uuid, jetzt: DateTime<Utc>) -> AppResult<bool> {
    let mut tx = pool.begin().await?;
    let geaendert = planen(&mut tx, plan, jetzt, false).await?;
    tx.commit().await?;
    Ok(geaendert)
}

/// Plant, wenn fällig (für Listen: billig, wenn nichts zu tun ist).
pub async fn planen_wenn_faellig(pool: &PgPool, plaene: &[Uuid]) -> AppResult<()> {
    let faellig: Vec<Uuid> = sqlx::query_scalar(
        "select id from dienstplaene
          where id = any($1) and (naechste_planung is null or naechste_planung <= now())",
    )
    .bind(plaene)
    .fetch_all(pool)
    .await?;
    for id in faellig {
        planen_einzeln(pool, id, Utc::now()).await?;
    }
    Ok(())
}

/// Ausgleich für eine neu dazukommende Person: der kleinste Stand der
/// anderen, abzüglich dessen, was sie schon gedient hat.
pub async fn ausgleich_fuer(
    conn: &mut PgConnection,
    plan: Uuid,
    person: Uuid,
    jetzt: DateTime<Utc>,
) -> AppResult<i32> {
    let (min, eigen): (Option<i64>, i64) = sqlx::query_as(
        "with stand as (
           select p.user_id, p.ausgleich + (select count(*) from dienst_personen dp
                                               join dienste d on d.id = dp.dienst_id
                                              where d.dienstplan_id = p.dienstplan_id
                                                and dp.user_id = p.user_id and d.beginn <= $3) as n
             from dienstplan_personen p
             join dienstplaene x on x.id = p.dienstplan_id
             join conversation_members cm on cm.conversation_id = x.conversation_id
                                         and cm.user_id = p.user_id
            where p.dienstplan_id = $1 and p.user_id <> $2)
         select (select min(n) from stand)::bigint,
                (select count(*) from dienst_personen dp join dienste d on d.id = dp.dienst_id
                  where d.dienstplan_id = $1 and dp.user_id = $2 and d.beginn <= $3)",
    )
    .bind(plan)
    .bind(person)
    .bind(jetzt)
    .fetch_one(&mut *conn)
    .await?;
    Ok(i32::try_from((min.unwrap_or(0) - eigen).max(0)).unwrap_or(0))
}

/* ---------- DTO ------------------------------------------------------------ */

/// `betrachter`: Den Titel des Termins sieht nur, wer dazu eingeladen ist
/// (oder ihn angelegt hat) – sonst steht dort neutral „Termin“. Der Chat
/// verleiht keinen Zugang zum Termin (`events::is_attendee`).
pub async fn dto(
    pool: &PgPool,
    plan: &PlanRow,
    darf: bool,
    betrachter: Uuid,
) -> AppResult<DienstplanDto> {
    let jetzt = Utc::now();
    let mut conn = pool.acquire().await?;
    let leute = teilnehmer(&mut conn, plan.id).await?;
    let alle = dienste_laden(&mut conn, plan.id).await?;
    let termin: Option<(String, bool)> = match plan.event_id {
        Some(e) => {
            sqlx::query_as(
                "select e.title,
                        coalesce(e.created_by = $2, false)
                        or exists (select 1 from event_attendees t
                                    where t.event_id = e.id and t.user_id = $2)
                   from calendar_events e where e.id = $1 and e.deleted_at is null",
            )
            .bind(e)
            .bind(betrachter)
            .fetch_optional(&mut *conn)
            .await?
        }
        None => None,
    };
    let event_titel = termin.as_ref().map(|(titel, sieht)| {
        if *sieht {
            titel.clone()
        } else {
            crate::services::aufgaben::TERMIN_NEUTRAL.to_string()
        }
    });
    let tausche = sqlx::query_as::<_, TauschDto>(
        "select id, dienstplan_id, dienst_id, dienst_beginn, von, an, gegen_dienst_id, gegen_beginn,
                status, angenommen_von, created_at, entschieden_at
           from dienst_tausche where dienstplan_id = $1
          order by (status = 'offen') desc, created_at desc limit 30",
    )
    .bind(plan.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut anzahl: HashMap<Uuid, i64> = HashMap::new();
    for d in alle.iter().filter(|d| d.beginn <= jetzt) {
        for p in &d.personen {
            *anzahl.entry(*p).or_insert(0) += 1;
        }
    }
    let personen = leute
        .iter()
        .map(|t| PersonDto {
            user_id: t.user_id,
            position: t.position,
            pause_von: t.pause_von,
            pause_bis: t.pause_bis,
            abwesend_bis: crate::services::abwesenheit::laeuft(
                t.abwesend_von,
                t.abwesend_bis,
                jetzt,
            )
            .then_some(t.abwesend_bis)
            .flatten(),
            anzahl: anzahl.get(&t.user_id).copied().unwrap_or(0),
        })
        .collect();
    let mut dienste = Vec::new();
    let mut verlauf = Vec::new();
    for d in alle {
        if d.ende > jetzt {
            dienste.push(dienst_dto(plan.id, d));
        } else {
            verlauf.push(dienst_dto(plan.id, d));
        }
    }
    verlauf.reverse();
    verlauf.truncate(20);
    Ok(DienstplanDto {
        id: plan.id,
        conversation_id: plan.conversation_id,
        created_by: plan.created_by,
        name: plan.name.clone(),
        art: plan.art.clone(),
        rrule: plan.rrule.clone(),
        rhythmus_text: match &termin {
            Some((_, false)) => "an den Terminen einer Serie".into(),
            _ => rhythmus_text(plan, event_titel.as_deref()),
        },
        event_id: plan.event_id,
        event_titel,
        beginn: plan.beginn,
        ende: plan.ende,
        zeitzone: plan.zeitzone.clone(),
        plaetze: plan.plaetze,
        erinnern_std: plan.erinnern_std,
        karte: plan.karte,
        personen,
        dienste,
        verlauf,
        tausche,
        verwaltung_amt_id: plan.verwaltung_amt_id,
        darf_bearbeiten: darf,
        created_at: plan.created_at,
        updated_at: plan.updated_at,
    })
}

/* ---------- Melden --------------------------------------------------------- */

/// „Plan geändert“ an alle Mitglieder des Chats; die Apps laden nach.
pub async fn melden(state: &AppState, chat: Uuid, plan: Uuid, geloescht: bool) {
    let Ok(mitglieder) = crate::services::conversations::member_ids(&state.pool, chat).await else {
        return;
    };
    let art = if geloescht {
        "dienstplan.deleted"
    } else {
        "dienstplan.updated"
    };
    state
        .hub
        .publish(
            mitglieder,
            Event::new(art, json!({ "dienstplanId": plan, "conversationId": chat })),
        )
        .await;
}

/// Push an Personen – mit ihren Einstellungen (Push aus, ohne Vorschau) und
/// der Stummschaltung des Chats.
pub async fn mitteilen(
    state: &AppState,
    chat: impl Into<Option<Uuid>>,
    personen: &[Uuid],
    tag: String,
    mit_vorschau: &str,
    ohne: &str,
) -> usize {
    let chat: Option<Uuid> = chat.into();
    if !state.push.enabled() || personen.is_empty() {
        return 0;
    }
    let zeilen: Vec<(Uuid, serde_json::Value, Option<DateTime<Utc>>)> = match sqlx::query_as(
        "select u.id, u.settings, cm.muted_until
           from users u
           left join conversation_members cm
                  on cm.user_id = u.id and cm.conversation_id = $2
          where u.id = any($1) and ($2::uuid is null or cm.user_id is not null)",
    )
    .bind(personen)
    .bind(chat)
    .fetch_all(&state.pool)
    .await
    {
        Ok(z) => z,
        Err(fehler) => {
            tracing::warn!(%fehler, "Dienstplan: Empfänger nicht geladen");
            return 0;
        }
    };
    let jetzt = Utc::now();
    let mut ziele = Vec::new();
    for (id, settings, stumm) in zeilen {
        if stumm.is_some_and(|bis| bis > jetzt) {
            continue;
        }
        let einstellungen = crate::services::users::merge_settings(&settings);
        let schalter = |name: &str| {
            einstellungen
                .get("notifications")
                .and_then(|n| n.get(name))
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true)
        };
        if !schalter("push") {
            continue;
        }
        let text = if schalter("previews") {
            mit_vorschau
        } else {
            ohne
        };
        ziele.push((
            vec![id],
            PushPayload {
                title: crate::push::APP_TITEL.into(),
                body: truncate(text, 160),
                tag: Some(tag.clone()),
                url: chat.map_or_else(|| "/kalender".into(), |c| format!("/chats/{c}")),
                conversation_id: chat,
                message_id: None,
                kind: "system".into(),
            },
        ));
    }
    let n = ziele.len();
    if n > 0 {
        state.push.im_hintergrund(state.pool.clone(), ziele);
    }
    n
}

pub async fn namen(pool: &PgPool, personen: &[Uuid]) -> String {
    let namen: Vec<String> = sqlx::query_scalar(
        "select display_name from users where id = any($1) order by display_name",
    )
    .bind(personen)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    if namen.is_empty() {
        "niemand".into()
    } else {
        namen.join(", ")
    }
}

/* ---------- Der Takt ------------------------------------------------------- */

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Bilanz {
    pub geplant: usize,
    pub erinnert: usize,
    pub karten: usize,
}

pub async fn durchgang(state: &AppState, jetzt: DateTime<Utc>) -> AppResult<Bilanz> {
    let mut bilanz = Bilanz::default();
    let faellig: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select id, conversation_id from dienstplaene
          where naechste_planung is null or naechste_planung <= $1
          order by naechste_planung nulls first limit $2",
    )
    .bind(jetzt)
    .bind(STAPEL)
    .fetch_all(&state.pool)
    .await?;
    for (id, chat) in faellig {
        match planen_einzeln(&state.pool, id, jetzt).await {
            Ok(true) => {
                bilanz.geplant += 1;
                melden(state, chat, id, false).await;
            }
            Ok(false) => {}
            Err(fehler) => tracing::warn!(%fehler, plan = %id, "Dienstplan: Planen gescheitert"),
        }
    }

    // Erinnerung: genau einmal je Dienst (und je Besetzung – ein Tausch setzt
    // sie zurück).
    let erinnert: Vec<Uuid> = sqlx::query_scalar(
        "update dienste set erinnert_at = $1
          where id in (
            select d.id from dienste d join dienstplaene p on p.id = d.dienstplan_id
             where d.erinnert_at is null and p.erinnern_std is not null
               and d.beginn > $1
               and d.beginn - make_interval(hours => p.erinnern_std::int) <= $1
             order by d.beginn limit $2
             for update of d skip locked)
          returning id",
    )
    .bind(jetzt)
    .bind(STAPEL)
    .fetch_all(&state.pool)
    .await?;
    for id in &erinnert {
        let Ok((plan, personen, beginn)) = dienst_mit_plan(&state.pool, *id).await else {
            continue;
        };
        bilanz.erinnert += mitteilen(
            state,
            plan.conversation_id,
            &personen,
            format!("dienst:{id}"),
            &format!(
                "Erinnerung: Du hast {} ab {}",
                plan.name,
                zeit_text(beginn, &plan.zeitzone)
            ),
            "Erinnerung an einen Dienst",
        )
        .await;
    }

    // Karte zu Beginn.
    let karten: Vec<Uuid> = sqlx::query_scalar(
        "update dienste set karte_at = $1
          where id in (
            select d.id from dienste d join dienstplaene p on p.id = d.dienstplan_id
             where d.karte_at is null and p.karte
               and d.beginn <= $1 and d.beginn > $1 - make_interval(hours => $3)
               and exists (select 1 from dienst_personen dp where dp.dienst_id = d.id)
             order by d.beginn limit $2
             for update of d skip locked)
          returning id",
    )
    .bind(jetzt)
    .bind(STAPEL)
    .bind(KARTE_NACHFRIST_STD as i32)
    .fetch_all(&state.pool)
    .await?;
    for id in &karten {
        match karte_posten(state, *id).await {
            Ok(()) => bilanz.karten += 1,
            Err(fehler) => tracing::warn!(%fehler, dienst = %id, "Dienstplan: Karte gescheitert"),
        }
    }
    Ok(bilanz)
}

async fn dienst_mit_plan(
    pool: &PgPool,
    dienst: Uuid,
) -> AppResult<(PlanRow, Vec<Uuid>, DateTime<Utc>)> {
    let (plan_id, beginn): (Uuid, DateTime<Utc>) =
        sqlx::query_as("select dienstplan_id, beginn from dienste where id = $1")
            .bind(dienst)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| AppError::not_found("Dienst nicht gefunden"))?;
    let personen: Vec<Uuid> =
        sqlx::query_scalar("select user_id from dienst_personen where dienst_id = $1")
            .bind(dienst)
            .fetch_all(pool)
            .await?;
    Ok((plan_laden(pool, plan_id).await?, personen, beginn))
}

/// Text der Karte: „🔁 Putzdienst – Diese Woche: Anna, Bodo“.
pub fn kartentext(name: &str, art: &str, namen: &str) -> String {
    format!("🔁 {name} – {}: {namen}", zeitraum_text(art))
}

async fn karte_posten(state: &AppState, dienst: Uuid) -> AppResult<()> {
    let (plan, personen, _) = dienst_mit_plan(&state.pool, dienst).await?;
    let text = kartentext(&plan.name, &plan.art, &namen(&state.pool, &personen).await);
    let mut tx = state.pool.begin().await?;
    // Wie eine Bot-Nachricht: ohne Absender, der Plan als Name an der Blase.
    let angelegt = crate::services::messages::nachricht_anlegen(
        &mut tx,
        crate::services::messages::NewMessage {
            conversation_id: plan.conversation_id,
            sender_id: None,
            r#type: "text".into(),
            body: Some(text),
            attachment_ids: Vec::new(),
            reply_to_id: None,
            client_id: Some(format!("dienst:{dienst}")),
            metadata: json!({
                "bot": { "id": plan.id, "name": plan.name },
                "dienstplan": { "id": plan.id, "dienstId": dienst, "personen": personen },
            }),
            silent: true,
        },
    )
    .await?;
    tx.commit().await?;
    crate::services::messages::ausliefern(state, angelegt).await?;
    Ok(())
}

pub fn starten(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        tokio::time::sleep(ERSTER_DURCHGANG).await;
        loop {
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            let fuer = state.clone();
            let jetzt: DateTime<Utc> = sqlx::query_scalar("select now()")
                .fetch_one(&state.pool)
                .await
                .unwrap_or_else(|_| Utc::now());
            match tokio::spawn(async move { durchgang(&fuer, jetzt).await }).await {
                Ok(Ok(b)) if b == Bilanz::default() => {}
                Ok(Ok(b)) => tracing::info!(?b, "Dienstpläne: Durchgang"),
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Dienstpläne: Durchgang gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Dienstpläne: Durchgang abgebrochen"),
            }
            tokio::time::sleep(TAKT).await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    fn reihum(leute: &[(Uuid, bool)], runden: usize, plaetze: usize) -> Vec<Vec<Uuid>> {
        let mut stand: HashMap<Uuid, i64> = HashMap::new();
        let mut zuletzt: HashMap<Uuid, DateTime<Utc>> = HashMap::new();
        let mut aus = Vec::new();
        for r in 0..runden {
            let zeit = Utc::now() + Duration::days(r as i64);
            let k: Vec<Kandidat> = leute
                .iter()
                .enumerate()
                .map(|(i, (id, frei))| Kandidat {
                    id: *id,
                    position: i as i32,
                    stand: stand.get(id).copied().unwrap_or(0),
                    zuletzt: zuletzt.get(id).copied(),
                    verfuegbar: *frei,
                })
                .collect();
            let g = auswaehlen(&k, plaetze);
            for p in &g {
                *stand.entry(*p).or_insert(0) += 1;
                zuletzt.insert(*p, zeit);
            }
            aus.push(g);
        }
        aus
    }

    #[test]
    fn ohne_besonderheiten_genau_reihum() {
        let l = [(u(1), true), (u(2), true), (u(3), true)];
        let r = reihum(&l, 6, 1);
        assert_eq!(
            r,
            vec![
                vec![u(1)],
                vec![u(2)],
                vec![u(3)],
                vec![u(1)],
                vec![u(2)],
                vec![u(3)]
            ]
        );
    }

    #[test]
    fn zwei_plaetze_verteilen_gleichmaessig() {
        let l = [(u(1), true), (u(2), true), (u(3), true)];
        let r = reihum(&l, 3, 2);
        let mut zahl: HashMap<Uuid, usize> = HashMap::new();
        for runde in &r {
            assert_eq!(runde.len(), 2);
            for p in runde {
                *zahl.entry(*p).or_insert(0) += 1;
            }
        }
        assert!(zahl.values().all(|n| *n == 2), "{zahl:?}");
    }

    #[test]
    fn nicht_verfuegbare_werden_uebersprungen() {
        let l = [(u(1), true), (u(2), false), (u(3), true)];
        let r = reihum(&l, 4, 1);
        assert!(r.iter().all(|g| g != &vec![u(2)]));
        // Zu wenige verfügbar: der Platz bleibt frei.
        assert_eq!(reihum(&[(u(1), false)], 1, 1), vec![Vec::<Uuid>::new()]);
    }

    #[test]
    fn regel_aus_rhythmus() {
        assert_eq!(
            regel_bauen("taeglich", &[], 1).unwrap().as_deref(),
            Some("FREQ=DAILY")
        );
        assert_eq!(
            regel_bauen("woechentlich", &["th".into(), "MO".into()], 2)
                .unwrap()
                .as_deref(),
            Some("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH")
        );
        assert!(regel_bauen("woechentlich", &["XX".into()], 1).is_err());
        assert!(regel_bauen("woechentlich", &[], 9).is_err());
        assert_eq!(regel_bauen("termine", &[], 1).unwrap(), None);
        assert!(regel_bauen("jaehrlich", &[], 1).is_err());
    }

    #[test]
    fn zeitraum_und_pause() {
        let t = Utc::now();
        assert!(im_zeitraum(Some(t - Duration::days(1)), None, t));
        assert!(!im_zeitraum(
            Some(t - Duration::days(2)),
            Some(t - Duration::days(1)),
            t
        ));
        assert!(!im_zeitraum(None, Some(t + Duration::days(1)), t));
        assert_eq!(
            kartentext("Putzdienst", "woechentlich", "Anna, Bodo"),
            "🔁 Putzdienst – Diese Woche: Anna, Bodo"
        );
    }
}
