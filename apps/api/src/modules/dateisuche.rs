//! Dateisuche über alle Sammlungen, die jemand sehen darf.
//!
//! # Was gefunden wird
//!
//! Genau die Dateien, die die Person auch beim Öffnen der Sammlungen sähe –
//! und von denen keine als 🔒 („Freigabe fehlt“): Die Suche verrät weder
//! Namen noch Dasein einer Datei, die man nicht öffnen kann. Dieselben
//! Bausteine wie die Sammlungen selbst, kein zweiter Regelsatz:
//!
//!   * welche Sammlungen: `sichtbare_sammlungen` ([`visible_collection_ids`]),
//!   * abgelegte Einträge wie `collections::items` (Gesperrtes und
//!     Ausgeschlossenes fehlt ganz, Nicht-Freigegebenes und Geschütztes nur
//!     mit `darf_anhang_sehen`),
//!   * Chat-Sammlungen und „Meine Uploads“ mit den Bausteinen aus
//!     [`crate::services::sammlungsinhalt`] (Verlaufsgrenze, „für mich
//!     gelöscht“, einmal ansehen, zurückgezogen, Verweise nur mit
//!     `darf_anhang_sehen`).
//!
//! Jede Datei (Familie, `wurzel_id`) kommt einmal, mit allen sichtbaren
//! Sammlungen, in denen sie liegt. Die Instanz trennt der Vorrat
//! (`state.pool`), nicht diese Abfrage.
//!
//! # Wie gesucht wird – zwei Quellen, eine Pipeline
//!
//! **Klartext** (GET): auf der Suchform (`suchform()`, Migration 0078:
//! klein, ä↔ae, ß↔ss, Akzente weg – besser als `unaccent`, das ä zu a
//! machte). Jedes Wort muss irgendwo treffen (UND) – im Dateinamen, im Titel
//! oder der Notiz des Eintrags, im Text der Nachricht, im Namen einer
//! Sammlung (ein Direktchat zählt nicht: Er heisst wie die andere Person).
//! Wer eine Datei hochgeladen hat, trifft NICHT mit – sonst verdeckten die
//! eigenen Uploads jede Personensuche; steht ein solcher Name in der Anfrage,
//! bietet die Antwort ihn als Filter an (`hochlader`). Ab 3 Zeichen auch
//! mitten im Wort, 2 Zeichen nur als Wortanfang. Punkte wie bei der
//! Nachrichtensuche: ganzes Wort 3, Wortanfang 2, Wortteil 1.
//!
//! **Blind** (POST, ohne Suchbegriff): für verschlüsselte Dateien. Der
//! Server kennt ihre Namen nicht, wohl aber die HMAC-Token, die das Gerät
//! beim Verschlüsseln abgelegt hat – den Dateinamen in verschlüsselten
//! Sammlungen (`e2e_datei_suchindex`) und Text samt Dateinamen verschlüsselter
//! Nachrichten (`e2e_suchindex`). Die Token sind dieselben wie bei der
//! Nachrichtensuche (`suche_token`: ganze Wörter, Wortanfänge ab 2 Zeichen,
//! Trigramme) – Wortteile finden sich also auch hier. Was das den Server
//! sehen lässt: dass zwei Dateien desselben Schlüssels einen gleichen
//! Wortanfang oder ein gleiches Trigramm haben, nicht welches. Das ist
//! dieselbe Abwägung wie für Nachrichten (`apps/web/src/lib/e2e/suche.ts`).
//! Die Anfrage kommt wie dort getrennt vom Klartext und aufgefüllt; das Gerät
//! mischt beide Listen (`apps/web/src/modules/files/dateiSuche.ts`).
//!
//! Mit „Nach Inhalt suchen“ zählen dazu die Token, die ein Gerät aus dem
//! INHALT verschlüsselter Dateien abgelegt hat (`e2e_inhalt_token`, ganze
//! Wörter und Wortstämme, `services::inhalt::geraet`); die Suche nach
//! Bedeutung rechnet das suchende Gerät selbst (`modules::inhalt_geraet`).
//!
//! Beide Quellen enden in derselben Menge `treffer (wurzel, punkte)`. Weitere
//! Quellen – Inhaltssuche, Volltext, Gesichter – kommen dort als weiterer
//! Zweig dazu; Zugriff, Zeitraum, Art, Sortierung und Blättern gelten dann
//! ohne weiteres Zutun.
//!
//! **Von der Suche ausgenommen** ist, was die Besitzerin ausgenommen hat –
//! einzeln (`PUT /dateien/suche/aus`) oder als „meine Dateien in dieser
//! Sammlung“ (`PUT /collections/{id}/suche-aus`, nur für ihre eigenen Dateien
//! darin). Das gilt für jede Quelle und für alle, sie selbst eingeschlossen;
//! die Regel steht einmal in SQL (`datei_durchsuchbar`, Migrationen 0112 und
//! 0114). Ein zweiter, unabhängiger Schalter nimmt Dateien von der späteren
//! Kontextsuche aus (`inhalt_durchsuchbar`); beide gibt es auch als Häkchen
//! beim Hochladen (`complete`: `sucheAus`, `kontextAus`).
//!
//! Das Datum ist das der Aufnahme, wo es bekannt ist (`aufgenommen_at`,
//! `services::aufnahme`), sonst das des Hochladens. Die Art einer
//! verschlüsselten Datei kennt der Server nicht (sie liegt als `file`): Der
//! Artfilter lässt sie durch, das Gerät filtert nach dem Entschlüsseln.

use std::collections::HashMap;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::postgres::{PgArguments, Postgres};
use sqlx::query::QueryAs;
use uuid::Uuid;

use crate::auth::AuthUser;
use crate::constants::ATTACHMENT_KINDS;
use crate::db::{AttachmentRow, CollectionRow, MessageRow};
use crate::drossel::Regel;
use crate::dto::AttachmentDto;
use crate::error::{AppError, AppResult};
use crate::modules::messages::suche::{Blind, BlinderSatz};
use crate::services::attachments::to_attachment_dto;
use crate::services::permissions::visible_collection_ids;
use crate::services::sammlungsinhalt::{
    self as inhalt, chat_kandidat, eigene_nachricht, eigene_platziert, im_chat_sichtbar, ART_CHAT,
};
use crate::state::AppState;
use crate::suche_token;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/dateien/suche", get(suchen).post(suchen_blind))
        .route("/dateien/suche/aus", get(aus_stand).put(aus_setzen))
        .route("/dateien/{id}/fundstellen", get(fundstellen))
        .route("/dateien/{id}/urteil", put(urteilen))
        .route("/dateien/suche/urteile", delete(urteile_loeschen))
        .route(
            "/collections/{id}/suche-aus",
            get(sammlung_aus_stand).put(sammlung_aus_setzen),
        )
}

/// So viele Treffer je Seite, wenn niemand etwas sagt – und höchstens so viele.
pub const SEITE_VORGABE: i64 = 40;
pub const SEITE_MAX: i64 = 100;

/// Welches Datum bei „von … bis …“ zählt (und nach welchem sortiert wird).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DatumWahl {
    /// Aufnahme, wo sie bekannt ist, sonst Hochladen.
    #[default]
    Auto,
    /// Nur Dateien mit Aufnahmedatum.
    Aufgenommen,
    Hochgeladen,
    /// Eines von beiden liegt im Zeitraum.
    Beide,
}

impl DatumWahl {
    /// (Datum zum Sortieren und Zeigen, Bedingung für `$5`/`$6`).
    fn sql(self) -> (&'static str, String) {
        let im = |feld: &str| {
            format!(
                "({feld} is not null
                  and ($5::timestamptz is null or {feld} >= $5)
                  and ($6::timestamptz is null or {feld} < $6))"
            )
        };
        const AUTO: &str = "coalesce(d.aufgenommen, f.hochgeladen)";
        match self {
            Self::Auto => (AUTO, im(AUTO)),
            // Ohne Zeitraum grenzt die Wahl nichts ein.
            Self::Aufgenommen => (
                AUTO,
                format!(
                    "(($5::timestamptz is null and $6::timestamptz is null) or {})",
                    im("d.aufgenommen")
                ),
            ),
            Self::Hochgeladen => ("f.hochgeladen", im("f.hochgeladen")),
            Self::Beide => (
                AUTO,
                format!("({} or {})", im("d.aufgenommen"), im("f.hochgeladen")),
            ),
        }
    }
}

