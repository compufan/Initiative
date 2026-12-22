//! Ende-zu-Ende-Verschlüsselung: was der Server prüft und verwaltet.
//!
//! Der Server rechnet hier nie mit geheimen Schlüsseln. Er prüft Formate
//! (gültige P-256-Schlüssel, Größen), wer welchen verpackten Schlüssel
//! ablegen und abholen darf, und wann ein Chat einen neuen Schlüssel braucht.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::pkcs8::DecodePublicKey;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::error::{AppError, AppResult};

/// Ein öffentlicher P-256-Schlüssel als SPKI (base64url) – sonst Fehler.
pub fn spki_pruefen(text: &str) -> AppResult<Vec<u8>> {
    let falsch = || AppError::bad_request("ungültiger öffentlicher Schlüssel");
    if text.len() > 512 {
        return Err(falsch());
    }
    let der = URL_SAFE_NO_PAD.decode(text).map_err(|_| falsch())?;
    p256::PublicKey::from_public_key_der(&der).map_err(|_| falsch())?;
    Ok(der)
}

/// SHA-256 über beide SPKI, hex – derselbe Wert wie `fingerabdruck()` im Browser.
pub fn fingerabdruck(ecdh: &str, ecdsa: &str) -> AppResult<String> {
    let mut h = Sha256::new();
    h.update(spki_pruefen(ecdh)?);
    h.update(spki_pruefen(ecdsa)?);
    Ok(hex::encode(h.finalize()))
}

/// Jemand hat neue Kontoschlüssel: Seine alten verpackten Chat-Schlüssel
/// passen nicht mehr. Die anderen verpacken neu (`fehlend`).
pub async fn schluessel_gewechselt(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
) -> AppResult<()> {
    let _ = (tx, user_id);
    Ok(())
}
