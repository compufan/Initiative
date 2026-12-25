//! Protokoll eines Anrufs: einen Satz genauer mitschreiben als das Handy.
//!
//! Das Gerät schreibt immer selbst mit. Haben ALLE im Anruf ausdrücklich
//! zugestimmt, schickt es den Ton des EIGENEN Satzes zusätzlich hierher; der
//! Inhaltsdienst wandelt ihn um, und der Text geht nur an dieses Gerät zurück.
//! Von dort geht er über die Leitung des Anrufs ins Protokoll.
//!
//! Der Ton liegt nur im Arbeitsspeicher, für die Dauer der Anfrage. Er kommt
//! weder in die Datenbank noch in eine Datei oder ins Log – der Text ebenso.
//! Bei verschlüsselten Anrufen und Chats sagt der Server Nein: Dort soll er
//! nichts hören können, auch wenn ein Gerät es wollte.

use std::time::Duration;

use bytes::Bytes;
use serde::Deserialize;
use uuid::Uuid;

use super::{antwort, DienstFehler, HTTP};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Die Sprachen des Modells (`COHERE_SPRACHEN` in `deploy/inhalt/ton.py`).
pub const SPRACHEN: [&str; 14] = [
    "ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh",
];
/// 45 Sekunden, 16 kHz, 16 Bit, mono – wie `SATZ_HOECHSTENS_S` im Dienst.
pub const HOECHSTENS_BYTES: usize = 45 * 16_000 * 2;
/// Danach steht im Protokoll eben der Text vom Gerät.
const FRIST: Duration = Duration::from_secs(60);

/// Ist die Person JETZT in diesem Anruf – und darf der Server mithören?
async fn erlaubt(state: &AppState, anruf: Uuid, person: Uuid) -> AppResult<bool> {
    let offen: Option<bool> = sqlx::query_scalar(
        "select not exists (select 1 from e2e_chats e
                             where e.conversation_id = a.conversation_id and e.an)
           from anrufe a
          where a.id = $1 and a.status = 'verbunden'
            and $2 in (a.anrufer_id, a.angerufener_id)
         union all
         select g.e2e_epoche is null and not g.eigener_schluessel
                and not exists (select 1 from e2e_chats e
                                 where e.conversation_id = g.conversation_id and e.an)
           from gruppenanrufe g
           join gruppenanruf_teilnehmer t on t.anruf_id = g.id and t.user_id = $2
          where g.id = $1 and g.beendet_at is null
            and t.verlassen_at is null and not t.entfernt",
    )
    .bind(anruf)
    .bind(person)
    .fetch_optional(&state.pool)
    .await?;
    // Ob es den Anruf gibt, geht Unbeteiligte nichts an.
    offen.ok_or_else(|| AppError::not_found("Anruf nicht gefunden"))
}

/// Kann der Server in diesem Anruf helfen? Danach richtet sich, wonach gefragt
/// wird, bevor ein Protokoll beginnt.
pub async fn moeglich(state: &AppState, anruf: Uuid, person: Uuid) -> AppResult<bool> {
    Ok(erlaubt(state, anruf, person).await? && !state.config.inhalt_url.is_empty())
}

#[derive(Deserialize)]
struct Antwort {
    text: String,
}

pub async fn satz(state: &AppState, anruf: Uuid, person: Uuid, ton: Bytes) -> AppResult<String> {
    if !erlaubt(state, anruf, person).await? {
        return Err(AppError::forbidden(
            "Dieser Anruf ist verschlüsselt – der Server schreibt hier nicht mit",
        ));
    }
    let url = &state.config.inhalt_url;
    let weg = || AppError::nicht_verfuegbar("Der Server schreibt gerade nicht mit");
    if url.is_empty() {
        return Err(weg());
    }
    let ergebnis = antwort::<Antwort>(
        HTTP.post(format!("{url}/mitschreiben"))
            .timeout(FRIST)
            .body(ton),
    )
    .await;
    match ergebnis {
        Ok(a) => Ok(a.text),
        Err(DienstFehler::Datei(_)) => Err(AppError::bad_request("Dieser Ton ist nicht lesbar")),
        Err(fehler) => {
            tracing::warn!(?fehler, "Anruf-Protokoll: Dienst schreibt nicht mit");
            Err(weg())
        }
    }
}
