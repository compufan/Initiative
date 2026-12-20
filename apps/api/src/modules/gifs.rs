//! GIF-Suche über GIPHY.
//!
//! # Was GIPHY verlangt – und warum es hier so gebaut ist
//!
//! Stand der API-Dokumentation (developers.giphy.com/docs/api, gelesen am
//! 20.12.2026):
//!
//! * „Do not proxy requests to GIPHY, either API calls or media URL loads.
//!   All requests to GIPHY should be made directly from the client side.“
//!   Suche und Trends verlangt GIPHY ausdrücklich vom Gerät aus.
//! * „Do not cache API responses or media URLs or cache or store copies of
//!   GIPHY's media assets.“ und „Do not strip or modify URLs returned by the
//!   API.“
//! * „Powered By GIPHY“ muss gut sichtbar stehen, wo die API benutzt wird.
//! * `rating` ist freiwillig – ohne kommt alles. Deshalb die Vorgabe `pg-13`.
//! * Analytics-Pings (onload/onclick/onsent) sind „highly recommended“, keine
//!   Pflicht. Wir senden keine: Sie verrieten GIPHY zusätzlich, wer was wann
//!   ansieht.
//!
//! Ein Medien-Proxy, der die Adressen der Nutzer vor GIPHY verbirgt, wäre
//! datensparsamer – er ist aber genau das, was die Bedingungen verbieten.
//! Also: Der Server reicht nur den Schlüssel an angemeldete Geräte weiter,
//! das Gerät sucht und lädt direkt bei GIPHY (die Datenschutzseite sagt das),
//! nichts davon wird auf dem Server gespeichert. Gespeichert wird nur die
//! Nachricht selbst – Kennung, Titel, Masse und die Adressen, wie GIPHY sie
//! geliefert hat (ein geteiltes GIF ist der Zweck der API, kein Zwischen-
//! speicher). Damit niemand über diesen Weg beliebige Adressen – etwa einen
//! Zählpixel – in fremde Chats legt, nimmt der Server nur Adressen auf
//! GIPHYs Medien-Hosts an ([`gif_pruefen`]).
//!
//! Abschaltbar ist das doppelt: der Betreiber (Schlüssel leer) und jede
//! Person für sich („GIF-Suche anzeigen“ in der Privatsphäre; dann lädt die
//! App auch empfangene GIFs erst auf Tippen).

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use serde_json::Value;

use crate::auth::AuthUser;
use crate::error::AppResult;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/gifs/einstellungen", get(einstellungen))
}

/// Sprache der Suche – die App ist deutsch.
const SPRACHE: &str = "de";
/// Längste Adresse, die angenommen wird. GIPHYs Medien-Adressen tragen
/// Kennung und Prüfparameter, liegen aber weit darunter.
const URL_MAX: usize = 1024;
/// Längster Titel (Zeichen).
const TITEL_MAX: usize = 200;
/// Grösstes Mass in Pixeln. GIPHYs „downsized“-Formate bleiben darunter.
const MASS_MAX: u64 = 4096;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Einstellungen {
    /// Ob der Betreiber einen Schlüssel eingetragen hat.
    an: bool,
    /// Der Schlüssel für die Anfragen vom Gerät aus. Nur für Angemeldete;
    /// ein Web-Schlüssel ist bei GIPHY ohnehin für das Gerät bestimmt.
    #[serde(skip_serializing_if = "Option::is_none")]
    schluessel: Option<String>,
    rating: String,
    sprache: &'static str,
}

async fn einstellungen(
    State(state): State<AppState>,
    _user: AuthUser,
) -> AppResult<Json<Einstellungen>> {
    let schluessel = &state.config.giphy_api_key;
    Ok(Json(Einstellungen {
        an: !schluessel.is_empty(),
        schluessel: (!schluessel.is_empty()).then(|| schluessel.clone()),
        rating: state.config.giphy_rating.clone(),
        sprache: SPRACHE,
    }))
}

/// Liegt die Adresse auf einem Medien-Host von GIPHY?
///
/// Nur `https`, ohne Anmeldedaten und Port, Host `media.giphy.com`,
/// `media0.giphy.com` … `media9.giphy.com` oder `i.giphy.com`, Pfad unter
/// `/media/` (bei `i.giphy.com` direkt die Datei). Alles andere – auch
/// `giphy.com.example.org` oder `media.giphy.com@fremd` – fällt durch.
pub fn giphy_medien_url(url: &str) -> bool {
    if url.len() > URL_MAX || url.chars().any(|z| z.is_whitespace() || z.is_control()) {
        return false;
    }
    let Ok(adresse) = reqwest::Url::parse(url) else {
        return false;
    };
    if adresse.scheme() != "https"
        || !adresse.username().is_empty()
        || adresse.password().is_some()
        || adresse.port().is_some()
    {
        return false;
    }
    let Some(host) = adresse.host_str() else {
        return false;
    };
    let medien_host = host == "media.giphy.com"
        || (host.len() == "media0.giphy.com".len()
            && host.starts_with("media")
            && host.as_bytes()[5].is_ascii_digit()
            && host.ends_with(".giphy.com"));
    if medien_host {
        adresse.path().starts_with("/media/")
    } else {
        host == "i.giphy.com" && adresse.path().len() > 1
    }
}

