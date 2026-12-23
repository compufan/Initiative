//! Der Versanddienst: holt fällige Mails aus `mail_ausgang` und schickt sie ab.
//!
//! Im Stil der anderen Dienste (`services::messages::geplant`):
//!
//! * **Beanspruchen in einer Anweisung** (`for update skip locked`, Status
//!   `offen` → `sendet`): Zwei Instanzen nehmen nie dieselbe Zeile.
//! * **Kein Doppelversand**: Nach Erfolg springt die Zeile auf `gesendet` und
//!   wird nie wieder angefasst. Nur eine Zeile, die nach [`HAENGT_NACH`] noch
//!   auf `sendet` steht (Absturz mitten im Versand), wird erneut versucht –
//!   bei einem Absturz genau zwischen Annahme durch Brevo und dem Festschreiben
//!   kann sie dann zweimal ankommen. Eine Mail zu viel ist hier das kleinere
//!   Übel als ein verlorener Reset-Link.
//! * **Wiederholung mit Backoff**: 1, 2, 4 … Minuten, höchstens eine Stunde,
//!   nach [`MAX_VERSUCHE`] aufgegeben. Eine Absage, die sich durch Warten
//!   nicht ändert (400: die Mail selbst ist falsch), beendet sofort.
//! * **Token erst hier**: Der Klartext des Links entsteht beim Versand und
//!   ersetzt den Hash am Token (siehe `mail::token_anlegen`). Ist der Token
//!   inzwischen verbraucht, abgelaufen oder von einem neueren abgelöst, wird
//!   die Mail verworfen – ein toter Link hilft niemandem.
//! * **Nichts Persönliches im Log**: Empfänger nur maskiert, nie Betreff oder
//!   Inhalt.

use std::sync::LazyLock;
use std::time::Duration;

use serde_json::{json, Value};
use uuid::Uuid;

use super::{maskieren, senke_ablegen, vorlagen, MailModus, SenkenMail};
use crate::auth::password::{random_token, sha256_hex};
use crate::error::AppResult;
use crate::state::AppState;

const TAKT: Duration = Duration::from_secs(10);
const STAPEL: i64 = 20;
const HAENGT_NACH: &str = "5 minutes";
pub const MAX_VERSUCHE: i32 = 6;

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(5))
        .build()
        .unwrap_or_default()
});

pub fn starten(state: AppState) {
    if !state.config.mail.aktiv() {
        tracing::info!("Mailversand aus (kein BREVO_API_KEY)");
        return;
    }
    tokio::spawn(async move {
        loop {
            // Instanz angehalten oder gelöscht (`instanzen::Instanzen::anhalten`).
            if state.pool.is_closed() {
                break;
            }
            let ergebnis = durchgang(&state).await;
            crate::services::uebersicht::lebenszeichen("mail", ergebnis.is_ok());
            if let Err(fehler) = ergebnis {
                tracing::warn!(%fehler, "Mail-Durchgang gescheitert");
            }
            tokio::time::sleep(TAKT).await;
        }
    });
}

#[derive(sqlx::FromRow)]
struct Beansprucht {
    id: Uuid,
    empfaenger: String,
    vorlage: String,
    werte: Value,
    token_id: Option<Uuid>,
    anhaenge: Value,
    versuche: i32,
}

/// Warum ein Versand nicht geklappt hat. Nur die Klasse, kein Inhalt.
pub struct Fehlschlag {
    pub dauerhaft: bool,
    pub klasse: String,
}

/// Ein Durchgang: fällige Mails beanspruchen und senden. Gibt zurück, wie
/// viele erfolgreich rausgingen (für Tests).
pub async fn durchgang(state: &AppState) -> AppResult<usize> {
    let zeilen = sqlx::query_as::<_, Beansprucht>(&format!(
        "update mail_ausgang m
            set status = 'sendet', beansprucht_at = now(), versuche = m.versuche + 1
          where m.id in (
                select id from mail_ausgang
                 where (status = 'offen' and naechster_versuch_at <= now())
                    or (status = 'sendet' and beansprucht_at < now() - interval '{HAENGT_NACH}')
                 order by naechster_versuch_at
                 limit {STAPEL}
                 for update skip locked)
        returning m.id, m.empfaenger, m.vorlage, m.werte, m.token_id, m.anhaenge, m.versuche"
    ))
    .fetch_all(&state.pool)
    .await?;

    let mut gesendet = 0;
    for zeile in zeilen {
        if zustellen(state, zeile).await? {
            gesendet += 1;
        }
    }

    // Aufräumen: Erledigtes nach 30 Tagen (Speicherdauer laut Datenschutzseite),
    // tote Tokens nach einer Woche.
    let _ = sqlx::query(
        "delete from mail_ausgang
          where status in ('gesendet', 'fehlgeschlagen', 'verworfen')
            and erledigt_at < now() - interval '30 days'",
    )
    .execute(&state.pool)
    .await;
    let _ = sqlx::query(
        "delete from email_tokens
          where gueltig_bis < now() - interval '7 days'
            and not exists (select 1 from mail_ausgang m
                             where m.token_id = email_tokens.id and m.status in ('offen', 'sendet'))",
    )
    .execute(&state.pool)
    .await;
    Ok(gesendet)
}

