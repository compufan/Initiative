//! Ausleihe und Inventar: Wer hat den Beamer, die Bierbänke, den Schlüssel?
//!
//! Dieselbe Idee wie beim Datei-Modell (`services::zugriff`): Ein Gegenstand
//! hat einen Besitzer, der verleiht und zurückholt. Besitzer ist ein Mitglied
//! des Chats – oder die Gruppe selbst, dann verwalten ihn die Admins.
//!
//! # Die Regeln
//!
//! * **Sehen** darf das Inventar, wer heute Mitglied des Chats ist – nichts
//!   sonst (404). Das Bild eines Gegenstands genauso (Zweig „inventar“ in
//!   `anhang_gruende`, Migration 0103).
//! * **Verwalten** (bearbeiten, löschen, Anfragen bestätigen oder ablehnen,
//!   übergeben, Rückgabe bestätigen, verlängern): der Besitzer und die Admins.
//! * **Zurückfordern** vor dem Rückgabedatum: nur der Besitzer – bei einem
//!   Gegenstand der Gruppe die Admins. Ist der Besitzer nicht mehr im Chat,
//!   gilt der Gegenstand wie einer der Gruppe (abgeleitet, nicht verbucht:
//!   Austritte brauchen keine Pflegearbeit).
//! * **Ausleihen**: Jedes Mitglied fragt an; wer verwaltet, verleiht direkt
//!   (auch an andere). Ein Zeitraum in der Zukunft wird zur Reservierung.
//! * **Zurückgeben**: Der Entleiher meldet die Rückgabe, der Besitzer bestätigt
//!   den Empfang. Beides geht auch in Teilmengen.
//!
//! # Mengen und Zeiträume
//!
//! Belegt sind Reservierungen, laufende Ausleihen und gemeldete Rückgaben.
//! Eine laufende Ausleihe über ihr Rückgabedatum hinaus belegt bis auf
//! Weiteres – der Gegenstand ist ja nicht da. Reservierungen und Anfragen von
//! Personen, die den Chat verlassen haben, zählen nicht mehr; was sie noch in
//! der Hand haben, schon. Geprüft wird unter der Sperre des Gegenstands, die
//! höchste gleichzeitige Belegung im gewünschten Zeitraum ([`hoechste_belegung`]).
//!
//! # Erinnern und überfällig
//!
//! Wie bei den Aufgaben: Ein Takt ([`durchgang`]) beansprucht in **einer**
//! Anweisung je Art; `erinnert_fuer`/`ueberfaellig_fuer` halten fest, für
//! welches Rückgabedatum schon gemeldet wurde. Genau einmal je Datum, auch
//! mit mehreren Instanzen; wer verlängert, wird für das neue Datum erneut
//! erinnert. Mails (Einstellung „Erinnerungen“) höchstens alle paar Stunden.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::db::AttachmentRow;
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::aufgaben::{anzeigename, mitteilen};
use crate::state::AppState;

pub const NAME_MAX: usize = 120;
pub const KURZ_MAX: usize = 120;
pub const TEXT_MAX: usize = 2000;
pub const MENGE_MAX: i32 = 9999;
/// Erinnert wird einen Tag vor dem Rückgabedatum.
pub const VORLAUF_MIN: i32 = 1440;

/// Offene Zustände: zählen in Listen und Übersichten.
pub const OFFEN: &[&str] = &["angefragt", "reserviert", "ausgeliehen", "rueckgabe"];