/// Was beide Wege gemeinsam haben.
#[derive(Debug, Default)]
pub struct Filter {
    /// Kommagetrennt: `image,video,audio,file,sticker`.
    pub arten: Option<String>,
    /// Ab diesem Zeitpunkt (einschliesslich) – Aufnahme, sonst Hochladen.
    pub von: Option<DateTime<Utc>>,
    /// Bis vor diesen Zeitpunkt.
    pub bis: Option<DateTime<Utc>>,
    pub datum: DatumWahl,
    /// Nur Dateien dieser Person (wem sie gehört).
    pub person: Option<Uuid>,
    /// Nur in dieser Sammlung (samt Untersammlungen) suchen.
    pub sammlung: Option<Uuid>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

/// Die Klartext-Anfrage. Die Felder von [`Filter`] stehen hier noch einmal
/// statt `#[serde(flatten)]`: Abgeflacht kämen Zahlen aus der Adresse als
/// Text an und scheiterten (`limit=2`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frage {
    #[serde(default)]
    pub q: String,
    pub arten: Option<String>,
    pub von: Option<DateTime<Utc>>,
    pub bis: Option<DateTime<Utc>>,
    #[serde(default)]
    pub datum: DatumWahl,
    pub person: Option<Uuid>,
    /// Nur in dieser Sammlung (samt Untersammlungen) suchen.
    pub sammlung: Option<Uuid>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
    /// „Nach Inhalt suchen“: dazu Volltext, Bedeutung, Orte und Art-Wörter
    /// (`services::inhalt`). Aus: nur Namen und Datum wie bisher.
    pub inhalt: Option<bool>,
}

/// Die blinde Anfrage – OHNE Suchbegriff (wie `POST /search/messages`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlindeFrage {
    arten: Option<String>,
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
    #[serde(default)]
    datum: DatumWahl,
    person: Option<Uuid>,
    sammlung: Option<Uuid>,
    cursor: Option<String>,
    limit: Option<i64>,
    begriffe: i32,
    laengster: i32,
    blind: Vec<BlinderSatz>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SammlungKurz {
    pub id: Uuid,
    pub name: String,
    pub art: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DateiTreffer {
    pub attachment: AttachmentDto,
    /// Die Familie – daran mischt das Gerät Klartext- und blinde Treffer.
    pub wurzel_id: Uuid,
    /// Titel eines Sammlungseintrags, falls jemand einen vergeben hat.
    pub titel: Option<String>,
    /// Die sichtbaren Sammlungen, in denen die Datei liegt.
    pub sammlungen: Vec<SammlungKurz>,
    /// Wem die Datei gehört (sonst: wer sie hochgeladen hat).
    pub person_id: Option<Uuid>,
    /// Das Datum, nach dem gesucht und sortiert wurde …
    pub datum: DateTime<Utc>,
    /// … und woher es stammt: `aufgenommen` oder `hochgeladen`.
    pub datum_art: &'static str,
    pub aufgenommen_at: Option<DateTime<Utc>>,
    pub hochgeladen_at: DateTime<Utc>,
    /// Ende-zu-Ende verschlüsselt: Name und Art kennt nur das Gerät.
    pub verschluesselt: bool,
    pub punkte: i32,
    /// Nur „Nach Inhalt suchen“ bei Aufnahmen: die passendste Stelle (ms) …
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stelle_ms: Option<i32>,
    /// … und was dort gesagt wird.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zitat: Option<String>,
    /// … bei Fotos: wo etwas passt (Anteile: links, oben, Breite, Höhe).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub kaesten: Vec<[f32; 4]>,
    /// Nur bei der Suche in der Sammlung eines Chats: die Nachricht dazu …
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nachricht_id: Option<Uuid>,
    /// … und ihr Strang, wenn sie nur dort steht.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strang_id: Option<Uuid>,
    /// Mein „Passt“ (`true`) oder „Passt nicht“ zu genau dieser Suche.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passt: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonAnzahl {
    pub id: Uuid,
    pub anzahl: i64,
}

/// Eine Person, deren Name in der Anfrage steht und die etwas hochgeladen
/// hat, das ich sehe. `rest`: die Anfrage ohne ihren Namen.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hochlader {
    pub id: Uuid,
    pub rest: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuchSeite {
    pub items: Vec<DateiTreffer>,
    pub next_cursor: Option<String>,
    /// Nur auf der ersten Klartext-Seite: wem die Treffer gehören (ohne den
    /// Personenfilter) – für die Auswahl „von Person“.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub personen: Option<Vec<PersonAnzahl>>,
    /// Ebenso: Wessen Name in der Anfrage steht – für den Filter
    /// „Hochgeladen von …“.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hochlader: Vec<Hochlader>,
    /// Nur auf der ersten Klartext-Seite: wie viele sichtbare Sammlungen
    /// verschlüsselt sind (ihre Dateinamen findet nur die blinde Suche).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verschluesselt: Option<i64>,
    /// Nur mit „Nach Inhalt suchen“: was erkannt wurde (Arten, Orte) und ob
    /// Volltext und Bedeutung mitgesucht haben.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inhalt: Option<serde_json::Value>,
}

#[derive(sqlx::FromRow)]
struct Zeile {
    anhang_id: Uuid,
    wurzel: Uuid,
    sammlungen: Vec<Uuid>,
    titel: Option<String>,
    person: Option<Uuid>,
    aufgenommen: Option<DateTime<Utc>>,
    hochgeladen: DateTime<Utc>,
    datum: DateTime<Utc>,
    geheim: bool,
    punkte: i32,
    nachricht: Option<Uuid>,
}

/// Woher die Treffer kommen. Jede Quelle liefert `vorauswahl` (billig, über
/// Indizes) und `treffer (wurzel, punkte)` auf dem, was die Person sieht.
enum Quelle {
    /// Wörter in Suchform.
    Klar { woerter: Vec<String> },
    /// Die blinden Sätze, die Pflicht-Token des längsten Begriffs und die
    /// Zahl der Begriffe.
    Blind {
        saetze: serde_json::Value,
        vorfilter: Vec<String>,
        begriffe: i64,
        /// Alle Token der Sätze – aus langen Texten zählt nur, was gefragt ist.
        token: Vec<String>,
    },
    /// Alle verschlüsselten Dateien mit auf einem Gerät erfasstem Inhalt –
    /// für den Abgleich der suchenden Geräte, OHNE dass der Server erfährt,
    /// was gesucht wird. `nur`: nur diese Familien.
    Geheim { nur: Option<Vec<Uuid>> },
    /// Inhaltssuche: die Namenssuche (Wörter; `alle`: ohne Wörter alles,
    /// etwa nur „pdf“) plus die bewerteten Kandidaten aus dem Index und ein
    /// MIME-Filter aus Art-Wörtern. Inhaltstreffer nur, wo die Kontextsuche
    /// nicht ausgenommen ist.
    Inhalt {
        woerter: Vec<String>,
        alle: bool,
        kandidaten: Vec<Uuid>,
        punkte: Vec<i32>,
        mimes: Option<Vec<String>>,
    },
}

impl Quelle {
    /// Wie viele Parameter die Quelle hinter `$6` belegt.
    fn parameter(&self) -> usize {
        match self {
            Quelle::Klar { .. } => 1,
            Quelle::Blind { .. } => 4,
            Quelle::Geheim { .. } => 1,
            Quelle::Inhalt { .. } => 5,
        }
    }

    fn vorauswahl(&self) -> String {
        match self {
            // Die Wörter auf ALLES, was zu einer Datei gehört – auch auf
            // Zeilen, die die Person vielleicht nicht sieht; die genaue
            // Bewertung unten zählt nur, was sie sieht.
            Quelle::Klar { .. } => format!(
                "select r.wurzel
                   from (select z.wurzel, string_agg(z.text, '') as t
                           from zeilen z group by z.wurzel) r
                  where coalesce((select bool_and({TRIFFT})
                                    from (select r.t) x,
                                         unnest($7::text[]) as w), true)"
            ),
            // Familien mit einem Pflicht-Token des längsten Begriffs – über
            // die Token-Indizes beider blinder Tabellen.
            Quelle::Blind { .. } => "select distinct z.wurzel from zeilen z
                  where exists (select 1 from e2e_datei_suchindex d
                                 where d.collection_id = z.sammlung_id
                                   and d.wurzel_id = z.wurzel and d.token = any($8::text[]))
                     or (z.nachricht_id is not null
                         and exists (select 1 from e2e_suchindex i
                                      where i.message_id = z.nachricht_id
                                        and i.token = any($8::text[])))
                     -- Inhalte, auf Geräten erfasst (Migration 0123).
                     or (z.geheim
                         and exists (select 1 from e2e_inhalt_token t
                                      where t.wurzel_id = z.wurzel and t.token && $8::text[]
                                        and (t.ort_id = z.sammlung_id
                                             or t.ort_id = (select m.conversation_id from messages m
                                                             where m.id = z.nachricht_id))))"
                .to_string(),
            Quelle::Geheim { .. } => "select distinct s.wurzel_id as wurzel from inhalt_stuecke s
                  where s.e2e_blob is not null
                    and ($7::uuid[] is null or s.wurzel_id = any($7))"
                .to_string(),
            Quelle::Inhalt { .. } => format!(
                "select v.wurzel from ({}) v where cardinality($7::text[]) > 0 or $8::boolean
                 union select unnest($9::uuid[])",
                Quelle::Klar {
                    woerter: Vec::new()
                }
                .vorauswahl()
            ),
        }
    }

    fn treffer(&self) -> String {
        match self {
            Quelle::Klar { .. } => format!(
                "select f.wurzel, b.punkte
                   from fam f
                   cross join lateral (
                     select coalesce(sum(case when x.t like '% ' || w || ' %' then 30
                                              when x.t like '% ' || w || '%' then 20
                                              else 10 end), 0)::int as punkte,
                            coalesce(bool_and({TRIFFT}), true) as alle
                       from (select f.t) x,
                            unnest($7::text[]) as w
                   ) b
                  where b.alle"
            ),
            // Wie `messages::suche` (blind): je Begriff der beste Satz, alle
            // Begriffe müssen treffen. Token nur aus Zeilen, die die Person
            // sieht (`offen`).
            Quelle::Blind { .. } => "with tok as (
                   select o.wurzel, array_agg(distinct t.token) as t
                     from offen o
                     cross join lateral (
                       select d.token from e2e_datei_suchindex d
                        where d.collection_id = o.sammlung_id and d.wurzel_id = o.wurzel
                       union all
                       select i.token from e2e_suchindex i where i.message_id = o.nachricht_id
                       union all
                       select u.token
                         from e2e_inhalt_token x cross join lateral unnest(x.token) as u(token)
                        where o.geheim and x.wurzel_id = o.wurzel
                          and (x.ort_id = o.sammlung_id
                               or x.ort_id = (select m.conversation_id from messages m
                                               where m.id = o.nachricht_id))
                     ) t
                    where t.token = any($10::text[])
                    group by o.wurzel
                 ),
                 blind as (
                   select * from jsonb_to_recordset($7::jsonb) as s(b int, w text, p text, f text[])
                 )
                 select x.wurzel, sum(x.pkt)::int as punkte
                   from (select t.wurzel, s.b,
                                max(case when s.w = any(t.t) then 30
                                         when s.p = any(t.t) then 20 else 10 end) as pkt
                           from tok t join blind s on s.f <@ t.t
                          group by t.wurzel, s.b) x
                  group by x.wurzel
                 having count(*) = $9"
                .to_string(),
            Quelle::Geheim { .. } => "select f.wurzel, 0 as punkte from fam f
                  where f.geheim and datei_inhalt_durchsuchbar(f.wurzel, f.besitzer)"
                .to_string(),
            Quelle::Inhalt { .. } => format!(
                "select x.wurzel, x.punkte
                   from (select t.wurzel, t.punkte from ({}) t
                          where cardinality($7::text[]) > 0 or $8::boolean
                         union all
                         select f.wurzel, k.p from fam f
                           join unnest($9::uuid[], $10::int[]) as k(w, p) on k.w = f.wurzel
                          where datei_inhalt_durchsuchbar(f.wurzel, f.besitzer)) x
                   join fam f2 on f2.wurzel = x.wurzel
                   join attachments m on m.id = f2.anhang_id
                  where $11::text[] is null or f2.geheim or m.mime = any($11)",
                Quelle::Klar {
                    woerter: Vec::new()
                }
                .treffer()
            ),
        }
    }
}