async fn abschliessen(
    state: &AppState,
    id: Uuid,
    status: &str,
    fehler: Option<&str>,
    anbieter_id: Option<&str>,
) -> AppResult<()> {
    // `werte` leeren: Was zugestellt oder aufgegeben ist, braucht keinen Namen
    // und keine Adresse mehr im Klartext ausser dem Empfänger fürs Bremsen.
    sqlx::query(
        "update mail_ausgang
            set status = $2, fehler = $3, anbieter_id = $4, werte = '{}'::jsonb,
                anhaenge = '[]'::jsonb, erledigt_at = now()
          where id = $1 and status = 'sendet'",
    )
    .bind(id)
    .bind(status)
    .bind(fehler)
    .bind(anbieter_id)
    .execute(&state.pool)
    .await?;
    Ok(())
}

async fn zustellen(state: &AppState, zeile: Beansprucht) -> AppResult<bool> {
    let einstellungen = &state.config.mail;
    let mut link = None;
    if let Some(token_id) = zeile.token_id {
        let token = random_token(32);
        let zweck: Option<String> = sqlx::query_scalar(
            "update email_tokens set token_hash = $2
              where id = $1 and verbraucht_at is null and gueltig_bis > now()
          returning zweck",
        )
        .bind(token_id)
        .bind(sha256_hex(&token))
        .fetch_optional(&state.pool)
        .await?;
        let Some(zweck) = zweck else {
            abschliessen(state, zeile.id, "verworfen", Some("token_ungueltig"), None).await?;
            return Ok(false);
        };
        let pfad = match zweck.as_str() {
            "zuruecksetzen" => "passwort-neu",
            "datenexport" => "datenexport",
            _ => "email-bestaetigen",
        };
        // Im Fragment (`#`), nicht in der Abfrage: Das Fragment schickt der
        // Browser nie an einen Server – der Token steht so in keinem
        // Zugriffsprotokoll und in keinem `Referer`.
        link = Some(
            state
                .config
                .mit_instanz(format!("{}/{pfad}#t={token}", state.config.public_app_url)),
        );
    }

    // Ohne Token: ein gewöhnlicher Link in die App (`pfad`, etwa die
    // Geräteliste) – nur ein Pfad, damit keine fremde Adresse hineinkommt.
    if link.is_none() {
        if let Some(pfad) = zeile.werte["pfad"]
            .as_str()
            .filter(|p| p.starts_with('/') && !p.starts_with("//"))
        {
            link = Some(state.config.app_link(pfad));
        }
    }
    let mut werte = zeile.werte.clone();
    if let Some(karte) = werte.as_object_mut() {
        karte.insert(
            "app_url".into(),
            Value::String(state.config.public_app_url.clone()),
        );
        if let Some(slug) = &state.config.instanz_marke {
            karte.insert("instanz".into(), Value::String(slug.clone()));
        }
        karte.insert(
            "app_name".into(),
            Value::String(crate::instanzen::name_von(state)),
        );
    }
    let Some(mail) = vorlagen::rendern(&zeile.vorlage, &werte, link.as_deref()) else {
        abschliessen(
            state,
            zeile.id,
            "fehlgeschlagen",
            Some("vorlage_unbekannt"),
            None,
        )
        .await?;
        return Ok(false);
    };

    let ergebnis = match einstellungen.modus {
        MailModus::Brevo => brevo_senden(state, &zeile, &mail).await,
        MailModus::Senke | MailModus::Aus => {
            senke_ablegen(SenkenMail {
                an: zeile.empfaenger.clone(),
                vorlage: zeile.vorlage.clone(),
                betreff: mail.betreff,
                text: mail.text,
                html: mail.html,
                link,
                anhaenge: zeile
                    .anhaenge
                    .as_array()
                    .map(|liste| {
                        liste
                            .iter()
                            .filter_map(|a| a["name"].as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default(),
                zeit: chrono::Utc::now(),
            });
            Ok(None)
        }
    };

    match ergebnis {
        Ok(anbieter_id) => {
            abschliessen(state, zeile.id, "gesendet", None, anbieter_id.as_deref()).await?;
            tracing::info!(
                mail = %zeile.id,
                an = %maskieren(&zeile.empfaenger),
                vorlage = %zeile.vorlage,
                "Mail versendet"
            );
            Ok(true)
        }
        Err(fehlschlag) if fehlschlag.dauerhaft || zeile.versuche >= MAX_VERSUCHE => {
            abschliessen(
                state,
                zeile.id,
                "fehlgeschlagen",
                Some(&fehlschlag.klasse),
                None,
            )
            .await?;
            tracing::warn!(
                mail = %zeile.id,
                an = %maskieren(&zeile.empfaenger),
                klasse = %fehlschlag.klasse,
                versuche = zeile.versuche,
                "Mail aufgegeben"
            );
            Ok(false)
        }
        Err(fehlschlag) => {
            // 1, 2, 4, 8 … Minuten, höchstens 60.
            let minuten = (1i64 << (zeile.versuche - 1).clamp(0, 6)).min(60);
            sqlx::query(
                "update mail_ausgang
                    set status = 'offen', fehler = $2,
                        naechster_versuch_at = now() + make_interval(mins => $3)
                  where id = $1 and status = 'sendet'",
            )
            .bind(zeile.id)
            .bind(&fehlschlag.klasse)
            .bind(minuten as i32)
            .execute(&state.pool)
            .await?;
            tracing::info!(
                mail = %zeile.id,
                klasse = %fehlschlag.klasse,
                versuche = zeile.versuche,
                "Mail wird später erneut versucht"
            );
            Ok(false)
        }
    }
}

async fn brevo_senden(
    state: &AppState,
    zeile: &Beansprucht,
    mail: &vorlagen::Gerendert,
) -> Result<Option<String>, Fehlschlag> {
    let einstellungen = &state.config.mail;
    let Some(schluessel) = einstellungen.api_key.as_deref() else {
        return Err(Fehlschlag {
            dauerhaft: true,
            klasse: "kein_schluessel".into(),
        });
    };
    // Eine Rundmail kommt unter dem Namen der Gruppe (Adresse wie immer die
    // eingestellte) – ohne eigene Antwortadresse.
    // Weitere Instanzen schreiben unter ihrem (aktuellen) Namen; die erste
    // unter dem eingestellten `MAIL_ABSENDER_NAME`.
    let instanz_name = (!state.instanz.ist_erste()).then(|| crate::instanzen::name_von(state));
    let name = zeile.werte["absender_name"]
        .as_str()
        .filter(|n| !n.trim().is_empty())
        .or(instanz_name.as_deref())
        .unwrap_or(&einstellungen.absender_name);
    let mut rumpf = json!({
        "sender": { "email": einstellungen.absender, "name": name },
        "to": [{ "email": zeile.empfaenger }],
        "subject": mail.betreff,
        "htmlContent": mail.html,
        "textContent": mail.text,
        "tags": [zeile.vorlage],
    });
    // Abbestellbares trägt `List-Unsubscribe`: Mailprogramme zeigen dann einen
    // eigenen „Abbestellen“-Knopf, der zu Einstellungen → E-Mails führt.
    if vorlagen::abschaltbar(&zeile.vorlage) {
        rumpf["headers"] = json!({
            "List-Unsubscribe": format!("<{}>", state.config.mit_instanz(format!("{}/profil/einstellungen#emails", state.config.public_app_url)))
        });
    }
    // Mit eigenem Abmelde-Link (Rundmail): Abbestellen mit einem Klick (RFC 8058).
    if let Some(abmelden) = zeile.werte["abmelden_url"].as_str() {
        rumpf["headers"] = json!({
            "List-Unsubscribe": format!("<{abmelden}>"),
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        });
    }
    // Brevo erwartet Anhänge als `{name, content}` mit base64-Inhalt – genau
    // so liegen sie in der Warteschlange.
    if let Some(liste) = zeile.anhaenge.as_array().filter(|l| !l.is_empty()) {
        rumpf["attachment"] = Value::Array(
            liste
                .iter()
                .map(|a| json!({ "name": a["name"], "content": a["inhalt"] }))
                .collect(),
        );
    }
    let antwort = CLIENT
        .post(&einstellungen.api_url)
        .header("api-key", schluessel)
        .header("accept", "application/json")
        .json(&rumpf)
        .send()
        .await
        .map_err(|fehler| Fehlschlag {
            dauerhaft: false,
            klasse: if fehler.is_timeout() {
                "zeitueberschreitung".into()
            } else {
                "netz".into()
            },
        })?;
    let status = antwort.status();
    if status.is_success() {
        let wert: Value = antwort.json().await.unwrap_or(Value::Null);
        return Ok(wert["messageId"].as_str().map(str::to_string));
    }
    // 400: Die Mail selbst ist falsch (Adresse, Absender) – Warten ändert
    // nichts. 401/403 (Schlüssel, Absender nicht freigegeben) dagegen kann der
    // Betreiber beheben, während die Mail noch wartet; 429 und 5xx sowieso.
    Err(Fehlschlag {
        dauerhaft: status == reqwest::StatusCode::BAD_REQUEST,
        klasse: format!("http_{}", status.as_u16()),
    })
}
