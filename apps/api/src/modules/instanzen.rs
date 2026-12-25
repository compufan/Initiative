//! Instanzen in der App (`INSTANZEN=an`): Stand und Marke der Instanz, ihr
//! App-Symbol, der Beitritt mit Einladungscode und die Verwaltung.
//!
//! # Wer was darf
//!
//! * **Jeder** (ohne Anmeldung): Name, Akzentfarbe, Logo und Hintergrund der
//!   Instanz, in der die Anfrage steht – die Anmeldeseite zeigt sie – und ihr
//!   Manifest für „Zum Startbildschirm“.
//! * **Mitglieder**: die eigenen Instanzen (für den Wechsel in den
//!   Einstellungen) und der Beitritt zu einer weiteren mit Einladungscode.
//! * **Instanz-Admins**: die Marke ihrer Instanz (Akzent, Logo, Hintergrund).
//! * **Globale Admins** (Admin-Passwort): Instanzen anlegen, umbenennen,
//!   abschalten, Subdomains zuordnen, Instanz-Admins ernennen und entziehen.
//!
//! Ohne Schalter antwortet nur `GET /instanz` (mit `{ "an": false }`); alles
//! andere ist 404 – die App fragt dann gar nicht erst.

use std::io::Cursor;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::{AdminUser, AuthUser, GlobalAdmin};
use crate::drossel::Absender;
use crate::error::{AppError, AppResult};
use crate::instanzen::konten::{self, Profilvorschlag};
use crate::instanzen::loeschen::{self as instanz_loeschen, RUHE_SLUG};
use crate::instanzen::symbol::{self, Form};
use crate::instanzen::{marke_anhaengen, symbol_adresse, ERSTE, PARAMETER};
use crate::state::AppState;

/// Grösste Bilddatei für Logo und Hintergrund.
const BILD_MAX: usize = 8 * 1024 * 1024;
/// Kantenlänge, in der das Logo gespeichert wird (quadratisch).
const LOGO_KANTE: u32 = 512;
/// Längere Kante des gespeicherten Hintergrunds.
const HINTERGRUND_KANTE: u32 = 1600;
/// Hintergrund des Startbildschirms und der maskierbaren Symbole.
const GRUND: &str = "#0b1020";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/instanz", get(stand).patch(marke_setzen))
        .route("/instanz/manifest.webmanifest", get(manifest))
        .route("/instanz/symbol", get(symbol_holen))
        .route(
            "/instanz/bild/{art}",
            get(bild)
                .put(bild_setzen)
                .delete(bild_loeschen)
                .layer(DefaultBodyLimit::max(BILD_MAX)),
        )
        .route("/instanzen/meine", get(meine))
        .route("/instanzen/beitreten", post(beitreten))
        .route("/admin/instanzen", get(alle).post(anlegen))
        .route("/admin/instanzen/protokoll", get(verlauf))
        .route("/admin/instanzen/{id}", patch(aendern).delete(loeschen))
        .route("/admin/instanzen/{id}/loeschen", get(loeschen_pruefen))
        .route("/admin/instanzen/{id}/mitglieder", get(mitglieder))
        .route(
            "/admin/instanzen/{id}/admins/{konto}",
            put(admin_ernennen).delete(admin_entziehen),
        )
}

fn aus() -> AppError {
    AppError::not_found("Instanzen sind auf diesem Server nicht eingeschaltet.")
}

fn nur_mit_schalter(state: &AppState) -> AppResult<()> {
    if state.instanzen.an {
        Ok(())
    } else {
        Err(aus())
    }
}