/// Prüft `metadata.gif` einer GIF-Nachricht.
///
/// `{ id, titel?, breite, hoehe, quelle: "giphy", mp4, webp?, standbild? }` –
/// sonst nichts. Die Adressen müssen auf GIPHYs Medien-Hosts liegen
/// ([`giphy_medien_url`]).
pub fn gif_pruefen(gif: &Value) -> Result<(), &'static str> {
    const FELDER: &[&str] = &[
        "id",
        "titel",
        "breite",
        "hoehe",
        "quelle",
        "mp4",
        "webp",
        "standbild",
    ];
    let Some(felder) = gif.as_object() else {
        return Err("`gif` muss ein Objekt sein");
    };
    if felder.keys().any(|k| !FELDER.contains(&k.as_str())) {
        return Err("Unbekannte Angabe in `gif`");
    }
    if felder.get("quelle").and_then(Value::as_str) != Some("giphy") {
        return Err("GIFs gibt es nur von GIPHY");
    }
    let id_ok = felder.get("id").and_then(Value::as_str).is_some_and(|id| {
        (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric())
    });
    if !id_ok {
        return Err("Ungültige GIF-Kennung");
    }
    match felder.get("titel") {
        None | Some(Value::Null) => {}
        Some(Value::String(titel)) if titel.chars().count() <= TITEL_MAX => {}
        _ => return Err("GIF-Titel ist zu lang"),
    }
    for mass in ["breite", "hoehe"] {
        let ok = felder
            .get(mass)
            .and_then(Value::as_u64)
            .is_some_and(|wert| (1..=MASS_MAX).contains(&wert));
        if !ok {
            return Err("Ungültige GIF-Masse");
        }
    }
    for (feld, pflicht) in [("mp4", true), ("webp", false), ("standbild", false)] {
        match felder.get(feld) {
            None | Some(Value::Null) if !pflicht => {}
            Some(Value::String(url)) if giphy_medien_url(url) => {}
            _ => return Err("GIF-Adressen müssen auf GIPHY liegen"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn nur_giphy_medien_hosts() {
        for gut in [
            "https://media.giphy.com/media/abc123/giphy.mp4",
            "https://media2.giphy.com/media/v1.Y2lk/abc123/200w.webp?cid=1&rid=200w.webp&ct=g",
            "https://i.giphy.com/abc123.webp",
        ] {
            assert!(giphy_medien_url(gut), "{gut}");
        }
        for schlecht in [
            "http://media.giphy.com/media/abc/giphy.mp4",
            "https://media.giphy.com.example.org/media/abc/giphy.mp4",
            "https://media.giphy.com@example.org/media/abc/giphy.mp4",
            "https://x:y@media.giphy.com/media/abc/giphy.mp4",
            "https://media.giphy.com:8443/media/abc/giphy.mp4",
            "https://mediaX.giphy.com/media/abc/giphy.mp4",
            "https://media12.giphy.com/media/abc/giphy.mp4",
            "https://giphy.com/media/abc/giphy.mp4",
            "https://media.giphy.com/pixel.gif",
            "https://i.giphy.com/",
            "javascript:alert(1)",
            "https://example.org/media/abc.mp4",
        ] {
            assert!(!giphy_medien_url(schlecht), "{schlecht}");
        }
    }

    #[test]
    fn gif_angaben() {
        let gut = json!({
            "id": "abc123", "titel": "Winken", "breite": 200, "hoehe": 150,
            "quelle": "giphy", "mp4": "https://media1.giphy.com/media/abc123/200w.mp4",
        });
        assert!(gif_pruefen(&gut).is_ok());
        let mut fremd = gut.clone();
        fremd["mp4"] = json!("https://tracker.example/p.mp4");
        assert!(gif_pruefen(&fremd).is_err());
        let mut extra = gut.clone();
        extra["onload"] = json!("https://giphy.com/x");
        assert!(gif_pruefen(&extra).is_err());
        let mut ohne = gut.clone();
        ohne.as_object_mut().unwrap().remove("mp4");
        assert!(gif_pruefen(&ohne).is_err());
        let mut riesig = gut.clone();
        riesig["breite"] = json!(100_000);
        assert!(gif_pruefen(&riesig).is_err());
        let mut kennung = gut;
        kennung["id"] = json!("../x");
        assert!(gif_pruefen(&kennung).is_err());
    }
}
