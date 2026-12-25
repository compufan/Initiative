pub mod erneuerungskeks;
pub mod fernsehticket;
pub mod jwt;
pub mod medienkeks;
pub mod password;
pub mod terminlink;

use axum::extract::{FromRef, FromRequestParts, OptionalFromRequestParts};
use axum::http::request::Parts;
use uuid::Uuid;

use crate::error::AppError;
use crate::state::AppState;

/// Extractor for routes that require a signed-in user.
#[derive(Debug, Clone, Copy)]
pub struct AuthUser(pub Uuid);

impl AuthUser {
    pub fn id(&self) -> Uuid {
        self.0
    }
}

fn token_from(parts: &Parts) -> Option<String> {
    if let Some(header) = parts.headers.get(axum::http::header::AUTHORIZATION) {
        let value = header.to_str().ok()?;
        if let Some(token) = value
            .strip_prefix("Bearer ")
            .or_else(|| value.strip_prefix("bearer "))
        {
            return Some(token.trim().to_string());
        }
    }
    // Websocket upgrades and downloads cannot set headers, so a query parameter
    // is accepted as well.
    parts.uri.query().and_then(|query| {
        query.split('&').find_map(|pair| {
            let (key, value) = pair.split_once('=')?;
            if key == "access_token" || key == "token" {
                urlencoding::decode(value)
                    .ok()
                    .map(|decoded| decoded.into_owned())
            } else {
                None
            }
        })
    })
}

impl<S> FromRequestParts<S> for AuthUser
where
    AppState: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let token = token_from(parts).ok_or_else(|| AppError::unauthorized("Nicht angemeldet"))?;
        let claims = jwt::decode(&token, &app_state.config.jwt_secret)
            .ok_or_else(|| AppError::unauthorized("Sitzung abgelaufen"))?;
        if claims.typ != "access" {
            return Err(AppError::unauthorized("Ungültiges Token"));
        }
        // Ein Token gilt nur in seiner Instanz. Mit dem eigenen Geheimnis je
        // Instanz scheitert ein fremdes schon oben an der Unterschrift; das
        // hier ist die zweite Tür (`crate::instanzen`).
        if claims.ins.unwrap_or(crate::instanzen::ERSTE) != app_state.instanz.id {
            return Err(AppError::unauthorized("Ungültiges Token"));
        }
        let id =
            Uuid::parse_str(&claims.sub).map_err(|_| AppError::unauthorized("Ungültiges Token"))?;
        let sitzung = claims
            .sid
            .as_deref()
            .and_then(|sid| Uuid::parse_str(sid).ok());
        if !sitzungen::lebt(&app_state, id, sitzung).await? {
            return Err(AppError::unauthorized("Sitzung beendet"));
        }
        Ok(AuthUser(id))
    }
}

/// Die angemeldete Person samt ihrer Sitzung (für die Geräteliste).
#[derive(Debug, Clone, Copy)]
pub struct AktuelleSitzung {
    pub user: Uuid,
    /// `None` bei Tokens von vor der Geräteliste.
    pub sitzung: Option<Uuid>,
}

impl<S> FromRequestParts<S> for AktuelleSitzung
where
    AppState: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let AuthUser(user) =
            <AuthUser as FromRequestParts<S>>::from_request_parts(parts, state).await?;
        let app_state = AppState::from_ref(state);
        let sitzung = token_from(parts)
            .and_then(|token| jwt::decode(&token, &app_state.config.jwt_secret))
            .and_then(|claims| claims.sid)
            .and_then(|sid| Uuid::parse_str(&sid).ok());
        Ok(AktuelleSitzung { user, sitzung })
    }
}

/**
 * Wer eine Mediendatei ansieht: aus dem Kopf (die App selbst), aus dem
 * Medien-Keks (der Browser) oder – mit `karte` – aus der Eintrittskarte eines
 * Fernsehers in der Adresse. Keks und Karte gelten nur, solange die Sitzung
 * besteht, aus der sie stammen.
 */
pub async fn medien_betrachter(
    state: &AppState,
    angemeldet: Option<AuthUser>,
    headers: &axum::http::HeaderMap,
    karte: Option<(&str, Uuid)>,
) -> Result<Option<Uuid>, AppError> {
    if let Some(user) = angemeldet {
        return Ok(Some(user.id()));
    }
    if let Some(ausweis) = medienkeks::ausweis(headers, &state.config) {
        let gilt = match ausweis.sitzung {
            Some(sitzung) => sitzungen::lebt(state, ausweis.person, Some(sitzung)).await?,
            None => medienkeks::ohne_sitzung_gilt(state, &ausweis).await?,
        };
        if gilt {
            return Ok(Some(ausweis.person));
        }
    }
    if let Some((abfrage, datei)) = karte {
        let gelesen = fernsehticket::aus_abfrage(Some(abfrage))
            .and_then(|karte| fernsehticket::betrachter(&karte, datei, &state.config.jwt_secret));
        if let Some((person, sitzung)) = gelesen {
            if sitzungen::lebt(state, person, sitzung).await? {
                return Ok(Some(person));
            }
        }
    }
    Ok(None)
}