/* ---------- Stand und Marke ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stand {
    an: bool,
    id: i32,
    slug: String,
    name: String,
    erste: bool,
    akzent: Option<String>,
    /// Hochgeladenes Logo – `None`: keins (die erste zeigt dann ihr
    /// eingebautes Zeichen, jede weitere ihr Buchstaben-Symbol).
    logo: Option<String>,
    /// Hochgeladener Hintergrund – `None`: der eingebaute der App.
    hintergrund: Option<String>,
    /// Hochgeladenes Abzeichen für Mitteilungen.
    abzeichen: Option<String>,
    /// Das App-Symbol, wie es gilt (192 px). `None` bei der ersten ohne
    /// eigenes Logo: ihr eingebautes Symbol.
    symbol: Option<String>,
    /// Das Abzeichen, wie es gilt. `None` bei der ersten ohne eigenes.
    symbol_abzeichen: Option<String>,
    /// Hintergrund füllend (Foto) statt als Zeichen in der Mitte.
    hintergrund_fuellen: bool,
    /// Bildpunkt, der beim Füllen sichtbar bleibt, etwa `50% 30%`.
    hintergrund_fokus: Option<String>,
    manifest: String,
}

/// Die Zeile dieser Instanz in `konten.instanzen`.
async fn meine_zeile(state: &AppState) -> AppResult<crate::instanzen::InstanzZeile> {
    state
        .instanzen
        .zeile(state.instanz.id)
        .await?
        .ok_or_else(|| AppError::not_found("Instanz nicht gefunden"))
}

/// Adresse eines Bildes der Instanz – mit Stand, damit ein neues Logo nicht
/// hinter einem alten im Zwischenspeicher steht.
fn bild_adresse(state: &AppState, branding: &Value, art: &str) -> Option<String> {
    let stand = branding.get(format!("{art}Stand"))?.as_i64()?;
    Some(
        state
            .config
            .api_link(&format!("/api/v1/instanz/bild/{art}?v={stand}")),
    )
}

async fn stand(State(state): State<AppState>) -> AppResult<Response> {
    if !state.instanzen.an {
        return Ok(Json(json!({ "an": false })).into_response());
    }
    let zeile = meine_zeile(&state).await?;
    let erste = zeile.id == ERSTE;
    let marke = &zeile.branding;
    let eigenes_logo = marke.get("logoStand").is_some();
    let eigenes_abzeichen = marke.get("abzeichenStand").is_some();
    Ok(Json(Stand {
        an: true,
        id: zeile.id,
        slug: zeile.slug.clone(),
        name: zeile.name.clone(),
        erste,
        akzent: marke
            .get("akzent")
            .and_then(Value::as_str)
            .map(str::to_string),
        logo: bild_adresse(&state, marke, "logo"),
        hintergrund: bild_adresse(&state, marke, "hintergrund"),
        abzeichen: bild_adresse(&state, marke, "abzeichen"),
        symbol: (!erste || eigenes_logo)
            .then(|| symbol_adresse(&state.config, &zeile.slug, &zeile.name, marke, 192, false)),
        symbol_abzeichen: (!erste || eigenes_abzeichen)
            .then(|| symbol_adresse(&state.config, &zeile.slug, &zeile.name, marke, 96, true)),
        hintergrund_fuellen: marke
            .get("hintergrundFuellen")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        hintergrund_fokus: marke
            .get("hintergrundFokus")
            .and_then(Value::as_str)
            .map(str::to_string),
        manifest: marke_anhaengen(
            &format!(
                "{}/api/v1/instanz/manifest.webmanifest",
                state.config.public_api_url.trim_end_matches('/')
            ),
            &zeile.slug,
        ),
    })
    .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarkeInput {
    /// `#rrggbb`; `null` setzt auf die Farbe der App zurück.
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    akzent: Option<Option<String>>,
    /// Hintergrund füllend (Foto) oder als Zeichen in der Mitte.
    hintergrund_fuellen: Option<bool>,
    /// `x% y%`; `null`: Mitte.
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    hintergrund_fokus: Option<Option<String>>,
}

/// `x% y%` mit ganzen Zahlen von 0 bis 100.
pub fn fokus_pruefen(roh: &str) -> Option<String> {
    let mut teile = roh.split_whitespace();
    let mut zahl = || -> Option<u8> {
        let wert: u8 = teile.next()?.strip_suffix('%')?.parse().ok()?;
        (wert <= 100).then_some(wert)
    };
    let (x, y) = (zahl()?, zahl()?);
    teile.next().is_none().then(|| format!("{x}% {y}%"))
}

/// Einen Wert in `branding` setzen (`null` entfernt ihn).
async fn marke_wert(state: &AppState, schluessel: &str, wert: Value) -> AppResult<()> {
    sqlx::query(
        "update konten.instanzen
            set branding = case when $3::jsonb = 'null'::jsonb then branding - $2
                                else jsonb_set(branding, array[$2], $3::jsonb) end,
                updated_at = now()
          where id = $1",
    )
    .bind(state.instanz.id)
    .bind(schluessel)
    .bind(wert)
    .execute(&state.pool)
    .await?;
    Ok(())
}

/// Ist das eine Farbe der Form `#rrggbb`?
pub fn farbe_pruefen(roh: &str) -> Option<String> {
    let farbe = roh.trim().to_lowercase();
    let gut = farbe.len() == 7
        && farbe.starts_with('#')
        && farbe[1..].chars().all(|z| z.is_ascii_hexdigit());
    gut.then_some(farbe)
}

async fn marke_setzen(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(input): Json<MarkeInput>,
) -> AppResult<StatusCode> {
    nur_mit_schalter(&state)?;
    if let Some(akzent) = input.akzent {
        let wert = match akzent {
            Some(roh) => Value::String(farbe_pruefen(&roh).ok_or_else(|| {
                AppError::validation(vec![("akzent", "Eine Farbe wie #3b82f6".to_string())])
            })?),
            None => Value::Null,
        };
        marke_wert(&state, "akzent", wert).await?;
    }
    if let Some(fuellen) = input.hintergrund_fuellen {
        marke_wert(&state, "hintergrundFuellen", Value::Bool(fuellen)).await?;
    }
    if let Some(fokus) = input.hintergrund_fokus {
        let wert = match fokus {
            Some(roh) => Value::String(fokus_pruefen(&roh).ok_or_else(|| {
                AppError::validation(vec![(
                    "hintergrundFokus",
                    "Ein Punkt wie „50% 30%“".to_string(),
                )])
            })?),
            None => Value::Null,
        };
        marke_wert(&state, "hintergrundFokus", wert).await?;
    }
    // Name und Symbol in den Mitteilungen nachführen.
    state.instanzen.neu_laden().await;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Bilder ---------- */

fn art_pruefen(art: &str) -> AppResult<&'static str> {
    match art {
        "logo" => Ok("logo"),
        "hintergrund" => Ok("hintergrund"),
        "abzeichen" => Ok("abzeichen"),
        _ => Err(AppError::not_found("Unbekanntes Bild")),
    }
}

#[derive(Deserialize)]
struct BildQuery {
    kante: Option<u32>,
    maskierbar: Option<u8>,
}