/// Ein Wort trifft: ab 3 Zeichen irgendwo, mit 2 nur am Wortanfang.
const TRIFFT: &str =
    "x.t like case when length(w) < 3 then '% ' || w || '%' else '%' || w || '%' end";

/// Der Zeiger: `<punkte>_<datum>_<wurzel>`.
fn zeiger_lesen(zeiger: &str) -> AppResult<(i32, DateTime<Utc>, Uuid)> {
    let falsch = || AppError::bad_request("Ungültiger Zeiger");
    let mut teile = zeiger.splitn(3, '_');
    let punkte = teile
        .next()
        .and_then(|p| p.parse().ok())
        .ok_or_else(falsch)?;
    let datum = teile
        .next()
        .and_then(|d| DateTime::parse_from_rfc3339(d).ok())
        .ok_or_else(falsch)?
        .with_timezone(&Utc);
    let wurzel = teile
        .next()
        .and_then(|w| Uuid::parse_str(w).ok())
        .ok_or_else(falsch)?;
    Ok((punkte, datum, wurzel))
}

fn zeiger_schreiben(zeile: &Zeile) -> String {
    format!(
        "{}_{}_{}",
        zeile.punkte,
        zeile
            .datum
            .to_rfc3339_opts(chrono::SecondsFormat::Micros, true),
        zeile.wurzel
    )
}

/**
 * Die Abfrage bis zur bewerteten Menge `bewertet` – `ende` wählt daraus aus.
 *
 * `$1` Fragende, `$2`/`$3` sichtbare Sammlungen mit der Suchform ihres
 * Namens (wie die Person ihn sieht), `$4` Arten, `$5`/`$6` Zeitraum, ab `$7`
 * die Quelle. Alle Teile sind fest im Code – nichts aus der Anfrage landet
 * im SQL-Text.
 *
 * Zweimal geprüft, aus Sparsamkeit: Erst wählt die Quelle billig vor
 * (`vorauswahl`), dann zählt nur, was die Person wirklich sieht (`offen`) –
 * `darf_anhang_sehen` läuft also nur für Kandidaten, und nichts aus einer
 * Zeile, die sie nicht öffnen darf, trägt zu einem Treffer bei.
 */