/// Überfällig wird nur gemeldet, was höchstens so lange drüber ist – nach
/// einem langen Ausfall keine Flut alter Meldungen.
const UEBERFAELLIG_NACHFRIST_STD: i32 = 24;
/// Mails zu Ausleihen je Person höchstens so oft.
const MAIL_DROSSEL_STD: i32 = 6;
const STAPEL: i64 = 200;
const TAKT: Duration = Duration::from_secs(60);
const ERSTER_DURCHGANG: Duration = Duration::from_secs(50);

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct GegenstandRow {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub name: String,
    pub beschreibung: Option<String>,
    pub kategorie: Option<String>,
    pub menge: i32,
    pub lagerort: Option<String>,
    pub besitzer_id: Option<Uuid>,
    pub zustand: Option<String>,
    pub foto_id: Option<Uuid>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct AusleiheRow {
    pub id: Uuid,
    pub gegenstand_id: Uuid,
    pub entleiher_id: Option<Uuid>,
    pub menge: i32,
    pub status: String,
    pub von: DateTime<Utc>,
    pub bis: Option<DateTime<Utc>>,
    pub notiz: Option<String>,
    pub rueckgabe_notiz: Option<String>,
    pub event_id: Option<Uuid>,
    pub angelegt_von: Option<Uuid>,
    pub bestaetigt_von: Option<Uuid>,
    pub bestaetigt_at: Option<DateTime<Utc>>,
    pub ausgegeben_at: Option<DateTime<Utc>>,
    pub rueckgabe_gemeldet_at: Option<DateTime<Utc>>,
    pub zurueck_at: Option<DateTime<Utc>>,
    pub zurueck_von: Option<Uuid>,
    pub zurueckgefordert_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub const AUSLEIHE_SPALTEN: &str = "a.id, a.gegenstand_id, a.entleiher_id, a.menge, a.status,
    a.von, a.bis, a.notiz, a.rueckgabe_notiz, a.event_id, a.angelegt_von, a.bestaetigt_von,
    a.bestaetigt_at, a.ausgegeben_at, a.rueckgabe_gemeldet_at, a.zurueck_at, a.zurueck_von,
    a.zurueckgefordert_at, a.created_at, a.updated_at";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AusleiheDto {
    pub id: Uuid,
    pub gegenstand_id: Uuid,
    pub entleiher_id: Option<Uuid>,
    /// Auch für Personen, die den Chat verlassen haben (die Liste der
    /// Mitglieder kennt sie nicht mehr).
    pub entleiher_name: Option<String>,
    pub entleiher_im_chat: bool,
    pub menge: i32,
    pub status: String,
    pub von: DateTime<Utc>,
    pub bis: Option<DateTime<Utc>>,
    pub notiz: Option<String>,
    pub rueckgabe_notiz: Option<String>,
    pub event_id: Option<Uuid>,
    pub event_titel: Option<String>,
    pub angelegt_von: Option<Uuid>,
    pub bestaetigt_von: Option<Uuid>,
    pub bestaetigt_at: Option<DateTime<Utc>>,
    pub ausgegeben_at: Option<DateTime<Utc>>,
    pub rueckgabe_gemeldet_at: Option<DateTime<Utc>>,
    pub zurueck_at: Option<DateTime<Utc>>,
    pub zurueck_von: Option<Uuid>,
    pub zurueckgefordert_at: Option<DateTime<Utc>>,
    pub ueberfaellig: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Rechte {
    pub verwalten: bool,
    pub zurueckfordern: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GegenstandDto {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub name: String,
    pub beschreibung: Option<String>,
    pub kategorie: Option<String>,
    pub menge: i32,
    pub lagerort: Option<String>,
    /// null: gehört der Gruppe.
    pub besitzer_id: Option<Uuid>,
    pub besitzer_name: Option<String>,
    /// Der Besitzer ist nicht mehr im Chat – die Admins verwalten.
    pub besitzer_weg: bool,
    pub zustand: Option<String>,
    pub foto: Option<AttachmentDto>,
    pub created_by: Option<Uuid>,
    /// Jetzt frei (Menge minus jetzt Belegtes).
    pub verfuegbar: i32,
    /// Offene Anfragen, Reservierungen, Ausleihen und gemeldete Rückgaben.
    pub ausleihen: Vec<AusleiheDto>,
    pub rechte: Rechte,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/* ---------- Reine Regeln ---------------------------------------------------- */

/// Rein, damit sich die Regeln ohne Datenbank prüfen lassen. `besitzer_im_chat`
/// zählt nur, wenn es einen Besitzer gibt.
pub fn rechte(person: Uuid, besitzer: Option<Uuid>, besitzer_im_chat: bool, admin: bool) -> Rechte {
    rechte_mit_amt(person, besitzer, besitzer_im_chat, admin, false)
}

/// Wie [`rechte`], mit dem Amt: Wer das Bündel „inventar“ hat (Inventarwart,
/// `services::aemter`), verwaltet, was der Gruppe gehört – wie ein Admin, aber
/// nie das Eigentum eines Mitglieds.
pub fn rechte_mit_amt(
    person: Uuid,
    besitzer: Option<Uuid>,
    besitzer_im_chat: bool,
    admin: bool,
    inventarwart: bool,
) -> Rechte {
    let der_gruppe = besitzer.is_none() || !besitzer_im_chat;
    let ist_besitzer = besitzer == Some(person) && besitzer_im_chat;
    Rechte {
        verwalten: ist_besitzer || admin || (inventarwart && der_gruppe),
        zurueckfordern: ist_besitzer || ((admin || inventarwart) && der_gruppe),
    }
}

/// Ein belegter Zeitraum: `[von, bis)`, `bis` = None heisst offen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Belegung {
    pub von: DateTime<Utc>,
    pub bis: Option<DateTime<Utc>>,
    pub menge: i32,
}

/// Was eine Ausleihe in diesem Zustand belegt – oder nichts. Eine laufende
/// Ausleihe über ihr Datum hinaus belegt offen (der Gegenstand fehlt ja).
pub fn belegung(
    status: &str,
    von: DateTime<Utc>,
    bis: Option<DateTime<Utc>>,
    menge: i32,
    jetzt: DateTime<Utc>,
) -> Option<Belegung> {
    match status {
        "ausgeliehen" | "rueckgabe" => Some(Belegung {
            von: von.min(jetzt),
            bis: bis.filter(|b| *b > jetzt),
            menge,
        }),
        "reserviert" => Some(Belegung { von, bis, menge }),
        _ => None,
    }
}

/// Die höchste gleichzeitige Belegung im Zeitraum `[von, bis)`. Die Summe
/// ändert sich nur an Anfängen, also genügt es, sie am Beginn des Zeitraums
/// und an jedem Anfang darin zu zählen.
pub fn hoechste_belegung(
    belegt: &[Belegung],
    von: DateTime<Utc>,
    bis: Option<DateTime<Utc>>,
) -> i32 {
    let enthaelt = |b: &Belegung, t: DateTime<Utc>| b.von <= t && b.bis.is_none_or(|e| e > t);
    let mut punkte = vec![von];
    punkte.extend(
        belegt
            .iter()
            .filter(|b| b.von > von && bis.is_none_or(|e| b.von < e))
            .map(|b| b.von),
    );
    punkte
        .into_iter()
        .map(|t| {
            belegt
                .iter()
                .filter(|b| enthaelt(b, t))
                .map(|b| b.menge)
                .sum::<i32>()
        })
        .max()
        .unwrap_or(0)
}

pub fn ist_ueberfaellig(status: &str, bis: Option<DateTime<Utc>>, jetzt: DateTime<Utc>) -> bool {
    status == "ausgeliehen" && bis.is_some_and(|b| b <= jetzt)
}

/// „Beamer“ oder „4× Bierbank“ – für Mitteilungen.
pub fn bezeichnung(name: &str, menge: i32) -> String {
    if menge > 1 {
        format!("{menge}× „{name}“")
    } else {
        format!("„{name}“")
    }
}

/* ---------- Laden ----------------------------------------------------------- */

pub async fn gegenstand(pool: &PgPool, id: Uuid) -> AppResult<GegenstandRow> {
    sqlx::query_as::<_, GegenstandRow>("select * from inventar_gegenstaende where id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Gegenstand nicht gefunden"))
}

pub async fn ausleihe(pool: &PgPool, id: Uuid) -> AppResult<AusleiheRow> {
    sqlx::query_as::<_, AusleiheRow>(&format!(
        "select {AUSLEIHE_SPALTEN} from inventar_ausleihen a where a.id = $1"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("Ausleihe nicht gefunden"))
}

/// Rolle im Chat – oder 404: ein Inventar in einem fremden Chat gibt es nicht.
/// Liefert, ob die Person Admin ist.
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
        None => Err(AppError::not_found("Gegenstand nicht gefunden")),
    }
}

pub async fn ist_mitglied(pool: &PgPool, chat: Uuid, person: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from conversation_members
                         where conversation_id = $1 and user_id = $2)",
    )
    .bind(chat)
    .bind(person)
    .fetch_one(pool)
    .await?)
}