/// Rechnen ohne Anmeldung kostet Speicher und einen Kern – je Adresse begrenzt.
fn rechnen_erlaubt(state: &AppState, absender: &str) -> AppResult<()> {
    if state.drossel.erlaubt(
        &format!("bild-rechnen:{absender}"),
        crate::drossel::regeln::BILD_RECHNEN,
    ) {
        return Ok(());
    }
    Err(AppError::too_many(
        "Zu viele Anfragen. Bitte gleich noch einmal.",
    ))
}

async fn bild(
    State(state): State<AppState>,
    Absender(absender): Absender,
    Path(art): Path<String>,
    Query(frage): Query<BildQuery>,
) -> AppResult<Response> {
    nur_mit_schalter(&state)?;
    let art = art_pruefen(&art)?;
    let daten: Option<Vec<u8>> = sqlx::query_scalar(
        "select daten from konten.instanz_bilder where instanz_id = $1 and art = $2",
    )
    .bind(state.instanz.id)
    .bind(art)
    .fetch_optional(&state.pool)
    .await?;
    let daten = daten.ok_or_else(|| AppError::not_found("Kein Bild hinterlegt"))?;
    let daten = if art == "logo" && (frage.kante.is_some() || frage.maskierbar == Some(1)) {
        rechnen_erlaubt(&state, &absender)?;
        let kante = frage.kante.unwrap_or(LOGO_KANTE).clamp(16, LOGO_KANTE);
        let maskierbar = frage.maskierbar == Some(1);
        tokio::task::spawn_blocking(move || symbol_rechnen(&daten, kante, maskierbar))
            .await
            .map_err(|_| AppError::internal("Symbol nicht berechnet"))??
    } else {
        daten
    };
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        daten,
    )
        .into_response())
}

fn lesen(bytes: &[u8]) -> AppResult<image::DynamicImage> {
    let mut leser = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| AppError::bad_request("Das Bild liess sich nicht lesen"))?;
    let mut grenzen = image::Limits::default();
    grenzen.max_image_width = Some(8000);
    grenzen.max_image_height = Some(8000);
    grenzen.max_alloc = Some(256 * 1024 * 1024);
    leser.limits(grenzen);
    leser.decode().map_err(|_| {
        AppError::bad_request("Das Bild liess sich nicht entschlüsseln (PNG, JPEG, WebP oder GIF)")
    })
}

fn png(bild: &image::DynamicImage) -> AppResult<Vec<u8>> {
    let mut aus = Vec::new();
    bild.write_to(&mut Cursor::new(&mut aus), image::ImageFormat::Png)
        .map_err(|_| AppError::internal("Bild nicht gespeichert"))?;
    Ok(aus)
}

/// Das Logo quadratisch, ohne Beschnitt (durchsichtiger Rand).
fn logo_normalisieren(bytes: &[u8]) -> AppResult<Vec<u8>> {
    let bild = lesen(bytes)?;
    let klein = bild.resize(
        LOGO_KANTE,
        LOGO_KANTE,
        image::imageops::FilterType::Lanczos3,
    );
    let mut leinwand = image::RgbaImage::new(LOGO_KANTE, LOGO_KANTE);
    let x = (LOGO_KANTE - klein.width()) / 2;
    let y = (LOGO_KANTE - klein.height()) / 2;
    image::imageops::overlay(&mut leinwand, &klein.to_rgba8(), x as i64, y as i64);
    png(&image::DynamicImage::ImageRgba8(leinwand))
}

fn hintergrund_normalisieren(bytes: &[u8]) -> AppResult<Vec<u8>> {
    let bild = lesen(bytes)?;
    let bild = if bild.width().max(bild.height()) > HINTERGRUND_KANTE {
        bild.resize(
            HINTERGRUND_KANTE,
            HINTERGRUND_KANTE,
            image::imageops::FilterType::Lanczos3,
        )
    } else {
        bild
    };
    png(&bild)
}

/// Ein App-Symbol aus dem Logo. Maskierbar heisst: auf der Grundfarbe, mit
/// so viel Rand, dass ein runder oder tropfenförmiger Ausschnitt nichts vom
/// Logo abschneidet (die „sichere Zone“ ist ein Kreis mit 80 % Durchmesser).
fn symbol_rechnen(logo: &[u8], kante: u32, maskierbar: bool) -> AppResult<Vec<u8>> {
    let bild = lesen(logo)?;
    if !maskierbar {
        return png(&bild.resize(kante, kante, image::imageops::FilterType::Lanczos3));
    }
    let innen = (kante as f32 * 0.6) as u32;
    let klein = bild.resize(innen, innen, image::imageops::FilterType::Lanczos3);
    let mut leinwand = image::RgbaImage::from_pixel(kante, kante, image::Rgba([11, 16, 32, 255]));
    let x = (kante - klein.width()) / 2;
    let y = (kante - klein.height()) / 2;
    image::imageops::overlay(&mut leinwand, &klein.to_rgba8(), x as i64, y as i64);
    png(&image::DynamicImage::ImageRgba8(leinwand))
}