fn abfrage(quelle: &Quelle, wahl: DatumWahl, ende: &str) -> String {
    let (datum, im_zeitraum) = wahl.sql();
    let sicht_m = im_chat_sichtbar("m", "$1");
    let kandidat_a = chat_kandidat("a", "$1");
    let nachricht_m = eigene_nachricht("a", "m");
    let platziert_a = eigene_platziert("a", "m");
    // Eine verschlüsselte Fassung heisst beim Server nur `verschluesselt.bin`.
    let geheim = "(exists (select 1 from e2e_dateien e where e.wurzel_id = a.wurzel_id)
                   or (a.mime = 'application/octet-stream'
                       and a.file_name = 'verschluesselt.bin'))";
    let vorauswahl = quelle.vorauswahl();
    let treffer = quelle.treffer();
    format!(
        "with sicht as materialized (
           select s.id, s.sname, c.art, c.conversation_id, c.created_by
             from unnest($2::uuid[], $3::text[]) as s(id, sname)
             join collections c on c.id = s.id and c.deleted_at is null
         ),
         zeilen as materialized (
           select y.*,
                  case when y.geheim then '' else y.name end || y.rest as text
             from (
               -- Abgelegte Einträge (in jeder Art von Sammlung), wie `items`.
               select a.id as anhang_id, coalesce(a.wurzel_id, a.id) as wurzel,
                      s.id as sammlung_id, null::uuid as nachricht_id,
                      a.besitzer_id, a.uploader_id, a.kind,
                      i.title as titel, i.created_at as zeit, a.created_at as hochgeladen,
                      {geheim} as geheim,
                      coalesce(a.suchname, '') as name,
                      coalesce(i.suchtext, '') || s.sname as rest,
                      not (a.besitzer_id is not distinct from $1
                           or (i.freigegeben
                               and not exists (select 1 from datei_schutz ds
                                                where ds.wurzel_id = a.wurzel_id))) as pruefen
                 from sicht s
                 join collection_items i on i.collection_id = s.id and i.deleted_at is null
                 join attachments a on a.id = i.attachment_id
                where a.status = 'ready'
                  and (a.besitzer_id is not distinct from $1
                       or not datei_verwehrt(a.wurzel_id, a.besitzer_id, $1))
                  and not exists (select 1 from messages em
                                   where em.id = a.message_id
                                     and (em.metadata ->> 'einmalAnsehen') = 'true')
               union all
               -- Chat-Sammlungen: was die Person im Verlauf sieht.
               select a.id, coalesce(a.wurzel_id, a.id), s.id, m.id,
                      a.besitzer_id, a.uploader_id, a.kind,
                      null, m.created_at, a.created_at,
                      {geheim},
                      coalesce(a.suchname, ''),
                      coalesce(m.suchtext, '') || s.sname,
                      not (a.gewaehrt or a.besitzer_id is not distinct from $1)
                 from sicht s
                 join conversation_members cm
                   on cm.conversation_id = s.conversation_id and cm.user_id = $1
                 join messages m on m.conversation_id = cm.conversation_id
                 join attachments a on a.message_id = m.id
                where s.art = 'chat'
                  and {sicht_m}
                  and {kandidat_a}
               union all
               -- „Meine Uploads“: was der Person gehört und noch irgendwo liegt.
               select a.id, coalesce(a.wurzel_id, a.id), s.id, m.id,
                      a.besitzer_id, a.uploader_id, a.kind,
                      null, a.created_at, a.created_at,
                      {geheim},
                      coalesce(a.suchname, ''),
                      coalesce(m.suchtext, '') || s.sname,
                      false
                 from sicht s
                 join attachments a on a.besitzer_id = $1
                 {nachricht_m}
                where s.art = 'eigene' and s.created_by = $1
                  and {platziert_a}
             ) y
         ),
         personen as materialized (
           select u.id, suchform(coalesce(u.display_name, '')) as sname
             from users u
            where u.id in (select coalesce(z.besitzer_id, z.uploader_id) from zeilen z)
         ),
         vorauswahl as ({vorauswahl}),
         offen as (
           select z.*
             from zeilen z join vorauswahl v on v.wurzel = z.wurzel
            where not z.pruefen or darf_anhang_sehen(z.anhang_id, $1)
         ),
         fam as (
           select o.wurzel, string_agg(o.text, '') as t,
                  (array_agg(o.anhang_id
                             order by (o.besitzer_id is not distinct from $1) desc,
                                      o.zeit desc, o.anhang_id desc))[1] as anhang_id,
                  array_agg(distinct o.sammlung_id) as sammlungen,
                  (array_agg(o.titel order by o.zeit desc)
                     filter (where o.titel is not null))[1] as titel,
                  (array_agg(coalesce(o.besitzer_id, o.uploader_id)))[1] as person,
                  (array_agg(o.nachricht_id order by o.zeit desc)
                     filter (where o.nachricht_id is not null))[1] as nachricht,
                  (array_agg(o.kind))[1] as kind,
                  bool_or(o.geheim) as geheim,
                  (array_agg(o.besitzer_id))[1] as besitzer,
                  min(o.hochgeladen) as hochgeladen
             from offen o
            group by o.wurzel
         ),
         -- Hier kommen weitere Quellen als `union all` dazu (je Datei dann
         -- die höchsten Punkte).
         treffer as ({treffer}),
         bewertet as (
           select f.wurzel, f.anhang_id, f.sammlungen, f.titel, f.person, f.geheim, f.nachricht,
                  d.aufgenommen, f.hochgeladen,
                  {datum} as datum,
                  tr.punkte
             from fam f
             join (select wurzel, max(punkte) as punkte from treffer group by wurzel) tr
               on tr.wurzel = f.wurzel
             cross join lateral (
               select max(x.aufgenommen_at) as aufgenommen
                 from attachments x where x.wurzel_id = f.wurzel
             ) d
            where datei_durchsuchbar(f.wurzel, f.besitzer)
              and ($4::text[] is null or f.geheim or f.kind = any($4))
              and {im_zeitraum}
         )
         {ende}"
    )
}

/// Gemeinsame Parameter samt Quelle binden (`$1` … `$6 + quelle.parameter()`).
fn binden<'q, O>(
    abfrage: QueryAs<'q, Postgres, O, PgArguments>,
    s: &Suche,
) -> QueryAs<'q, Postgres, O, PgArguments> {
    let abfrage = abfrage
        .bind(s.ich)
        .bind(s.sicht_ids.clone())
        .bind(s.sicht_namen.clone())
        .bind(s.arten.clone())
        .bind(s.von)
        .bind(s.bis);
    match &s.quelle {
        Quelle::Klar { woerter } => abfrage.bind(woerter.clone()),
        Quelle::Blind {
            saetze,
            vorfilter,
            begriffe,
            token,
        } => abfrage
            .bind(saetze.clone())
            .bind(vorfilter.clone())
            .bind(*begriffe)
            .bind(token.clone()),
        Quelle::Geheim { nur } => abfrage.bind(nur.clone()),
        Quelle::Inhalt {
            woerter,
            alle,
            kandidaten,
            punkte,
            mimes,
        } => abfrage
            .bind(woerter.clone())
            .bind(*alle)
            .bind(kandidaten.clone())
            .bind(punkte.clone())
            .bind(mimes.clone()),
    }
}

/// Alles, was eine Suche braucht – einmal ausgerechnet.
struct Suche {
    ich: Uuid,
    sicht_ids: Vec<Uuid>,
    sicht_namen: Vec<String>,
    arten: Option<Vec<String>>,
    von: Option<DateTime<Utc>>,
    bis: Option<DateTime<Utc>>,
    datum: DatumWahl,
    quelle: Quelle,
}

/// GET /dateien/suche – Klartext (siehe Moduldoku).
async fn suchen(
    State(state): State<AppState>,
    user: AuthUser,
    Query(frage): Query<Frage>,
) -> AppResult<Json<SuchSeite>> {
    let mut filter = Filter {
        arten: frage.arten,
        von: frage.von,
        bis: frage.bis,
        datum: frage.datum,
        person: frage.person,
        sammlung: frage.sammlung,
        cursor: frage.cursor,
        limit: frage.limit,
    };
    if frage.inhalt == Some(true) && !frage.q.trim().is_empty() {
        let mut k = crate::services::inhalt::suche::kandidaten(&state, user.id(), &frage.q).await?;
        if filter.arten.is_none() && !k.arten.is_empty() {
            filter.arten = Some(k.arten.join(","));
        }
        let quelle = Quelle::Inhalt {
            woerter: k.woerter,
            alle: k.alle,
            kandidaten: k.wurzeln,
            punkte: k.punkte,
            mimes: (!k.mimes.is_empty()).then_some(k.mimes),
        };
        let mut seite = dateien_suchen(&state, user.id(), &frage.q, quelle, filter).await?;
        seite.inhalt = Some(k.info);
        // Erst hier, bei dem, was die Person öffnen darf.
        for t in &mut seite.items {
            if let Some(stelle) = k.stellen.remove(&t.wurzel_id) {
                t.stelle_ms = Some(stelle.ms);
                t.zitat = stelle.zitat;
            }
            t.passt = k.urteile.get(&t.wurzel_id).copied();
        }
        let fotos: Vec<Uuid> = seite
            .items
            .iter()
            .filter(|t| !t.verschluesselt)
            .map(|t| t.wurzel_id)
            .collect();
        let mut kaesten =
            crate::services::inhalt::stelle::vorschau(&state, user.id(), &frage.q, &fotos).await?;
        for t in &mut seite.items {
            t.kaesten = kaesten.remove(&t.wurzel_id).unwrap_or_default();
        }
        return Ok(Json(seite));
    }
    let woerter: Vec<String> = suche_token::anfrage(&frage.q)
        .into_iter()
        .map(|b| b.wort)
        .collect();
    Ok(Json(
        dateien_suchen(
            &state,
            user.id(),
            &frage.q,
            Quelle::Klar { woerter },
            filter,
        )
        .await?,
    ))
}

