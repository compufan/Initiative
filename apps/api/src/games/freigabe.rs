//! Welche Spiele eine Instanz anbietet (`migrations/0115_spiele_freigabe.sql`).
//!
//! Eine ausdrückliche Liste von Spiel-Schlüsseln je Instanz – nie „alle“. Was
//! nicht darin steht, ist aus: Eine neue Instanz bietet nichts an, und ein
//! neu hinzugekommenes Spiel muss in jeder Instanz eigens eingeschaltet
//! werden. Die Tabelle liegt im Schema der Instanz; der Vorrat des Zustands
//! (`state.pool`) sieht also nur die eigene.
//!
//! Ausgeschaltet heisst: keine neue Partie, kein Beitritt, kein Zug, keine
//! Revanche, kein „Bierjunge“, keine Statistik. Laufende Partien bleiben
//! liegen (aufgeben geht weiter) – wieder eingeschaltet, geht es dort weiter.

use std::collections::HashSet;

use sqlx::PgPool;
use uuid::Uuid;

use super::{get_game, list_games};
use crate::error::{AppError, AppResult};

/// Die eingeschalteten Spiele dieser Instanz, in der Reihenfolge des Katalogs.
/// Unbekannte Schlüssel (ein Spiel, das es nicht mehr gibt) fallen heraus.
pub async fn eingeschaltet(pool: &PgPool) -> AppResult<Vec<&'static str>> {
    let liste: Vec<String> = sqlx::query_scalar("select spiel from spiele_freigabe")
        .fetch_all(pool)
        .await?;
    let liste: HashSet<String> = liste.into_iter().collect();
    Ok(list_games()
        .iter()
        .map(|spiel| spiel.key())
        .filter(|key| liste.contains(*key))
        .collect())
}

/// Ist dieses Spiel hier eingeschaltet?
pub async fn ist_an<'e>(db: impl sqlx::PgExecutor<'e>, spiel: &str) -> AppResult<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        "select exists(select 1 from spiele_freigabe where spiel = $1)",
    )
    .bind(spiel)
    .fetch_one(db)
    .await?)
}

/// Die Antwort, wenn jemand ein ausgeschaltetes Spiel anfasst.
pub fn aus_fehler(spiel: &str) -> AppError {
    let name = get_game(spiel).map(|s| s.name()).unwrap_or("Dieses Spiel");
    AppError::mit_code(
        axum::http::StatusCode::FORBIDDEN,
        "spiel_aus",
        format!("„{name}“ ist in dieser Gemeinschaft ausgeschaltet. Ein Admin kann es unter Verwaltung → „Spiele dieser Instanz“ einschalten."),
    )
}

/// Fehler, wenn das Spiel hier aus ist.
pub async fn pruefen(pool: &PgPool, spiel: &str) -> AppResult<()> {
    if ist_an(pool, spiel).await? {
        Ok(())
    } else {
        Err(aus_fehler(spiel))
    }
}

/// Die Liste ersetzen. Gibt zurück, was ein- und was ausgeschaltet wurde.
/// Unbekannte Schlüssel lehnt sie ab – sonst stünde ein Tippfehler als
/// „eingeschaltet“ in der Tabelle und schaltete ein späteres Spiel gleichen
/// Namens ungefragt ein.
pub async fn setzen(
    pool: &PgPool,
    spiele: &[String],
    von: Uuid,
) -> AppResult<(Vec<String>, Vec<String>)> {
    let mut neu: Vec<String> = Vec::new();
    for spiel in spiele {
        if get_game(spiel).is_none() {
            return Err(AppError::bad_request(format!("Unbekanntes Spiel: {spiel}")));
        }
        if !neu.contains(spiel) {
            neu.push(spiel.clone());
        }
    }
    let mut tx = pool.begin().await?;
    let weg: Vec<String> = sqlx::query_scalar(
        "delete from spiele_freigabe where not (spiel = any($1)) returning spiel",
    )
    .bind(&neu)
    .fetch_all(&mut *tx)
    .await?;
    let dazu: Vec<String> = sqlx::query_scalar(
        "insert into spiele_freigabe (spiel, von)
         select unnest($1::text[]), $2
         on conflict (spiel) do nothing
         returning spiel",
    )
    .bind(&neu)
    .bind(von)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((dazu, weg))
}