/// Welche Sitzungen noch gelten, und ihre offenen Leitungen.
///
/// # Wie ein beendetes Gerät sofort draussen ist
///
/// Ein Zugriffstoken ist selbsttragend und gälte sonst bis zum Ablauf (eine
/// Viertelstunde) weiter. [`lebt`] fragt deshalb die Datenbank, ob es die
/// Sitzung und das Konto noch gibt – und merkt sich ein Ja [`GILT`] lang,
/// damit nicht jede Anfrage eine Abfrage kostet. Was dieser Prozess selbst
/// beendet ([`beenden`], [`konto_weg`]), gilt sofort; nach einem Neustart
/// entscheidet wieder die Datenbank.
pub mod sitzungen {
    use std::collections::HashMap;
    use std::sync::{Arc, LazyLock, Mutex};
    use std::time::{Duration, Instant};

    use tokio::sync::Notify;
    use uuid::Uuid;

    use crate::error::AppResult;
    use crate::state::AppState;

    /// Länger als jedes Zugriffstoken lebt – danach ist der Eintrag unnötig.
    const MERKEN: Duration = Duration::from_secs(2 * 3600);

    /// So lange wird ein Ja der Datenbank nicht erneut erfragt.
    const GILT: Duration = Duration::from_secs(60);
    /// Ab so vielen gemerkten Einträgen fallen die abgelaufenen heraus.
    const RAEUMEN_AB: usize = 5_000;

    /// Instanz, Konto, Sitzung (`None`: Tokens ohne Sitzung).
    type Schluessel = (i32, Uuid, Option<Uuid>);

    #[derive(Default)]
    struct Gemerkt {
        bis: HashMap<Schluessel, Instant>,
        /// Steigt bei jedem Widerruf: Ein Ja, das VOR ihm erfragt wurde, wird
        /// danach nicht mehr gemerkt.
        fassung: u64,
    }
    static GEMERKT: LazyLock<Mutex<Gemerkt>> = LazyLock::new(Mutex::default);

    fn vergessen(trifft: impl Fn(&Schluessel) -> bool) {
        if let Ok(mut gemerkt) = GEMERKT.lock() {
            gemerkt.fassung += 1;
            gemerkt.bis.retain(|schluessel, _| !trifft(schluessel));
        }
    }

    /// Gibt es das Konto in dieser Instanz und (falls bekannt) seine Sitzung?
    pub async fn lebt(state: &AppState, person: Uuid, sitzung: Option<Uuid>) -> AppResult<bool> {
        if sitzung.is_some_and(|sitzung| widerrufen(&sitzung)) {
            return Ok(false);
        }
        let schluessel = (state.instanz.id, person, sitzung);
        let fassung = match GEMERKT.lock() {
            Ok(gemerkt) => {
                if gemerkt
                    .bis
                    .get(&schluessel)
                    .is_some_and(|bis| *bis > Instant::now())
                {
                    return Ok(true);
                }
                gemerkt.fassung
            }
            Err(_) => 0,
        };
        // Die Sitzungen liegen in der Heimat des Kontos (`crate::instanzen`).
        let heimat = state.heimat(person).await?;
        let sitzung_da: bool = sqlx::query_scalar(
            "select $2::uuid is null or exists (
               select 1 from refresh_tokens
                where user_id = $1 and coalesce(sitzung_id, id) = $2
                  and revoked_at is null and expires_at > now())",
        )
        .bind(person)
        .bind(sitzung)
        .fetch_one(&heimat.pool)
        .await?;
        let da = sitzung_da
            && sqlx::query_scalar::<_, bool>("select exists (select 1 from users where id = $1)")
                .bind(person)
                .fetch_one(&state.pool)
                .await?;
        if da {
            if let Ok(mut gemerkt) = GEMERKT.lock() {
                if gemerkt.fassung == fassung {
                    let jetzt = Instant::now();
                    if gemerkt.bis.len() >= RAEUMEN_AB {
                        gemerkt.bis.retain(|_, bis| *bis > jetzt);
                    }
                    gemerkt.bis.insert(schluessel, jetzt + GILT);
                }
            }
        }
        Ok(da)
    }

    /// Das Konto gibt es (hier) nicht mehr: beim nächsten Token neu fragen.
    pub fn konto_weg(person: Uuid) {
        vergessen(|(_, wer, _)| *wer == person);
    }

    static WIDERRUFEN: LazyLock<Mutex<HashMap<Uuid, Instant>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));
    /// Sitzung → ihre offenen Leitungen (Kennung, Zeichen zum Schliessen).
    type Leitungen = HashMap<Uuid, Vec<(Uuid, Arc<Notify>)>>;
    static LEITUNGEN: LazyLock<Mutex<Leitungen>> = LazyLock::new(|| Mutex::new(HashMap::new()));

    pub fn widerrufen(sitzung: &Uuid) -> bool {
        WIDERRUFEN
            .lock()
            .map(|liste| liste.get(sitzung).is_some_and(|bis| *bis > Instant::now()))
            .unwrap_or(false)
    }

    /// Eine Sitzung ist beendet: Tokens ablehnen, Leitungen schliessen.
    pub fn beenden(sitzung: Uuid) {
        if let Ok(mut liste) = WIDERRUFEN.lock() {
            let jetzt = Instant::now();
            liste.retain(|_, bis| *bis > jetzt);
            liste.insert(sitzung, jetzt + MERKEN);
        }
        vergessen(|(_, _, welche)| *welche == Some(sitzung));
        if let Ok(mut leitungen) = LEITUNGEN.lock() {
            for (_, zeichen) in leitungen.remove(&sitzung).unwrap_or_default() {
                zeichen.notify_one();
            }
        }
    }

    /// Eine Leitung dieser Sitzung meldet sich an; das Zeichen kommt, wenn
    /// die Sitzung beendet wird.
    pub fn leitung_anmelden(sitzung: Uuid, leitung: Uuid) -> Arc<Notify> {
        let zeichen = Arc::new(Notify::new());
        if let Ok(mut leitungen) = LEITUNGEN.lock() {
            leitungen
                .entry(sitzung)
                .or_default()
                .push((leitung, zeichen.clone()));
        }
        zeichen
    }

    pub fn leitung_abmelden(sitzung: Uuid, leitung: Uuid) {
        if let Ok(mut leitungen) = LEITUNGEN.lock() {
            if let Some(liste) = leitungen.get_mut(&sitzung) {
                liste.retain(|(id, _)| *id != leitung);
                if liste.is_empty() {
                    leitungen.remove(&sitzung);
                }
            }
        }
    }
}