/// POST /dateien/suche – blind, ohne Suchbegriff (siehe Moduldoku).
async fn suchen_blind(
    State(state): State<AppState>,
    user: AuthUser,
    Json(frage): Json<BlindeFrage>,
) -> AppResult<Json<SuchSeite>> {
    let blind = Blind {
        begriffe: frage.begriffe,
        laengster: frage.laengster,
        saetze: frage.blind,
    };
    blind.pruefen()?;
    let vorfilter: Vec<String> = blind
        .saetze
        .iter()
        .filter(|s| s.b == blind.laengster)
        .flat_map(|s| s.f.iter().cloned())
        .collect();
    let quelle = Quelle::Blind {
        saetze: serde_json::to_value(&blind.saetze)
            .map_err(|fehler| AppError::internal(fehler.to_string()))?,
        vorfilter,
        begriffe: i64::from(blind.begriffe),
        token: blind
            .saetze
            .iter()
            .flat_map(|s| s.f.iter().chain([&s.w, &s.p]).cloned())
            .collect(),
    };
    let filter = Filter {
        arten: frage.arten,
        von: frage.von,
        bis: frage.bis,
        datum: frage.datum,
        person: frage.person,
        sammlung: frage.sammlung,
        cursor: frage.cursor,
        limit: frage.limit,
    };
    Ok(Json(
        dateien_suchen(&state, user.id(), "", quelle, filter).await?,
    ))
}

/// Verschlüsselte Dateien mit auf Geräten erfasstem Inhalt, die `ich` öffnen
/// darf – derselbe Zugriffsweg wie jede andere Suche (`modules::inhalt_geraet`).
pub(crate) async fn geheime_dateien(
    state: &AppState,
    ich: Uuid,
    nur: Option<Vec<Uuid>>,
    cursor: Option<String>,
) -> AppResult<SuchSeite> {
    let filter = Filter {
        cursor,
        limit: Some(SEITE_MAX),
        ..Filter::default()
    };
    dateien_suchen(state, ich, "", Quelle::Geheim { nur }, filter).await
}

/// Die Anfrage ohne den Namen einer Person (`sname`: Suchform mit Leerzeichen
/// an den Rändern) – samt „von“ davor: „Rechnung von Tim“ → „Rechnung“.
fn ohne_namen(q: &str, sname: &str) -> String {
    let mut rest: Vec<&str> = Vec::new();
    for wort in q.split_whitespace() {
        let form = suche_token::suchform(wort);
        let form = form.trim();
        // Dieselbe Regel wie in der Abfrage: ganzes Wort, ab 3 Zeichen Anfang.
        let trifft = sname.contains(&format!(" {form} "))
            || (form.chars().count() >= 3 && sname.contains(&format!(" {form}")));
        if !form.is_empty() && trifft {
            if rest.last().is_some_and(|w| w.eq_ignore_ascii_case("von")) {
                rest.pop();
            }
        } else {
            rest.push(wort);
        }
    }
    rest.join(" ")
}

fn arten_lesen(arten: Option<&str>) -> AppResult<Option<Vec<String>>> {
    match arten.map(str::trim) {
        None | Some("") => Ok(None),
        Some(text) => {
            let liste: Vec<String> = text
                .split(',')
                .map(|a| a.trim().to_string())
                .filter(|a| !a.is_empty())
                .collect();
            if let Some(falsch) = liste
                .iter()
                .find(|a| !ATTACHMENT_KINDS.contains(&a.as_str()))
            {
                return Err(AppError::bad_request(format!("Unbekannte Art: {falsch}")));
            }
            Ok(Some(liste))
        }
    }
}