async fn bild_setzen(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(art): Path<String>,
    daten: Bytes,
) -> AppResult<StatusCode> {
    nur_mit_schalter(&state)?;
    let art = art_pruefen(&art)?;
    if daten.is_empty() {
        return Err(AppError::bad_request("Kein Bild mitgeschickt"));
    }
    let roh = daten.to_vec();
    let fertig = tokio::task::spawn_blocking(move || match art {
        "logo" => logo_normalisieren(&roh),
        "abzeichen" => symbol::silhouette(&lesen(&roh)?, 96),
        _ => hintergrund_normalisieren(&roh),
    })
    .await
    .map_err(|_| AppError::internal("Bild nicht verarbeitet"))??;
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "insert into konten.instanz_bilder (instanz_id, art, mime, daten, updated_at)
         values ($1, $2, 'image/png', $3, now())
         on conflict (instanz_id, art) do update
           set mime = excluded.mime, daten = excluded.daten, updated_at = now()",
    )
    .bind(state.instanz.id)
    .bind(art)
    .bind(&fertig)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "update konten.instanzen
            set branding = jsonb_set(branding, array[$2 || 'Stand'],
                                     to_jsonb((extract(epoch from now()) * 1000)::bigint)),
                updated_at = now()
          where id = $1",
    )
    .bind(state.instanz.id)
    .bind(art)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    state.instanzen.neu_laden().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn bild_loeschen(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(art): Path<String>,
) -> AppResult<StatusCode> {
    nur_mit_schalter(&state)?;
    let art = art_pruefen(&art)?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("delete from konten.instanz_bilder where instanz_id = $1 and art = $2")
        .bind(state.instanz.id)
        .bind(art)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "update konten.instanzen set branding = branding - ($2 || 'Stand'), updated_at = now()
          where id = $1",
    )
    .bind(state.instanz.id)
    .bind(art)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    state.instanzen.neu_laden().await;
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- App-Symbol und Abzeichen ---------- */

#[derive(Deserialize)]
struct SymbolQuery {
    kante: Option<u32>,
    maskierbar: Option<u8>,
    abzeichen: Option<u8>,
    /// Die erste Instanz ohne eigenes Bild: dorthin umleiten (ein Symbol der
    /// App, nur `/icons/…png`). Ohne Angabe: 404.
    ersatz: Option<String>,
    /// Nur für Zwischenspeicher – mit Stand gilt die Antwort für immer.
    v: Option<String>,
}

/**
 * Das App-Symbol der Instanz (Kopf der Seite, Manifest, Mitteilungen) oder
 * ihr Abzeichen (`abzeichen=1`, das kleine Zeichen in der Statusleiste).
 *
 * Reihenfolge: hochgeladenes Bild → (beim Abzeichen) die Form des Logos →
 * die Anfangsbuchstaben. Die erste Instanz hat ohne hochgeladenes Bild ihr
 * eingebautes – dafür gibt es hier eine Umleitung auf `ersatz`, damit der
 * Kopf der Seite für alle Instanzen gleich gebaut werden kann.
 */
async fn symbol_holen(
    State(state): State<AppState>,
    Absender(absender): Absender,
    Query(frage): Query<SymbolQuery>,
) -> AppResult<Response> {
    nur_mit_schalter(&state)?;
    let zeile = meine_zeile(&state).await?;
    let kante = frage.kante.unwrap_or(192).clamp(16, 512);
    let abzeichen = frage.abzeichen == Some(1);
    let maskierbar = frage.maskierbar == Some(1);
    let bilder: Vec<(String, Vec<u8>)> = sqlx::query_as(
        "select art, daten from konten.instanz_bilder
          where instanz_id = $1 and art in ('logo', 'abzeichen')",
    )
    .bind(zeile.id)
    .fetch_all(&state.pool)
    .await?;
    let bild = |art: &str| {
        bilder
            .iter()
            .find(|(a, _)| a == art)
            .map(|(_, d)| d.clone())
    };
    let (logo, eigenes_abzeichen) = (bild("logo"), bild("abzeichen"));
    let erste = zeile.id == ERSTE;
    if erste
        && (if abzeichen {
            eigenes_abzeichen.is_none()
        } else {
            logo.is_none()
        })
    {
        let ziel = basis_symbole(frage.ersatz.as_deref())
            .into_iter()
            .next()
            .ok_or_else(|| AppError::not_found("Die erste Instanz hat ihr eingebautes Symbol"))?;
        return Ok((
            StatusCode::FOUND,
            [
                (
                    header::LOCATION,
                    format!(
                        "{}{ziel}",
                        state.config.public_app_url.trim_end_matches('/')
                    ),
                ),
                (header::CACHE_CONTROL, "no-cache".to_string()),
            ],
        )
            .into_response());
    }
    rechnen_erlaubt(&state, &absender)?;
    let (name, slug, marke) = (
        zeile.name.clone(),
        zeile.slug.clone(),
        zeile.branding.clone(),
    );
    let daten = tokio::task::spawn_blocking(move || -> AppResult<Vec<u8>> {
        match (abzeichen, eigenes_abzeichen, logo) {
            (true, Some(eigen), _) => {
                let bild = lesen(&eigen)?;
                png(&bild.resize(kante, kante, image::imageops::FilterType::Lanczos3))
            }
            (true, None, Some(logo)) => symbol::silhouette(&lesen(&logo)?, kante),
            (true, None, None) => symbol::zeichnen(&name, &slug, &marke, kante, Form::Abzeichen),
            (false, _, Some(logo)) => symbol_rechnen(&logo, kante, maskierbar),
            (false, _, None) => symbol::zeichnen(
                &name,
                &slug,
                &marke,
                kante,
                if maskierbar {
                    Form::Maskierbar
                } else {
                    Form::Kachel
                },
            ),
        }
    })
    .await
    .map_err(|_| AppError::internal("Symbol nicht berechnet"))??;
    let zwischenspeicher = if frage.v.is_some() {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, zwischenspeicher),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        daten,
    )
        .into_response())
}

