//! Aufgaben: wer macht was bis wann – je Chat, als Karte im Verlauf.
//!
//! # Die Regeln
//!
//! * **Sehen** darf eine Aufgabe, wer Mitglied ihres Chats ist – nichts sonst.
//!   Wer den Chat verlässt, sieht sie nicht mehr (auch nicht unter „Meine
//!   Aufgaben“), selbst wenn er zuständig war.
//! * **Anlegen** wie eine Nachricht (`senden_erlaubt`: Sperren, nur Admins
//!   schreiben, langsamer Modus). Zuständig sein können nur Mitglieder.
//! * **Bearbeiten**: Ersteller, Zuständige und Admins des Chats.
//!   **Löschen**: Ersteller und Admins.
//! * **Übernehmen**: jedes Mitglied, solange „wer will“ gilt oder niemand
//!   zuständig ist. Danach ist die Aufgabe vergeben.
//! * **Abhaken / wieder öffnen**: Zuständige, Ersteller, Admins – und bei einer
//!   Aufgabe ohne Zuständige jedes Mitglied. Wer abhakt und wann, steht dran.
//! * **Termin**: An einen Termin binden kann nur, wer zum Termin eingeladen ist.
//!   Ohne eigene Frist gilt der Beginn des Termins.
//!
//! # Erinnern und überfällig
//!
//! Ein Takt ([`durchgang`]) beansprucht fällige Erinnerungen und Überfälligkeiten
//! in **einer** Anweisung je Art: `erinnert_fuer`/`ueberfaellig_fuer` halten fest,
//! für welche Frist schon gemeldet wurde. Mehrere Instanzen melden so nie doppelt;
//! wer die Frist verschiebt, wird für die neue Frist erneut erinnert. `jetzt` ist
//! ein Parameter, damit sich der Takt prüfen lässt.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::constants::truncate;
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::state::AppState;

pub const TITEL_MAX: usize = 200;
pub const BESCHREIBUNG_MAX: usize = 2000;
pub const ZUSTAENDIGE_MAX: usize = 50;

/// Überfällig wird nur gemeldet, was höchstens so lange über der Frist ist –
/// nach einem langen Ausfall keine Flut alter Meldungen.
const UEBERFAELLIG_NACHFRIST_STD: i32 = 24;
/// Wie viele Meldungen ein Durchgang je Art höchstens beansprucht.
const STAPEL: i64 = 200;
const TAKT: Duration = Duration::from_secs(60);
const ERSTER_DURCHGANG: Duration = Duration::from_secs(40);

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct AufgabeRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub created_by: Option<Uuid>,
    pub message_id: Option<Uuid>,
    pub titel: String,
    pub beschreibung: Option<String>,
    pub wer_will: bool,
    pub frist: Option<DateTime<Utc>>,
    pub event_id: Option<Uuid>,
    pub erinnern_min: Option<i32>,
    pub prioritaet: Option<i16>,
    pub erledigt_at: Option<DateTime<Utc>>,
    pub erledigt_von: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AufgabeDto {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub created_by: Option<Uuid>,
    pub message_id: Option<Uuid>,
    pub titel: String,
    pub beschreibung: Option<String>,
    pub wer_will: bool,
    pub zustaendig: Vec<Uuid>,
    pub frist: Option<DateTime<Utc>>,
    pub event_id: Option<Uuid>,
    pub event_titel: Option<String>,
    pub erinnern_min: Option<i32>,
    pub prioritaet: Option<i16>,
    pub erledigt_at: Option<DateTime<Utc>>,
    pub erledigt_von: Option<Uuid>,
    pub ueberfaellig: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Überfällig: offen und die Frist ist vorbei.
pub fn ist_ueberfaellig(
    frist: Option<DateTime<Utc>>,
    erledigt: Option<DateTime<Utc>>,
    jetzt: DateTime<Utc>,
) -> bool {
    erledigt.is_none() && frist.is_some_and(|f| f <= jetzt)
}

/// Der Text der Karte im Verlauf (Chatliste, Suche, ältere Apps).
pub fn kartentext(titel: &str) -> String {
    format!("☑️ Aufgabe: {titel}")
}

/// „in 1 Tag“, „in 2 Stunden“ – für die Erinnerung.
pub fn vorlauf_text(minuten: i32) -> String {
    if minuten % 1440 == 0 {
        let t = minuten / 1440;
        return if t == 1 {
            "1 Tag".into()
        } else {
            format!("{t} Tagen")
        };
    }
    if minuten % 60 == 0 {
        let s = minuten / 60;
        return if s == 1 {
            "1 Stunde".into()
        } else {
            format!("{s} Stunden")
        };
    }
    format!("{minuten} Minuten")
}

/* ---------- Laden ---------------------------------------------------------- */

pub async fn laden(pool: &PgPool, id: Uuid) -> AppResult<AufgabeRow> {
    sqlx::query_as::<_, AufgabeRow>("select * from aufgaben where id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Aufgabe nicht gefunden"))
}