async fn dateien_suchen(
    state: &AppState,
    ich: Uuid,
    q: &str,
    quelle: Quelle,
    filter: Filter,
) -> AppResult<SuchSeite> {
    let arten = arten_lesen(filter.arten.as_deref())?;
    if let (Some(von), Some(bis)) = (filter.von, filter.bis) {
        if bis <= von {
            return Err(AppError::bad_request("„bis“ muss nach „von“ liegen"));
        }
    }
    let leer = SuchSeite {
        items: Vec::new(),
        next_cursor: None,
        personen: None,
        hochlader: Vec::new(),
        verschluesselt: None,
        inhalt: None,
    };
    // Ohne Begriff und Filter gäbe es alles – das ist die Übersicht, keine Suche.
    let gefiltert = arten.is_some() || filter.von.is_some() || filter.bis.is_some();
    if matches!(&quelle, Quelle::Klar { woerter } if woerter.is_empty())
        && !gefiltert
        && filter.person.is_none()
    {
        return Ok(leer);
    }
    let limit = filter.limit.unwrap_or(SEITE_VORGABE).clamp(1, SEITE_MAX);
    let zeiger = match filter.cursor.as_deref().filter(|z| !z.is_empty()) {
        Some(z) => Some(zeiger_lesen(z)?),
        None => None,
    };

    // Welche Sammlungen – und wie sie für DIESE Person heissen (ein
    // Direktchat heisst wie die andere Person).
    inhalt::eigene_sammlung(&state.pool, ich).await?;
    let mut ids = visible_collection_ids(&state.pool, ich).await?;
    if let Some(sammlung) = filter.sammlung {
        // Nur einschränken: Was die Person nicht sieht, bleibt draussen.
        let darin: Vec<Uuid> = sqlx::query_scalar(
            "with recursive baum as (
               select id from collections where id = $1
               union
               select c.id from collections c join baum b on c.parent_id = b.id
             ) select id from baum",
        )
        .bind(sammlung)
        .fetch_all(&state.pool)
        .await?;
        ids.retain(|id| darin.contains(id));
    }
    if ids.is_empty() {
        return Ok(leer);
    }
    let sammlungen = sqlx::query_as::<_, CollectionRow>(
        "select * from collections where id = any($1) and deleted_at is null",
    )
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let chat_ids: Vec<Uuid> = sammlungen
        .iter()
        .filter(|s| s.art == ART_CHAT)
        .map(|s| s.id)
        .collect();
    let gespraeche: Vec<Uuid> = sammlungen
        .iter()
        .filter_map(|s| s.conversation_id)
        .collect();
    let direkt: Vec<Uuid> =
        sqlx::query_scalar("select id from conversations where id = any($1) and type = 'direct'")
            .bind(&gespraeche)
            .fetch_all(&state.pool)
            .await?;
    // Diese Namen treffen nicht: Ein Direktchat heisst wie eine Person, und
    // der Name der offenen Sammlung selbst träfe alles, was darin liegt.
    let stumm: Vec<Uuid> = sammlungen
        .iter()
        .filter(|s| {
            filter.sammlung == Some(s.id)
                || (s.art == ART_CHAT && s.conversation_id.is_some_and(|c| direkt.contains(&c)))
        })
        .map(|s| s.id)
        .collect();
    let mut chat_namen = inhalt::chat_namen(&state.pool, &chat_ids, ich).await?;
    let mut kurz: HashMap<Uuid, SammlungKurz> = HashMap::with_capacity(sammlungen.len());
    for s in sammlungen {
        let name = chat_namen.remove(&s.id).unwrap_or(s.name);
        kurz.insert(
            s.id,
            SammlungKurz {
                id: s.id,
                name,
                art: s.art,
            },
        );
    }
    let sicht_ids: Vec<Uuid> = kurz.keys().copied().collect();
    // Mit Leerzeichen an den Rändern wie `suchform()` in SQL.
    let sicht_namen: Vec<String> = sicht_ids
        .iter()
        .map(|id| {
            if stumm.contains(id) {
                " ".to_string()
            } else {
                format!(" {} ", suche_token::suchform(&kurz[id].name))
            }
        })
        .collect();
    let klar = !matches!(quelle, Quelle::Blind { .. } | Quelle::Geheim { .. });
    let suche = Suche {
        ich,
        sicht_ids,
        sicht_namen,
        arten,
        von: filter.von,
        bis: filter.bis,
        datum: filter.datum,
        quelle,
    };

    let n = 6 + suche.quelle.parameter();
    let (p_person, p_punkte, p_datum, p_wurzel, p_limit) = (n + 1, n + 2, n + 3, n + 4, n + 5);
    let seite = abfrage(
        &suche.quelle,
        suche.datum,
        &format!(
            "select b.wurzel, b.anhang_id, b.sammlungen, b.titel, b.person, b.aufgenommen,
                    b.hochgeladen, b.datum, b.geheim, b.punkte, b.nachricht
               from bewertet b
              where (${p_person}::uuid is null or b.person = ${p_person})
                and (${p_wurzel}::uuid is null
                     or (b.punkte, b.datum, b.wurzel)
                        < (${p_punkte}::int, ${p_datum}::timestamptz, ${p_wurzel}::uuid))
              order by b.punkte desc, b.datum desc, b.wurzel desc
              limit ${p_limit}"
        ),
    );
    let mut zeilen: Vec<Zeile> = binden(sqlx::query_as(&seite), &suche)
        .bind(filter.person)
        .bind(zeiger.map(|z| z.0))
        .bind(zeiger.map(|z| z.1))
        .bind(zeiger.map(|z| z.2))
        .bind(limit + 1)
        .fetch_all(&state.pool)
        .await?;
    let weiter = if zeilen.len() as i64 > limit {
        zeilen.truncate(limit as usize);
        zeilen.last().map(zeiger_schreiben)
    } else {
        None
    };

    // Erste Klartext-Seite: wem die Treffer gehören (ohne Personenfilter) und
    // wie viele Sammlungen verschlüsselt sind.
    let mut hochlader: Vec<Hochlader> = Vec::new();
    let (personen, verschluesselt) = if zeiger.is_none() && klar {
        let facette = abfrage(
            &suche.quelle,
            suche.datum,
            // `$7` sind bei beiden Klartext-Quellen die Wörter der Anfrage.
            "(select b.person, count(*)::bigint, null::text from bewertet b
               where b.person is not null
               group by b.person order by count(*) desc, b.person limit 30)
             union all
             (select p.id, 0::bigint, p.sname from personen p
               where exists (select 1 from unnest($7::text[]) as w
                              where p.sname like '% ' || w || ' %'
                                 or (length(w) >= 3 and p.sname like '% ' || w || '%'))
                 and exists (select 1 from zeilen z
                              where coalesce(z.besitzer_id, z.uploader_id) = p.id
                                and (not z.pruefen or darf_anhang_sehen(z.anhang_id, $1)))
               order by p.sname, p.id limit 5)",
        );
        let gefunden: Vec<(Uuid, i64, Option<String>)> = binden(sqlx::query_as(&facette), &suche)
            .fetch_all(&state.pool)
            .await?;
        let mut personen: Vec<(Uuid, i64)> = Vec::new();
        for (id, anzahl, sname) in gefunden {
            match sname {
                Some(sname) => hochlader.push(Hochlader {
                    id,
                    rest: ohne_namen(q, &sname),
                }),
                None => personen.push((id, anzahl)),
            }
        }
        let verschluesselt: i64 = sqlx::query_scalar(
            "select count(*) from e2e_sammlungen where collection_id = any($1) and an",
        )
        .bind(&suche.sicht_ids)
        .fetch_one(&state.pool)
        .await?;
        (
            Some(
                personen
                    .into_iter()
                    .map(|(id, anzahl)| PersonAnzahl { id, anzahl })
                    .collect(),
            ),
            Some(verschluesselt),
        )
    } else {
        (None, None)
    };

    let anhang_ids: Vec<Uuid> = zeilen.iter().map(|z| z.anhang_id).collect();
    let anhaenge: HashMap<Uuid, AttachmentRow> =
        sqlx::query_as::<_, AttachmentRow>("select * from attachments where id = any($1)")
            .bind(&anhang_ids)
            .fetch_all(&state.pool)
            .await?
            .into_iter()
            .map(|a| (a.id, a))
            .collect();

    // In der Sammlung eines Chats: zurück zur Nachricht springen können.
    let nachrichten: Vec<Uuid> = if filter.sammlung.is_some() {
        zeilen.iter().filter_map(|z| z.nachricht).collect()
    } else {
        Vec::new()
    };
    let straenge: HashMap<Uuid, Option<Uuid>> = if nachrichten.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, MessageRow>("select * from messages where id = any($1)")
            .bind(&nachrichten)
            .fetch_all(&state.pool)
            .await?
            .into_iter()
            .map(|m| (m.id, m.strang_id.filter(|_| m.nur_im_strang())))
            .collect()
    };

    let mut items = Vec::with_capacity(zeilen.len());
    for z in zeilen {
        let Some(anhang) = anhaenge.get(&z.anhang_id) else {
            continue;
        };
        let mut liste: Vec<SammlungKurz> = z
            .sammlungen
            .iter()
            .filter_map(|id| kurz.get(id))
            .map(|s| SammlungKurz {
                id: s.id,
                name: s.name.clone(),
                art: s.art.clone(),
            })
            .collect();
        // Eigene Ordner vor Chats, dann nach Namen.
        liste.sort_by(|a, b| {
            (a.art == ART_CHAT)
                .cmp(&(b.art == ART_CHAT))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        items.push(DateiTreffer {
            attachment: to_attachment_dto(anhang, &state.config),
            wurzel_id: z.wurzel,
            titel: z.titel,
            sammlungen: liste,
            person_id: z.person,
            datum: z.datum,
            datum_art: if z.aufgenommen == Some(z.datum) {
                "aufgenommen"
            } else {
                "hochgeladen"
            },
            aufgenommen_at: z.aufgenommen,
            hochgeladen_at: z.hochgeladen,
            verschluesselt: z.geheim,
            punkte: z.punkte,
            stelle_ms: None,
            nachricht_id: z.nachricht.filter(|id| straenge.contains_key(id)),
            strang_id: z
                .nachricht
                .and_then(|id| straenge.get(&id).copied().flatten()),
            kaesten: Vec::new(),
            passt: None,
            zitat: None,
        });
    }
    Ok(SuchSeite {
        items,
        next_cursor: weiter,
        personen,
        hochlader,
        verschluesselt,
        inhalt: None,
    })
}

/* ---------- Wo steckt der Treffer? ---------- */

#[derive(Debug, Deserialize)]
struct StellenFrage {
    #[serde(default)]
    q: String,
    /// Das Foto oder Videobild dafür noch einmal ansehen (dauert Sekunden).
    #[serde(default)]
    genau: bool,
    /// Mit `genau`: welches Bild des Videos.
    ms: Option<i32>,
}

/// GET /dateien/{id}/fundstellen?q=… – die Stellen, die zur Suche passen.
/// Nur, wer die Datei öffnen darf und wo die Kontextsuche nicht aus ist.
async fn fundstellen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Query(frage): Query<StellenFrage>,
) -> AppResult<Json<crate::services::inhalt::stelle::Fundstellen>> {
    use crate::services::inhalt::stelle;
    let nicht_da = || AppError::not_found("Datei nicht gefunden");
    if !crate::services::attachments::darf_anhang_sehen(&state.pool, id, user.id()).await? {
        return Err(nicht_da());
    }
    let (wurzel, offen): (Uuid, bool) = sqlx::query_as(
        "select coalesce(wurzel_id, id),
                not im_tresor and datei_inhalt_durchsuchbar(coalesce(wurzel_id, id), besitzer_id)
           from attachments where id = $1 and status = 'ready'",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(nicht_da)?;
    if !offen || frage.q.trim().is_empty() {
        return Ok(Json(stelle::Fundstellen::default()));
    }
    if !state.drossel.erlaubt(
        &format!("fundstellen:{}:{}", frage.genau, user.id()),
        Regel::neu(if frage.genau { 40 } else { 200 }, Duration::from_secs(300)),
    ) {
        return Err(AppError::too_many(
            "Das war gerade oft. Warte ein paar Minuten.",
        ));
    }
    Ok(Json(if frage.genau {
        stelle::genau(&state, user.id(), wurzel, &frage.q, frage.ms).await?
    } else {
        stelle::finden(&state, user.id(), wurzel, &frage.q).await?
    }))
}

/* ---------- „Passt“ und „Passt nicht“ ---------- */

#[derive(Debug, Deserialize)]
struct Urteil {
    q: String,
    /// Leer: das Urteil zurücknehmen.
    passt: Option<bool>,
}

/// PUT /dateien/{id}/urteil – ob ein Treffer zur Suche passt. Zählt nur für
/// meine eigene Suche (Migration 0128).
async fn urteilen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(e): Json<Urteil>,
) -> AppResult<StatusCode> {
    let nicht_da = || AppError::not_found("Datei nicht gefunden");
    if !crate::services::attachments::darf_anhang_sehen(&state.pool, id, user.id()).await? {
        return Err(nicht_da());
    }
    let woerter = crate::services::inhalt::suche::urteilswoerter(&e.q);
    if woerter.is_empty() || e.q.chars().count() > 300 {
        return Err(AppError::bad_request("Wonach wurde gesucht?"));
    }
    let mut tx = state.pool.begin().await?;
    // Gesperrt: Löschen und Verschlüsseln räumen danach auf.
    let wurzel: Uuid = sqlx::query_scalar(
        "select coalesce(wurzel_id, id) from attachments a
          where id = $1 and status = 'ready' and not im_tresor
            and not exists (select 1 from e2e_dateien e
                             where e.wurzel_id = coalesce(a.wurzel_id, a.id))
            for share of a",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(nicht_da)?;
    match e.passt {
        Some(passt) => {
            sqlx::query(
                "insert into suche_urteile (user_id, wurzel_id, woerter, passt)
                 values ($1, $2, $3, $4)
                 on conflict (user_id, wurzel_id, woerter)
                 do update set passt = excluded.passt, erstellt_at = now()",
            )
            .bind(user.id())
            .bind(wurzel)
            .bind(&woerter)
            .bind(passt)
            .execute(&mut *tx)
            .await?;
        }
        None => {
            sqlx::query(
                "delete from suche_urteile
                  where user_id = $1 and wurzel_id = $2 and woerter = $3",
            )
            .bind(user.id())
            .bind(wurzel)
            .bind(&woerter)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct UrteileFrage {
    q: String,
}

/// DELETE /dateien/suche/urteile?q=… – was ich zu diesen Wörtern mit „Passt
/// nicht“ ausgeblendet habe, wieder zeigen.
async fn urteile_loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Query(frage): Query<UrteileFrage>,
) -> AppResult<StatusCode> {
    sqlx::query("delete from suche_urteile where user_id = $1 and woerter = $2 and not passt")
        .bind(user.id())
        .bind(crate::services::inhalt::suche::urteilswoerter(&frage.q))
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Von der Suche ausnehmen ---------- */
//
// Zwei unabhängige Schalter (Migration 0114): `normal` (diese Suche) und
// `kontext` (Inhalte erschliessen und nach Bedeutung suchen – spätere Stufen,
// Regel `inhalt_durchsuchbar`). Nur für eigene Dateien; Ansehen und Blättern
// bleiben unberührt.

#[derive(Debug, Deserialize)]
struct AusFrage {
    /// Kommagetrennte Kennungen von Anhängen.
    #[serde(default)]
    ids: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AusStand {
    /// Eigene Dateien, ausdrücklich von der normalen Suche ausgenommen.
    ausgenommen: Vec<Uuid>,
    /// … von der Kontextsuche ausgenommen.
    kontext_aus: Vec<Uuid>,
    /// Eigene Dateien, die über eine Sammlung ausgenommen sind (normal).
    ueber_sammlung: Vec<Uuid>,
    /// … über eine Sammlung von der Kontextsuche.
    kontext_ueber_sammlung: Vec<Uuid>,
    /// Eigene Dateien unter den gefragten (nur die lassen sich umstellen).
    eigene: Vec<Uuid>,
}

/// Kennung, ausdrücklich normal/kontext, über Regel normal/kontext.
type AusZeile = (Uuid, bool, bool, bool, bool);

fn kennungen(text: &str) -> AppResult<Vec<Uuid>> {
    let liste: Vec<Uuid> = text
        .split(',')
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| Uuid::parse_str(t).map_err(|_| AppError::bad_request("Ungültige Kennung")))
        .collect::<AppResult<_>>()?;
    if liste.len() > 500 {
        return Err(AppError::bad_request("Höchstens 500 Dateien auf einmal"));
    }
    Ok(liste)
}

/// GET /dateien/suche/aus?ids=… – wie es um die eigenen Dateien darunter steht.
async fn aus_stand(
    State(state): State<AppState>,
    user: AuthUser,
    Query(frage): Query<AusFrage>,
) -> AppResult<Json<AusStand>> {
    let ids = kennungen(&frage.ids)?;
    let zeilen: Vec<AusZeile> = sqlx::query_as(
        "select a.id,
                coalesce(d.normal, false), coalesce(d.kontext, false),
                datei_ausgenommen(coalesce(a.wurzel_id, a.id), a.besitzer_id, false),
                datei_ausgenommen(coalesce(a.wurzel_id, a.id), a.besitzer_id, true)
           from attachments a
           left join datei_suche_aus d on d.wurzel_id = coalesce(a.wurzel_id, a.id)
          where a.id = any($1) and a.besitzer_id = $2",
    )
    .bind(&ids)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    let welche =
        |f: &dyn Fn(&AusZeile) -> bool| zeilen.iter().filter(|z| f(z)).map(|z| z.0).collect();
    Ok(Json(AusStand {
        ausgenommen: welche(&|z| z.1),
        kontext_aus: welche(&|z| z.2),
        ueber_sammlung: welche(&|z| !z.1 && z.3),
        kontext_ueber_sammlung: welche(&|z| !z.2 && z.4),
        eigene: welche(&|_| true),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AusSetzen {
    ids: Vec<Uuid>,
    /// Normale Suche (früher `aus`).
    #[serde(alias = "aus")]
    normal: Option<bool>,
    kontext: Option<bool>,
}

/// Die Schalter an eigenen Familien setzen; fehlt einer, bleibt er, wie er ist.
async fn schalter_setzen(
    conn: &mut sqlx::PgConnection,
    besitzer: Uuid,
    wurzeln: &[Uuid],
    normal: Option<bool>,
    kontext: Option<bool>,
) -> AppResult<()> {
    sqlx::query(
        "insert into datei_suche_aus (wurzel_id, besitzer_id, normal, kontext)
         select w, $2, coalesce($3, false), coalesce($4, false) from unnest($1::uuid[]) as w
         on conflict (wurzel_id) do update
           set normal = coalesce($3, datei_suche_aus.normal),
               kontext = coalesce($4, datei_suche_aus.kontext)",
    )
    .bind(wurzeln)
    .bind(besitzer)
    .bind(normal)
    .bind(kontext)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "delete from datei_suche_aus where wurzel_id = any($1) and not normal and not kontext",
    )
    .bind(wurzeln)
    .execute(&mut *conn)
    .await?;
    // Ausgenommen heisst: auch die schon erfassten Inhalte weg.
    if kontext == Some(true) {
        crate::services::inhalt::ausnehmen(conn, wurzeln).await?;
    }
    Ok(())
}

/// Beim Abschluss eines Uploads: die Häkchen „von der Suche ausnehmen“.
pub(crate) async fn beim_hochladen(
    conn: &mut sqlx::PgConnection,
    anhang: Uuid,
    normal: Option<bool>,
    kontext: Option<bool>,
) -> AppResult<()> {
    if normal != Some(true) && kontext != Some(true) {
        return Ok(());
    }
    let familie: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "select coalesce(wurzel_id, id), besitzer_id from attachments where id = $1",
    )
    .bind(anhang)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some((wurzel, Some(besitzer))) = familie {
        schalter_setzen(
            conn,
            besitzer,
            &[wurzel],
            normal.filter(|n| *n),
            kontext.filter(|k| *k),
        )
        .await?;
    }
    Ok(())
}

/// PUT /dateien/suche/aus – eigene Dateien aus der Suche nehmen (oder zurück).
/// Fremde Dateien unter den Kennungen bleiben unberührt und werden gezählt.
async fn aus_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<AusSetzen>,
) -> AppResult<Json<serde_json::Value>> {
    if eingabe.ids.len() > 500 {
        return Err(AppError::bad_request("Höchstens 500 Dateien auf einmal"));
    }
    if eingabe.normal.is_none() && eingabe.kontext.is_none() {
        return Err(AppError::bad_request("Welcher Schalter?"));
    }
    let (wurzeln, eigene_anhaenge): (Vec<Uuid>, i64) = sqlx::query_as(
        "select coalesce(array_agg(distinct coalesce(a.wurzel_id, a.id)), '{}'), count(*)
           from attachments a where a.id = any($1) and a.besitzer_id = $2",
    )
    .bind(&eingabe.ids)
    .bind(user.id())
    .fetch_one(&state.pool)
    .await?;
    let mut tx = state.pool.begin().await?;
    schalter_setzen(
        &mut tx,
        user.id(),
        &wurzeln,
        eingabe.normal,
        eingabe.kontext,
    )
    .await?;
    tx.commit().await?;
    let fremd = eingabe.ids.len() as i64 - eigene_anhaenge;
    Ok(Json(serde_json::json!({
        "geaendert": eigene_anhaenge,
        "fremd": fremd.max(0),
    })))
}

async fn sammlung_schalter(
    pool: &sqlx::PgPool,
    id: Uuid,
    ich: Uuid,
    darf: bool,
) -> AppResult<Json<serde_json::Value>> {
    let stand: Option<(bool, bool)> = sqlx::query_as(
        "select normal, kontext from sammlung_suche_aus where collection_id = $1 and user_id = $2",
    )
    .bind(id)
    .bind(ich)
    .fetch_optional(pool)
    .await?;
    let (normal, kontext) = stand.unwrap_or((false, false));
    Ok(Json(
        serde_json::json!({ "aus": normal, "kontext": kontext, "darf": darf }),
    ))
}

/// GET /collections/{id}/suche-aus – sind meine Dateien hier ausgenommen?
async fn sammlung_aus_stand(
    State(state): State<AppState>,
    user: AuthUser,
    axum::extract::Path(id): axum::extract::Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let stufe = crate::services::permissions::require_collection(
        &state.pool,
        id,
        user.id(),
        crate::services::permissions::Level::View,
    )
    .await?;
    sammlung_schalter(
        &state.pool,
        id,
        user.id(),
        stufe.allows(crate::services::permissions::Level::Own),
    )
    .await
}

#[derive(Debug, Deserialize)]
struct SammlungAus {
    /// Normale Suche.
    aus: Option<bool>,
    kontext: Option<bool>,
}

/// PUT /collections/{id}/suche-aus – nur wem die Sammlung gehört; gilt nur
/// für die eigenen Dateien darin.
async fn sammlung_aus_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    axum::extract::Path(id): axum::extract::Path<Uuid>,
    Json(eingabe): Json<SammlungAus>,
) -> AppResult<Json<serde_json::Value>> {
    crate::services::permissions::require_collection(
        &state.pool,
        id,
        user.id(),
        crate::services::permissions::Level::Own,
    )
    .await?;
    sqlx::query(
        "insert into sammlung_suche_aus (collection_id, user_id, normal, kontext)
         values ($1, $2, coalesce($3, false), coalesce($4, false))
         on conflict (collection_id, user_id) do update
           set normal = coalesce($3, sammlung_suche_aus.normal),
               kontext = coalesce($4, sammlung_suche_aus.kontext)",
    )
    .bind(id)
    .bind(user.id())
    .bind(eingabe.aus)
    .bind(eingabe.kontext)
    .execute(&state.pool)
    .await?;
    sqlx::query(
        "delete from sammlung_suche_aus
          where collection_id = $1 and user_id = $2 and not normal and not kontext",
    )
    .bind(id)
    .bind(user.id())
    .execute(&state.pool)
    .await?;
    sammlung_schalter(&state.pool, id, user.id(), true).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zeiger_hin_und_zurueck() {
        let zeile = Zeile {
            anhang_id: Uuid::now_v7(),
            wurzel: Uuid::now_v7(),
            sammlungen: Vec::new(),
            titel: None,
            person: None,
            aufgenommen: None,
            hochgeladen: Utc::now(),
            datum: Utc::now(),
            geheim: false,
            nachricht: None,
            punkte: 5,
        };
        let (p, d, w) = zeiger_lesen(&zeiger_schreiben(&zeile)).unwrap();
        assert_eq!(p, 5);
        assert_eq!(w, zeile.wurzel);
        assert_eq!(d.timestamp_micros(), zeile.datum.timestamp_micros());
        assert!(zeiger_lesen("kaputt").is_err());
        assert!(zeiger_lesen("1_2025-01-01T00:00:00Z_keine-uuid").is_err());
    }

    #[test]
    fn name_der_hochladenden_faellt_aus_der_anfrage() {
        assert_eq!(ohne_namen("Tim", " tim kasper "), "");
        assert_eq!(
            ohne_namen("Rechnung von Tim 2025", " tim kasper "),
            "Rechnung 2025"
        );
        assert_eq!(ohne_namen("Fahrt an Anna", " anna berg "), "Fahrt an");
        assert_eq!(ohne_namen("Zeitim", " tim kasper "), "Zeitim");
    }

    #[test]
    fn arten_nur_bekannte() {
        assert_eq!(arten_lesen(None).unwrap(), None);
        assert_eq!(arten_lesen(Some(" ")).unwrap(), None);
        assert_eq!(
            arten_lesen(Some("image, video")).unwrap(),
            Some(vec!["image".to_string(), "video".to_string()])
        );
        assert!(arten_lesen(Some("image,exe")).is_err());
    }

    #[test]
    fn parameter_passen_zur_quelle() {
        // Jede Quelle belegt genau so viele Parameter, wie ihr SQL liest –
        // sonst verschöbe sich alles dahinter.
        let klar = Quelle::Klar { woerter: vec![] };
        let sql = abfrage(&klar, DatumWahl::Beide, "select 1");
        assert!(sql.contains("$7") && !sql.contains("$8"));
        let blind = Quelle::Blind {
            saetze: serde_json::json!([]),
            vorfilter: vec![],
            begriffe: 1,
            token: vec![],
        };
        let sql = abfrage(&blind, DatumWahl::Beide, "select 1");
        assert!(sql.contains("$10") && !sql.contains("$11"));
        assert_eq!(klar.parameter(), 1);
        assert_eq!(blind.parameter(), 4);
        let geheim = Quelle::Geheim { nur: None };
        let sql = abfrage(&geheim, DatumWahl::Beide, "select 1");
        assert!(sql.contains("$7") && !sql.contains("$8"));
        assert_eq!(geheim.parameter(), 1);
    }
}