/* ---------- Manifest (App-Symbol je Instanz) ---------- */

#[derive(Deserialize)]
struct ManifestQuery {
    /// Die Symbole der App (aus ihrem eigenen Manifest), durch Kommas
    /// getrennt – für Instanzen ohne eigenes Logo. Nur `/icons/…png`.
    basis: Option<String>,
}

/// Nur Pfade der App-Symbole – kein fremder Ort gerät so ins Manifest.
fn basis_symbole(roh: Option<&str>) -> Vec<String> {
    roh.unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|pfad| {
            pfad.starts_with("/icons/")
                && pfad.ends_with(".png")
                && pfad.len() < 120
                && pfad["/icons/".len()..]
                    .chars()
                    .all(|z| z.is_ascii_alphanumeric() || matches!(z, '.' | '-' | '_'))
        })
        .map(str::to_string)
        .collect()
}

/**
 * Das Manifest einer Instanz: eigene `id` und `start_url` mit Marke – so
 * wird jede Instanz eine eigene installierte App mit eigenem Symbol, und ein
 * Tipp darauf öffnet genau sie.
 *
 * Die erste Instanz behält `id: "/"`: Wer die App schon installiert hat,
 * bekommt keine zweite, sondern behält seine.
 */
async fn manifest(
    State(state): State<AppState>,
    Query(frage): Query<ManifestQuery>,
) -> AppResult<Response> {
    nur_mit_schalter(&state)?;
    let zeile = meine_zeile(&state).await?;
    let app = state.config.public_app_url.trim_end_matches('/');
    // Eigener Pfad je Instanz: `scope` darf sich nicht überschneiden, sonst
    // hält Chrome auf Android die nächste Instanz für schon installiert.
    // `id` bleibt, wie sie war – installierte Apps erkennen sich daran wieder.
    let start = marke_anhaengen(&format!("{app}/"), &zeile.slug);
    let id = if zeile.id == ERSTE {
        format!("{app}/")
    } else {
        format!("{app}/?{PARAMETER}={}", zeile.slug)
    };
    let akzent = zeile
        .branding
        .get("akzent")
        .and_then(Value::as_str)
        .unwrap_or(GRUND)
        .to_string();
    // Ein eigenes Symbol hat jede Instanz ausser der ersten immer (Logo oder
    // Anfangsbuchstaben); die erste nur mit hochgeladenem Logo – sonst ihr
    // eingebautes, genau die Dateien, die die App schon immer zeigt.
    let eigenes = zeile.id != ERSTE || zeile.branding.get("logoStand").is_some();
    let symbole: Vec<Value> = if eigenes {
        [192u32, 512]
            .iter()
            .flat_map(|kante| {
                let adresse = symbol_adresse(
                    &state.config,
                    &zeile.slug,
                    &zeile.name,
                    &zeile.branding,
                    *kante,
                    false,
                );
                [
                    json!({
                        "src": adresse,
                        "sizes": format!("{kante}x{kante}"),
                        "type": "image/png",
                        "purpose": "any",
                    }),
                    json!({
                        "src": format!("{adresse}&maskierbar=1"),
                        "sizes": format!("{kante}x{kante}"),
                        "type": "image/png",
                        "purpose": "maskable",
                    }),
                ]
            })
            .collect()
    } else {
        basis_symbole(frage.basis.as_deref())
            .into_iter()
            .filter(|pfad| !pfad.contains("badge") && !pfad.contains("favicon"))
            .map(|pfad| {
                let kante = if pfad.contains("512") {
                    512
                } else if pfad.contains("180") || pfad.contains("apple") {
                    180
                } else {
                    192
                };
                json!({
                    "src": format!("{app}{pfad}"),
                    "sizes": format!("{kante}x{kante}"),
                    "type": "image/png",
                    "purpose": if pfad.contains("maskable") { "maskable" } else { "any" },
                })
            })
            .collect()
    };
    let ziel = |pfad: &str| marke_anhaengen(&format!("{app}{pfad}"), &zeile.slug);
    let manifest = json!({
        "id": id,
        "name": zeile.name,
        "short_name": zeile.name.chars().take(12).collect::<String>(),
        "description": format!("{} – Messenger, Kalender, Umfragen und Mini-Spiele.", zeile.name),
        "lang": "de",
        "dir": "ltr",
        "start_url": start,
        "scope": start,
        "display": "standalone",
        "display_override": ["window-controls-overlay", "standalone", "minimal-ui"],
        "orientation": "portrait",
        "background_color": GRUND,
        "theme_color": akzent,
        "categories": ["social", "productivity"],
        "icons": symbole,
        // Wie im eingebauten Manifest (`vite.config.ts`), nur mit der Marke:
        // Geteiltes und Verknüpfungen landen in DIESER Instanz.
        "shortcuts": [
            { "name": "Neuer Chat", "url": ziel("/chats?new=1") },
            { "name": "Kalender", "url": ziel("/kalender") },
            { "name": "Spiele", "url": ziel("/spiele") },
        ],
        "share_target": {
            "action": ziel("/teilen"),
            "method": "POST",
            "enctype": "multipart/form-data",
            "params": {
                "title": "title",
                "text": "text",
                "url": "url",
                "files": [{ "name": "files", "accept": ["image/*", "video/*", "audio/*"] }],
            },
        },
    });
    Ok((
        [
            (header::CONTENT_TYPE, "application/manifest+json"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        Json(manifest),
    )
        .into_response())
}

/* ---------- Mitgliedschaften ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MeineDto {
    #[serde(flatten)]
    instanz: konten::Mitgliedschaft,
    aktuell: bool,
    /// Ihr App-Symbol für den Wechsler; `None`: das eingebaute der ersten.
    symbol: Option<String>,
    /// Öffnet und installiert genau diese Instanz.
    adresse: String,
}

async fn meine(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    if !state.instanzen.an {
        return Ok(Json(json!({ "items": [] })));
    }
    let liste: Vec<MeineDto> = konten::meine(&state.pool, user.id())
        .await?
        .into_iter()
        .map(|instanz| MeineDto {
            aktuell: instanz.id == state.instanz.id,
            symbol: (instanz.id != ERSTE || instanz.branding.get("logoStand").is_some()).then(
                || {
                    symbol_adresse(
                        &state.config,
                        &instanz.slug,
                        &instanz.name,
                        &instanz.branding,
                        96,
                        false,
                    )
                },
            ),
            adresse: install_adresse(&state, &instanz.slug),
            instanz,
        })
        .collect();
    Ok(Json(json!({ "items": liste })))
}

#[derive(Deserialize)]
struct BeitretenInput {
    code: String,
}

/**
 * Mit einem Einladungscode einer weiteren Instanz beitreten – ohne zweites
 * Konto. Der Code wird dort eingelöst (eine Verwendung), das Profil dort
 * angelegt (Vorschlag: das aus dieser Instanz), und die Instanz steht danach
 * im Wechsler. Das Token für sie holt die App mit `/auth/refresh` und der
 * Angabe der Instanz.
 */
async fn beitreten(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<BeitretenInput>,
) -> AppResult<(StatusCode, Json<Value>)> {
    nur_mit_schalter(&state)?;
    let code = input.code.trim().to_uppercase();
    if !state.drossel.erlaubt(
        &format!("beitreten:{}", user.id()),
        crate::drossel::regeln::ANMELDEN,
    ) {
        return Err(AppError::too_many(
            "Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.",
        ));
    }
    let ziel = konten::instanz_fuer_code(&state, &code)
        .await?
        .ok_or_else(|| {
            AppError::bad_request("Dieser Einladungscode ist ungültig oder abgelaufen.")
        })?;
    if konten::ist_mitglied(&state.pool, user.id(), ziel.instanz.id).await? {
        return Err(AppError::conflict(format!(
            "Du bist schon Mitglied in „{}“.",
            ziel.instanz.name
        )));
    }
    let profil = Profilvorschlag::aus(&state.pool, user.id()).await?;
    crate::instanzen::austritt::beitreten_mit_code(&ziel, user.id(), &profil, &code).await?;
    let zeile = state
        .instanzen
        .zeile(ziel.instanz.id)
        .await?
        .ok_or_else(|| AppError::not_found("Instanz nicht gefunden"))?;
    tracing::info!(konto = %user.id(), instanz = zeile.id, "mit Code beigetreten");
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": zeile.id,
            "slug": zeile.slug,
            "name": zeile.name,
            "rolle": "mitglied",
            "branding": zeile.branding,
        })),
    ))
}