/// Was die Person an diesem Gegenstand darf (Mitgliedschaft vorausgesetzt).
pub async fn rechte_von(pool: &PgPool, g: &GegenstandRow, person: Uuid) -> AppResult<Rechte> {
    let admin = mitglied(pool, g.conversation_id, person).await?;
    let besitzer_da = match g.besitzer_id {
        Some(b) => ist_mitglied(pool, g.conversation_id, b).await?,
        None => false,
    };
    let inventarwart = inventarwart(pool, g.conversation_id, person).await?;
    Ok(rechte_mit_amt(
        person,
        g.besitzer_id,
        besitzer_da,
        admin,
        inventarwart,
    ))
}

/// Hat die Person ein Amt mit dem Bündel „inventar“?
pub async fn inventarwart(pool: &PgPool, chat: Uuid, person: Uuid) -> AppResult<bool> {
    crate::services::aemter::hat_recht(pool, chat, person, crate::services::aemter::Recht::Inventar)
        .await
}

/// Wer über Anfragen und Rückgaben Bescheid bekommt: der Besitzer, wenn er
/// noch im Chat ist – sonst der Inventarwart (wer das Amt gerade hat), und
/// gibt es keinen, die Admins.
pub async fn verantwortliche(pool: &PgPool, g: &GegenstandRow) -> AppResult<Vec<Uuid>> {
    if let Some(b) = g.besitzer_id {
        if ist_mitglied(pool, g.conversation_id, b).await? {
            return Ok(vec![b]);
        }
    }
    let warte = crate::services::aemter::inhaber_mit_recht(
        pool,
        g.conversation_id,
        crate::services::aemter::Recht::Inventar,
    )
    .await?;
    if !warte.is_empty() {
        return Ok(warte);
    }
    Ok(sqlx::query_scalar(
        "select user_id from conversation_members
          where conversation_id = $1 and role <> 'member' order by user_id",
    )
    .bind(g.conversation_id)
    .fetch_all(pool)
    .await?)
}

