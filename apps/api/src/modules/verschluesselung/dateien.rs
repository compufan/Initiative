//! Einzelne Dateien Ende-zu-Ende verschlüsseln (Stufe 3, Rest).
//!
//! Ablauf, wenn eine Klartext-Datei verschlüsselt werden soll (in eine
//! verschlüsselte Sammlung gelegt, in einen verschlüsselten Chat gestellt
//! oder einzeln eingeschaltet):
//!
//!  1. Der Server vermerkt die Familie als `ausstehend` (oder das Gerät
//!     macht es gleich selbst).
//!  2. Ein berechtigtes Gerät (`e2e_darf_verschluesseln`: Besitzer, oder bei
//!     Modus B/C wer die verschlüsselte Sammlung sieht) lädt die Datei,
//!     verschlüsselt sie EINMAL mit einem neuen Dateischlüssel und lädt das
//!     Ergebnis als undurchsichtige Datei hoch.
//!  3. `tauschen`: Der Server hängt alle Fassungen der Familie auf das neue
//!     Objekt um und wirft das alte weg – in einer Transaktion. Dazu kommen
//!     die Päckchen: je verschlüsselter Sammlung eines (Sammlungsschlüssel)
//!     und je Person mit Zugriff eines (Kontoschlüssel).
//!
//! Wer später Zugriff bekommt (neues Chat-Mitglied, Freigabe), bekommt sein
//! Päckchen von einem Gerät, das den Schlüssel hat, sobald eines online ist
//! (`aufgaben` → `fehlend`). Bis dahin zeigt die App „Schlüssel wird noch
//! übertragen“. Das Objekt selbst bekommt nur, wer es sehen darf – dieselbe
//! Regel wie für Klartext (`darf_anhang_sehen`).

use std::collections::{BTreeSet, HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::KontoDto;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::services::attachments::unsichtbare;
use crate::services::verschluesselung::dateien::{
    self as dienst, DirektPaeckchen, FehlendesPaeckchen, SammlungsPaeckchen,
};
use crate::services::verschluesselung::konflikt;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/e2e/dateien/aufgaben", get(aufgaben))
        .route(
            "/e2e/dateien/schluessel",
            get(schluessel_lesen).post(schluessel_nachreichen),
        )
        .route("/e2e/dateien/{id}", get(lesen))
        .route("/e2e/dateien/{id}/anfordern", post(anfordern))
        .route("/e2e/dateien/{id}/tauschen", post(tauschen))
        .route("/e2e/dateien/{id}/anmelden", post(anmelden))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SammlungsStand {
    collection_id: Uuid,
    epoche: i32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DateiE2e {
    attachment_id: Uuid,
    wurzel_id: Uuid,
    besitzer_id: Option<Uuid>,
    /// `null` (Klartext), `ausstehend` oder `verschluesselt`.
    zustand: Option<String>,
    darf_verschluesseln: bool,
    /// Warum nicht (öffentliche Bilder lassen sich nicht verschlüsseln).
    grund: Option<String>,
    /// Verschlüsselte Sammlungen mit der Datei, die ich sehe – je eines Päckchen.
    sammlungen: Vec<SammlungsStand>,
    /// Wer die Datei sehen darf und Schlüssel hat – je eines Päckchen.
    empfaenger: Vec<KontoDto>,
    /// Die Datei selbst (Klartext-Angaben, solange sie nicht verschlüsselt ist).
    anhang: crate::dto::AttachmentDto,
}

/// Familie und Besitzer eines sichtbaren Anhangs – sonst 404.
async fn sichtbar(state: &AppState, id: Uuid, ich: Uuid) -> AppResult<(Uuid, Option<Uuid>)> {
    let zeile: Option<(Option<Uuid>, Option<Uuid>, bool)> = sqlx::query_as(
        "select wurzel_id, besitzer_id, darf_anhang_sehen(id, $2) from attachments where id = $1",
    )
    .bind(id)
    .bind(ich)
    .fetch_optional(&state.pool)
    .await?;
    match zeile {
        Some((wurzel, besitzer, true)) => Ok((wurzel.unwrap_or(id), besitzer)),
        _ => Err(AppError::not_found("Datei nicht gefunden")),
    }
}

/// Öffentlich sichtbare Bilder (Profil-, Gruppenbild, Sticker) bleiben Klartext:
/// Sie sieht jeder, verschlüsseln schützte nichts und bräche die Anzeige.
async fn oeffentlich(state: &AppState, wurzel: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (
           select 1 from attachments f
            where f.wurzel_id = $1
              and (exists (select 1 from users u where u.avatar_attachment_id = f.id)
                   or exists (select 1 from conversations c where c.avatar_attachment_id = f.id)
                   or exists (select 1 from stickers s
                               where f.id in (s.attachment_id, s.ton_attachment_id))))",
    )
    .bind(wurzel)
    .fetch_one(&state.pool)
    .await?)
}

