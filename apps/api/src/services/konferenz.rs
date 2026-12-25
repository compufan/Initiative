//! Klingeln und Konferenzschaltung: Personen in ein laufendes Gespräch holen.
//!
//! # Klingeln
//!
//! Bei wem es klingelt, steht in `gruppenanruf_einladungen` – eine Zeile je
//! Person und Anruf, für den Beginn eines Gruppenanrufs wie für jemanden, den
//! man dazuholt. Eine geschlossene App kann nicht selbst klingeln; sie bekommt
//! deshalb alle [`TAKT`] Sekunden dieselbe Mitteilung noch einmal (gleicher
//! `tag`, das Gerät ersetzt sie und gibt wieder Ton). Wer eine Zeile
//! weiterstellt (`naechster_push_at`), der schickt: EIN bedingtes Update, also
//! klingelt es auch bei mehreren API-Prozessen nur einmal je Takt. Den Takt
//! gibt eine Aufgabe je Anruf; ist deren Prozess weg, übernimmt der
//! Aufräumdienst (`gruppenanrufe::starten`, `anrufe::starten`).
//!
//! Zwischen zwei Mitteilungen hält nichts eine Verbindung oder Transaktion.
//!
//! # Konferenz
//!
//! Aus einem Anruf zu zweit wird eine Konferenz über den Medienserver, sobald
//! jemand eine dritte Person dazuholt ([`aus_anruf`]). Der Anruf zu zweit läuft
//! dabei weiter, bis beide im neuen Raum sind ([`umgezogen`]) – scheitert der
//! Umzug, telefonieren sie weiter wie zuvor.
//!
//! # Gäste
//!
//! Wer dazugeholt wird, muss nicht im Chat sein und wird es dadurch auch
//! nicht. Ein Gast darf in genau diesen Anruf: Zutritt, Lebenszeichen,
//! Auflegen, sein verpackter Schlüssel – mehr prüft keine andere Stelle des
//! Servers als „Mitglied“, und das ist er nicht. Er erfährt weder Namen noch
//! Kennung des Chats.
//!
//! # Verschlüsselung
//!
//! In einem verschlüsselten Chat würfelt das einladende Gerät einen Schlüssel
//! nur für diesen Anruf und verpackt ihn je Person mit deren öffentlichem
//! Schlüssel. Fehlt jemandem ein Schlüsselpaar, wird die Einladung abgelehnt –
//! unverschlüsselt wird aus einem verschlüsselten Chat nicht telefoniert.

use std::collections::HashSet;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::gruppenanrufe::{self, AnrufZeile, Rolle, NICHT_EINGERICHTET, WEG_NACH};
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::messages::ausliefern;
use crate::state::AppState;

/// So oft wiederholt sich das Klingeln auf einem Gerät mit geschlossener App.
pub const TAKT: Duration = Duration::from_secs(10);
/// So lange klingelt es (wie beim Anruf zu zweit).
pub const KLINGELN: Duration = super::anrufe::KLINGELN;
/// So viele Personen lassen sich auf einmal dazuholen.
pub const EINLADEN_MAX: usize = 20;
/// So viele dürfen es insgesamt in einem Anruf sein.
pub const GESAMT_MAX: i64 = 50;

/// Ein verpackter Anrufschlüssel für eine Person.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paeckchen {
    pub user_id: Uuid,
    pub verpackt: String,
    pub signatur: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Einladung {
    pub personen: Vec<Uuid>,
    /// Der mitgeschickte Schlüssel ist frisch gewürfelt (der Anruf hat noch
    /// keinen eigenen).
    #[serde(default)]
    pub neuer_schluessel: bool,
    #[serde(default)]
    pub schluessel: Vec<Paeckchen>,
}

/// Ein klingelnder Anruf, wie ihn die angerufene Person sieht.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KlingelDto {
    pub anruf_id: Uuid,
    /// Fehlt für Gäste – ebenso der Titel.
    pub conversation_id: Option<Uuid>,
    pub titel: Option<String>,
    pub von: Option<Uuid>,
    pub von_name: String,
    pub video: bool,
    pub verschluesselt: bool,
    /// Von jemandem dazugeholt (nicht „in der Gruppe begann ein Anruf“).
    pub persoenlich: bool,
    /// Sekunden, die es noch klingelt – unabhängig von der Uhr des Geräts.
    pub noch_s: f64,
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct KlingelZeile {
    anruf_id: Uuid,
    user_id: Uuid,
    persoenlich: bool,
    gast: bool,
    eingeladen_von: Option<Uuid>,
}

const NICHT_DAZU: &str = "Diese Person kannst du nicht dazuholen.";

/// Telefoniert `u.id` gerade woanders? (`$1`: der Anruf, um den es geht.)
///
/// Ein Anruf zu zweit ohne Ende gilt nach zwei Stunden als liegengeblieben –
/// er soll das Klingeln nicht für Stunden verhindern.
const BESETZT: &str = "(exists (
       select 1 from anrufe a
        where a.status = 'verbunden' and (a.anrufer_id = u.id or a.angerufener_id = u.id)
          and a.angenommen_at > now() - interval '2 hours'
          and a.konferenz_id is distinct from $1)
     or exists (
       select 1 from gruppenanruf_teilnehmer t
         join gruppenanrufe andere on andere.id = t.anruf_id
        where t.user_id = u.id and andere.id is distinct from $1 and andere.beendet_at is null
          and t.verlassen_at is null and not t.entfernt
          and t.zuletzt_da > now() - interval '45 seconds'))";

/* ---------- Klingeln --------------------------------------------------------- */

/// Ein Gruppenanruf beginnt: Es klingelt bei allen Mitgliedern – ausser wer den
/// Chat stumm hat (oder nur bei Erwähnungen gestört werden will).
pub(super) async fn gruppe_klingeln(
    tx: &mut sqlx::PgConnection,
    anruf: &AnrufZeile,
    von: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "insert into gruppenanruf_einladungen (anruf_id, user_id, eingeladen_von, klingelt_bis)
         select $1, cm.user_id, $3, now() + make_interval(secs => $4)
           from conversation_members cm
          where cm.conversation_id = $2 and cm.user_id <> $3
            and (cm.muted_until is null or cm.muted_until <= now())
            and cm.notify_level not in ('aus', 'erwaehnungen')
         on conflict do nothing",
    )
    .bind(anruf.id)
    .bind(anruf.conversation_id)
    .bind(von)
    .bind(KLINGELN.as_secs_f64())
    .execute(&mut *tx)
    .await?;
    Ok(())
}