/// Status, Beginn, Ende, Menge einer belegenden Ausleihe.
type BelegtZeile = (String, DateTime<Utc>, Option<DateTime<Utc>>, i32);

/// Was im Zeitraum frei ist – unter der Sperre des Gegenstands aufrufen.
/// `ausser`: die Ausleihe, um die es geht (beim Bestätigen, Verlängern).
pub async fn frei_im_zeitraum(
    conn: &mut sqlx::PgConnection,
    g: &GegenstandRow,
    von: DateTime<Utc>,
    bis: Option<DateTime<Utc>>,
    ausser: Option<Uuid>,
    jetzt: DateTime<Utc>,
) -> AppResult<i32> {
    let zeilen: Vec<BelegtZeile> = sqlx::query_as(
        "select a.status, a.von, a.bis, a.menge from inventar_ausleihen a
          where a.gegenstand_id = $1
            and a.status in ('reserviert', 'ausgeliehen', 'rueckgabe')
            and a.id is distinct from $2
            -- Reservierungen von Ausgetretenen halten nichts fest.
            and (a.status <> 'reserviert'
                 or exists (select 1 from conversation_members cm
                             where cm.conversation_id = $3 and cm.user_id = a.entleiher_id))",
    )
    .bind(g.id)
    .bind(ausser)
    .bind(g.conversation_id)
    .fetch_all(&mut *conn)
    .await?;
    let belegt: Vec<Belegung> = zeilen
        .into_iter()
        .filter_map(|(s, v, b, m)| belegung(&s, v, b, m, jetzt))
        .collect();
    Ok(g.menge - hoechste_belegung(&belegt, von, bis))
}