/* ---------- Verwaltung (globale Admins) ---------- */

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct InstanzDto {
    id: i32,
    slug: String,
    name: String,
    aktiv: bool,
    hosts: Vec<String>,
    branding: Value,
    mitglieder: i64,
    admins: i64,
    created_at: chrono::DateTime<chrono::Utc>,
    abgeschaltet_at: Option<chrono::DateTime<chrono::Utc>>,
    loeschen_ab: Option<chrono::DateTime<chrono::Utc>>,
    /// Die Adresse, unter der man genau diese Instanz öffnet und installiert.
    #[sqlx(skip)]
    adresse: String,
    /// Ob und wann sie sich löschen lässt (nur in der Liste, nicht für die erste).
    #[sqlx(skip)]
    loeschen: Option<instanz_loeschen::Pruefung>,
}

/// `https://<app>/i/<slug>/` – öffnet und installiert genau diese Instanz.
pub fn install_adresse(state: &AppState, slug: &str) -> String {
    marke_anhaengen(
        &format!("{}/", state.config.public_app_url.trim_end_matches('/')),
        slug,
    )
}

async fn liste(state: &AppState) -> AppResult<Vec<InstanzDto>> {
    let mut liste = sqlx::query_as::<_, InstanzDto>(
        "select i.id, i.slug, i.name, i.aktiv, i.hosts, i.branding, i.created_at,
                i.abgeschaltet_at, i.loeschen_ab,
                (select count(*) from konten.mitglieder m where m.instanz_id = i.id) as mitglieder,
                (select count(*) from konten.mitglieder m
                  where m.instanz_id = i.id and m.rolle = 'admin') as admins
           from konten.instanzen i where i.slug <> $1 order by i.id",
    )
    .bind(RUHE_SLUG)
    .fetch_all(&state.pool)
    .await?;
    for eintrag in &mut liste {
        eintrag.adresse = install_adresse(state, &eintrag.slug);
        if eintrag.id != ERSTE {
            eintrag.loeschen = instanz_loeschen::pruefen(state, eintrag.id).await.ok();
        }
    }
    Ok(liste)
}

async fn alle(State(state): State<AppState>, _admin: GlobalAdmin) -> AppResult<Json<Value>> {
    nur_mit_schalter(&state)?;
    Ok(Json(json!({ "items": liste(&state).await? })))
}

