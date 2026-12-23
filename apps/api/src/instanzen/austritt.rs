//! Beitritt mit Code, Austritt aus einer Instanz und das Löschen eines
//! Kontos über alle Instanzen.
//!
//! # Der Umzug der Anmeldung
//!
//! Passwort, Passkeys und zweiter Faktor liegen in der Heimat des Kontos
//! (siehe `super::konten`). Wird jemand aus seiner Heimat entfernt, ist aber
//! noch woanders Mitglied, ziehen sie in die zuletzt benutzte andere Instanz
//! um – in derselben Transaktion, die die Heimat umträgt. Die Sitzungen
//! (Geräte) ziehen nicht mit: Sie gehören zur alten Heimat und enden mit dem
//! Profil dort; man meldet sich einmal neu an.

use uuid::Uuid;

use super::konten::{self, Profilvorschlag};
use super::schema_fuer;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/**
 * Einer Instanz mit einem ihrer Codes beitreten: Profil anlegen (Vorschlag
 * aus der bisherigen Instanz), Mitgliedschaft eintragen, eine Verwendung des
 * Codes verbrauchen. Ist der Code inzwischen verbraucht, wird alles wieder
 * zurückgenommen.
 */
pub async fn beitreten_mit_code(
    ziel: &AppState,
    konto: Uuid,
    profil: &Profilvorschlag,
    code: &str,
) -> AppResult<()> {
    konten::beitreten(ziel, konto, Some(profil), false).await?;
    let aus_umgebung = ziel
        .config
        .invite_codes
        .iter()
        .any(|c| c.trim().to_uppercase() == code);
    if aus_umgebung {
        return Ok(());
    }
    let mut tx = ziel.pool.begin().await?;
    if crate::modules::auth::redeem_invite_code(&mut tx, code, konto).await? {
        tx.commit().await?;
        return Ok(());
    }
    drop(tx);
    // Zwischen Prüfen und Einlösen verbraucht: das frische Profil zurück.
    let mut tx = ziel.pool.begin().await?;
    sqlx::query("delete from users where id = $1")
        .bind(konto)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from konten.mitglieder where konto_id = $1 and instanz_id = $2")
        .bind(konto)
        .bind(ziel.instanz.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Err(AppError::bad_request(
        "Dieser Einladungscode ist ungültig oder abgelaufen.",
    ))
}

/// Die anderen Instanzen eines Kontos, zuletzt benutzte zuerst.
async fn andere_instanzen(state: &AppState, konto: Uuid) -> AppResult<Vec<i32>> {
    Ok(sqlx::query_scalar(
        "select instanz_id from konten.mitglieder
          where konto_id = $1 and instanz_id <> $2
          order by zuletzt_at desc nulls last, instanz_id",
    )
    .bind(konto)
    .bind(state.instanz.id)
    .fetch_all(&state.pool)
    .await?)
}

/// Passwort, Passkeys und zweiten Faktor von `alt` nach `neu` tragen und
/// das Verzeichnis umstellen – alles oder nichts.
pub(crate) async fn anmeldung_umziehen(
    state: &AppState,
    konto: Uuid,
    alt: i32,
    neu: i32,
) -> AppResult<()> {
    // Bezeichner nur aus Zahlen gebaut – sicher zum Einsetzen.
    let (alt, neu_schema) = (schema_fuer(alt), schema_fuer(neu));
    let mut tx = state.pool.begin().await?;
    sqlx::query(&format!(
        "update {neu_schema}.users n
            set password_hash = a.password_hash,
                passwort_code_hinweis = a.passwort_code_hinweis,
                updated_at = now()
           from {alt}.users a
          where n.id = a.id and a.id = $1"
    ))
    .bind(konto)
    .execute(&mut *tx)
    .await?;
    for tabelle in ["passkeys", "zweiter_faktor", "zweiter_faktor_ersatzcodes"] {
        sqlx::query(&format!(
            "insert into {neu_schema}.{tabelle} select * from {alt}.{tabelle} where user_id = $1
             on conflict do nothing"
        ))
        .bind(konto)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("update konten.konten set heimat = $2 where id = $1")
        .bind(konto)
        .bind(neu)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    tracing::info!(%konto, von = %alt, nach = %neu_schema, "Anmeldung umgezogen");
    Ok(())
}

/**
 * Ein Konto aus DIESER Instanz entfernen (Admin: „Mitglied entfernen“).
 * Ohne Schalter: genau das bisherige Löschen. Mit Schalter bleibt das Konto
 * bestehen, wenn es noch woanders Mitglied ist – seine Anmeldung zieht bei
 * Bedarf um; sonst verschwindet es auch aus dem Verzeichnis.
 */
pub async fn aus_instanz_entfernen(state: &AppState, konto: Uuid) -> AppResult<()> {
    if !state.instanzen.an {
        return crate::services::conversations::konto_loeschen(state, konto).await;
    }
    let heimat = konten::heimat_von(state, konto).await?;
    let andere = andere_instanzen(state, konto).await?;
    if heimat == state.instanz.id {
        if let Some(neu) = andere.first() {
            anmeldung_umziehen(state, konto, heimat, *neu).await?;
        }
    }
    crate::services::conversations::konto_loeschen(state, konto).await?;
    sqlx::query("delete from konten.mitglieder where konto_id = $1 and instanz_id = $2")
        .bind(konto)
        .bind(state.instanz.id)
        .execute(&state.pool)
        .await?;
    if andere.is_empty() {
        verzeichnis_loeschen(state, konto).await?;
    }
    Ok(())
}

/**
 * Das eigene Konto ganz löschen (Art. 17 DSGVO) – in jeder Instanz, in der
 * es ein Profil hat, und im Verzeichnis. Die Instanz der Anfrage hat der
 * Aufrufer schon gelöscht; hier folgen die übrigen.
 */
pub async fn ueberall_loeschen(state: &AppState, konto: Uuid) -> AppResult<()> {
    if !state.instanzen.an {
        return Ok(());
    }
    for id in andere_instanzen(state, konto).await? {
        match state.instanzen.zustand(id).await {
            Ok(dort) => crate::services::conversations::konto_loeschen(&dort, konto).await?,
            Err(fehler) => {
                tracing::warn!(%fehler, %konto, instanz = id, "Profil dort nicht gelöscht");
            }
        }
    }
    verzeichnis_loeschen(state, konto).await
}

async fn verzeichnis_loeschen(state: &AppState, konto: Uuid) -> AppResult<()> {
    let mut tx = state.pool.begin().await?;
    sqlx::query("delete from konten.globale_admins where konto_id = $1")
        .bind(konto)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from konten.konten where id = $1")
        .bind(konto)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Für „Konto löschen“: der Passwort-Hash aus der Heimat (in einer anderen
/// Instanz steht dort nur `!konto`).
pub async fn passwort_hash(state: &AppState, konto: Uuid) -> AppResult<String> {
    let heimat = state.heimat(konto).await?;
    sqlx::query_scalar("select password_hash from users where id = $1")
        .bind(konto)
        .fetch_optional(&heimat.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Konto nicht gefunden"))
}