/// Genug frei? Sonst 409 mit einem Satz, der sagt, wie viel geht.
pub async fn frei_pruefen(
    conn: &mut sqlx::PgConnection,
    g: &GegenstandRow,
    menge: i32,
    von: DateTime<Utc>,
    bis: Option<DateTime<Utc>>,
    ausser: Option<Uuid>,
    jetzt: DateTime<Utc>,
) -> AppResult<()> {
    if menge > g.menge {
        return Err(AppError::bad_request(format!(
            "Es gibt nur {} Stück.",
            g.menge
        )));
    }
    let frei = frei_im_zeitraum(conn, g, von, bis, ausser, jetzt).await?;
    if menge > frei {
        return Err(AppError::conflict(if frei <= 0 {
            format!("„{}“ ist im gewünschten Zeitraum schon vergeben.", g.name)
        } else {
            format!(
                "Im gewünschten Zeitraum sind nur {frei} von {} frei.",
                g.menge
            )
        }));
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct OffeneZeile {
    #[sqlx(flatten)]
    a: AusleiheRow,
    entleiher_name: Option<String>,
    entleiher_im_chat: bool,
    event_titel: Option<String>,
}

/// Ausleihen der Gegenstände `ids` (offene oder abgeschlossene) als DTOs.
pub async fn ausleihen_dtos(
    pool: &PgPool,
    ids: &[Uuid],
    offen: bool,
    limit: i64,
) -> AppResult<Vec<AusleiheDto>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let zeilen = sqlx::query_as::<_, OffeneZeile>(&format!(
        "select {AUSLEIHE_SPALTEN}, u.display_name as entleiher_name,
                exists (select 1 from conversation_members cm
                         where cm.conversation_id = g.conversation_id
                           and cm.user_id = a.entleiher_id) as entleiher_im_chat,
                e.title as event_titel
           from inventar_ausleihen a
           join inventar_gegenstaende g on g.id = a.gegenstand_id
           left join users u on u.id = a.entleiher_id
           left join calendar_events e on e.id = a.event_id and e.deleted_at is null
          where a.gegenstand_id = any($1)
            and (a.status = any($2)) = $3
          order by case when $3 then a.von end, a.created_at desc
          limit $4"
    ))
    .bind(ids)
    .bind(OFFEN.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    .bind(offen)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    let jetzt = Utc::now();
    Ok(zeilen
        .into_iter()
        // Anfragen und Reservierungen von Ausgetretenen sind erledigt.
        .filter(|z| {
            z.entleiher_im_chat || !matches!(z.a.status.as_str(), "angefragt" | "reserviert")
        })
        .map(|z| AusleiheDto {
            id: z.a.id,
            gegenstand_id: z.a.gegenstand_id,
            entleiher_id: z.a.entleiher_id,
            entleiher_name: z.entleiher_name,
            entleiher_im_chat: z.entleiher_im_chat,
            menge: z.a.menge,
            ueberfaellig: ist_ueberfaellig(&z.a.status, z.a.bis, jetzt),
            status: z.a.status,
            von: z.a.von,
            bis: z.a.bis,
            notiz: z.a.notiz,
            rueckgabe_notiz: z.a.rueckgabe_notiz,
            event_id: z.a.event_id,
            event_titel: z.event_titel,
            angelegt_von: z.a.angelegt_von,
            bestaetigt_von: z.a.bestaetigt_von,
            bestaetigt_at: z.a.bestaetigt_at,
            ausgegeben_at: z.a.ausgegeben_at,
            rueckgabe_gemeldet_at: z.a.rueckgabe_gemeldet_at,
            zurueck_at: z.a.zurueck_at,
            zurueck_von: z.a.zurueck_von,
            zurueckgefordert_at: z.a.zurueckgefordert_at,
            created_at: z.a.created_at,
        })
        .collect())
}

/// Gegenstände als DTOs für `ich` – mit offenen Ausleihen, Bild (ohne, wenn
/// es dieser Person verwehrt ist), Verfügbarkeit und Rechten. Wenige Abfragen
/// für die ganze Liste, nicht je Gegenstand.
pub async fn zu_dtos(
    state: &AppState,
    zeilen: &[GegenstandRow],
    ich: Uuid,
) -> AppResult<Vec<GegenstandDto>> {
    if zeilen.is_empty() {
        return Ok(Vec::new());
    }
    let pool = &state.pool;
    let ids: Vec<Uuid> = zeilen.iter().map(|g| g.id).collect();
    let mut offen: HashMap<Uuid, Vec<AusleiheDto>> = HashMap::new();
    for a in ausleihen_dtos(pool, &ids, true, 10_000).await? {
        offen.entry(a.gegenstand_id).or_default().push(a);
    }
    let chats: Vec<Uuid> = {
        let mut c: Vec<Uuid> = zeilen.iter().map(|g| g.conversation_id).collect();
        c.sort();
        c.dedup();
        c
    };
    let rollen: HashMap<(Uuid, Uuid), String> = sqlx::query_as::<_, (Uuid, Uuid, String)>(
        "select conversation_id, user_id, role from conversation_members
          where conversation_id = any($1)",
    )
    .bind(&chats)
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(c, u, r)| ((c, u), r))
    .collect();
    let warte: HashSet<(Uuid, Uuid)> = sqlx::query_as::<_, (Uuid, Uuid)>(
        "select i.conversation_id, i.user_id from amt_inhaber i join aemter a on a.id = i.amt_id
          where i.conversation_id = any($1) and 'inventar' = any (a.rechte)",
    )
    .bind(&chats)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();
    let besitzer: Vec<Uuid> = zeilen.iter().filter_map(|g| g.besitzer_id).collect();
    let namen: HashMap<Uuid, String> = sqlx::query_as::<_, (Uuid, String)>(
        "select id, display_name from users where id = any($1)",
    )
    .bind(&besitzer)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();
    let foto_ids: Vec<Uuid> = zeilen.iter().filter_map(|g| g.foto_id).collect();
    let fotos: HashMap<Uuid, AttachmentRow> = if foto_ids.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = any($1)")
            .bind(&foto_ids)
            .fetch_all(pool)
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect()
    };
    // Gesperrte oder dieser Person genommene Bilder: ohne Datei (Migration 0090).
    let verwehrt: HashSet<Uuid> =
        crate::services::attachments::verwehrte(pool, &foto_ids, ich).await?;
    let jetzt = Utc::now();
    Ok(zeilen
        .iter()
        .map(|g| {
            let ausleihen = offen.remove(&g.id).unwrap_or_default();
            let belegt: Vec<Belegung> = ausleihen
                .iter()
                .filter(|a| a.entleiher_im_chat || a.status != "reserviert")
                .filter_map(|a| belegung(&a.status, a.von, a.bis, a.menge, jetzt))
                .collect();
            let jetzt_belegt =
                hoechste_belegung(&belegt, jetzt, Some(jetzt + chrono::Duration::seconds(1)));
            let admin = rollen
                .get(&(g.conversation_id, ich))
                .is_some_and(|r| r != "member");
            let besitzer_da = g
                .besitzer_id
                .is_some_and(|b| rollen.contains_key(&(g.conversation_id, b)));
            GegenstandDto {
                id: g.id,
                conversation_id: g.conversation_id,
                name: g.name.clone(),
                beschreibung: g.beschreibung.clone(),
                kategorie: g.kategorie.clone(),
                menge: g.menge,
                lagerort: g.lagerort.clone(),
                besitzer_id: g.besitzer_id,
                besitzer_name: g.besitzer_id.and_then(|b| namen.get(&b).cloned()),
                besitzer_weg: g.besitzer_id.is_some() && !besitzer_da,
                zustand: g.zustand.clone(),
                foto: g
                    .foto_id
                    .filter(|id| !verwehrt.contains(id))
                    .and_then(|id| fotos.get(&id))
                    .map(|a| crate::services::attachments::to_attachment_dto(a, &state.config)),
                created_by: g.created_by,
                verfuegbar: (g.menge - jetzt_belegt).max(0),
                ausleihen,
                rechte: rechte_mit_amt(
                    ich,
                    g.besitzer_id,
                    besitzer_da,
                    admin,
                    warte.contains(&(g.conversation_id, ich)),
                ),
                created_at: g.created_at,
                updated_at: g.updated_at,
            }
        })
        .collect())
}