async fn name_von(state: &AppState, person: Option<Uuid>) -> String {
    let Some(person) = person else {
        return "Jemand".to_string();
    };
    sqlx::query_scalar("select display_name from users where id = $1")
        .bind(person)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "Jemand".to_string())
}

async fn titel_von(state: &AppState, anruf: &AnrufZeile) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>("select title from conversations where id = $1")
        .bind(anruf.conversation_id)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .flatten()
}

fn klingel_dto(
    anruf: &AnrufZeile,
    titel: Option<String>,
    zeile: &KlingelZeile,
    von_name: String,
    noch_s: f64,
) -> KlingelDto {
    KlingelDto {
        anruf_id: anruf.id,
        conversation_id: (!zeile.gast).then_some(anruf.conversation_id),
        titel: titel.filter(|_| !zeile.gast),
        von: zeile.eingeladen_von,
        von_name,
        video: anruf.video,
        verschluesselt: anruf.e2e_epoche.is_some() || anruf.eigener_schluessel,
        persoenlich: zeile.persoenlich,
        noch_s,
    }
}

/// Der Anruf zu zweit, der gerade bei mir klingelt: Wer die App von selbst
/// öffnet statt über die Mitteilung, soll ihn auch dort sehen.
pub async fn klingelnder_einzelanruf(state: &AppState, ich: Uuid) -> AppResult<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "select id from anrufe
          where angerufener_id = $1 and status = 'klingelt'
            and begonnen_at > now() - make_interval(secs => $2)
          order by begonnen_at desc limit 1",
    )
    .bind(ich)
    .bind(KLINGELN.as_secs_f64())
    .fetch_optional(&state.pool)
    .await?)
}

/// `GET /gruppenanrufe/klingelt`: Was klingelt gerade bei mir? Fragt die App
/// beim Start und nach einem Neuverbinden.
pub async fn klingelnde(state: &AppState, ich: Uuid) -> AppResult<Vec<KlingelDto>> {
    let zeilen: Vec<(Uuid, bool, bool, Option<Uuid>, f64)> = sqlx::query_as(
        "select e.anruf_id, e.persoenlich, e.gast, e.eingeladen_von,
                extract(epoch from e.klingelt_bis - now())::float8
           from gruppenanruf_einladungen e join gruppenanrufe g on g.id = e.anruf_id
          where e.user_id = $1 and e.status = 'klingelt' and e.klingelt_bis > now()
            and g.beendet_at is null
          order by e.erstellt_at limit 20",
    )
    .bind(ich)
    .fetch_all(&state.pool)
    .await?;
    let mut liste = Vec::with_capacity(zeilen.len());
    for (anruf_id, persoenlich, gast, eingeladen_von, noch_s) in zeilen {
        let anruf = gruppenanrufe::zeile(state, anruf_id).await?;
        let zeile = KlingelZeile {
            anruf_id,
            user_id: ich,
            persoenlich,
            gast,
            eingeladen_von,
        };
        let name = name_von(state, eingeladen_von).await;
        let titel = titel_von(state, &anruf).await;
        liste.push(klingel_dto(&anruf, titel, &zeile, name, noch_s));
    }
    Ok(liste)
}

/// Nach dem Commit: Es klingelt. Offene Apps erfahren es sofort, geschlossene
/// über die Mitteilung – und die wiederholt eine eigene Aufgabe, bis niemand
/// mehr übrig ist, bei dem es klingelt.
pub(super) async fn klingeln_starten(state: &AppState, anruf_id: Uuid) {
    let Ok(anruf) = gruppenanrufe::zeile(state, anruf_id).await else {
        return;
    };
    // Nur die, bei denen es eben anfing.
    let neu: Vec<KlingelZeile> = sqlx::query_as(
        "select anruf_id, user_id, persoenlich, gast, eingeladen_von
           from gruppenanruf_einladungen
          where anruf_id = $1 and status = 'klingelt'
            and klingelt_bis > now() + make_interval(secs => $2)",
    )
    .bind(anruf_id)
    .bind(KLINGELN.as_secs_f64() - 3.0)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let titel = titel_von(state, &anruf).await;
    // Mitglieder bekommen alle dasselbe Ereignis, Gäste eines ohne Chat.
    let mut gruppen: Vec<(KlingelZeile, Vec<Uuid>)> = Vec::new();
    for zeile in neu {
        match gruppen.iter_mut().find(|(muster, _)| {
            muster.gast == zeile.gast
                && muster.persoenlich == zeile.persoenlich
                && muster.eingeladen_von == zeile.eingeladen_von
        }) {
            Some((_, personen)) => personen.push(zeile.user_id),
            None => {
                let person = zeile.user_id;
                gruppen.push((zeile, vec![person]));
            }
        }
    }
    for (muster, personen) in gruppen {
        let name = name_von(state, muster.eingeladen_von).await;
        let dto = klingel_dto(&anruf, titel.clone(), &muster, name, KLINGELN.as_secs_f64());
        state
            .hub
            .publish(
                personen,
                Event::new("gruppenanruf.klingelt", json!({ "anruf": dto })),
            )
            .await;
    }
    klingeln_wiederholen(state, Some(anruf_id)).await;

    let dienst = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(TAKT + Duration::from_millis(50)).await;
            if dienst.pool.is_closed() {
                return;
            }
            klingeln_wiederholen(&dienst, Some(anruf_id)).await;
            klingeln_ablaufen(&dienst, Some(anruf_id)).await;
            let weiter: bool = sqlx::query_scalar(
                "select exists (select 1 from gruppenanruf_einladungen e
                                  join gruppenanrufe g on g.id = e.anruf_id
                                 where e.anruf_id = $1 and e.status = 'klingelt'
                                   and g.beendet_at is null)",
            )
            .bind(anruf_id)
            .fetch_one(&dienst.pool)
            .await
            .unwrap_or(false);
            if !weiter {
                return;
            }
        }
    });
}

/**
 * Fällige Klingel-Mitteilungen schicken (`None`: aller Anrufe).
 *
 * Das Weiterstellen ist der Anspruch: Zwei API-Prozesse, die gleichzeitig
 * hier sind, bekommen verschiedene Zeilen. Gesendet wird danach, ohne
 * Transaktion. Bei wem Push aus oder der Chat stumm ist, das zählt der Stand
 * JETZT – wer während des Klingelns stummschaltet, hat Ruhe.
 */
