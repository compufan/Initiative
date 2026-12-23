//! Nachrichtensuche: Wortteile, Umlaute in beide Richtungen, Relevanz.
//!
//! „geh“ findet geh, gehe, gehen, geheim und Ausgehen. Die Regel, wie ein Text
//! zur Suchform wird und wie Treffer zählen, steht in [`crate::suche_token`]
//! (mit TypeScript-Zwilling und der SQL-Funktion `suchform` aus Migration
//! 0078). Hier steht nur, WAS jemand finden darf – und das ist genau, was er
//! im Chat auch sieht:
//!
//!   * nur Chats, in denen er Mitglied ist, und dort nur ab `sieht_ab`,
//!   * nichts Gelöschtes, nichts für sich Ausgeblendetes, keine Systemzeilen,
//!   * Dateinamen nur von Anhängen, die er sehen darf (ein geschwärzter
//!     Verweis verrät seinen Namen auch über die Suche nicht) und nie von
//!     „einmal ansehen“-Fotos.

use axum::extract::{Query, State};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::db::MessageRow;
use crate::dto::MessageDto;
use crate::error::{AppError, AppResult};
use crate::services::messages::hydrate_messages;
use crate::services::verschluesselung::ist_blind_token;
use crate::state::AppState;
use crate::suche_token;
use crate::validate::Validator;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SearchQuery {
    #[serde(default)]
    q: String,
    conversation_id: Option<Uuid>,
    limit: Option<i64>,
    /// `text`, `medien`, `links`, `dateien` oder `audio`.
    art: Option<String>,
    sender_id: Option<Uuid>,
    /// Ab diesem Zeitpunkt (einschliesslich).
    von: Option<DateTime<Utc>>,
    /// Bis vor diesen Zeitpunkt.
    bis: Option<DateTime<Utc>>,
    /// `relevanz` (Vorgabe mit Suchbegriff), `neu` (Vorgabe ohne) oder `alt`.
    sortierung: Option<String>,
    /// Weiterblättern: `nextCursor` der vorigen Seite.
    cursor: Option<String>,
    /// Ältere Fassung des Cursors (nur „neu“): Treffer älter als diese Nachricht.
    before: Option<Uuid>,
}

const SUCH_ARTEN: &[&str] = &["text", "medien", "links", "dateien", "audio"];
const SORTIERUNGEN: &[&str] = &["relevanz", "neu", "alt"];

#[derive(FromRow)]
struct Treffer {
    #[sqlx(flatten)]
    nachricht: MessageRow,
    punkte: i32,
}

/// Was alle Wege gemeinsam prüfen – über `m` (Nachricht) und `cm` (meine
/// Mitgliedschaft). `$1` ist immer der Fragende.
const SICHTBAR: &str = "
    m.deleted_at is null
    and m.type <> 'system'
    -- Ohne die Grenze waere die Suche der bequemste Weg in den Altverlauf.
    and (cm.sieht_ab is null or m.created_at >= cm.sieht_ab)
    -- Was ich für mich gelöscht habe, finde ich auch nicht wieder.
    and not exists (select 1 from message_hidden h
                     where h.message_id = m.id and h.user_id = $1)
    and ($3::uuid is null or m.sender_id = $3)
    and ($4::timestamptz is null or m.created_at >= $4)
    and ($5::timestamptz is null or m.created_at < $5)
    and (case $6::text
           when 'text' then m.type = 'text'
                and not exists (select 1 from attachments a where a.message_id = m.id)
           when 'medien' then m.type in ('image', 'video', 'rezept')
                or exists (select 1 from attachments a
                            where a.message_id = m.id and a.kind in ('image', 'video'))
           when 'links' then coalesce(m.body, '') ~* '(https?://|www\\.)'
           when 'dateien' then m.type = 'file'
                or exists (select 1 from attachments a
                            where a.message_id = m.id and a.kind = 'file')
           when 'audio' then m.type = 'audio'
           else true
         end)";