async fn verschluesselte_sammlungen(
    state: &AppState,
    wurzel: Uuid,
    ich: Uuid,
) -> AppResult<Vec<SammlungsStand>> {
    Ok(sqlx::query_as::<_, SammlungsStand>(
        "select distinct s.collection_id, s.epoche
           from attachments f
           join collection_items i on i.attachment_id = f.id and i.deleted_at is null
           join e2e_sammlungen s on s.collection_id = i.collection_id and s.an
          where f.wurzel_id = $1
            and s.collection_id in (select sichtbare_sammlungen($2))
          order by s.collection_id",
    )
    .bind(wurzel)
    .bind(ich)
    .fetch_all(&state.pool)
    .await?)
}

async fn lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<DateiE2e>> {
    let (wurzel, besitzer) = sichtbar(&state, id, user.id()).await?;
    let zustand = dienst::zustand(&state.pool, wurzel).await?;
    let oeffentlich = oeffentlich(&state, wurzel).await?;
    let darf: bool = sqlx::query_scalar("select e2e_darf_verschluesseln($1, $2)")
        .bind(id)
        .bind(user.id())
        .fetch_one(&state.pool)
        .await?;
    // Der Kreis wird nur gerechnet, wenn er gebraucht wird (er ist teuer).
    let empfaenger = if darf && !oeffentlich {
        let kreis = crate::services::zugriff::wer_sieht_anhang(&state.pool, id).await?;
        let personen: Vec<Uuid> = kreis.leihen.iter().map(|l| l.person).collect();
        sqlx::query_as::<_, KontoDto>(
            "select k.user_id, k.ecdh_public, k.ecdsa_public, k.fingerabdruck, k.geaendert_at
               from e2e_konten k where k.user_id = any($1) order by k.user_id",
        )
        .bind(&personen)
        .fetch_all(&state.pool)
        .await?
    } else {
        Vec::new()
    };
    let zeile =
        sqlx::query_as::<_, crate::db::AttachmentRow>("select * from attachments where id = $1")
            .bind(id)
            .fetch_one(&state.pool)
            .await?;
    Ok(Json(DateiE2e {
        anhang: crate::services::attachments::to_attachment_dto(&zeile, &state.config),
        attachment_id: id,
        wurzel_id: wurzel,
        besitzer_id: besitzer,
        zustand,
        darf_verschluesseln: darf && !oeffentlich,
        grund: if oeffentlich {
            Some(
                "Profil-, Gruppenbilder und Sticker sieht jeder – sie bleiben unverschlüsselt"
                    .into(),
            )
        } else if !darf {
            Some("Nur wer die Datei hochgeladen hat, kann sie verschlüsseln".into())
        } else {
            None
        },
        sammlungen: verschluesselte_sammlungen(&state, wurzel, user.id()).await?,
        empfaenger,
    }))
}