pub async fn zu_dtos(pool: &PgPool, zeilen: &[AufgabeRow]) -> AppResult<Vec<AufgabeDto>> {
    if zeilen.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = zeilen.iter().map(|z| z.id).collect();
    let zust: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "select aufgabe_id, user_id from aufgabe_zustaendige where aufgabe_id = any($1)
          order by user_id",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;
    let mut je: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for (a, u) in zust {
        je.entry(a).or_default().push(u);
    }
    let termine: Vec<Uuid> = zeilen.iter().filter_map(|z| z.event_id).collect();
    let titel: HashMap<Uuid, String> = if termine.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, (Uuid, String)>(
            "select id, title from calendar_events where id = any($1) and deleted_at is null",
        )
        .bind(&termine)
        .fetch_all(pool)
        .await?
        .into_iter()
        .collect()
    };
    let jetzt = Utc::now();
    Ok(zeilen
        .iter()
        .map(|z| AufgabeDto {
            id: z.id,
            conversation_id: z.conversation_id,
            created_by: z.created_by,
            message_id: z.message_id,
            titel: z.titel.clone(),
            beschreibung: z.beschreibung.clone(),
            wer_will: z.wer_will,
            zustaendig: je.remove(&z.id).unwrap_or_default(),
            frist: z.frist,
            event_id: z.event_id,
            event_titel: z.event_id.and_then(|e| titel.get(&e).cloned()),
            erinnern_min: z.erinnern_min,
            prioritaet: z.prioritaet,
            erledigt_at: z.erledigt_at,
            erledigt_von: z.erledigt_von,
            ueberfaellig: ist_ueberfaellig(z.frist, z.erledigt_at, jetzt),
            created_at: z.created_at,
            updated_at: z.updated_at,
        })
        .collect())
}

pub async fn dto(pool: &PgPool, id: Uuid) -> AppResult<AufgabeDto> {
    let zeile = laden(pool, id).await?;
    Ok(zu_dtos(pool, &[zeile]).await?.remove(0))
}

/// Was statt des Titels steht, wenn man zum Termin nicht eingeladen ist.
pub const TERMIN_NEUTRAL: &str = "Termin";

/// Von diesen Terminen: die, zu denen `person` eingeladen ist (oder die sie
/// angelegt hat) – wie `events::is_attendee`, für viele auf einmal.
async fn eingeladen_zu(pool: &PgPool, termine: &[Uuid], person: Uuid) -> AppResult<HashSet<Uuid>> {
    if termine.is_empty() {
        return Ok(HashSet::new());
    }
    Ok(sqlx::query_scalar::<_, Uuid>(
        "select e.id from calendar_events e
          where e.id = any($1)
            and (e.created_by = $2
                 or exists (select 1 from event_attendees t
                             where t.event_id = e.id and t.user_id = $2))",
    )
    .bind(termine)
    .bind(person)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect())
}

/**
 * Die Aufgaben so, wie `betrachter` sie sehen darf: Der Titel eines Termins
 * steht nur da, wenn er zum Termin eingeladen ist – sonst neutral „Termin“.
 * Ein Chat verleiht keinen Zugang zum Termin (`events::is_attendee`), auch
 * nicht über eine Aufgabe, die jemand daran gebunden hat.
 */
