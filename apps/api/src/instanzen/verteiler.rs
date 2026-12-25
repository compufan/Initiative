//! Der Verteiler: Welche Instanz bekommt diese Anfrage?
//!
//! Steht nur mit `INSTANZEN=an` vor den Routern. Er sieht in dieser
//! Reihenfolge nach:
//!
//! 1. **Zugriffstoken** (Kopf `Authorization` oder `?access_token=`): Darin
//!    steht die Instanz (`ins`, fehlt bei der ersten). Ungeprüft gelesen –
//!    prüfen tut die Instanz selbst, mit IHREM Geheimnis. Ein gefälschtes
//!    `ins` führt nur zu einer Instanz, deren Unterschrift nicht passt.
//! 2. **Ausdrücklich**: Kopf `x-initiative-instanz` oder `?instanz=`.
//!    Collabora (`modules/office.rs`) nennt sie im Pfad: `…/wopi/files/<slug>~…`.
//! 3. **Hostname**, falls eine Subdomain einer Instanz zugeordnet ist.
//! 4. Sonst die erste Instanz.
//!
//! Sagen Token und ausdrückliche Angabe Verschiedenes, wird abgelehnt
//! (`falsche_instanz`) – statt still eine der beiden Seiten zu nehmen.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use tower::ServiceExt;

use super::{Instanzen, ERSTE, KOPF, PARAMETER};
use crate::error::AppError;

pub async fn weiterleiten(instanzen: Arc<Instanzen>, anfrage: Request<Body>) -> Response {
    // Kopf und Adresse vorab herausgelöst: Der Rumpf ist nicht `Sync`, ein
    // Verweis auf die ganze Anfrage über ein `await` hinweg machte die
    // Zukunft unsendbar.
    let (kopf, adresse) = (anfrage.headers().clone(), anfrage.uri().clone());
    let ziel = match ziel_bestimmen(&instanzen, &kopf, &adresse).await {
        Ok(ziel) => ziel,
        Err(fehler) => return fehler.into_response(),
    };
    let router = match instanzen.router(ziel).await {
        Ok(router) => router,
        Err(fehler) => return fehler.into_response(),
    };
    match router.oneshot(anfrage).await {
        Ok(antwort) => antwort,
        Err(nie) => match nie {},
    }
}

/// Die Instanz einer Anfrage – oder die Antwort, mit der abgelehnt wird.
pub async fn ziel_bestimmen(
    instanzen: &Instanzen,
    kopf: &HeaderMap,
    adresse: &Uri,
) -> Result<i32, AppError> {
    let aus_token = zugriffstoken(kopf, adresse)
        .and_then(|token| crate::auth::jwt::instanz_ungeprueft(&token))
        .map(|ins| ins.unwrap_or(ERSTE));

    let ausdruecklich = kopf
        .get(KOPF)
        .and_then(|wert| wert.to_str().ok())
        .map(str::to_string)
        .or_else(|| abfrage(adresse, PARAMETER))
        .or_else(|| aus_wopi_pfad(adresse.path()));
    let gewaehlt = match ausdruecklich.filter(|wert| !wert.trim().is_empty()) {
        Some(angabe) => Some(instanzen.kennung(&angabe).await.ok_or_else(|| {
            AppError::mit_code(
                StatusCode::NOT_FOUND,
                "instanz_unbekannt",
                "Diese Instanz gibt es nicht (mehr).",
            )
        })?),
        None => kopf
            .get(axum::http::header::HOST)
            .and_then(|wert| wert.to_str().ok())
            .and_then(|host| instanzen.wirt(host)),
    };

    match (aus_token, gewaehlt) {
        (Some(token), Some(wahl)) if token != wahl => Err(AppError::mit_code(
            StatusCode::FORBIDDEN,
            "falsche_instanz",
            "Diese Anmeldung gilt für eine andere Instanz.",
        )),
        (Some(token), _) => Ok(token),
        (None, Some(wahl)) => Ok(wahl),
        (None, None) => Ok(ERSTE),
    }
}

fn zugriffstoken(kopf: &HeaderMap, adresse: &Uri) -> Option<String> {
    if let Some(feld) = kopf.get(axum::http::header::AUTHORIZATION) {
        let wert = feld.to_str().ok()?;
        if let Some(token) = wert
            .strip_prefix("Bearer ")
            .or_else(|| wert.strip_prefix("bearer "))
        {
            return Some(token.trim().to_string());
        }
    }
    abfrage(adresse, "access_token").or_else(|| abfrage(adresse, "token"))
}

fn aus_wopi_pfad(pfad: &str) -> Option<String> {
    let rest = pfad.strip_prefix(crate::modules::office::WOPI_PFAD)?;
    let (slug, _) = rest.split_once(crate::modules::office::TRENNER)?;
    Some(slug.to_string())
}

fn abfrage(adresse: &Uri, name: &str) -> Option<String> {
    adresse.query().and_then(|query| {
        query.split('&').find_map(|paar| {
            let (schluessel, wert) = paar.split_once('=')?;
            (schluessel == name).then(|| {
                urlencoding::decode(wert)
                    .map(|wert| wert.into_owned())
                    .unwrap_or_default()
            })
        })
    })
}