/// Was beim Löschen mit wem geschieht – für die Rückfrage.
async fn loeschen_pruefen(
    State(state): State<AppState>,
    _admin: GlobalAdmin,
    Path(id): Path<i32>,
) -> AppResult<Json<instanz_loeschen::Pruefung>> {
    nur_mit_schalter(&state)?;
    Ok(Json(instanz_loeschen::pruefen(&state, id).await?))
}

#[derive(Deserialize)]
struct LoeschenInput {
    /// Zur Bestätigung eingetippt – muss die Kennung sein.
    kennung: String,
}

async fn loeschen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Path(id): Path<i32>,
    Json(input): Json<LoeschenInput>,
) -> AppResult<Json<instanz_loeschen::Bericht>> {
    nur_mit_schalter(&state)?;
    Ok(Json(
        instanz_loeschen::loeschen(&state, id, admin.id(), &input.kennung).await?,
    ))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct VerlaufDto {
    instanz_id: i32,
    slug: String,
    name: String,
    aktion: String,
    von: Option<Uuid>,
    angaben: Value,
    at: chrono::DateTime<chrono::Utc>,
}

/// Der Verlauf der Instanzen (anlegen, umbenennen, ab-/einschalten, löschen).
async fn verlauf(State(state): State<AppState>, _admin: GlobalAdmin) -> AppResult<Json<Value>> {
    nur_mit_schalter(&state)?;
    let liste = sqlx::query_as::<_, VerlaufDto>(
        "select instanz_id, slug, name, aktion, von, angaben, at
           from konten.instanzen_protokoll order by at desc, id desc limit 200",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({ "items": liste })))
}

/// Ein Eintrag im Verlauf für eine Zeile, die es (noch) gibt.
async fn vermerken(state: &AppState, id: i32, aktion: &str, von: Uuid, angaben: Value) {
    let Ok(Some(zeile)) = state.instanzen.zeile(id).await else {
        return;
    };
    let Ok(pool) = state.instanzen.haupt_pool() else {
        return;
    };
    instanz_loeschen::protokoll(
        &pool,
        (zeile.id, &zeile.slug, &zeile.name),
        aktion,
        Some(von),
        angaben,
    )
    .await;
}

#[derive(Deserialize)]
struct AnlegenInput {
    slug: String,
    name: String,
}

async fn anlegen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Json(input): Json<AnlegenInput>,
) -> AppResult<(StatusCode, Json<Value>)> {
    nur_mit_schalter(&state)?;
    let profil = Profilvorschlag::aus(&state.pool, admin.id()).await?;
    let zeile = state
        .instanzen
        .anlegen(&input.slug, &input.name, admin.id(), Some(&profil))
        .await?;
    tracing::info!(by = %admin.id(), instanz = zeile.id, slug = %zeile.slug, "Instanz angelegt");
    vermerken(&state, zeile.id, "angelegt", admin.id(), json!({})).await;
    let dto = liste(&state).await?.into_iter().find(|i| i.id == zeile.id);
    Ok((StatusCode::CREATED, Json(json!(dto))))
}

#[derive(Deserialize)]
struct AendernInput {
    name: Option<String>,
    aktiv: Option<bool>,
    hosts: Option<Vec<String>>,
}

/// Ein Hostname wie `verein.example.org` – ohne Schema, Pfad oder Port.
fn host_pruefen(roh: &str) -> Option<String> {
    let host = roh.trim().trim_end_matches('.').to_lowercase();
    let gut = !host.is_empty()
        && host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|teil| {
            !teil.is_empty()
                && teil.len() <= 63
                && !teil.starts_with('-')
                && !teil.ends_with('-')
                && teil.chars().all(|z| z.is_ascii_alphanumeric() || z == '-')
        });
    gut.then_some(host)
}