pub async fn fuer(
    pool: &PgPool,
    mut aufgaben: Vec<AufgabeDto>,
    betrachter: Uuid,
) -> AppResult<Vec<AufgabeDto>> {
    let termine: Vec<Uuid> = aufgaben.iter().filter_map(|a| a.event_id).collect();
    let sieht = eingeladen_zu(pool, &termine, betrachter).await?;
    for a in &mut aufgaben {
        if a.event_id.is_some_and(|e| !sieht.contains(&e)) && a.event_titel.is_some() {
            a.event_titel = Some(TERMIN_NEUTRAL.into());
        }
    }
    Ok(aufgaben)
}

/// [`dto`] für einen Betrachter (siehe [`fuer`]).
pub async fn dto_fuer(pool: &PgPool, id: Uuid, betrachter: Uuid) -> AppResult<AufgabeDto> {
    Ok(fuer(pool, vec![dto(pool, id).await?], betrachter)
        .await?
        .remove(0))
}

/* ---------- Rechte --------------------------------------------------------- */

/// Was eine Person an einer Aufgabe darf.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rechte {
    pub bearbeiten: bool,
    pub loeschen: bool,
    pub uebernehmen: bool,
    pub abhaken: bool,
}

/// Rein, damit sich die Regeln ohne Datenbank prüfen lassen.
pub fn rechte(
    person: Uuid,
    ersteller: Option<Uuid>,
    admin: bool,
    wer_will: bool,
    zustaendig: &[Uuid],
    erledigt: bool,
) -> Rechte {
    let ist_ersteller = ersteller == Some(person);
    let ist_zustaendig = zustaendig.contains(&person);
    let frei = wer_will || zustaendig.is_empty();
    Rechte {
        bearbeiten: ist_ersteller || admin || ist_zustaendig,
        loeschen: ist_ersteller || admin,
        uebernehmen: !erledigt && frei && !ist_zustaendig,
        abhaken: ist_ersteller || admin || ist_zustaendig || zustaendig.is_empty(),
    }
}

/// Mitglied? Sonst 404 – eine Aufgabe in einem fremden Chat gibt es nicht.
/// Liefert, ob die Person dort Admin ist.
pub async fn mitglied(
    pool: impl sqlx::PgExecutor<'_>,
    chat: Uuid,
    person: Uuid,
) -> AppResult<bool> {
    let rolle: Option<String> = sqlx::query_scalar(
        "select role from conversation_members where conversation_id = $1 and user_id = $2",
    )
    .bind(chat)
    .bind(person)
    .fetch_optional(pool)
    .await?;
    match rolle {
        Some(r) => Ok(r != "member"),
        None => Err(AppError::not_found("Aufgabe nicht gefunden")),
    }
}

pub async fn rechte_von(
    pool: impl sqlx::PgExecutor<'_>,
    a: &AufgabeDto,
    person: Uuid,
) -> AppResult<Rechte> {
    let admin = mitglied(pool, a.conversation_id, person).await?;
    Ok(rechte(
        person,
        a.created_by,
        admin,
        a.wer_will,
        &a.zustaendig,
        a.erledigt_at.is_some(),
    ))
}

/// Nur Mitglieder des Chats können zuständig sein.
pub async fn zustaendige_pruefen(
    pool: impl sqlx::PgExecutor<'_>,
    chat: Uuid,
    personen: &[Uuid],
) -> AppResult<()> {
    if personen.len() > ZUSTAENDIGE_MAX {
        return Err(AppError::bad_request("Zu viele Zuständige."));
    }
    if personen.is_empty() {
        return Ok(());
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
            "Zuständig sein können nur Mitglieder des Chats.",
        ));
    }
    Ok(())
}

/* ---------- Melden --------------------------------------------------------- */