pub async fn klingeln_wiederholen(state: &AppState, nur: Option<Uuid>) {
    let faellig: Vec<KlingelZeile> = match sqlx::query_as(
        "with faellig as (
            select e.anruf_id, e.user_id from gruppenanruf_einladungen e
              join gruppenanrufe g on g.id = e.anruf_id
             where e.status = 'klingelt' and e.klingelt_bis > now()
               and e.naechster_push_at <= now() and g.beendet_at is null
               and ($1::uuid is null or e.anruf_id = $1)
             for update of e skip locked)
         update gruppenanruf_einladungen e
            set naechster_push_at = now() + make_interval(secs => $2)
           from faellig f
          where e.anruf_id = f.anruf_id and e.user_id = f.user_id
          returning e.anruf_id, e.user_id, e.persoenlich, e.gast, e.eingeladen_von",
    )
    .bind(nur)
    .bind(TAKT.as_secs_f64())
    .fetch_all(&state.pool)
    .await
    {
        Ok(liste) => liste,
        Err(fehler) => {
            tracing::warn!(%fehler, "Klingeln: fällige Mitteilungen nicht gefunden");
            return;
        }
    };
    if !state.push.enabled() {
        return;
    }
    let anrufe: HashSet<Uuid> = faellig.iter().map(|z| z.anruf_id).collect();
    for anruf_id in anrufe {
        let zeilen: Vec<&KlingelZeile> =
            faellig.iter().filter(|z| z.anruf_id == anruf_id).collect();
        if let Err(fehler) = klingel_push(state, anruf_id, &zeilen).await {
            tracing::warn!(%fehler, anruf = %anruf_id, "Klingeln: Mitteilung gescheitert");
        }
    }
}

async fn klingel_push(state: &AppState, anruf_id: Uuid, zeilen: &[&KlingelZeile]) -> AppResult<()> {
    let anruf = gruppenanrufe::zeile(state, anruf_id).await?;
    let personen: Vec<Uuid> = zeilen.iter().map(|z| z.user_id).collect();
    // Stumm heisst stumm: für den Chat des Anrufs, und bei Dazugeholten auch
    // der Direktchat mit der Person, die sie holt. „Nur Erwähnungen“ gilt dem
    // Gruppenanruf; wer einzeln geholt wird, ist gemeint.
    let ziele: Vec<Uuid> = sqlx::query_scalar(&format!(
        "select u.id from users u
           join gruppenanruf_einladungen e on e.user_id = u.id and e.anruf_id = $1
          where u.id = any($2) and e.status = 'klingelt'
            and (u.settings->'notifications'->>'push') is distinct from 'false'
            and not exists (
              select 1 from conversation_members cm
               where cm.user_id = u.id and cm.conversation_id = $3
                 and (cm.muted_until > now() or cm.notify_level = 'aus'
                      or (cm.notify_level = 'erwaehnungen' and not e.persoenlich)))
            and not (e.persoenlich and exists (
              select 1 from conversation_members cm
                join conversations c on c.id = cm.conversation_id and c.type = 'direct'
                join conversation_members er on er.conversation_id = c.id
                                            and er.user_id = e.eingeladen_von
               where cm.user_id = u.id and (cm.muted_until > now() or cm.notify_level = 'aus')))
            and not {BESETZT}"
    ))
    .bind(anruf.id)
    .bind(&personen)
    .bind(anruf.conversation_id)
    .fetch_all(&state.pool)
    .await?;
    if ziele.is_empty() {
        return Ok(());
    }
    let tag = Some(format!("gruppenanruf:{}", anruf.id));
    let mut mitteilungen = Vec::new();

    let gruppe: Vec<Uuid> = zeilen
        .iter()
        .filter(|z| !z.persoenlich && ziele.contains(&z.user_id))
        .map(|z| z.user_id)
        .collect();
    if !gruppe.is_empty() {
        let name = name_von(state, anruf.gestartet_von).await;
        let titel = titel_von(state, &anruf).await;
        let gruppenname = titel.unwrap_or_else(|| "der Gruppe".to_string());
        mitteilungen.push((
            gruppe,
            PushPayload {
                title: format!("Gruppenanruf läuft – {gruppenname}"),
                body: format!(
                    "{name} hat einen {} gestartet – tippen zum Beitreten",
                    if anruf.video {
                        "Videoanruf"
                    } else {
                        "Sprachanruf"
                    }
                ),
                tag: tag.clone(),
                url: format!("/chats/{}?gruppenanruf=beitreten", anruf.conversation_id),
                conversation_id: Some(anruf.conversation_id),
                message_id: anruf.nachricht_id,
                kind: "gruppenanruf".to_string(),
            },
        ));
    }
    for zeile in zeilen {
        if !zeile.persoenlich || !ziele.contains(&zeile.user_id) {
            continue;
        }
        let name = name_von(state, zeile.eingeladen_von).await;
        mitteilungen.push((
            vec![zeile.user_id],
            PushPayload {
                title: format!("Anruf von {name}"),
                body: if anruf.video {
                    "Video-Konferenz – tippen zum Annehmen".to_string()
                } else {
                    "Konferenz – tippen zum Annehmen".to_string()
                },
                tag: tag.clone(),
                url: format!("/chats?konferenz={}", anruf.id),
                conversation_id: (!zeile.gast).then_some(anruf.conversation_id),
                message_id: None,
                // Wie ein gewöhnlicher Anruf: Jemand meint genau diese Person.
                kind: "anruf".to_string(),
            },
        ));
    }
    state.push.im_hintergrund(state.pool.clone(), mitteilungen);
    Ok(())
}