async fn aendern(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Path(id): Path<i32>,
    Json(input): Json<AendernInput>,
) -> AppResult<Json<Value>> {
    nur_mit_schalter(&state)?;
    state
        .instanzen
        .zeile(id)
        .await?
        .ok_or_else(|| AppError::not_found("Instanz nicht gefunden"))?;
    if let Some(name) = &input.name {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 60 {
            return Err(AppError::validation(vec![(
                "name",
                "1 bis 60 Zeichen".to_string(),
            )]));
        }
        sqlx::query("update konten.instanzen set name = $2, updated_at = now() where id = $1")
            .bind(id)
            .bind(name)
            .execute(&state.pool)
            .await?;
        vermerken(&state, id, "umbenannt", admin.id(), json!({ "name": name })).await;
    }
    if let Some(aktiv) = input.aktiv {
        if id == ERSTE && !aktiv {
            return Err(AppError::bad_request(
                "Die erste Instanz lässt sich nicht abschalten.",
            ));
        }
        let geaendert = sqlx::query(
            "update konten.instanzen
                set aktiv = $2, updated_at = now(),
                    abgeschaltet_at = case when $2 then null else coalesce(abgeschaltet_at, now()) end
              where id = $1 and aktiv <> $2 and loeschen_ab is null",
        )
        .bind(id)
        .bind(aktiv)
        .execute(&state.pool)
        .await?
        .rows_affected();
        if geaendert > 0 {
            state.instanzen.neu_laden().await;
            if aktiv {
                state.instanzen.wieder_starten(id).await?;
            } else {
                state.instanzen.anhalten(id).await;
            }
            vermerken(
                &state,
                id,
                if aktiv {
                    "eingeschaltet"
                } else {
                    "abgeschaltet"
                },
                admin.id(),
                json!({}),
            )
            .await;
        }
    }
    if let Some(hosts) = &input.hosts {
        let mut sauber = Vec::new();
        for roh in hosts.iter().filter(|h| !h.trim().is_empty()) {
            sauber.push(host_pruefen(roh).ok_or_else(|| {
                AppError::validation(vec![(
                    "hosts",
                    format!("„{roh}“ ist kein Hostname (etwa verein.example.org)"),
                )])
            })?);
        }
        let vergeben: Option<String> = sqlx::query_scalar(
            "select h from konten.instanzen, unnest(hosts) h where id <> $1 and h = any($2) limit 1",
        )
        .bind(id)
        .bind(&sauber)
        .fetch_optional(&state.pool)
        .await?;
        if let Some(host) = vergeben {
            return Err(AppError::conflict(format!(
                "„{host}“ gehört schon zu einer anderen Instanz."
            )));
        }
        sqlx::query("update konten.instanzen set hosts = $2, updated_at = now() where id = $1")
            .bind(id)
            .bind(&sauber)
            .execute(&state.pool)
            .await?;
    }
    state.instanzen.neu_laden().await;
    tracing::info!(by = %admin.id(), instanz = id, "Instanz geändert");
    let dto = liste(&state).await?.into_iter().find(|i| i.id == id);
    Ok(Json(json!(dto)))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct MitgliedDto {
    id: Uuid,
    username: String,
    display_name: String,
    is_admin: bool,
}

async fn mitglieder(
    State(state): State<AppState>,
    _admin: GlobalAdmin,
    Path(id): Path<i32>,
) -> AppResult<Json<Value>> {
    nur_mit_schalter(&state)?;
    let ziel = state.instanzen.zustand(id).await?;
    let liste = sqlx::query_as::<_, MitgliedDto>(
        "select id, username, display_name, is_admin from users
          order by is_admin desc, lower(display_name) limit 2000",
    )
    .fetch_all(&ziel.pool)
    .await?;
    Ok(Json(json!({ "items": liste })))
}

async fn rolle_setzen(state: &AppState, id: i32, konto: Uuid, admin: bool) -> AppResult<()> {
    let ziel = state.instanzen.zustand(id).await?;
    let mut tx = ziel.pool.begin().await?;
    let getroffen = sqlx::query("update users set is_admin = $2, updated_at = now() where id = $1")
        .bind(konto)
        .bind(admin)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if getroffen == 0 {
        return Err(AppError::not_found(
            "Dieses Konto ist kein Mitglied der Instanz.",
        ));
    }
    sqlx::query(
        "update konten.mitglieder set rolle = case when $3 then 'admin' else 'mitglied' end
          where konto_id = $1 and instanz_id = $2",
    )
    .bind(konto)
    .bind(id)
    .bind(admin)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn admin_ernennen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Path((id, konto)): Path<(i32, Uuid)>,
) -> AppResult<StatusCode> {
    nur_mit_schalter(&state)?;
    rolle_setzen(&state, id, konto, true).await?;
    tracing::info!(by = %admin.id(), instanz = id, %konto, "Instanz-Admin ernannt");
    Ok(StatusCode::NO_CONTENT)
}

async fn admin_entziehen(
    State(state): State<AppState>,
    admin: GlobalAdmin,
    Path((id, konto)): Path<(i32, Uuid)>,
) -> AppResult<StatusCode> {
    nur_mit_schalter(&state)?;
    rolle_setzen(&state, id, konto, false).await?;
    tracing::info!(by = %admin.id(), instanz = id, %konto, "Instanz-Admin entzogen");
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn farben_und_hosts() {
        assert_eq!(farbe_pruefen("#3B82F6").as_deref(), Some("#3b82f6"));
        assert!(farbe_pruefen("red").is_none());
        assert!(farbe_pruefen("#12345").is_none());
        assert_eq!(
            host_pruefen("Verein.Example.org.").as_deref(),
            Some("verein.example.org")
        );
        assert!(host_pruefen("https://x.org").is_none());
        assert!(host_pruefen("localhost").is_none());
        assert!(host_pruefen("x.org:8080").is_none());
    }

    #[test]
    fn nur_eigene_symbole() {
        let s = basis_symbole(Some(
            "/icons/icon-192.ab12.png,https://boese.example/x.png,/icons/../geheim.png,/icons/maskable-512.cd.png",
        ));
        assert_eq!(
            s,
            vec!["/icons/icon-192.ab12.png", "/icons/maskable-512.cd.png"]
        );
    }

    #[test]
    fn symbol_aus_logo() {
        let mut bild = image::RgbaImage::new(40, 20);
        for p in bild.pixels_mut() {
            *p = image::Rgba([200, 10, 10, 255]);
        }
        let roh = png(&image::DynamicImage::ImageRgba8(bild)).unwrap();
        let logo = logo_normalisieren(&roh).unwrap();
        let gelesen = image::load_from_memory(&logo).unwrap();
        assert_eq!(
            (gelesen.width(), gelesen.height()),
            (LOGO_KANTE, LOGO_KANTE)
        );
        let maske = symbol_rechnen(&logo, 192, true).unwrap();
        let gelesen = image::load_from_memory(&maske).unwrap().to_rgba8();
        assert_eq!(gelesen.dimensions(), (192, 192));
        // Die Ecke ist Grundfarbe, nicht durchsichtig.
        assert_eq!(gelesen.get_pixel(0, 0).0[3], 255);
    }
}