/// Neuer Stand an alle Mitglieder des Chats (die Karte und die Listen).
pub async fn melden(state: &AppState, a: &AufgabeDto) {
    let mitglieder =
        match crate::services::conversations::member_ids(&state.pool, a.conversation_id).await {
            Ok(m) => m,
            Err(fehler) => {
                tracing::warn!(%fehler, "Aufgabe: Mitglieder nicht geladen");
                return;
            }
        };
    // Wer zum Termin nicht eingeladen ist, bekommt die Fassung ohne dessen
    // Titel (siehe [`fuer`]).
    let eingeladen: HashSet<Uuid> = match a.event_id.filter(|_| a.event_titel.is_some()) {
        None => mitglieder.iter().copied().collect(),
        Some(termin) => match crate::services::fahrten::publikum(&state.pool, termin).await {
            Ok(publikum) => publikum.into_iter().collect(),
            Err(fehler) => {
                // Im Zweifel niemandem den Titel.
                tracing::warn!(%fehler, "Aufgabe: Eingeladene nicht geladen");
                HashSet::new()
            }
        },
    };
    let (mit, ohne): (Vec<Uuid>, Vec<Uuid>) =
        mitglieder.into_iter().partition(|p| eingeladen.contains(p));
    state
        .hub
        .publish(mit, Event::new("aufgabe.updated", json!({ "aufgabe": a })))
        .await;
    if !ohne.is_empty() {
        let mut neutral = a.clone();
        neutral.event_titel = Some(TERMIN_NEUTRAL.into());
        state
            .hub
            .publish(
                ohne,
                Event::new("aufgabe.updated", json!({ "aufgabe": neutral })),
            )
            .await;
    }
}

pub async fn geloescht_melden(state: &AppState, chat: Uuid, id: Uuid) {
    if let Ok(mitglieder) = crate::services::conversations::member_ids(&state.pool, chat).await {
        state
            .hub
            .publish(
                mitglieder,
                Event::new(
                    "aufgabe.deleted",
                    json!({ "aufgabeId": id, "conversationId": chat }),
                ),
            )
            .await;
    }
}

#[derive(sqlx::FromRow)]
struct Empfaenger {
    id: Uuid,
    settings: serde_json::Value,
    muted_until: Option<DateTime<Utc>>,
}