enum Sortierung {
    Relevanz,
    Neu,
    Alt,
}

/// Der Cursor: bei Relevanz `<punkte>.<id>`, sonst die Kennung.
fn cursor_lesen(cursor: &str) -> AppResult<(Option<i32>, Uuid)> {
    let falsch = || AppError::bad_request("Ungültiger Cursor");
    match cursor.split_once('.') {
        Some((punkte, id)) => Ok((
            Some(punkte.parse().map_err(|_| falsch())?),
            Uuid::parse_str(id).map_err(|_| falsch())?,
        )),
        None => Ok((None, Uuid::parse_str(cursor).map_err(|_| falsch())?)),
    }
}

/**
 * Suche, wahlweise gefiltert nach Chat, Absender, Art und Zeitraum.
 *
 * Mit einem Filter darf der Suchbegriff fehlen („alle Links in diesem
 * Chat“). Ganz ohne beides gibt es nichts – das wäre der ganze Verlauf.
 */
pub(super) async fn search(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<SearchQuery>,
) -> AppResult<Json<SuchSeite>> {
    suchen(state, user, query, None).await
}

/// Ein Begriff der Anfrage, blind gerechnet für EINEN Schlüssel (eine Epoche
/// eines verschlüsselten Chats oder einer verschlüsselten Sammlung): `w`
/// ganzes Wort, `p` Wortanfang, `f` die Token, die alle vorkommen müssen.
/// Siehe `apps/web/src/lib/e2e/suche.ts`.
#[derive(Debug, Deserialize, serde::Serialize)]
pub(crate) struct BlinderSatz {
    pub(crate) b: i32,
    pub(crate) w: String,
    pub(crate) p: String,
    pub(crate) f: Vec<String>,
}

/**
 * Die blinde Anfrage – OHNE Klartext.
 *
 * Früher kamen Suchbegriff und HMAC in EINER Anfrage. Dann hätte der Server
 * über die Zeit lernen können, welcher HMAC zu welchem Wort gehört, und den
 * blinden Index nach und nach entschlüsseln. Deshalb:
 *
 *  * Diese Anfrage trägt keinen Suchbegriff (`q` wird abgelehnt), nur die
 *    Zahl der Begriffe und welcher der längste ist (für den Vorfilter).
 *  * Die Sätze sind mit zufälligen Lockvögeln auf ein Vielfaches von
 *    [`BLIND_BLOCK`] aufgefüllt – der Server sieht nicht, wie viele Schlüssel
 *    das Gerät hat und welche Sätze echt sind.
 *  * Die Klartext-Suche ist eine EIGENE Anfrage (GET) und kann in den
 *    Einstellungen ganz abgeschaltet werden.
 *
 * Was bleibt: Kommen beide Anfragen kurz nacheinander von derselben Sitzung,
 * kann ein neugieriger Server sie über die Zeit zuordnen (siehe Bericht).
 */
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BlindeSuche {
    conversation_id: Option<Uuid>,
    limit: Option<i64>,
    art: Option<String>,
    sender_id: Option<Uuid>,
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
    sortierung: Option<String>,
    cursor: Option<String>,
    /// Wie viele Begriffe die Anfrage hat (alle müssen treffen).
    begriffe: i32,
    /// Nummer des längsten Begriffs (für den Vorfilter).
    laengster: i32,
    blind: Vec<BlinderSatz>,
}

/// Höchstens so viele blinde Sätze je Anfrage (Begriffe × Schlüssel).
const BLIND_MAX: usize = 20_000;
/// Die Sätze kommen in Blöcken dieser Größe (aufgefüllt mit Lockvögeln).
pub(crate) const BLIND_BLOCK: usize = 16;
/// Höchstens so viele Begriffe (wie `suche_token::anfrage`).
const BEGRIFFE_MAX: i32 = 16;