/// Es klingelte lange genug: Wer nicht abhob, hat den Anruf verpasst.
pub async fn klingeln_ablaufen(state: &AppState, nur: Option<Uuid>) {
    let abgelaufen: Vec<KlingelZeile> = match sqlx::query_as(
        "with alt as (
            select anruf_id, user_id from gruppenanruf_einladungen
             where status = 'klingelt' and klingelt_bis <= now()
               and ($1::uuid is null or anruf_id = $1)
             for update skip locked)
         update gruppenanruf_einladungen e set status = 'verpasst'
           from alt where e.anruf_id = alt.anruf_id and e.user_id = alt.user_id
          returning e.anruf_id, e.user_id, e.persoenlich, e.gast, e.eingeladen_von",
    )
    .bind(nur)
    .fetch_all(&state.pool)
    .await
    {
        Ok(liste) => liste,
        Err(fehler) => {
            tracing::warn!(%fehler, "Klingeln: Ablauf nicht verbucht");
            return;
        }
    };
    let anrufe: HashSet<Uuid> = abgelaufen.iter().map(|z| z.anruf_id).collect();
    for anruf_id in anrufe {
        let verpasst: Vec<(Uuid, bool)> = abgelaufen
            .iter()
            .filter(|z| z.anruf_id == anruf_id && z.persoenlich)
            .map(|z| (z.user_id, true))
            .collect();
        // Beim Beginn eines Gruppenanrufs hört das Gerät von selbst auf; der
        // Anruf läuft weiter, das Banner steht.
        if verpasst.is_empty() {
            continue;
        }
        let ergebnis = async {
            let anruf = gruppenanrufe::zeile(state, anruf_id).await?;
            verpasst_melden(state, &anruf, &verpasst).await;
            for (person, _) in &verpasst {
                antwort_melden(state, &anruf, *person, "verpasst").await;
            }
            gruppenanrufe::nach_weggang(state, &anruf).await
        };
        if let Err(fehler) = ergebnis.await {
            tracing::warn!(%fehler, anruf = %anruf_id, "Klingeln: Ablauf nicht gemeldet");
        }
    }
}

/// Bei diesen Personen hört es auf zu klingeln, ohne dass sie abhoben.
/// Dazugeholte bekommen „Verpasster Anruf“; für die Gruppe schreibt das
/// `gruppenanrufe::ende_push`.
pub(super) async fn verpasst_melden(
    state: &AppState,
    anruf: &AnrufZeile,
    verpasst: &[(Uuid, bool)],
) {
    ruhe_melden(
        state,
        anruf.id,
        verpasst.iter().map(|(id, _)| *id).collect(),
    )
    .await;
    if !state.push.enabled() {
        return;
    }
    let personen: Vec<Uuid> = verpasst
        .iter()
        .filter(|(_, persoenlich)| *persoenlich)
        .map(|(id, _)| *id)
        .collect();
    let ziele: Vec<(Uuid, bool, Option<Uuid>)> = sqlx::query_as(
        "select u.id, e.gast, e.eingeladen_von from users u
           join gruppenanruf_einladungen e on e.user_id = u.id and e.anruf_id = $1
          where u.id = any($2)
            and (u.settings->'notifications'->>'push') is distinct from 'false'",
    )
    .bind(anruf.id)
    .bind(&personen)
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    let mut mitteilungen = Vec::new();
    for (person, gast, von) in ziele {
        let name = name_von(state, von).await;
        mitteilungen.push((
            vec![person],
            PushPayload {
                title: format!("Verpasster Anruf von {name}"),
                body: if anruf.video {
                    "Verpasster Videoanruf".to_string()
                } else {
                    "Verpasster Anruf".to_string()
                },
                tag: Some(format!("gruppenanruf:{}", anruf.id)),
                url: "/chats".to_string(),
                conversation_id: (!gast).then_some(anruf.conversation_id),
                message_id: None,
                kind: "anruf-verpasst".to_string(),
            },
        ));
    }
    if !mitteilungen.is_empty() {
        state.push.im_hintergrund(state.pool.clone(), mitteilungen);
    }
}

async fn ruhe_melden(state: &AppState, anruf_id: Uuid, personen: Vec<Uuid>) {
    state
        .hub
        .publish(
            personen,
            Event::new("gruppenanruf.klingelt_aus", json!({ "anrufId": anruf_id })),
        )
        .await;
}

/// Angenommen oder abgelehnt: Auf ALLEN Geräten dieser Person ist Ruhe –
/// offene Apps sofort, geschlossene über eine leise Mitteilung, die die
/// klingelnde ersetzt und gleich wieder verschwindet.
pub(super) async fn klingeln_aus(
    state: &AppState,
    anruf: &AnrufZeile,
    person: Uuid,
    ausgang: &'static str,
) {
    ruhe_melden(state, anruf.id, vec![person]).await;
    antwort_melden(state, anruf, person, ausgang).await;
    if !state.push.enabled() || !super::anrufe::push_erlaubt(state, person).await {
        return;
    }
    let payload = PushPayload {
        title: if ausgang == "abgelehnt" {
            "Anruf abgelehnt".to_string()
        } else {
            "Anruf angenommen".to_string()
        },
        body: String::new(),
        tag: Some(format!("gruppenanruf:{}", anruf.id)),
        url: "/chats".to_string(),
        conversation_id: None,
        message_id: None,
        kind: "anruf-ende".to_string(),
    };
    state
        .push
        .im_hintergrund(state.pool.clone(), vec![(vec![person], payload)]);
}

/// Wer jemanden dazugeholt hat, erfährt, was daraus wurde.
async fn antwort_melden(state: &AppState, anruf: &AnrufZeile, person: Uuid, ausgang: &str) {
    let von: Option<Uuid> = sqlx::query_scalar::<_, Option<Uuid>>(
        "select eingeladen_von from gruppenanruf_einladungen
          where anruf_id = $1 and user_id = $2 and persoenlich",
    )
    .bind(anruf.id)
    .bind(person)
    .fetch_optional(&state.pool)
    .await
    .ok()
    .flatten()
    .flatten();
    let Some(von) = von else {
        return;
    };
    let name = name_von(state, Some(person)).await;
    state
        .hub
        .publish(
            vec![von],
            Event::new(
                "gruppenanruf.antwort",
                json!({ "anrufId": anruf.id, "userId": person, "name": name, "ausgang": ausgang }),
            ),
        )
        .await;
}

/// Klingelt es bei dieser Person noch? Fragt der Service Worker vor dem
/// Klingeln – eine Mitteilung kann verspätet ankommen.
pub async fn klingelt_noch(state: &AppState, anruf: Uuid, person: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from anrufe
                         where id = $1 and angerufener_id = $2 and status = 'klingelt'
                           and begonnen_at > now() - make_interval(secs => $3))
             or exists (select 1 from gruppenanruf_einladungen e
                          join gruppenanrufe g on g.id = e.anruf_id
                         where e.anruf_id = $1 and e.user_id = $2 and e.status = 'klingelt'
                           and e.klingelt_bis > now() and g.beendet_at is null)",
    )
    .bind(anruf)
    .bind(person)
    .bind(KLINGELN.as_secs_f64())
    .fetch_one(&state.pool)
    .await?)
}