/// Eine Mitteilung an Personen – mit ihren Einstellungen (Push aus, ohne
/// Vorschau) und der Stummschaltung des Chats. `mit_vorschau` ist der Text mit
/// Inhalt, `ohne` der ohne.
pub async fn mitteilen(
    state: &AppState,
    chat: Option<Uuid>,
    personen: &[Uuid],
    tag: String,
    url: String,
    mit_vorschau: &str,
    ohne: &str,
) -> usize {
    if !state.push.enabled() || personen.is_empty() {
        return 0;
    }
    let zeilen = match sqlx::query_as::<_, Empfaenger>(
        "select u.id, u.settings, cm.muted_until
           from users u
           left join conversation_members cm on cm.user_id = u.id and cm.conversation_id = $2
          where u.id = any($1)
            -- Mit Chat nur, wer heute noch drin ist: Wer ihn verlassen hat,
            -- sieht die Aufgabe nicht mehr (Moduldoku) – also auch nicht
            -- ihren Titel in einer Erinnerung.
            and ($2::uuid is null or cm.user_id is not null)",
    )
    .bind(personen)
    .bind(chat)
    .fetch_all(&state.pool)
    .await
    {
        Ok(z) => z,
        Err(fehler) => {
            tracing::warn!(%fehler, "Aufgabe: Empfänger nicht geladen");
            return 0;
        }
    };
    let jetzt = Utc::now();
    let mut ziele = Vec::new();
    for z in zeilen {
        if z.muted_until.is_some_and(|bis| bis > jetzt) {
            continue;
        }
        let einstellungen = crate::services::users::merge_settings(&z.settings);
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
            vec![z.id],
            PushPayload {
                title: crate::push::APP_TITEL.into(),
                body: truncate(text, 160),
                tag: Some(tag.clone()),
                url: url.clone(),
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

pub async fn anzeigename(pool: &PgPool, person: Uuid) -> String {
    sqlx::query_scalar::<_, String>("select display_name from users where id = $1")
        .bind(person)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "Jemand".into())
}

/// „Dir wurde eine Aufgabe zugewiesen“ – an neu Zuständige außer dem Handelnden.
/// Wohin der Tipp auf eine Mitteilung zu einer Aufgabe führt: zu ihrer
/// Karte im Chat (`?m=`), sonst in den Chat.
pub fn ziel(a: &AufgabeDto) -> String {
    match a.message_id {
        Some(m) => format!("/chats/{}?m={m}", a.conversation_id),
        None => format!("/chats/{}", a.conversation_id),
    }
}

pub async fn zuweisung_melden(state: &AppState, a: &AufgabeDto, neu: &[Uuid], von: Uuid) {
    let an: Vec<Uuid> = neu.iter().copied().filter(|p| *p != von).collect();
    if an.is_empty() {
        return;
    }
    let name = anzeigename(&state.pool, von).await;
    mitteilen(
        state,
        Some(a.conversation_id),
        &an,
        format!("aufgabe:{}", a.id),
        ziel(a),
        &format!("{name} hat dir eine Aufgabe gegeben: {}", a.titel),
        "Du hast eine neue Aufgabe",
    )
    .await;
}

/// Wer eine Erinnerung oder Überfälligkeit bekommt: die Zuständigen, ohne sie
/// der Ersteller.
fn adressaten(a: &AufgabeDto) -> Vec<Uuid> {
    if a.zustaendig.is_empty() {
        a.created_by.into_iter().collect()
    } else {
        a.zustaendig.clone()
    }
}

/* ---------- Der Takt ------------------------------------------------------- */

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Bilanz {
    pub erinnert: usize,
    pub ueberfaellig: usize,
}

pub async fn durchgang(state: &AppState, jetzt: DateTime<Utc>) -> AppResult<Bilanz> {
    // Erinnerung: Zeitpunkt erreicht, Frist noch nicht, und die Aufgabe gab es
    // schon zum Zeitpunkt der Erinnerung (sonst käme sie gleich beim Anlegen).
    let erinnert: Vec<Uuid> = sqlx::query_scalar(
        "update aufgaben set erinnert_fuer = frist
          where id in (
            select id from aufgaben
             where erledigt_at is null and frist is not null and erinnern_min is not null
               and frist > $1
               and frist - make_interval(mins => erinnern_min) <= $1
               and created_at <= frist - make_interval(mins => erinnern_min)
               and erinnert_fuer is distinct from frist
             order by frist
             limit $2
             for update skip locked)
          returning id",
    )
    .bind(jetzt)
    .bind(STAPEL)
    .fetch_all(&state.pool)
    .await?;
    for id in &erinnert {
        let Ok(a) = dto(&state.pool, *id).await else {
            continue;
        };
        let vorlauf = a.erinnern_min.map(vorlauf_text).unwrap_or_default();
        mitteilen(
            state,
            Some(a.conversation_id),
            &adressaten(&a),
            format!("aufgabe:{}", a.id),
            ziel(&a),
            &format!("Erinnerung: „{}“ ist in {vorlauf} fällig", a.titel),
            "Erinnerung an eine Aufgabe",
        )
        .await;
    }

    let ueberfaellig: Vec<Uuid> = sqlx::query_scalar(
        "update aufgaben set ueberfaellig_fuer = frist
          where id in (
            select id from aufgaben
             where erledigt_at is null and frist is not null
               and frist <= $1
               and frist > $1 - make_interval(hours => $3)
               and ueberfaellig_fuer is distinct from frist
             order by frist
             limit $2
             for update skip locked)
          returning id",
    )
    .bind(jetzt)
    .bind(STAPEL)
    .bind(UEBERFAELLIG_NACHFRIST_STD)
    .fetch_all(&state.pool)
    .await?;
    for id in &ueberfaellig {
        let Ok(a) = dto(&state.pool, *id).await else {
            continue;
        };
        let mut an = adressaten(&a);
        if let Some(ersteller) = a.created_by {
            if !an.contains(&ersteller) {
                an.push(ersteller);
            }
        }
        mitteilen(
            state,
            Some(a.conversation_id),
            &an,
            format!("aufgabe:{}", a.id),
            ziel(&a),
            &format!("Überfällig: „{}“", a.titel),
            "Eine Aufgabe ist überfällig",
        )
        .await;
        // Die Karte färbt sich – auch für alle, die den Chat gerade offen haben.
        melden(state, &a).await;
    }
    Ok(Bilanz {
        erinnert: erinnert.len(),
        ueberfaellig: ueberfaellig.len(),
    })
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
                Ok(Ok(b)) => tracing::info!(?b, "Aufgaben: Durchgang"),
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Aufgaben: Durchgang gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Aufgaben: Durchgang abgebrochen"),
            }
            tokio::time::sleep(TAKT).await;
        }
    })
}