/// Eine Seite Treffer – wie `ListResult`, dazu die Punkte je Treffer, damit
/// das Gerät Klartext- und blinde Treffer zu EINER Liste mischen kann.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SuchSeite {
    items: Vec<MessageDto>,
    next_cursor: Option<String>,
    punkte: Vec<i32>,
}

pub(super) async fn search_blind(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<BlindeSuche>,
) -> AppResult<Json<SuchSeite>> {
    let query = SearchQuery {
        q: String::new(),
        conversation_id: eingabe.conversation_id,
        limit: eingabe.limit,
        art: eingabe.art,
        sender_id: eingabe.sender_id,
        von: eingabe.von,
        bis: eingabe.bis,
        sortierung: eingabe.sortierung,
        cursor: eingabe.cursor,
        before: None,
    };
    let blind = Blind {
        begriffe: eingabe.begriffe,
        laengster: eingabe.laengster,
        saetze: eingabe.blind,
    };
    suchen(state, user, query, Some(blind)).await
}

/// Auch für die Dateisuche (`modules::dateisuche`): dieselbe Prüfung.
pub(crate) struct Blind {
    pub(crate) begriffe: i32,
    pub(crate) laengster: i32,
    pub(crate) saetze: Vec<BlinderSatz>,
}

impl Blind {
    pub(crate) fn pruefen(&self) -> AppResult<()> {
        let falsch = self.begriffe < 1
            || self.begriffe > BEGRIFFE_MAX
            || self.laengster < 0
            || self.laengster >= self.begriffe
            || self.saetze.is_empty()
            || self.saetze.len() > BLIND_MAX
            || self.saetze.len() % BLIND_BLOCK != 0
            || self.saetze.iter().any(|s| {
                s.b < 0
                    || s.b >= self.begriffe
                    || s.f.is_empty()
                    || s.f.len() > 64
                    || !ist_blind_token(&s.w)
                    || !ist_blind_token(&s.p)
                    || !s.f.iter().all(|t| ist_blind_token(t))
            });
        if falsch {
            return Err(AppError::bad_request("Ungültige verschlüsselte Suche"));
        }
        Ok(())
    }
}