/// Ablehnen: Bei dieser Person ist Ruhe, die anderen merken nichts davon.
/// Wiederholbar – nur das erste Mal zählt.
pub async fn ablehnen(state: &AppState, anruf_id: Uuid, ich: Uuid) -> AppResult<()> {
    let getroffen = sqlx::query(
        "update gruppenanruf_einladungen set status = 'abgelehnt'
          where anruf_id = $1 and user_id = $2 and status = 'klingelt'",
    )
    .bind(anruf_id)
    .bind(ich)
    .execute(&state.pool)
    .await?;
    if getroffen.rows_affected() == 0 {
        return Ok(());
    }
    let anruf = gruppenanrufe::zeile(state, anruf_id).await?;
    klingeln_aus(state, &anruf, ich, "abgelehnt").await;
    if anruf.konferenz {
        gruppenanrufe::nach_weggang(state, &anruf).await?;
    } else if let Ok(dto) = gruppenanrufe::dto(state, &anruf).await {
        if anruf.beendet_at.is_none() {
            gruppenanrufe::melden(state, &anruf, Some(&dto)).await;
        }
    }
    Ok(())
}

/* ---------- Dazuholen -------------------------------------------------------- */

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SchluesselKonto {
    pub user_id: Uuid,
    pub ecdh_public: String,
    pub ecdsa_public: String,
    pub fingerabdruck: String,
    pub geaendert_at: DateTime<Utc>,
}

/// Eine Person, die dazu soll: Geht das, und mit welchem Schlüssel?
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Einladbar {
    pub user_id: Uuid,
    pub name: String,
    /// Warum nicht (`None`: geht).
    pub grund: Option<&'static str>,
    /// Öffentliche Schlüssel; `None`: keine Verschlüsselung eingerichtet.
    pub konto: Option<SchluesselKonto>,
}

/// Dieselbe Regel wie beim Anschreiben: wer hier ein Konto hat und mit wem es
/// keine Sperre gibt, in keiner Richtung. `mit`: wer schon im Gespräch ist –
/// auch mit denen darf es keine geben, sonst zwänge eine Einladung zwei
/// zusammen, die das nicht wollen. Der Grund verrät nicht, zwischen wem.
pub async fn einladbar(
    state: &AppState,
    ich: Uuid,
    personen: &[Uuid],
    mit: &[Uuid],
) -> AppResult<Vec<Einladbar>> {
    let mut dabei: Vec<Uuid> = mit.to_vec();
    dabei.push(ich);
    let zeilen: Vec<(Uuid, String, bool)> = sqlx::query_as(
        "select u.id, u.display_name,
                exists (select 1 from user_blocks b
                         where (b.blocker_id = u.id and b.blocked_id = any($2))
                            or (b.blocked_id = u.id and b.blocker_id = any($2)))
           from users u where u.id = any($1)",
    )
    .bind(personen)
    .bind(&dabei)
    .fetch_all(&state.pool)
    .await?;
    let mut konten: Vec<SchluesselKonto> = sqlx::query_as(
        "select user_id, ecdh_public, ecdsa_public, fingerabdruck, geaendert_at
           from e2e_konten where user_id = any($1)",
    )
    .bind(personen)
    .fetch_all(&state.pool)
    .await?;
    Ok(zeilen
        .into_iter()
        .map(|(user_id, name, gesperrt)| Einladbar {
            user_id,
            name,
            grund: gesperrt.then_some(NICHT_DAZU),
            konto: konten
                .iter()
                .position(|k| k.user_id == user_id && !gesperrt)
                .map(|i| konten.swap_remove(i)),
        })
        .collect())
}

/// Prüft die Liste einer Einladung (vor der Transaktion) und gibt sie ohne
/// Doppelte zurück.
async fn personen_pruefen(
    state: &AppState,
    ich: Uuid,
    einladung: &Einladung,
    mit: &[Uuid],
) -> AppResult<Vec<Uuid>> {
    let mut personen: Vec<Uuid> = einladung
        .personen
        .iter()
        .copied()
        .filter(|p| *p != ich)
        .collect();
    // Sortiert: Zwei gleichzeitige Einladungen fassen die Zeilen in derselben
    // Reihenfolge an.
    personen.sort();
    personen.dedup();
    if personen.is_empty() {
        return Err(AppError::bad_request("Wen möchtest du dazuholen?"));
    }
    if personen.len() > EINLADEN_MAX {
        return Err(AppError::bad_request(format!(
            "Höchstens {EINLADEN_MAX} Personen auf einmal."
        )));
    }
    if !state
        .drossel
        .erlaubt(&format!("anruf-dazu:{ich}"), crate::drossel::regeln::ANRUF)
    {
        return Err(AppError::too_many(
            "Zu viele Anrufe – bitte später noch einmal",
        ));
    }
    let geprueft = einladbar(state, ich, &personen, mit).await?;
    if geprueft.len() != personen.len() || geprueft.iter().any(|p| p.grund.is_some()) {
        return Err(AppError::forbidden(NICHT_DAZU));
    }
    for paeckchen in &einladung.schluessel {
        crate::modules::verschluesselung::blob_pruefen("schluessel", &paeckchen.verpackt)?;
        crate::modules::verschluesselung::blob_pruefen("schluessel", &paeckchen.signatur)?;
    }
    Ok(personen)
}

/// Was aus einer Einladung wurde.
struct Eingetragen {
    /// Wer gerade woanders telefoniert – dort klingelt es nicht.
    besetzt: Vec<Uuid>,
}

/**
 * Personen eintragen – in der Transaktion, die den Anruf sperrt.
 *
 * Wer schon dabei ist oder bei wem es schon klingelt, bleibt, wie er ist:
 * Holen zwei gleichzeitig dieselbe Person, klingelt es einmal.
 */
