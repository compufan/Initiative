//! Der Tresor (Migration 0116): eine feste, immer verschlüsselte Sammlung je
//! Person – nicht teilbar, nie durchsuchbar, auf Wunsch mit eigenem Schloss.
//!
//! # Schlüssel
//!
//! Der Tresorschlüssel ist der Schlüssel der einzigen Epoche der Sammlung
//! (dieselben Päckchen wie jede verschlüsselte Sammlung). Wo er liegt:
//!
//!  * ohne Schloss: für das Konto verpackt (`e2e_sammlung_schluessel`) – wie
//!    jeder Sammlungsschlüssel;
//!  * mit Schloss: NUR in Hüllen hier – Passwort (PBKDF2, Salz und Runden
//!    liegen dabei), je Passkey (WebAuthn-PRF) und auf Wunsch mit dem
//!    Wiederherstellungsschlüssel. Das Kontopäckchen ist dann weg, die
//!    Datenbank nimmt auch keines an.
//!
//! Der Server sieht nur Hüllen. Jede herausgegebene Hülle zählt als Versuch
//! ([`VERSUCHE_JE_MINUTE`]) – mehr Rateversuche bekommt man nicht.
//!
//! # Verwaltung
//!
//! Admins der Instanz können einen Tresor mit Begründung sperren (kein Hoch-
//! und Herunterladen, kein Öffnen) oder löschen, und eine Grenze je Person
//! setzen. Hineinsehen können sie nie; die Person erfährt es per Mail und
//! Mitteilung, und das Protokoll (`tresor_protokoll`) hält es fest.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::{AdminUser, AuthUser};
use crate::dto::PushPayload;
use crate::error::{AppError, AppResult};
use crate::modules::verschluesselung::blob_pruefen;
use crate::services::permissions::{require_item, Level};
use crate::state::AppState;

pub const ART_TRESOR: &str = crate::services::sammlungsinhalt::ART_TRESOR;
/// So viele Hüllen gibt der Server je Person und Minute heraus.
pub const VERSUCHE_JE_MINUTE: i64 = 5;
/// Mindestens so viele PBKDF2-Runden (OWASP 2023 für HMAC-SHA256).
pub const PBKDF2_MIN: i32 = 600_000;
const PBKDF2_MAX: i32 = 10_000_000;
const PASSKEYS_MAX: usize = 10;

pub const GESPERRT: &str =
    "Dein Tresor ist von der Verwaltung gesperrt – Öffnen, Hoch- und Herunterladen gehen gerade nicht.";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/tresor-sammlung", get(stand))
        .route("/tresor-sammlung/einrichten", post(einrichten))
        .route("/tresor-sammlung/schloss", put(schloss_setzen))
        .route("/tresor-sammlung/oeffnen", post(oeffnen))
        .route("/tresor-sammlung/einstellungen", put(einstellungen))
        .route("/collections/{id}/items/{item_id}/ersetzen", post(ersetzen))
        .route("/admin/tresore", get(admin_liste))
        .route("/admin/tresore/grenze", put(admin_grenze))
        .route("/admin/tresore/{user_id}/{aktion}", post(admin_aktion))
}