pub async fn dto(state: &AppState, id: Uuid, ich: Uuid) -> AppResult<GegenstandDto> {
    let g = gegenstand(&state.pool, id).await?;
    Ok(zu_dtos(state, &[g], ich).await?.remove(0))
}

/* ---------- Melden ---------------------------------------------------------- */

/// Neuer Stand an alle Mitglieder: nur die Kennungen – die Ansicht hängt von
/// Rechten und Bildern je Person ab, die App lädt nach.
pub async fn melden(state: &AppState, chat: Uuid, gegenstand: Uuid) {
    if let Ok(mitglieder) = crate::services::conversations::member_ids(&state.pool, chat).await {
        state
            .hub
            .publish(
                mitglieder,
                Event::new(
                    "inventar.updated",
                    json!({ "conversationId": chat, "gegenstandId": gegenstand }),
                ),
            )
            .await;
    }
}

/// Eine Mitteilung zu einem Gegenstand – nur an heutige Mitglieder, mit
/// ihren Einstellungen (Push aus, ohne Vorschau) und Stummschaltung.
pub async fn mitteilung(
    state: &AppState,
    g: &GegenstandRow,
    an: &[Uuid],
    von: Option<Uuid>,
    mit_vorschau: &str,
    ohne: &str,
) {
    let an: Vec<Uuid> = an.iter().copied().filter(|p| Some(*p) != von).collect();
    mitteilen(
        state,
        Some(g.conversation_id),
        &an,
        format!("inventar:{}", g.id),
        format!("/chats/{}", g.conversation_id),
        mit_vorschau,
        ohne,
    )
    .await;
}

pub async fn name_von(state: &AppState, person: Uuid) -> String {
    anzeigename(&state.pool, person).await
}

/* ---------- Der Takt -------------------------------------------------------- */

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Bilanz {
    pub erinnert: usize,
    pub ueberfaellig: usize,
}