async fn eintragen(
    tx: &mut sqlx::PgConnection,
    anruf: &mut AnrufZeile,
    ich: Uuid,
    personen: &[Uuid],
    einladung: &Einladung,
) -> AppResult<Eingetragen> {
    let entfernt: bool = sqlx::query_scalar(
        "select exists (select 1 from gruppenanruf_teilnehmer
                         where anruf_id = $1 and user_id = any($2) and entfernt)",
    )
    .bind(anruf.id)
    .bind(personen)
    .fetch_one(&mut *tx)
    .await?;
    if entfernt {
        return Err(AppError::forbidden(
            "Diese Person wurde aus dem Anruf entfernt.",
        ));
    }
    let bisher: i64 = sqlx::query_scalar(
        "select count(*) from gruppenanruf_einladungen
          where anruf_id = $1 and persoenlich and status in ('klingelt', 'angenommen')",
    )
    .bind(anruf.id)
    .fetch_one(&mut *tx)
    .await?;
    if bisher + personen.len() as i64 > GESAMT_MAX {
        return Err(AppError::bad_request(
            "Mehr Personen passen nicht in den Anruf.",
        ));
    }
    if anruf.e2e_epoche.is_some() || anruf.eigener_schluessel {
        schluessel_ablegen(tx, anruf, ich, personen, einladung).await?;
    }
    let besetzt: Vec<Uuid> = sqlx::query_scalar(&format!(
        "select u.id from users u where u.id = any($2) and {BESETZT}"
    ))
    .bind(anruf.id)
    .bind(personen)
    .fetch_all(&mut *tx)
    .await?;
    let klingeln: Vec<Uuid> = personen
        .iter()
        .copied()
        .filter(|p| !besetzt.contains(p))
        .collect();
    sqlx::query(
        "insert into gruppenanruf_einladungen as e
           (anruf_id, user_id, eingeladen_von, persoenlich, gast, klingelt_bis)
         select $1, p, $3, true,
                not exists (select 1 from conversation_members
                             where conversation_id = $4 and user_id = p),
                now() + make_interval(secs => $5)
           from unnest($2::uuid[]) as p
          where not exists (
            select 1 from gruppenanruf_teilnehmer t
             where t.anruf_id = $1 and t.user_id = p and t.verlassen_at is null
               and t.zuletzt_da > now() - make_interval(secs => $6))
          order by p
         on conflict (anruf_id, user_id) do update
            set eingeladen_von = excluded.eingeladen_von, persoenlich = true,
                gast = excluded.gast, status = 'klingelt',
                klingelt_bis = excluded.klingelt_bis, naechster_push_at = now()
          where not (e.status = 'klingelt' and e.klingelt_bis > now() and e.persoenlich)",
    )
    .bind(anruf.id)
    .bind(&klingeln)
    .bind(ich)
    .bind(anruf.conversation_id)
    .bind(KLINGELN.as_secs_f64())
    .bind(WEG_NACH.as_secs_f64())
    .execute(&mut *tx)
    .await?;
    Ok(Eingetragen { besetzt })
}

/// Den Anrufschlüssel für die Dazugeholten ablegen – beim ersten Mal für alle,
/// die schon dabei sind, mit: Von da an gilt er für den ganzen Anruf.
async fn schluessel_ablegen(
    tx: &mut sqlx::PgConnection,
    anruf: &mut AnrufZeile,
    ich: Uuid,
    personen: &[Uuid],
    einladung: &Einladung,
) -> AppResult<()> {
    if einladung.neuer_schluessel == anruf.eigener_schluessel {
        // Jemand anderes war schneller (oder das Gerät kennt den Stand nicht):
        // Es holt sich den geltenden Schlüssel und versucht es noch einmal.
        return Err(AppError::conflict(
            "Der Schlüssel dieses Anrufs hat sich gerade geändert – bitte noch einmal.",
        ));
    }
    let ohne_konto: Option<String> = sqlx::query_scalar(
        "select display_name from users u
          where id = any($1) and not exists (select 1 from e2e_konten k where k.user_id = u.id)
          order by display_name limit 1",
    )
    .bind(personen)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(name) = ohne_konto {
        return Err(AppError::bad_request(format!(
            "{name} hat noch keine Verschlüsselung eingerichtet und kann deshalb nicht in dieses verschlüsselte Gespräch."
        )));
    }
    let mut noetig: Vec<Uuid> = personen.to_vec();
    if einladung.neuer_schluessel {
        let dabei: Vec<Uuid> = sqlx::query_scalar(
            "select user_id from gruppenanruf_teilnehmer
              where anruf_id = $1 and verlassen_at is null and not entfernt",
        )
        .bind(anruf.id)
        .fetch_all(&mut *tx)
        .await?;
        noetig.extend(dabei);
        noetig.push(ich);
        if anruf.konferenz {
            // Beide aus dem Anruf zu zweit – sie ziehen gleich um.
            let mitglieder: Vec<Uuid> = sqlx::query_scalar(
                "select user_id from conversation_members where conversation_id = $1",
            )
            .bind(anruf.conversation_id)
            .fetch_all(&mut *tx)
            .await?;
            noetig.extend(mitglieder);
        }
    }
    let da: HashSet<Uuid> = einladung.schluessel.iter().map(|s| s.user_id).collect();
    if noetig.iter().any(|p| !da.contains(p)) {
        return Err(AppError::conflict(
            "Für jemanden im Gespräch fehlt der Schlüssel – bitte noch einmal.",
        ));
    }
    let empfaenger: Vec<Uuid> = einladung.schluessel.iter().map(|s| s.user_id).collect();
    let verpackt: Vec<&str> = einladung
        .schluessel
        .iter()
        .map(|s| s.verpackt.as_str())
        .collect();
    let signaturen: Vec<&str> = einladung
        .schluessel
        .iter()
        .map(|s| s.signatur.as_str())
        .collect();
    // Nur an Beteiligte; fremde Päckchen überschreibt niemand.
    sqlx::query(
        "insert into gruppenanruf_schluessel as s (anruf_id, user_id, verpackt, von_user_id, signatur)
         select distinct on (p.person) $1, p.person, p.verpackt, $5, p.signatur
           from unnest($2::uuid[], $3::text[], $4::text[]) as p(person, verpackt, signatur)
          where p.person = any($6)
             or exists (select 1 from conversation_members
                         where conversation_id = $7 and user_id = p.person)
          order by p.person
         on conflict (anruf_id, user_id) do update
            set verpackt = excluded.verpackt, von_user_id = excluded.von_user_id,
                signatur = excluded.signatur
          where $8 or s.user_id = any($6)",
    )
    .bind(anruf.id)
    .bind(&empfaenger)
    .bind(&verpackt)
    .bind(&signaturen)
    .bind(ich)
    .bind(personen)
    .bind(anruf.conversation_id)
    .bind(einladung.neuer_schluessel)
    .execute(&mut *tx)
    .await?;
    if !anruf.eigener_schluessel {
        sqlx::query("update gruppenanrufe set eigener_schluessel = true where id = $1")
            .bind(anruf.id)
            .execute(&mut *tx)
            .await?;
        anruf.eigener_schluessel = true;
    }
    Ok(())
}