/// Die Tresorsammlung dieser Person – legt sie (und ihre Zeile) an, falls sie fehlt.
pub async fn sammlung(pool: &PgPool, user_id: Uuid) -> AppResult<Uuid> {
    sqlx::query(
        "insert into collections (id, name, member_level, created_by, art)
         values ($2, 'Tresor', 'none', $1, 'tresor')
         on conflict (created_by) where art = 'tresor' and deleted_at is null do nothing",
    )
    .bind(user_id)
    .bind(Uuid::now_v7())
    .execute(pool)
    .await?;
    let id: Uuid = sqlx::query_scalar(
        "select id from collections where art = 'tresor' and created_by = $1 and deleted_at is null",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await?;
    sqlx::query(
        "insert into tresor_sammlungen (user_id, collection_id) values ($1, $2)
         on conflict (user_id) do update set collection_id = excluded.collection_id
          where tresor_sammlungen.collection_id is distinct from excluded.collection_id",
    )
    .bind(user_id)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(id)
}

/// Nach dem Herausnehmen aus dem Tresor: Die Datei liegt sonst nirgends –
/// weg damit (die Bytes gehen über `storage_muell`).
pub async fn nach_entfernen(pool: &PgPool, item_id: Uuid) -> AppResult<()> {
    sqlx::query(
        "delete from attachments a
          using collection_items i, collections c, attachments f
          where i.id = $1 and c.id = i.collection_id and c.art = 'tresor'
            and f.id = i.attachment_id and a.wurzel_id = f.wurzel_id and a.im_tresor",
    )
    .bind(item_id)
    .execute(pool)
    .await?;
    Ok(())
}

/* ---------- Stand ---------------------------------------------------------- */

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct PasskeyDto {
    id: Uuid,
    name: String,
    credential_id: String,
    erstellt_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct GesperrtDto {
    seit: DateTime<Utc>,
    grund: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TresorStand {
    collection_id: Uuid,
    eingerichtet: bool,
    /// Passwort oder Passkey – dann liegt der Schlüssel nur hinter dem Schloss.
    schloss: bool,
    passwort: bool,
    passkeys: Vec<PasskeyDto>,
    wiederherstellung: bool,
    /// Der Wiederherstellungsschlüssel wurde seither erneuert – die Hülle
    /// passt zum alten.
    wiederherstellung_veraltet: bool,
    auto_sperre_min: i32,
    belegt_bytes: i64,
    anzahl: i64,
    hoechstens_bytes: Option<i64>,
    gesperrt: Option<GesperrtDto>,
}

#[derive(sqlx::FromRow)]
struct Zeile {
    eingerichtet_at: Option<DateTime<Utc>>,
    pw_huelle: Option<String>,
    wh_huelle: Option<String>,
    wh_veraltet: bool,
    auto_sperre_min: i32,
    gesperrt_at: Option<DateTime<Utc>>,
    gesperrt_grund: Option<String>,
}

async fn stand_laden(pool: &PgPool, ich: Uuid) -> AppResult<TresorStand> {
    let collection_id = sammlung(pool, ich).await?;
    let z = sqlx::query_as::<_, Zeile>(
        "select t.eingerichtet_at, t.pw_huelle, t.wh_huelle,
                (t.wh_huelle is not null
                 and t.wh_sicherung is distinct from
                     (select encode(sha256(convert_to(k.sicherung, 'UTF8')), 'hex')
                        from e2e_konten k where k.user_id = t.user_id)) as wh_veraltet,
                t.auto_sperre_min, t.gesperrt_at, t.gesperrt_grund
           from tresor_sammlungen t where t.user_id = $1",
    )
    .bind(ich)
    .fetch_one(pool)
    .await?;
    let passkeys = sqlx::query_as::<_, PasskeyDto>(
        "select id, name, credential_id, erstellt_at from tresor_passkeys
          where user_id = $1 order by erstellt_at",
    )
    .bind(ich)
    .fetch_all(pool)
    .await?;
    let (belegt_bytes, anzahl): (i64, i64) = sqlx::query_as(
        "select coalesce(sum(size), 0)::bigint, count(*) from attachments
          where besitzer_id = $1 and im_tresor",
    )
    .bind(ich)
    .fetch_one(pool)
    .await?;
    let hoechstens_bytes: Option<i64> =
        sqlx::query_scalar("select hoechstens_bytes from tresor_grenze where id")
            .fetch_optional(pool)
            .await?
            .flatten();
    Ok(TresorStand {
        collection_id,
        eingerichtet: z.eingerichtet_at.is_some(),
        schloss: z.pw_huelle.is_some() || !passkeys.is_empty(),
        passwort: z.pw_huelle.is_some(),
        passkeys,
        wiederherstellung: z.wh_huelle.is_some(),
        wiederherstellung_veraltet: z.wh_veraltet,
        auto_sperre_min: z.auto_sperre_min,
        belegt_bytes,
        anzahl,
        hoechstens_bytes,
        gesperrt: z.gesperrt_at.map(|seit| GesperrtDto {
            seit,
            grund: z.gesperrt_grund.unwrap_or_default(),
        }),
    })
}

async fn stand(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<TresorStand>> {
    Ok(Json(stand_laden(&state.pool, user.id()).await?))
}

/* ---------- Einrichten und Schloss ------------------------------------------ */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KontoHuelle {
    verpackt: String,
    signatur: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasswortHuelle {
    salz: String,
    iterationen: i32,
    huelle: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WiederherstellungsHuelle {
    huelle: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PasskeyHuelle {
    credential_id: String,
    prf_salz: String,
    huelle: String,
    name: String,
}

/// Änderungen am Schloss: Was nicht genannt ist, bleibt. Ohne Schloss am
/// Ende muss `konto` dabei sein (der Schlüssel fürs Konto verpackt), mit
/// Schloss darf es nicht.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SchlossEingabe {
    konto: Option<KontoHuelle>,
    /// Neues Passwort (ersetzt ein altes).
    passwort: Option<PasswortHuelle>,
    #[serde(default)]
    passwort_entfernen: bool,
    wiederherstellung: Option<WiederherstellungsHuelle>,
    #[serde(default)]
    wiederherstellung_entfernen: bool,
    /// Neue Passkeys.
    #[serde(default)]
    passkeys: Vec<PasskeyHuelle>,
    #[serde(default)]
    passkeys_entfernen: Vec<String>,
}

fn salz_pruefen(feld: &'static str, wert: &str) -> AppResult<()> {
    blob_pruefen(feld, wert)?;
    if !(16..=128).contains(&wert.len()) {
        return Err(AppError::bad_request("ungültiges Salz"));
    }
    Ok(())
}

/// Form prüfen – ob das Ergebnis zusammenpasst, sagt [`schloss_schreiben`].
fn schloss_pruefen(e: &SchlossEingabe) -> AppResult<()> {
    if e.passkeys.len() > PASSKEYS_MAX || e.passkeys_entfernen.len() > PASSKEYS_MAX {
        return Err(AppError::bad_request("Zu viele Passkeys"));
    }
    if let Some(k) = &e.konto {
        blob_pruefen("verpackt", &k.verpackt)?;
        blob_pruefen("signatur", &k.signatur)?;
    }
    if let Some(p) = &e.passwort {
        salz_pruefen("salz", &p.salz)?;
        blob_pruefen("huelle", &p.huelle)?;
        if !(PBKDF2_MIN..=PBKDF2_MAX).contains(&p.iterationen) {
            return Err(AppError::bad_request(format!(
                "Mindestens {PBKDF2_MIN} Runden"
            )));
        }
    }
    if let Some(w) = &e.wiederherstellung {
        blob_pruefen("huelle", &w.huelle)?;
    }
    for p in &e.passkeys {
        blob_pruefen("credentialId", &p.credential_id)?;
        salz_pruefen("prfSalz", &p.prf_salz)?;
        blob_pruefen("huelle", &p.huelle)?;
        let name = p.name.trim();
        if name.is_empty() || name.chars().count() > 60 {
            return Err(AppError::bad_request("Der Passkey braucht einen Namen"));
        }
    }
    Ok(())
}

async fn gesperrt_pruefen(pool: &PgPool, ich: Uuid) -> AppResult<()> {
    let gesperrt: bool = sqlx::query_scalar(
        "select exists (select 1 from tresor_sammlungen where user_id = $1 and gesperrt_at is not null)",
    )
    .bind(ich)
    .fetch_one(pool)
    .await?;
    if gesperrt {
        return Err(AppError::forbidden(GESPERRT));
    }
    Ok(())
}

/// Schloss schreiben (in einer offenen Transaktion): erst Hüllen, dann das
/// Kontopäckchen – mit Schloss nimmt die Datenbank keines an.
async fn schloss_schreiben(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    ich: Uuid,
    sammlung: Uuid,
    e: &SchlossEingabe,
) -> AppResult<()> {
    if let Some(p) = &e.passwort {
        sqlx::query(
            "update tresor_sammlungen set pw_salz = $2, pw_iterationen = $3, pw_huelle = $4,
                    geaendert_at = now()
              where user_id = $1",
        )
        .bind(ich)
        .bind(&p.salz)
        .bind(p.iterationen)
        .bind(&p.huelle)
        .execute(&mut **tx)
        .await?;
    } else if e.passwort_entfernen {
        sqlx::query(
            "update tresor_sammlungen set pw_salz = null, pw_iterationen = null, pw_huelle = null,
                    geaendert_at = now()
              where user_id = $1",
        )
        .bind(ich)
        .execute(&mut **tx)
        .await?;
    }
    if !e.passkeys_entfernen.is_empty() {
        sqlx::query("delete from tresor_passkeys where user_id = $1 and credential_id = any($2)")
            .bind(ich)
            .bind(&e.passkeys_entfernen)
            .execute(&mut **tx)
            .await?;
    }
    for p in &e.passkeys {
        sqlx::query(
            "insert into tresor_passkeys (id, user_id, credential_id, prf_salz, huelle, name)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (user_id, credential_id) do update
               set prf_salz = excluded.prf_salz, huelle = excluded.huelle, name = excluded.name",
        )
        .bind(Uuid::now_v7())
        .bind(ich)
        .bind(&p.credential_id)
        .bind(&p.prf_salz)
        .bind(&p.huelle)
        .bind(p.name.trim())
        .execute(&mut **tx)
        .await?;
    }
    let (zu, passkeys): (bool, i64) = sqlx::query_as(
        "select t.pw_huelle is not null,
                (select count(*) from tresor_passkeys p where p.user_id = t.user_id)
           from tresor_sammlungen t where t.user_id = $1",
    )
    .bind(ich)
    .fetch_one(&mut **tx)
    .await?;
    let zu = zu || passkeys > 0;
    if passkeys > PASSKEYS_MAX as i64 {
        return Err(AppError::bad_request("Zu viele Passkeys"));
    }
    if zu && e.konto.is_some() {
        return Err(AppError::bad_request(
            "Mit Schloss liegt der Tresorschlüssel nicht beim Konto",
        ));
    }
    if !zu && e.konto.is_none() {
        return Err(AppError::bad_request("Der Tresorschlüssel fehlt"));
    }
    if !zu && e.wiederherstellung.is_some() {
        return Err(AppError::bad_request(
            "Ohne Schloss holt ihn ohnehin das Konto zurück",
        ));
    }
    if let Some(w) = &e.wiederherstellung {
        sqlx::query(
            "update tresor_sammlungen set wh_huelle = $2,
                    wh_sicherung = (select encode(sha256(convert_to(k.sicherung, 'UTF8')), 'hex')
                                      from e2e_konten k where k.user_id = $1)
              where user_id = $1",
        )
        .bind(ich)
        .bind(&w.huelle)
        .execute(&mut **tx)
        .await?;
    } else if e.wiederherstellung_entfernen || !zu {
        sqlx::query(
            "update tresor_sammlungen set wh_huelle = null, wh_sicherung = null where user_id = $1",
        )
        .bind(ich)
        .execute(&mut **tx)
        .await?;
    }
    if zu {
        sqlx::query("delete from e2e_sammlung_schluessel where collection_id = $1")
            .bind(sammlung)
            .execute(&mut **tx)
            .await?;
    } else if let Some(k) = &e.konto {
        sqlx::query("delete from e2e_sammlung_schluessel where collection_id = $1")
            .bind(sammlung)
            .execute(&mut **tx)
            .await?;
        sqlx::query(
            "insert into e2e_sammlung_schluessel
               (collection_id, epoche, user_id, verpackt, von_user_id, signatur)
             values ($1, 1, $2, $3, $2, $4)",
        )
        .bind(sammlung)
        .bind(ich)
        .bind(&k.verpackt)
        .bind(&k.signatur)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn hat_konto(pool: &PgPool, ich: Uuid) -> AppResult<()> {
    let da: bool =
        sqlx::query_scalar("select exists (select 1 from e2e_konten where user_id = $1)")
            .bind(ich)
            .fetch_one(pool)
            .await?;
    if !da {
        return Err(AppError::mit_code(
            StatusCode::CONFLICT,
            "e2e_fehlt",
            "Richte zuerst die Ende-zu-Ende-Verschlüsselung ein (Einstellungen → Verschlüsselung).",
        ));
    }
    Ok(())
}

async fn einrichten(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<SchlossEingabe>,
) -> AppResult<Json<TresorStand>> {
    let ich = user.id();
    schloss_pruefen(&e)?;
    hat_konto(&state.pool, ich).await?;
    gesperrt_pruefen(&state.pool, ich).await?;
    let id = sammlung(&state.pool, ich).await?;
    let mut tx = state.pool.begin().await?;
    let schon: Option<Option<DateTime<Utc>>> = sqlx::query_scalar(
        "select eingerichtet_at from tresor_sammlungen where user_id = $1 for update",
    )
    .bind(ich)
    .fetch_optional(&mut *tx)
    .await?;
    let epoche_da: bool =
        sqlx::query_scalar("select exists (select 1 from e2e_sammlungen where collection_id = $1)")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if schon.flatten().is_some() || epoche_da {
        return Err(AppError::conflict("Der Tresor ist schon eingerichtet"));
    }
    sqlx::query(
        "insert into e2e_sammlung_epochen (collection_id, epoche, von_user_id, kreis)
         values ($1, 1, $2, array[$2]::uuid[])",
    )
    .bind(id)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into e2e_sammlungen (collection_id, an, epoche, geaendert_von)
         values ($1, true, 1, $2)",
    )
    .bind(id)
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    schloss_schreiben(&mut tx, ich, id, &e).await?;
    sqlx::query("update tresor_sammlungen set eingerichtet_at = now() where user_id = $1")
        .bind(ich)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(stand_laden(&state.pool, ich).await?))
}

async fn schloss_setzen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<SchlossEingabe>,
) -> AppResult<Json<TresorStand>> {
    let ich = user.id();
    schloss_pruefen(&e)?;
    gesperrt_pruefen(&state.pool, ich).await?;
    let id = sammlung(&state.pool, ich).await?;
    let mut tx = state.pool.begin().await?;
    let eingerichtet: Option<DateTime<Utc>> = sqlx::query_scalar(
        "select eingerichtet_at from tresor_sammlungen where user_id = $1 for update",
    )
    .bind(ich)
    .fetch_one(&mut *tx)
    .await?;
    if eingerichtet.is_none() {
        return Err(AppError::conflict("Der Tresor ist noch nicht eingerichtet"));
    }
    schloss_schreiben(&mut tx, ich, id, &e).await?;
    tx.commit().await?;
    Ok(Json(stand_laden(&state.pool, ich).await?))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OeffnenEingabe {
    /// `passwort`, `passkey` oder `wiederherstellung`.
    art: String,
    credential_id: Option<String>,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Huelle {
    huelle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    salz: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    iterationen: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prf_salz: Option<String>,
}

/**
 * Eine Hülle herausgeben – das ist ein Versuch. Mehr als
 * [`VERSUCHE_JE_MINUTE`] je Minute gibt es nicht, egal welche Art.
 */
async fn oeffnen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<OeffnenEingabe>,
) -> AppResult<Json<Huelle>> {
    let ich = user.id();
    gesperrt_pruefen(&state.pool, ich).await?;
    let mut tx = state.pool.begin().await?;
    // Ein Versuch nach dem anderen je Person – sonst zählten zwei
    // gleichzeitige Anfragen beide die alte Zahl.
    sqlx::query("select 1 from tresor_sammlungen where user_id = $1 for update")
        .bind(ich)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "delete from tresor_abrufe where user_id = $1 and zeit < now() - interval '1 hour'",
    )
    .bind(ich)
    .execute(&mut *tx)
    .await?;
    let zuletzt: i64 = sqlx::query_scalar(
        "select count(*) from tresor_abrufe where user_id = $1 and zeit > now() - interval '1 minute'",
    )
    .bind(ich)
    .fetch_one(&mut *tx)
    .await?;
    if zuletzt >= VERSUCHE_JE_MINUTE {
        return Err(AppError::too_many(
            "Zu viele Versuche – warte eine Minute und versuch es dann noch einmal.",
        ));
    }
    sqlx::query("insert into tresor_abrufe (user_id) values ($1)")
        .bind(ich)
        .execute(&mut *tx)
        .await?;
    let huelle = match e.art.as_str() {
        "passwort" => sqlx::query_as::<_, (Option<String>, Option<String>, Option<i32>)>(
            "select pw_huelle, pw_salz, pw_iterationen from tresor_sammlungen where user_id = $1",
        )
        .bind(ich)
        .fetch_optional(&mut *tx)
        .await?
        .and_then(|(h, s, i)| {
            Some(Huelle {
                huelle: h?,
                salz: s,
                iterationen: i,
                prf_salz: None,
            })
        }),
        "wiederherstellung" => sqlx::query_scalar::<_, Option<String>>(
            "select wh_huelle from tresor_sammlungen where user_id = $1",
        )
        .bind(ich)
        .fetch_optional(&mut *tx)
        .await?
        .flatten()
        .map(|huelle| Huelle {
            huelle,
            ..Huelle::default()
        }),
        "passkey" => {
            let id = e
                .credential_id
                .as_deref()
                .ok_or_else(|| AppError::bad_request("Welcher Passkey?"))?;
            sqlx::query_as::<_, (String, String)>(
                "select huelle, prf_salz from tresor_passkeys where user_id = $1 and credential_id = $2",
            )
            .bind(ich)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .map(|(huelle, prf_salz)| Huelle {
                huelle,
                prf_salz: Some(prf_salz),
                ..Huelle::default()
            })
        }
        _ => return Err(AppError::bad_request("Unbekannte Art")),
    };
    // Auch der vergebliche Versuch zählt – erst dann bestätigen.
    tx.commit().await?;
    huelle
        .map(Json)
        .ok_or_else(|| AppError::not_found("Dieses Schloss gibt es an deinem Tresor nicht"))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EinstellungenEingabe {
    auto_sperre_min: i32,
}

async fn einstellungen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(e): Json<EinstellungenEingabe>,
) -> AppResult<Json<TresorStand>> {
    if !(1..=60).contains(&e.auto_sperre_min) {
        return Err(AppError::bad_request("Zwischen 1 und 60 Minuten"));
    }
    sammlung(&state.pool, user.id()).await?;
    sqlx::query("update tresor_sammlungen set auto_sperre_min = $2 where user_id = $1")
        .bind(user.id())
        .bind(e.auto_sperre_min)
        .execute(&state.pool)
        .await?;
    Ok(Json(stand_laden(&state.pool, user.id()).await?))
}

/* ---------- Inhalt ersetzen (Notizen) --------------------------------------- */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ErsetzenEingabe {
    attachment_id: Uuid,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    note: Option<String>,
}

/**
 * Neue Fassung einer eigenen Notiz: Der Eintrag zeigt danach auf die neue
 * Datei, die alte verschwindet (sofern sie sonst nirgends liegt). Nur wem
 * beide Dateien gehören, und nur eine frisch hochgeladene, noch nirgends
 * liegende neue Datei. In verschlüsselten Sammlungen meldet das Gerät die
 * neue Datei danach wie gewohnt an (`/e2e/dateien/{id}/anmelden`).
 */
async fn ersetzen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
    Json(e): Json<ErsetzenEingabe>,
) -> AppResult<StatusCode> {
    let ich = user.id();
    require_item(&state.pool, item_id, ich, Level::Edit).await?;
    let alt: Option<(Uuid, Option<Uuid>, String)> = sqlx::query_as(
        "select a.id, a.besitzer_id, c.art from collection_items i
           join attachments a on a.id = i.attachment_id
           join collections c on c.id = i.collection_id
          where i.id = $1 and i.collection_id = $2 and i.deleted_at is null",
    )
    .bind(item_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((alt_id, alt_besitzer, art)) = alt else {
        return Err(AppError::not_found("Eintrag nicht gefunden"));
    };
    if alt_besitzer != Some(ich) {
        return Err(AppError::forbidden(
            "Nur wer die Notiz angelegt hat, kann sie ändern.",
        ));
    }
    if art == "chat" || art == "eigene" || art == "bearbeitet" {
        return Err(AppError::forbidden(crate::services::sammlungsinhalt::FEST));
    }
    let neu_frei: bool = sqlx::query_scalar(
        "select exists (select 1 from attachments a
                         where a.id = $1 and a.besitzer_id = $2 and a.uploader_id = $2
                           and a.status = 'ready' and a.message_id is null and a.quelle_id is null
                           and not exists (select 1 from collection_items i where i.attachment_id = a.id)
                           and not exists (select 1 from event_attachments ea where ea.attachment_id = a.id))",
    )
    .bind(e.attachment_id)
    .bind(ich)
    .fetch_one(&state.pool)
    .await?;
    if !neu_frei {
        return Err(AppError::bad_request(
            "Die neue Fassung muss eine eigene, frisch hochgeladene Datei sein",
        ));
    }
    let titel = e
        .title
        .map(|t| t.trim().chars().take(200).collect::<String>());
    let notiz = e.note.map(|n| n.chars().take(2000).collect::<String>());
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "update collection_items set attachment_id = $2,
                title = case when $3 then $4 else title end,
                note = case when $5 then $6 else note end,
                updated_at = now()
          where id = $1",
    )
    .bind(item_id)
    .bind(e.attachment_id)
    .bind(titel.is_some())
    .bind(titel.filter(|t| !t.is_empty()))
    .bind(notiz.is_some())
    .bind(notiz.filter(|n| !n.trim().is_empty()))
    .execute(&mut *tx)
    .await?;
    // Die alte Fassung, wenn sie sonst nirgends liegt.
    sqlx::query(
        "delete from attachments a
          where a.id = $1 and a.message_id is null
            and not exists (select 1 from collection_items i where i.attachment_id = a.id)
            and not exists (select 1 from event_attachments ea where ea.attachment_id = a.id)
            and not exists (select 1 from attachments f where f.wurzel_id = a.wurzel_id and f.id <> a.id)",
    )
    .bind(alt_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Verwaltung ------------------------------------------------------ */

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AdminZeile {
    user_id: Uuid,
    name: String,
    eingerichtet: bool,
    belegt_bytes: i64,
    anzahl: i64,
    gesperrt_at: Option<DateTime<Utc>>,
    gesperrt_grund: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdminListe {
    hoechstens_bytes: Option<i64>,
    tresore: Vec<AdminZeile>,
}

/// Wer einen Tresor hat, wie viel darin liegt, ob er gesperrt ist – keine
/// Dateinamen, kein Inhalt (den kennt der Server ohnehin nicht).
async fn admin_liste(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<AdminListe>> {
    let tresore = sqlx::query_as::<_, AdminZeile>(
        "select t.user_id, coalesce(u.display_name, '') as name,
                t.eingerichtet_at is not null as eingerichtet,
                coalesce(sum(a.size), 0)::bigint as belegt_bytes, count(a.id) as anzahl,
                t.gesperrt_at, t.gesperrt_grund
           from tresor_sammlungen t
           join users u on u.id = t.user_id
           left join attachments a on a.besitzer_id = t.user_id and a.im_tresor
          where t.eingerichtet_at is not null or t.gesperrt_at is not null
          group by t.user_id, u.display_name, t.eingerichtet_at, t.gesperrt_at, t.gesperrt_grund
          order by u.display_name",
    )
    .fetch_all(&state.pool)
    .await?;
    let hoechstens_bytes: Option<i64> =
        sqlx::query_scalar("select hoechstens_bytes from tresor_grenze where id")
            .fetch_optional(&state.pool)
            .await?
            .flatten();
    Ok(Json(AdminListe {
        hoechstens_bytes,
        tresore,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrenzeEingabe {
    /// `null`: unbegrenzt.
    hoechstens_bytes: Option<i64>,
}

async fn admin_grenze(
    State(state): State<AppState>,
    admin: AdminUser,
    Json(e): Json<GrenzeEingabe>,
) -> AppResult<Json<AdminListe>> {
    if e.hoechstens_bytes.is_some_and(|b| b <= 0) {
        return Err(AppError::bad_request("Die Grenze muss größer als 0 sein"));
    }
    match e.hoechstens_bytes {
        Some(b) => {
            sqlx::query(
                "insert into tresor_grenze (id, hoechstens_bytes, geaendert_von) values (true, $1, $2)
                 on conflict (id) do update set hoechstens_bytes = excluded.hoechstens_bytes,
                   geaendert_von = excluded.geaendert_von, geaendert_at = now()",
            )
            .bind(b)
            .bind(admin.id())
            .execute(&state.pool)
            .await?;
        }
        None => {
            sqlx::query("delete from tresor_grenze")
                .execute(&state.pool)
                .await?;
        }
    }
    sqlx::query(
        "insert into tresor_protokoll (id, user_id, aktion, grund, von) values ($1, null, 'grenze', $2, $3)",
    )
    .bind(Uuid::now_v7())
    .bind(
        e.hoechstens_bytes
            .map(|b| format!("{b} Bytes"))
            .unwrap_or_else(|| "unbegrenzt".into()),
    )
    .bind(admin.id())
    .execute(&state.pool)
    .await?;
    admin_liste(State(state), admin).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrundEingabe {
    grund: String,
}

/**
 * Sperren, Entsperren, Löschen – immer mit Begründung, immer im Protokoll,
 * und die Person erfährt es (Mail, Mitteilung).
 */
async fn admin_aktion(
    State(state): State<AppState>,
    admin: AdminUser,
    Path((user_id, aktion)): Path<(Uuid, String)>,
    Json(e): Json<GrundEingabe>,
) -> AppResult<Json<AdminListe>> {
    let grund = e.grund.trim().to_string();
    if grund.chars().count() < 5 || grund.chars().count() > 500 {
        return Err(AppError::bad_request(
            "Bitte eine Begründung angeben (5 bis 500 Zeichen)",
        ));
    }
    let da: bool = sqlx::query_scalar("select exists (select 1 from users where id = $1)")
        .bind(user_id)
        .fetch_one(&state.pool)
        .await?;
    if !da {
        return Err(AppError::not_found("Person nicht gefunden"));
    }
    let id = sammlung(&state.pool, user_id).await?;
    let (eintrag, satz) = match aktion.as_str() {
        "sperren" => {
            sqlx::query(
                "update tresor_sammlungen set gesperrt_at = now(), gesperrt_grund = $2, gesperrt_von = $3
                  where user_id = $1",
            )
            .bind(user_id)
            .bind(&grund)
            .bind(admin.id())
            .execute(&state.pool)
            .await?;
            ("gesperrt", "gesperrt")
        }
        "entsperren" => {
            sqlx::query(
                "update tresor_sammlungen set gesperrt_at = null, gesperrt_grund = null, gesperrt_von = null
                  where user_id = $1",
            )
            .bind(user_id)
            .execute(&state.pool)
            .await?;
            ("entsperrt", "wieder freigegeben")
        }
        "loeschen" => {
            let mut tx = state.pool.begin().await?;
            sqlx::query("delete from attachments where besitzer_id = $1 and im_tresor")
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("delete from collection_items where collection_id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("delete from e2e_sammlung_epochen where collection_id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("delete from e2e_sammlungen where collection_id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("delete from tresor_passkeys where user_id = $1")
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "update tresor_sammlungen set eingerichtet_at = null, pw_salz = null,
                        pw_iterationen = null, pw_huelle = null, wh_huelle = null,
                        wh_sicherung = null, geaendert_at = now()
                  where user_id = $1",
            )
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            ("geloescht", "gelöscht")
        }
        _ => return Err(AppError::not_found("Unbekannte Aktion")),
    };
    sqlx::query(
        "insert into tresor_protokoll (id, user_id, aktion, grund, von) values ($1, $2, $3, $4, $5)",
    )
    .bind(Uuid::now_v7())
    .bind(user_id)
    .bind(eintrag)
    .bind(&grund)
    .bind(admin.id())
    .execute(&state.pool)
    .await?;
    let instanz = &state.instanz;
    crate::instanzen::loeschen::protokoll(
        &state.pool,
        (instanz.id, &instanz.slug, &instanz.name),
        &format!("tresor_{eintrag}"),
        Some(admin.id()),
        json!({ "person": user_id, "grund": grund }),
    )
    .await;
    // Bescheid geben – Mail (falls bestätigte Adresse) und Mitteilung.
    if let Ok(mut conn) = state.pool.acquire().await {
        if let Err(fehler) = crate::mail::arten::an_konto(
            &mut conn,
            &state.config.mail,
            user_id,
            "tresor_verwaltung",
            json!({ "aktion": satz, "grund": grund, "pfad": "/tresor" }),
            None,
        )
        .await
        {
            tracing::warn!(error = %fehler, "Tresor-Mail ging nicht hinaus");
        }
    }
    crate::services::notify::notify_users(
        &state,
        &[user_id],
        &PushPayload {
            title: "Dein Tresor".into(),
            body: format!("Die Verwaltung hat deinen Tresor {satz}. Grund: {grund}"),
            tag: Some("tresor".into()),
            url: "/tresor".into(),
            conversation_id: None,
            message_id: None,
            kind: "tresor".into(),
        },
    )
    .await;
    state
        .hub
        .publish(
            vec![user_id],
            crate::realtime::Event::new("tresor.verwaltung", json!({ "aktion": eintrag })),
        )
        .await;
    admin_liste(State(state), admin).await
}