/// Ein gelöschter Termin löst die Bindung; die Aufgaben bleiben im Chat.
pub async fn termin_geloescht(conn: &mut sqlx::PgConnection, termin: Uuid) -> AppResult<()> {
    sqlx::query("update aufgaben set event_id = null, updated_at = now() where event_id = $1")
        .bind(termin)
        .execute(conn)
        .await?;
    Ok(())
}

/// Für die Bots: die Namen der Zuständigen.
pub async fn zustaendige_namen(pool: &PgPool, aufgabe: Uuid) -> AppResult<String> {
    let namen: Vec<String> = sqlx::query_scalar(
        "select u.display_name from aufgabe_zustaendige z join users u on u.id = z.user_id
          where z.aufgabe_id = $1 order by u.display_name",
    )
    .bind(aufgabe)
    .fetch_all(pool)
    .await?;
    Ok(if namen.is_empty() {
        "wer will".into()
    } else {
        namen.join(", ")
    })
}

/// Ohne Doppelte, Reihenfolge wie eingegeben.
pub fn eindeutig(personen: &[Uuid]) -> Vec<Uuid> {
    let mut gesehen = HashSet::new();
    personen
        .iter()
        .copied()
        .filter(|p| gesehen.insert(*p))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    #[test]
    fn rechte_nach_rolle() {
        let (ersteller, zust, andere) = (u(1), u(2), u(3));
        let r = rechte(andere, Some(ersteller), false, false, &[zust], false);
        assert_eq!(r, Rechte::default());
        let r = rechte(zust, Some(ersteller), false, false, &[zust], false);
        assert!(r.bearbeiten && r.abhaken && !r.loeschen && !r.uebernehmen);
        let r = rechte(andere, Some(ersteller), true, false, &[zust], false);
        assert!(r.bearbeiten && r.loeschen && r.abhaken);
        // Ohne Zuständige: jeder darf übernehmen und abhaken.
        let r = rechte(andere, Some(ersteller), false, false, &[], false);
        assert!(r.uebernehmen && r.abhaken && !r.bearbeiten);
        // Erledigt: nicht mehr übernehmen.
        let r = rechte(andere, Some(ersteller), false, true, &[], true);
        assert!(!r.uebernehmen);
    }

    #[test]
    fn ueberfaellig_nur_offen_mit_vergangener_frist() {
        let jetzt = Utc::now();
        let vorher = jetzt - chrono::Duration::minutes(1);
        assert!(ist_ueberfaellig(Some(vorher), None, jetzt));
        assert!(!ist_ueberfaellig(Some(vorher), Some(jetzt), jetzt));
        assert!(!ist_ueberfaellig(None, None, jetzt));
        assert!(!ist_ueberfaellig(
            Some(jetzt + chrono::Duration::minutes(1)),
            None,
            jetzt
        ));
    }

    #[test]
    fn vorlauf_im_dativ() {
        assert_eq!(vorlauf_text(1440), "1 Tag");
        assert_eq!(vorlauf_text(2880), "2 Tagen");
        assert_eq!(vorlauf_text(60), "1 Stunde");
        assert_eq!(vorlauf_text(90), "90 Minuten");
    }
}