async fn suchen(
    state: AppState,
    user: AuthUser,
    query: SearchQuery,
    blind: Option<Blind>,
) -> AppResult<Json<SuchSeite>> {
    let mut pruefung = Validator::new();
    if let Some(art) = query.art.as_deref() {
        pruefung.one_of("art", art, SUCH_ARTEN);
    }
    if let Some(sortierung) = query.sortierung.as_deref() {
        pruefung.one_of("sortierung", sortierung, SORTIERUNGEN);
    }
    pruefung.finish()?;

    if let Some(b) = blind.as_ref() {
        b.pruefen()?;
    }
    let begriffe = suche_token::anfrage(&query.q);
    let gefiltert = query.art.is_some()
        || query.sender_id.is_some()
        || query.von.is_some()
        || query.bis.is_some();
    if begriffe.is_empty() && !gefiltert && blind.is_none() {
        return Ok(Json(SuchSeite {
            items: Vec::new(),
            next_cursor: None,
            punkte: Vec::new(),
        }));
    }
    let limit = query.limit.unwrap_or(30).clamp(1, 50);
    let sortierung = match query.sortierung.as_deref() {
        Some("alt") => Sortierung::Alt,
        Some("neu") => Sortierung::Neu,
        // Ohne Begriff gibt es keine Relevanz – dann eben die neuesten.
        _ if begriffe.is_empty() && blind.is_none() => Sortierung::Neu,
        _ => Sortierung::Relevanz,
    };
    let (cursor_punkte, cursor_id) = match (query.cursor.as_deref(), query.before) {
        (Some(c), _) => {
            let (p, id) = cursor_lesen(c)?;
            (p, Some(id))
        }
        (None, Some(id)) => (None, Some(id)),
        _ => (None, None),
    };
    if matches!(sortierung, Sortierung::Relevanz) && cursor_id.is_some() && cursor_punkte.is_none()
    {
        return Err(AppError::bad_request("Ungültiger Cursor"));
    }

    // Alle Formen sind fest im Code – kein Teil der Anfrage landet im SQL-Text.
    let (weiter, ordnung) = match sortierung {
        Sortierung::Relevanz => (
            "($9::uuid is null or (t.punkte, t.id) < ($10::int, $9::uuid))",
            "t.punkte desc, t.id desc",
        ),
        Sortierung::Neu => ("($9::uuid is null or t.id < $9)", "t.id desc"),
        Sortierung::Alt => ("($9::uuid is null or t.id > $9)", "t.id asc"),
    };

    let woerter: Vec<String> = begriffe.iter().map(|b| b.wort.clone()).collect();
    // Der Vorfilter über den Index nimmt den längsten Begriff – er schliesst
    // am meisten aus. Die übrigen prüft die genaue Bewertung danach.
    let muster = begriffe
        .iter()
        .max_by_key(|b| b.wort.chars().count())
        .map(|b| {
            if b.nur_anfang {
                format!("% {}%", b.wort)
            } else {
                format!("%{}%", b.wort)
            }
        });

    let sql = if blind.is_some() {
        format!(
            "with sicht as materialized (
               select conversation_id, sieht_ab from conversation_members
                where user_id = $1 and ($2::uuid is null or conversation_id = $2)
             ),
             blind as (
               select * from jsonb_to_recordset($7::jsonb) as s(b int, w text, p text, f text[])
             ),
             roh as (
               -- Nachrichten verschlüsselter Chats (Stufe 4) …
               select i.message_id, i.token
                 from e2e_suchindex i
                where i.message_id in (
                        select v.message_id from e2e_suchindex v
                          join messages mm on mm.id = v.message_id
                         where v.token = any($8::text[])
                           and mm.conversation_id in (select conversation_id from sicht))
               union all
               -- … und Dateinamen in verschlüsselten Sammlungen: Treffer sind
               -- die Nachrichten mit einer Fassung der Datei, die ich sehen darf.
               select a.message_id, d.token
                 from e2e_datei_suchindex d
                 join attachments a on a.wurzel_id = d.wurzel_id
                 join messages mm on mm.id = a.message_id
                where d.wurzel_id in (select v.wurzel_id from e2e_datei_suchindex v
                                       where v.token = any($8::text[]))
                  and mm.conversation_id in (select conversation_id from sicht)
                  and (mm.metadata ->> 'einmalAnsehen') is distinct from 'true'
                  and darf_anhang_sehen(a.id, $1)
             ),
             e2e_tok as (
               select message_id, array_agg(token) as t from roh group by message_id
             ),
             e2e_treffer as (
               select x.message_id, sum(x.pkt)::int as punkte
                 from (select t.message_id, s.b,
                              max(case when s.w = any(t.t) then 3
                                       when s.p = any(t.t) then 2 else 1 end) as pkt
                         from e2e_tok t join blind s on s.f <@ t.t
                        group by t.message_id, s.b) x
                group by x.message_id
               having count(*) = $12
             ),
             t as (
               select m.*, e.punkte
                 from e2e_treffer e
                 join messages m on m.id = e.message_id
                 join sicht cm on cm.conversation_id = m.conversation_id
                where {SICHTBAR}
             )
             select t.* from t
              where {weiter}
              order by {ordnung}
              limit $11"
        )
    } else if muster.is_some() {
        format!(
            "with sicht as materialized (
               select conversation_id, sieht_ab from conversation_members
                where user_id = $1 and ($2::uuid is null or conversation_id = $2)
             ),
             kandidaten as (
               select m.id from messages m
                where m.deleted_at is null
                  and m.suchtext like $7
                  and m.conversation_id in (select conversation_id from sicht)
               union
               select a.message_id from attachments a
                where a.suchname is not null and a.message_id is not null
                  and a.suchname like $7
             ),
             t as (
               select m.*, p.punkte
                 from kandidaten k
                 join messages m on m.id = k.id
                 join sicht cm on cm.conversation_id = m.conversation_id
                 left join lateral (
                   -- Nur Namen, die der Fragende im Chat auch lesen kann
                   -- (wie `attachments::load_by_message_ids` schwärzt).
                   select string_agg(a.suchname, '') as namen
                     from attachments a
                    where a.message_id = m.id and a.suchname is not null
                      and (m.metadata ->> 'einmalAnsehen') is distinct from 'true'
                      and (a.gewaehrt or a.besitzer_id = $1
                           or (a.zurueckgezogen_at is null and darf_anhang_sehen(a.id, $1)))
                 ) n on true
                 cross join lateral (
                   select sum(case when s.t like '% ' || w || ' %' then 3
                                   when s.t like '% ' || w || '%' then 2
                                   else 1 end)::int as punkte,
                          bool_and(s.t like case when length(w) < 3 then '% ' || w || '%'
                                                 else '%' || w || '%' end) as alle
                     from (select coalesce(m.suchtext, '') || coalesce(n.namen, '') as t) s,
                          unnest($8::text[]) as w
                 ) p
                where p.alle and {SICHTBAR}
             )
             select t.* from t
              where {weiter}
              order by {ordnung}
              limit $11"
        )
    } else {
        format!(
            "with t as (
               select m.*, 0::int as punkte
                 from messages m
                 join conversation_members cm
                   on cm.conversation_id = m.conversation_id and cm.user_id = $1
                where ($2::uuid is null or m.conversation_id = $2)
                  and {SICHTBAR}
             )
             select t.* from t
              where {weiter}
              order by {ordnung}
              limit $11"
        )
    };

    let abfrage = sqlx::query_as::<_, Treffer>(&sql)
        .bind(user.id())
        .bind(query.conversation_id)
        .bind(query.sender_id)
        .bind(query.von)
        .bind(query.bis)
        .bind(query.art.as_deref());
    let abfrage = match blind.as_ref() {
        Some(b) => {
            // Vorfilter: die Pflicht-Token des längsten Begriffs (wie beim Klartext).
            let vorfilter: Vec<String> = b
                .saetze
                .iter()
                .filter(|s| s.b == b.laengster)
                .flat_map(|s| s.f.iter().cloned())
                .collect();
            abfrage
                .bind(
                    serde_json::to_value(&b.saetze)
                        .map_err(|e| AppError::internal(e.to_string()))?,
                )
                .bind(vorfilter)
        }
        None => abfrage.bind(muster.as_deref()).bind(woerter.clone()),
    };
    let mut abfrage = abfrage.bind(cursor_id).bind(cursor_punkte).bind(limit);
    if let Some(b) = blind.as_ref() {
        abfrage = abfrage.bind(i64::from(b.begriffe));
    }
    let zeilen: Vec<Treffer> = abfrage.fetch_all(&state.pool).await?;

    let next = if zeilen.len() as i64 == limit {
        zeilen.last().map(|z| match sortierung {
            Sortierung::Relevanz => format!("{}.{}", z.punkte, z.nachricht.id),
            _ => z.nachricht.id.to_string(),
        })
    } else {
        None
    };
    let punkte_je: std::collections::HashMap<Uuid, i32> =
        zeilen.iter().map(|z| (z.nachricht.id, z.punkte)).collect();
    let rows = zeilen.into_iter().map(|z| z.nachricht).collect();
    let items = hydrate_messages(&state, rows, user.id()).await?;
    let punkte = items
        .iter()
        .map(|m| punkte_je.get(&m.id).copied().unwrap_or(0))
        .collect();
    Ok(Json(SuchSeite {
        items,
        next_cursor: next,
        punkte,
    }))
}