/// Mail an den Entleiher, wenn er „Erinnerungen“ per Mail eingeschaltet hat –
/// höchstens alle [`MAIL_DROSSEL_STD`] Stunden je Person.
async fn mail_an(state: &AppState, person: Uuid, chat: Uuid, betreff: &str, text: &str) {
    if !state.config.mail.aktiv() {
        return;
    }
    let ergebnis: AppResult<()> = async {
        let mut tx = state.pool.begin().await?;
        let Some(ziel) = crate::mail::arten::empfaenger(&mut tx, &[person])
            .await?
            .pop()
        else {
            return Ok(());
        };
        if !ziel.schalter("erinnerungen") {
            return Ok(());
        }
        if !crate::mail::arten::drossel(&mut tx, &format!("ausleihe:{person}"), MAIL_DROSSEL_STD)
            .await?
        {
            return Ok(());
        }
        // Ohne Vorschau: kein Gegenstand im Betreff (wie bei den Mitteilungen).
        let (betreff, text) = if ziel.vorschau {
            (betreff.to_string(), text.to_string())
        } else {
            (
                "eine Erinnerung".to_string(),
                "zu einer Ausleihe gibt es eine Erinnerung.".to_string(),
            )
        };
        crate::mail::arten::an(
            &mut tx,
            &state.config.mail,
            &ziel,
            "ausleihe_erinnerung",
            json!({ "betreff": betreff, "text": text, "pfad": format!("/chats/{chat}") }),
            None,
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    if let Err(fehler) = ergebnis {
        tracing::warn!(%fehler, "Ausleihe: Erinnerungsmail nicht eingereiht");
    }
}

#[derive(sqlx::FromRow)]
struct Faellig {
    entleiher_id: Option<Uuid>,
    menge: i32,
    gegenstand_id: Uuid,
}

pub async fn durchgang(state: &AppState, jetzt: DateTime<Utc>) -> AppResult<Bilanz> {
    // Erinnerung einen Tag vorher – nur, wenn die Ausleihe da schon lief
    // (sonst käme sie gleich beim Ausleihen).
    let erinnert = sqlx::query_as::<_, Faellig>(
        "update inventar_ausleihen a set erinnert_fuer = a.bis
          where a.id in (
            select id from inventar_ausleihen
             where status = 'ausgeliehen' and bis is not null
               and bis > $1
               and bis - make_interval(mins => $3) <= $1
               and coalesce(ausgegeben_at, von) <= bis - make_interval(mins => $3)
               and erinnert_fuer is distinct from bis
             order by bis
             limit $2
             for update skip locked)
          returning a.entleiher_id, a.menge, a.gegenstand_id",
    )
    .bind(jetzt)
    .bind(STAPEL)
    .bind(VORLAUF_MIN)
    .fetch_all(&state.pool)
    .await?;
    for f in &erinnert {
        let (Some(person), Ok(g)) = (
            f.entleiher_id,
            gegenstand(&state.pool, f.gegenstand_id).await,
        ) else {
            continue;
        };
        let was = bezeichnung(&g.name, f.menge);
        let vorlauf = crate::services::aufgaben::vorlauf_text(VORLAUF_MIN);
        let text = format!("Erinnerung: {was} bitte in {vorlauf} zurückgeben");
        mitteilung(
            state,
            &g,
            &[person],
            None,
            &text,
            "Erinnerung an eine Rückgabe",
        )
        .await;
        if ist_mitglied(&state.pool, g.conversation_id, person).await? {
            mail_an(
                state,
                person,
                g.conversation_id,
                &format!("„{}“ morgen zurückgeben", g.name),
                &format!("{was} ist in {vorlauf} zurückzugeben."),
            )
            .await;
        }
    }

    let ueberfaellig = sqlx::query_as::<_, Faellig>(
        "update inventar_ausleihen a set ueberfaellig_fuer = a.bis
          where a.id in (
            select id from inventar_ausleihen
             where status = 'ausgeliehen' and bis is not null
               and bis <= $1
               and bis > $1 - make_interval(hours => $3)
               and ueberfaellig_fuer is distinct from bis
             order by bis
             limit $2
             for update skip locked)
          returning a.entleiher_id, a.menge, a.gegenstand_id",
    )
    .bind(jetzt)
    .bind(STAPEL)
    .bind(UEBERFAELLIG_NACHFRIST_STD)
    .fetch_all(&state.pool)
    .await?;
    for f in &ueberfaellig {
        let Ok(g) = gegenstand(&state.pool, f.gegenstand_id).await else {
            continue;
        };
        let was = bezeichnung(&g.name, f.menge);
        if let Some(person) = f.entleiher_id {
            mitteilung(
                state,
                &g,
                &[person],
                None,
                &format!("Überfällig: {was} – bitte zurückgeben"),
                "Eine Rückgabe ist überfällig",
            )
            .await;
            if ist_mitglied(&state.pool, g.conversation_id, person).await? {
                mail_an(
                    state,
                    person,
                    g.conversation_id,
                    &format!("„{}“ ist überfällig", g.name),
                    &format!("{was} sollte schon zurück sein."),
                )
                .await;
            }
        }
        let wer = match f.entleiher_id {
            Some(p) => name_von(state, p).await,
            None => "Jemand".into(),
        };
        let an = verantwortliche(&state.pool, &g).await.unwrap_or_default();
        mitteilung(
            state,
            &g,
            &an,
            f.entleiher_id,
            &format!("Überfällig: {was} bei {wer}"),
            "Eine Ausleihe ist überfällig",
        )
        .await;
        melden(state, g.conversation_id, g.id).await;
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
                Ok(Ok(b)) => tracing::info!(?b, "Ausleihe: Durchgang"),
                Ok(Err(fehler)) => tracing::warn!(%fehler, "Ausleihe: Durchgang gescheitert"),
                Err(fehler) => tracing::error!(%fehler, "Ausleihe: Durchgang abgebrochen"),
            }
            tokio::time::sleep(TAKT).await;
        }
    })
}