impl<S> OptionalFromRequestParts<S> for AuthUser
where
    AppState: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &S,
    ) -> Result<Option<Self>, Self::Rejection> {
        Ok(
            <AuthUser as FromRequestParts<S>>::from_request_parts(parts, state)
                .await
                .ok(),
        )
    }
}

/// Extractor for routes only admins may reach.
///
/// Bewusst serverseitig: Der Admin-Status hängt an `users.is_admin` in der
/// Datenbank, nicht an einem Schalter im Browser. Ein manipuliertes Frontend
/// kann sich damit keine Rechte verschaffen.
#[derive(Debug, Clone, Copy)]
pub struct AdminUser(pub Uuid);

impl AdminUser {
    pub fn id(&self) -> Uuid {
        self.0
    }
}

impl<S> FromRequestParts<S> for AdminUser
where
    AppState: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        let AuthUser(id) =
            <AuthUser as FromRequestParts<S>>::from_request_parts(parts, state).await?;

        let is_admin: Option<bool> = sqlx::query_scalar("select is_admin from users where id = $1")
            .bind(id)
            .fetch_optional(&app_state.pool)
            .await?;

        match is_admin {
            Some(true) => Ok(AdminUser(id)),
            // Mit Instanzen verwaltet ein globaler Admin (Admin-Passwort)
            // jede Instanz, in der er ein Profil hat.
            Some(false)
                if app_state.instanzen.an
                    && crate::instanzen::konten::ist_global_admin(&app_state.pool, id).await =>
            {
                Ok(AdminUser(id))
            }
            _ => Err(AppError::forbidden("Adminrechte erforderlich")),
        }
    }
}

/// Ein Admin für das Sicherheitskritische: Speicher und Sicherung prüfen,
/// Notfall-Codes, Pflicht zum zweiten Faktor, Instanzen anlegen und
/// Instanz-Admins ernennen, der volle Server-Befund.
///
/// Ohne Instanzen ist das genau [`AdminUser`] – wie bisher kennt jeder Admin
/// das Admin-Passwort. Mit Instanzen nur, wer es eingegeben hat
/// (`konten.globale_admins`); ein ernannter Instanz-Admin bekommt hier 403.
#[derive(Debug, Clone, Copy)]
pub struct GlobalAdmin(pub Uuid);

impl GlobalAdmin {
    pub fn id(&self) -> Uuid {
        self.0
    }
}

impl<S> FromRequestParts<S> for GlobalAdmin
where
    AppState: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = AppState::from_ref(state);
        if !app_state.instanzen.an {
            let AdminUser(id) =
                <AdminUser as FromRequestParts<S>>::from_request_parts(parts, state).await?;
            return Ok(GlobalAdmin(id));
        }
        let AuthUser(id) =
            <AuthUser as FromRequestParts<S>>::from_request_parts(parts, state).await?;
        if crate::instanzen::konten::ist_global_admin(&app_state.pool, id).await {
            Ok(GlobalAdmin(id))
        } else {
            Err(AppError::mit_code(
                axum::http::StatusCode::FORBIDDEN,
                "nur_global",
                "Das dürfen nur Admins mit dem Admin-Passwort.",
            ))
        }
    }
}