/// Mein verpackter Schlüssel für diesen Anruf, samt den öffentlichen
/// Schlüsseln dessen, der ihn verpackt hat (für die Unterschrift).
pub async fn schluessel(state: &AppState, anruf_id: Uuid, ich: Uuid) -> AppResult<Value> {
    gruppenanrufe::fuer_beteiligte(state, anruf_id, ich).await?;
    let zeile: Option<(String, String, Uuid)> = sqlx::query_as(
        "select verpackt, signatur, von_user_id from gruppenanruf_schluessel
          where anruf_id = $1 and user_id = $2",
    )
    .bind(anruf_id)
    .bind(ich)
    .fetch_optional(&state.pool)
    .await?;
    let Some((verpackt, signatur, von)) = zeile else {
        return Err(AppError::not_found(
            "Für dich liegt kein Schlüssel zu diesem Anruf bereit.",
        ));
    };
    let konto: Option<SchluesselKonto> = sqlx::query_as(
        "select user_id, ecdh_public, ecdsa_public, fingerabdruck, geaendert_at
           from e2e_konten where user_id = $1",
    )
    .bind(von)
    .fetch_optional(&state.pool)
    .await?;
    Ok(json!({ "verpackt": verpackt, "signatur": signatur, "von": konto }))
}

/// Wer gerade im Gespräch ist oder gerufen wird.
async fn im_gespraech(state: &AppState, anruf_id: Uuid) -> AppResult<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "select user_id from gruppenanruf_teilnehmer
          where anruf_id = $1 and verlassen_at is null and not entfernt
         union
         select user_id from gruppenanruf_einladungen
          where anruf_id = $1 and persoenlich and status = 'klingelt' and klingelt_bis > now()",
    )
    .bind(anruf_id)
    .fetch_all(&state.pool)
    .await?)
}

/// `GET /gruppenanrufe/einladbar`: nur für die, die jemanden holen wollen –
/// Name und öffentlicher Schlüssel, nicht mehr.
pub async fn einladbare(state: &AppState, ich: Uuid, personen: &[Uuid]) -> AppResult<Value> {
    let liste = einladbar(state, ich, personen, &[]).await?;
    Ok(json!({ "items": liste }))
}

async fn ergebnis(state: &AppState, anruf: &AnrufZeile, besetzt: Vec<Uuid>) -> AppResult<Value> {
    let anruf = gruppenanrufe::zeile(state, anruf.id).await?;
    let dto = gruppenanrufe::dto(state, &anruf).await?;
    if anruf.beendet_at.is_none() {
        gruppenanrufe::melden(state, &anruf, Some(&dto)).await;
    }
    let mut namen = Vec::with_capacity(besetzt.len());
    for person in besetzt {
        namen.push(name_von(state, Some(person)).await);
    }
    Ok(json!({ "anruf": dto, "besetzt": namen }))
}

/// `POST /gruppenanrufe/{id}/einladen`: jemanden in einen laufenden Anruf
/// holen. Das dürfen Mitglieder des Chats, die gerade mittelefonieren.
pub async fn einladen(
    state: &AppState,
    anruf_id: Uuid,
    ich: Uuid,
    einladung: &Einladung,
) -> AppResult<Value> {
    let (anruf, rolle) = gruppenanrufe::fuer_beteiligte(state, anruf_id, ich).await?;
    if rolle == Rolle::Gast {
        return Err(AppError::forbidden(
            "Dazuholen kann nur, wer nicht selbst dazugeholt wurde.",
        ));
    }
    if state.config.livekit.is_none() {
        return Err(AppError::nicht_verfuegbar(NICHT_EINGERICHTET));
    }
    if anruf.beendet_at.is_some() {
        return Err(AppError::gone("Der Anruf ist vorbei."));
    }
    let mit = im_gespraech(state, anruf_id).await?;
    let personen = personen_pruefen(state, ich, einladung, &mit).await?;

    let mut tx = state.pool.begin().await?;
    let mut anruf = sqlx::query_as::<_, AnrufZeile>(
        "select * from gruppenanrufe where id = $1 and beendet_at is null for update",
    )
    .bind(anruf_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::gone("Der Anruf ist vorbei."))?;
    // Die beiden aus einem Anruf zu zweit dürfen auch, während sie umziehen.
    let darf: bool = sqlx::query_scalar(
        "select exists (select 1 from gruppenanruf_teilnehmer
                         where anruf_id = $1 and user_id = $2 and verlassen_at is null
                           and not entfernt)
             or exists (select 1 from anrufe
                         where konferenz_id = $1 and status = 'verbunden'
                           and (anrufer_id = $2 or angerufener_id = $2))",
    )
    .bind(anruf_id)
    .bind(ich)
    .fetch_one(&mut *tx)
    .await?;
    if !darf {
        return Err(AppError::forbidden("Du bist nicht (mehr) in diesem Anruf."));
    }
    let neu = eintragen(&mut tx, &mut anruf, ich, &personen, einladung).await?;
    tx.commit().await?;

    klingeln_starten(state, anruf_id).await;
    ergebnis(state, &anruf, neu.besetzt).await
}

/* ---------- Aus dem Anruf zu zweit -------------------------------------------- */

/**
 * `POST /anrufe/{id}/konferenz`: Aus einem Anruf zu zweit wird eine Konferenz.
 *
 * `konferenz_id` wählt das Gerät – die Unterschrift unter den verpackten
 * Schlüsseln nennt sie. Holen beide gleichzeitig jemanden dazu, entsteht EINE
 * Konferenz: Die zweite Anfrage wartet auf der gesperrten Zeile und trägt ihre
 * Personen in die der ersten ein.
 *
 * Der Anruf zu zweit bleibt „verbunden“, bis beide umgezogen sind.
 */
