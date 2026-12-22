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
use crate::dto::{ListResult, MessageDto};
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
) -> AppResult<Json<ListResult<MessageDto>>> {
    suchen(state, user, query, Vec::new()).await
}

/// Ein Begriff der Anfrage, blind gerechnet für EINEN Schlüssel (eine Epoche
/// eines verschlüsselten Chats): `w` ganzes Wort, `p` Wortanfang, `f` die
/// Token, die alle vorkommen müssen. Siehe `apps/web/src/lib/e2e/suche.ts`.
#[derive(Debug, Deserialize, serde::Serialize)]
pub(super) struct BlinderSatz {
    b: i32,
    w: String,
    p: String,
    f: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct BlindeSuche {
    #[serde(flatten)]
    query: SearchQuery,
    #[serde(default)]
    blind: Vec<BlinderSatz>,
}

/// Höchstens so viele blinde Sätze je Anfrage (Begriffe × Schlüssel).
const BLIND_MAX: usize = 20_000;

/**
 * Dieselbe Suche, zusätzlich über verschlüsselte Chats: Das Gerät schickt die
 * Begriffe als HMAC (`blind`), der Server vergleicht sie mit dem blinden Index
 * (`e2e_suchindex`). Zugriff, Filter, Punkte und Blättern sind dieselben –
 * es entsteht EINE Trefferliste.
 */
pub(super) async fn search_blind(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<BlindeSuche>,
) -> AppResult<Json<ListResult<MessageDto>>> {
    suchen(state, user, eingabe.query, eingabe.blind).await
}

async fn suchen(
    state: AppState,
    user: AuthUser,
    query: SearchQuery,
    blind: Vec<BlinderSatz>,
) -> AppResult<Json<ListResult<MessageDto>>> {
    let mut pruefung = Validator::new();
    if let Some(art) = query.art.as_deref() {
        pruefung.one_of("art", art, SUCH_ARTEN);
    }
    if let Some(sortierung) = query.sortierung.as_deref() {
        pruefung.one_of("sortierung", sortierung, SORTIERUNGEN);
    }
    pruefung.finish()?;

    let begriffe = suche_token::anfrage(&query.q);
    let gefiltert = query.art.is_some()
        || query.sender_id.is_some()
        || query.von.is_some()
        || query.bis.is_some();
    if begriffe.is_empty() && !gefiltert {
        return Ok(Json(ListResult::new(Vec::new())));
    }
    let limit = query.limit.unwrap_or(30).clamp(1, 50);
    let sortierung = match query.sortierung.as_deref() {
        Some("alt") => Sortierung::Alt,
        Some("neu") => Sortierung::Neu,
        // Ohne Begriff gibt es keine Relevanz – dann eben die neuesten.
        _ if begriffe.is_empty() => Sortierung::Neu,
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

    // Verschlüsselte Chats: gültige HMAC, Begriffsnummern passend zur Anfrage.
    let blind_falsch = blind.len() > BLIND_MAX
        || blind.iter().any(|s| {
            s.b < 0
                || s.b as usize >= begriffe.len()
                || s.f.is_empty()
                || s.f.len() > 64
                || !ist_blind_token(&s.w)
                || !ist_blind_token(&s.p)
                || !s.f.iter().all(|t| ist_blind_token(t))
        });
    if blind_falsch {
        return Err(AppError::bad_request("Ungültige verschlüsselte Suche"));
    }
    let mit_blind = !blind.is_empty() && muster.is_some();
    // Vorfilter: die Pflicht-Token des längsten Begriffs (wie beim Klartext).
    let laengster = begriffe
        .iter()
        .enumerate()
        .max_by_key(|(_, b)| b.wort.chars().count())
        .map(|(i, _)| i as i32);
    let vorfilter: Vec<String> = blind
        .iter()
        .filter(|s| Some(s.b) == laengster)
        .flat_map(|s| s.f.iter().cloned())
        .collect();
    let (blind_cte, blind_kandidat, blind_join, blind_treffer, punkte) = if mit_blind {
        (
            ",
             blind as (
               select * from jsonb_to_recordset($12::jsonb) as s(b int, w text, p text, f text[])
             ),
             e2e_tok as (
               select i.message_id, array_agg(i.token) as t
                 from e2e_suchindex i
                where i.message_id in (
                        select v.message_id from e2e_suchindex v
                          join messages mm on mm.id = v.message_id
                         where v.token = any($13::text[])
                           and mm.conversation_id in (select conversation_id from sicht))
                group by i.message_id
             ),
             e2e_treffer as (
               select x.message_id, sum(x.pkt)::int as punkte
                 from (select t.message_id, s.b,
                              max(case when s.w = any(t.t) then 3
                                       when s.p = any(t.t) then 2 else 1 end) as pkt
                         from e2e_tok t join blind s on s.f <@ t.t
                        group by t.message_id, s.b) x
                group by x.message_id
               having count(*) = $14
             )",
            "union select message_id from e2e_treffer",
            "left join e2e_treffer e on e.message_id = m.id",
            "(p.alle or e.message_id is not null)",
            "coalesce(e.punkte, p.punkte)",
        )
    } else {
        ("", "", "", "p.alle", "p.punkte")
    };

    let sql = if muster.is_some() {
        format!(
            "with sicht as materialized (
               select conversation_id, sieht_ab from conversation_members
                where user_id = $1 and ($2::uuid is null or conversation_id = $2)
             ){blind_cte},
             kandidaten as (
               select m.id from messages m
                where m.deleted_at is null
                  and m.suchtext like $7
                  and m.conversation_id in (select conversation_id from sicht)
               union
               select a.message_id from attachments a
                where a.suchname is not null and a.message_id is not null
                  and a.suchname like $7
               {blind_kandidat}
             ),
             t as (
               select m.*, {punkte} as punkte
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
                      and (a.gewaehrt or a.besitzer_id = $1 or darf_anhang_sehen(a.id, $1))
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
                 {blind_join}
                where {blind_treffer} and {SICHTBAR}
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

    let mut abfrage = sqlx::query_as::<_, Treffer>(&sql)
        .bind(user.id())
        .bind(query.conversation_id)
        .bind(query.sender_id)
        .bind(query.von)
        .bind(query.bis)
        .bind(query.art.as_deref())
        .bind(muster.as_deref())
        .bind(&woerter)
        .bind(cursor_id)
        .bind(cursor_punkte)
        .bind(limit);
    if mit_blind {
        abfrage = abfrage
            .bind(serde_json::to_value(&blind).map_err(|e| AppError::internal(e.to_string()))?)
            .bind(&vorfilter)
            .bind(begriffe.len() as i64);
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
    let rows = zeilen.into_iter().map(|z| z.nachricht).collect();
    Ok(Json(ListResult::paged(
        hydrate_messages(&state, rows, user.id()).await?,
        next,
    )))
}