/// Für die Bots: überfällige Ausleihen im Chat, je Rückgabedatum einmal.
pub async fn bot_funde(
    pool: &PgPool,
    chat: Uuid,
    bot: Uuid,
    seit: DateTime<Utc>,
) -> AppResult<Vec<(String, HashMap<String, String>)>> {
    let zeilen: Vec<(String, i32, String, String, String)> = sqlx::query_as(
        "select g.name, a.menge,
                to_char(a.bis at time zone 'Europe/Berlin', 'DD.MM.YYYY HH24:MI'),
                coalesce(u.display_name, ''),
                'ausleihe_ueberfaellig:' || a.id || ':' || floor(extract(epoch from a.bis))::bigint
           from inventar_ausleihen a
           join inventar_gegenstaende g on g.id = a.gegenstand_id
           left join users u on u.id = a.entleiher_id
          where g.conversation_id = $1 and a.status = 'ausgeliehen'
            and a.bis <= now() and a.bis > $2 and a.bis > now() - interval '1 day'
            and not exists (select 1 from bot_erledigt x
                             where x.bot_id = $3
                               and x.schluessel = 'ausleihe_ueberfaellig:' || a.id || ':'
                                                  || floor(extract(epoch from a.bis))::bigint)
          limit 20",
    )
    .bind(chat)
    .bind(seit)
    .bind(bot)
    .fetch_all(pool)
    .await?;
    Ok(zeilen
        .into_iter()
        .map(|(name, menge, bis, wer, schluessel)| {
            let mut d = HashMap::new();
            d.insert("ausleihe.gegenstand".into(), name);
            d.insert("ausleihe.menge".into(), menge.to_string());
            d.insert("ausleihe.bis".into(), bis);
            d.insert("ausleihe.entleiher".into(), wer.clone());
            if !wer.is_empty() {
                d.insert("name".into(), wer);
            }
            (schluessel, d)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration as D;

    fn u(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    #[test]
    fn rechte_nach_rolle() {
        let (besitzer, admin, andere) = (u(1), u(2), u(3));
        assert_eq!(
            rechte(andere, Some(besitzer), true, false),
            Rechte::default()
        );
        let r = rechte(besitzer, Some(besitzer), true, false);
        assert!(r.verwalten && r.zurueckfordern);
        // Admins verwalten, fordern aber fremdes Eigentum nicht zurück …
        let r = rechte(admin, Some(besitzer), true, true);
        assert!(r.verwalten && !r.zurueckfordern);
        // … wohl aber das der Gruppe und das von Ausgetretenen.
        assert!(rechte(admin, None, false, true).zurueckfordern);
        assert!(rechte(admin, Some(besitzer), false, true).zurueckfordern);
        // Gruppe: Mitglieder dürfen nichts verwalten.
        assert_eq!(rechte(andere, None, false, false), Rechte::default());
        // Der Inventarwart verwaltet und fordert zurück, was der Gruppe gehört
        // (auch das von Ausgetretenen) – fremdes Eigentum nicht.
        let wart = u(4);
        let r = rechte_mit_amt(wart, None, false, false, true);
        assert!(r.verwalten && r.zurueckfordern);
        assert!(rechte_mit_amt(wart, Some(besitzer), false, false, true).verwalten);
        assert_eq!(
            rechte_mit_amt(wart, Some(besitzer), true, false, true),
            Rechte::default()
        );
    }

    #[test]
    fn hoechste_belegung_zaehlt_gleichzeitiges() {
        let t = Utc::now();
        let b = |von: i64, bis: Option<i64>, menge| Belegung {
            von: t + D::days(von),
            bis: bis.map(|x| t + D::days(x)),
            menge,
        };
        let belegt = [b(0, Some(2), 4), b(3, Some(5), 6), b(1, Some(4), 3)];
        // Tag 0–1: 4; Tag 1–2: 7; Tag 3–4: 9.
        assert_eq!(hoechste_belegung(&belegt, t, Some(t + D::days(1))), 4);
        assert_eq!(hoechste_belegung(&belegt, t, Some(t + D::days(2))), 7);
        assert_eq!(hoechste_belegung(&belegt, t + D::days(2), None), 9);
        // Danach ist alles frei; aneinander grenzend überlappt nicht.
        assert_eq!(hoechste_belegung(&belegt, t + D::days(5), None), 0);
        assert_eq!(
            hoechste_belegung(&belegt, t + D::days(4), Some(t + D::days(5))),
            6
        );
        // Offen belegt alles danach.
        assert_eq!(hoechste_belegung(&[b(10, None, 2)], t, None), 2);
        assert_eq!(
            hoechste_belegung(&[b(10, None, 2)], t, Some(t + D::days(10))),
            0
        );
    }

    #[test]
    fn ueberfaellige_ausleihe_belegt_offen() {
        let t = Utc::now();
        let vorbei = Some(t - D::hours(1));
        let b = belegung("ausgeliehen", t - D::days(2), vorbei, 3, t).unwrap();
        assert_eq!(b.bis, None);
        assert!(belegung("zurueck", t, None, 3, t).is_none());
        assert!(belegung("angefragt", t, None, 3, t).is_none());
        assert!(ist_ueberfaellig("ausgeliehen", vorbei, t));
        assert!(!ist_ueberfaellig("rueckgabe", vorbei, t));
    }

    #[test]
    fn bezeichnung_mit_menge() {
        assert_eq!(bezeichnung("Beamer", 1), "„Beamer“");
        assert_eq!(bezeichnung("Bierbank", 4), "4× „Bierbank“");
    }
}