pub async fn aus_anruf(
    state: &AppState,
    anruf_id: Uuid,
    ich: Uuid,
    konferenz_id: Uuid,
    einladung: &Einladung,
) -> AppResult<Value> {
    let zeile = super::anrufe::fuer(state, anruf_id, ich).await?;
    if state.config.livekit.is_none() {
        return Err(AppError::nicht_verfuegbar(NICHT_EINGERICHTET));
    }
    if zeile.status != "verbunden" {
        return Err(AppError::gone("Der Anruf ist vorbei."));
    }
    let beide = zeile.beide();
    let mut ohne_uns = einladung.clone();
    ohne_uns.personen.retain(|p| !beide.contains(p));
    let personen = personen_pruefen(state, ich, &ohne_uns, &beide).await?;

    let mut tx = state.pool.begin().await?;
    let (status, bisher): (String, Option<Uuid>) =
        sqlx::query_as("select status, konferenz_id from anrufe where id = $1 for update")
            .bind(anruf_id)
            .fetch_one(&mut *tx)
            .await?;
    if status != "verbunden" {
        return Err(AppError::gone("Der Anruf ist vorbei."));
    }
    let laufend = sqlx::query_as::<_, AnrufZeile>(
        "select * from gruppenanrufe where id = $1 and beendet_at is null for update",
    )
    .bind(bisher)
    .fetch_optional(&mut *tx)
    .await?;
    let mut karte = None;
    let mut konferenz = match laufend {
        Some(laufend) => laufend,
        None => {
            let verschluesselt: bool = sqlx::query_scalar(
                "select exists (select 1 from e2e_chats where conversation_id = $1 and an)",
            )
            .bind(zeile.conversation_id)
            .fetch_one(&mut *tx)
            .await?;
            if verschluesselt && !einladung.neuer_schluessel {
                return Err(AppError::bad_request(
                    "Dieser Chat ist verschlüsselt – die Konferenz braucht einen eigenen Schlüssel. Bitte die App neu laden.",
                ));
            }
            let neu = sqlx::query_as::<_, AnrufZeile>(
                "insert into gruppenanrufe (id, conversation_id, gestartet_von, video, konferenz, raum)
                 values ($1, $2, $3, $4, true, $5)
                 on conflict do nothing
                 returning *",
            )
            .bind(konferenz_id)
            .bind(zeile.conversation_id)
            .bind(ich)
            .bind(zeile.video)
            .bind(gruppenanrufe::neuer_raum(konferenz_id))
            .fetch_optional(&mut *tx)
            .await?;
            let Some(mut neu) = neu else {
                return Err(AppError::conflict(
                    "In diesem Chat läuft schon eine Konferenz – tritt ihr bei.",
                ));
            };
            if verschluesselt {
                schluessel_ablegen(&mut tx, &mut neu, ich, &personen, einladung).await?;
            }
            sqlx::query("update anrufe set konferenz_id = $2 where id = $1")
                .bind(anruf_id)
                .bind(neu.id)
                .execute(&mut *tx)
                .await?;
            karte = Some(gruppenanrufe::karte_anlegen(&mut tx, &mut neu, ich).await?);
            neu
        }
    };
    // Die Schlüssel einer frischen Konferenz liegen schon.
    let rest = Einladung {
        neuer_schluessel: einladung.neuer_schluessel && karte.is_none(),
        ..einladung.clone()
    };
    let eingetragen = eintragen(&mut tx, &mut konferenz, ich, &personen, &rest).await?;
    if karte.is_some() && eingetragen.besetzt.len() == personen.len() {
        // Niemand, bei dem es klingeln könnte: Der Anruf zu zweit bleibt, wie
        // er ist (die Transaktion verfällt).
        return Err(AppError::conflict(if personen.len() == 1 {
            "Diese Person telefoniert gerade."
        } else {
            "Diese Personen telefonieren gerade."
        }));
    }
    let neu = karte.is_some();
    tx.commit().await?;

    if let Some(karte) = karte {
        if let Err(fehler) = ausliefern(state, karte).await {
            tracing::warn!(%fehler, "Konferenz: Karte festgeschrieben, Meldung gescheitert");
        }
    }
    if neu {
        // Beide Geräte ziehen um – von sich aus, der Anruf läuft weiter.
        state
            .hub
            .publish(
                beide,
                Event::new(
                    "anruf.konferenz",
                    json!({ "anrufId": anruf_id, "konferenzId": konferenz.id }),
                ),
            )
            .await;
    }
    klingeln_starten(state, konferenz.id).await;
    ergebnis(state, &konferenz, eingetragen.besetzt).await
}

/// `POST /anrufe/{id}/umgezogen`: Beide sind im neuen Raum, die direkte
/// Verbindung ist zu. Der Anruf zu zweit ist damit beendet. Wiederholbar.
pub async fn umgezogen(state: &AppState, anruf_id: Uuid, ich: Uuid) -> AppResult<()> {
    super::anrufe::fuer(state, anruf_id, ich).await?;
    let mit_konferenz: bool = sqlx::query_scalar(
        "select exists (select 1 from anrufe where id = $1 and konferenz_id is not null)",
    )
    .bind(anruf_id)
    .fetch_one(&state.pool)
    .await?;
    if mit_konferenz {
        super::anrufe::abschliessen(state, anruf_id, &["verbunden"], "beendet", "konferenz")
            .await?;
    }
    Ok(())
}

/// Anrufe zu zweit, deren beide Personen längst in der Konferenz sind, ohne
/// dass ein Gerät es gemeldet hätte: Sie gälten sonst weiter als „besetzt“.
pub(super) async fn umgezogene_abschliessen(state: &AppState) {
    let fertig: Vec<Uuid> = sqlx::query_scalar(
        "select a.id from anrufe a join gruppenanrufe g on g.id = a.konferenz_id
          where a.status = 'verbunden' and g.begonnen_at < now() - interval '1 minute'
            and 2 = (select count(*) from gruppenanruf_teilnehmer t
                      where t.anruf_id = g.id and t.user_id in (a.anrufer_id, a.angerufener_id)
                        and t.verlassen_at is null
                        and t.zuletzt_da > now() - interval '45 seconds'
                        and t.beigetreten_at < now() - interval '45 seconds')
          limit 100",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    for id in fertig {
        if let Err(fehler) =
            super::anrufe::abschliessen(state, id, &["verbunden"], "beendet", "konferenz").await
        {
            tracing::warn!(%fehler, anruf = %id, "Umgezogener Anruf nicht abgeschlossen");
        }
    }
}