/// Einzelne Datei einschalten: nur der Besitzer.
async fn anfordern(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let (wurzel, besitzer) = sichtbar(&state, id, user.id()).await?;
    if besitzer != Some(user.id()) {
        return Err(AppError::forbidden(
            "Nur wer die Datei hochgeladen hat, kann sie verschlüsseln",
        ));
    }
    if oeffentlich(&state, wurzel).await? {
        return Err(AppError::bad_request(
            "Profil-, Gruppenbilder und Sticker bleiben unverschlüsselt",
        ));
    }
    sqlx::query(
        "insert into e2e_dateien (wurzel_id, zustand, angefordert_von)
         values ($1, 'ausstehend', $2)
         on conflict (wurzel_id) do nothing",
    )
    .bind(wurzel)
    .bind(user.id())
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tauschen {
    neu: Uuid,
    schluessel: Vec<DirektPaeckchen>,
    #[serde(default)]
    sammlungen: Vec<SammlungsPaeckchen>,
}

/// Päckchen prüfen und ablegen: eines für mich selbst ist Pflicht, und je
/// verschlüsselter Sammlung, die ich sehe und in der die Datei liegt, eines.
async fn paeckchen_ablegen(
    state: &AppState,
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    wurzel: Uuid,
    ich: Uuid,
    schluessel: &[DirektPaeckchen],
    sammlungen: &[SammlungsPaeckchen],
) -> AppResult<()> {
    if schluessel.len() > 2000 || sammlungen.len() > 200 {
        return Err(AppError::bad_request("Zu viele Schlüssel auf einmal"));
    }
    // Tresordateien (Migration 0116) haben nur den Tresorschlüssel – ein
    // Kontopäckchen ginge am Schloss vorbei.
    let im_tresor: bool = sqlx::query_scalar("select datei_im_tresor($1)")
        .bind(wurzel)
        .fetch_one(&mut **tx)
        .await?;
    if !im_tresor && !schluessel.iter().any(|s| s.user_id == ich) {
        return Err(AppError::bad_request("Dein eigener Dateischlüssel fehlt"));
    }
    let soll: BTreeSet<Uuid> = verschluesselte_sammlungen(state, wurzel, ich)
        .await?
        .into_iter()
        .map(|s| s.collection_id)
        .collect();
    let ist: BTreeSet<Uuid> = sammlungen.iter().map(|s| s.collection_id).collect();
    if ist.len() != sammlungen.len() || !soll.is_subset(&ist) || !ist.is_subset(&soll) {
        return Err(konflikt(
            "e2e_sammlungen",
            "Die verschlüsselten Sammlungen der Datei haben sich geändert – bitte neu laden",
        ));
    }
    for s in schluessel {
        dienst::direkt_ablegen(tx, wurzel, s, ich).await?;
    }
    for p in sammlungen {
        dienst::sammlungs_paeckchen_ablegen(tx, wurzel, p, ich).await?;
    }
    Ok(())
}

async fn tauschen(
    State(state): State<AppState>,
    user: AuthUser,
    geraet: crate::auth::AktuelleSitzung,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Tauschen>,
) -> AppResult<StatusCode> {
    let (wurzel, _) = sichtbar(&state, id, user.id()).await?;
    let darf: bool = sqlx::query_scalar("select e2e_darf_verschluesseln($1, $2)")
        .bind(id)
        .bind(user.id())
        .fetch_one(&state.pool)
        .await?;
    if !darf || oeffentlich(&state, wurzel).await? {
        return Err(AppError::forbidden(
            "Diese Datei darfst du nicht verschlüsseln",
        ));
    }
    let mut tx = state.pool.begin().await?;
    let zustand: Option<String> =
        sqlx::query_scalar("select zustand from e2e_dateien where wurzel_id = $1 for update")
            .bind(wurzel)
            .fetch_optional(&mut *tx)
            .await?;
    if zustand.as_deref() == Some("verschluesselt") {
        return Err(konflikt("e2e_schon", "Die Datei ist schon verschlüsselt"));
    }
    dienst::tauschen(&mut tx, wurzel, eingabe.neu, user.id()).await?;
    paeckchen_ablegen(
        &state,
        &mut tx,
        wurzel,
        user.id(),
        &eingabe.schluessel,
        &eingabe.sammlungen,
    )
    .await?;
    // Den Inhalt für die Suche erfasst das Gerät, das verschlüsselt hat.
    crate::services::inhalt::geraet::vormerken(&mut tx, id, user.id(), geraet.sitzung).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anmelden {
    schluessel: Vec<DirektPaeckchen>,
    #[serde(default)]
    sammlungen: Vec<SammlungsPaeckchen>,
}

/// Eine schon auf dem Gerät verschlüsselte, eigene Datei anmelden (Hochladen
/// direkt in eine verschlüsselte Sammlung) – ohne Klartext beim Server.
async fn anmelden(
    State(state): State<AppState>,
    user: AuthUser,
    geraet: crate::auth::AktuelleSitzung,
    Path(id): Path<Uuid>,
    Json(eingabe): Json<Anmelden>,
) -> AppResult<StatusCode> {
    let (wurzel, besitzer) = sichtbar(&state, id, user.id()).await?;
    let undurchsichtig: bool = sqlx::query_scalar(
        "select not exists (select 1 from attachments f where f.wurzel_id = $1
                             and (f.mime <> 'application/octet-stream'
                                  or f.file_name is distinct from 'verschluesselt.bin'
                                  or f.preview_data_url is not null))",
    )
    .bind(wurzel)
    .fetch_one(&state.pool)
    .await?;
    if besitzer != Some(user.id()) || !undurchsichtig {
        return Err(AppError::forbidden(
            "Diese Datei lässt sich so nicht anmelden",
        ));
    }
    let mut tx = state.pool.begin().await?;
    let neu = sqlx::query(
        // `ausstehend` kann schon dastehen: Das Ablegen in der verschlüsselten
        // Sammlung kam vor dem Anmelden. Die Datei ist ja nachweislich
        // undurchsichtig (oben geprüft).
        "insert into e2e_dateien (wurzel_id, zustand) values ($1, 'verschluesselt')
         on conflict (wurzel_id) do update set zustand = 'verschluesselt', seit = now()
          where e2e_dateien.zustand = 'ausstehend'",
    )
    .bind(wurzel)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if neu == 0 {
        return Err(konflikt("e2e_schon", "Die Datei ist schon angemeldet"));
    }
    paeckchen_ablegen(
        &state,
        &mut tx,
        wurzel,
        user.id(),
        &eingabe.schluessel,
        &eingabe.sammlungen,
    )
    .await?;
    // Den Inhalt für die Suche erfasst das Gerät, das verschlüsselt hat.
    crate::services::inhalt::geraet::vormerken(&mut tx, id, user.id(), geraet.sitzung).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct IdsQuery {
    ids: String,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Direkt {
    verpackt: String,
    von_user_id: Uuid,
    signatur: String,
    von_ecdsa_public: Option<String>,
}

#[derive(sqlx::FromRow)]
struct DirektZeile {
    wurzel_id: Uuid,
    #[sqlx(flatten)]
    direkt: Direkt,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SammlungsPaket {
    collection_id: Uuid,
    epoche: i32,
    verpackt: String,
}

#[derive(sqlx::FromRow)]
struct SammlungsZeile {
    wurzel_id: Uuid,
    #[sqlx(flatten)]
    paket: SammlungsPaket,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DateiSchluessel {
    attachment_id: Uuid,
    wurzel_id: Uuid,
    direkt: Option<Direkt>,
    sammlungen: Vec<SammlungsPaket>,
}

/// Die Wege zum Schlüssel verschlüsselter Dateien – nur für Dateien, die man
/// sehen darf, und nur Sammlungspäckchen aus Sammlungen, die man sieht.
async fn schluessel_lesen(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<IdsQuery>,
) -> AppResult<Json<Vec<DateiSchluessel>>> {
    let ids: Vec<Uuid> = query
        .ids
        .split(',')
        .filter_map(|s| Uuid::parse_str(s.trim()).ok())
        .take(200)
        .collect();
    let verborgen: HashSet<Uuid> = unsichtbare(&state.pool, &ids, user.id()).await?;
    let ids: Vec<Uuid> = ids
        .into_iter()
        .filter(|id| !verborgen.contains(id))
        .collect();
    if ids.is_empty() {
        return Ok(Json(Vec::new()));
    }
    // Gebündelt statt je Kennung drei Abfragen (bis zu 600 für eine Seite
    // einer Sammlung, `sichtbare_sammlungen` jedes Mal neu gerechnet).
    let familien: HashMap<Uuid, Uuid> = sqlx::query_as::<_, (Uuid, Uuid)>(
        "select a.id, a.wurzel_id from attachments a
           join e2e_dateien d on d.wurzel_id = a.wurzel_id and d.zustand = 'verschluesselt'
          where a.id = any($1)",
    )
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .collect();
    let wurzeln: Vec<Uuid> = familien
        .values()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let direkt: HashMap<Uuid, Direkt> = sqlx::query_as::<_, DirektZeile>(
        "select s.wurzel_id, s.verpackt, s.von_user_id, s.signatur,
                k.ecdsa_public as von_ecdsa_public
           from e2e_datei_schluessel s left join e2e_konten k on k.user_id = s.von_user_id
          where s.wurzel_id = any($1) and s.user_id = $2",
    )
    .bind(&wurzeln)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|z| (z.wurzel_id, z.direkt))
    .collect();
    let mut sammlungen: HashMap<Uuid, Vec<SammlungsPaket>> = HashMap::new();
    for z in sqlx::query_as::<_, SammlungsZeile>(
        "select sd.wurzel_id, sd.collection_id, sd.epoche, sd.verpackt
           from e2e_sammlung_dateien sd
          where sd.wurzel_id = any($1)
            and sd.collection_id in (select sichtbare_sammlungen($2))
          order by sd.collection_id",
    )
    .bind(&wurzeln)
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?
    {
        sammlungen.entry(z.wurzel_id).or_default().push(z.paket);
    }
    let raus = ids
        .into_iter()
        .filter_map(|id| {
            let wurzel = *familien.get(&id)?;
            Some(DateiSchluessel {
                attachment_id: id,
                wurzel_id: wurzel,
                direkt: direkt.get(&wurzel).cloned(),
                sammlungen: sammlungen.get(&wurzel).cloned().unwrap_or_default(),
            })
        })
        .collect();
    Ok(Json(raus))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Ausstehend {
    attachment_id: Uuid,
    wurzel_id: Uuid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Aufgaben {
    /// Dateien, die dieses Gerät verschlüsseln soll (Besitzer zuerst).
    ausstehend: Vec<Ausstehend>,
    /// Päckchen, die andere noch brauchen und die ich verpacken kann.
    fehlend: Vec<FehlendesPaeckchen>,
}

async fn aufgaben(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Aufgaben>> {
    let ausstehend = sqlx::query_as::<_, Ausstehend>(
        "select x.attachment_id, x.wurzel_id from (
           select distinct on (f.wurzel_id) f.id as attachment_id, f.wurzel_id,
                  f.besitzer_id = $1 as eigen
             from e2e_dateien d
             join attachments f on f.wurzel_id = d.wurzel_id and f.status = 'ready'
            where d.zustand = 'ausstehend'
              and (f.besitzer_id = $1
                   or exists (select 1 from attachments g
                                join collection_items i on i.attachment_id = g.id and i.deleted_at is null
                                join e2e_sammlungen s on s.collection_id = i.collection_id and s.an
                               where g.wurzel_id = f.wurzel_id
                                 and i.collection_id in (select sichtbare_sammlungen($1))))
            order by f.wurzel_id, (f.besitzer_id = $1) desc, f.created_at
         ) x
         where e2e_darf_verschluesseln(x.attachment_id, $1)
         order by x.eigen desc
         limit 10",
    )
    .bind(user.id())
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(Aufgaben {
        ausstehend,
        fehlend: dienst::datei_fehlend(&state.pool, user.id()).await?,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Nachgereicht {
    wurzel_id: Uuid,
    #[serde(flatten)]
    paeckchen: DirektPaeckchen,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Nachreichen {
    schluessel: Vec<Nachgereicht>,
}

/// Päckchen nachreichen – nur, was [`dienst::datei_fehlend`] für mich nennt.
async fn schluessel_nachreichen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(eingabe): Json<Nachreichen>,
) -> AppResult<StatusCode> {
    if eingabe.schluessel.len() > 200 {
        return Err(AppError::bad_request("Zu viele Schlüssel auf einmal"));
    }
    let offen: BTreeSet<(Uuid, Uuid)> = dienst::datei_fehlend(&state.pool, user.id())
        .await?
        .into_iter()
        .map(|f| (f.wurzel_id, f.user_id))
        .collect();
    let mut tx = state.pool.begin().await?;
    for s in &eingabe.schluessel {
        if !offen.contains(&(s.wurzel_id, s.paeckchen.user_id)) {
            return Err(AppError::forbidden(
                "Dieser Schlüssel darf nicht weitergegeben werden",
            ));
        }
        dienst::direkt_ablegen(&mut tx, s.wurzel_id, &s.paeckchen, user.id()).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
