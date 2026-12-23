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
use crate::error::{AppError, AppResult};
use crate::instanzen::konten::{self, Profilvorschlag};
use crate::instanzen::{marke_anhaengen, ERSTE};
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
        .route("/admin/instanzen/{id}", patch(aendern))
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
    logo: Option<String>,
    hintergrund: Option<String>,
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
    Ok(Json(Stand {
        an: true,
        id: zeile.id,
        slug: zeile.slug.clone(),
        name: zeile.name.clone(),
        erste: zeile.id == ERSTE,
        akzent: zeile
            .branding
            .get("akzent")
            .and_then(Value::as_str)
            .map(str::to_string),
        logo: bild_adresse(&state, &zeile.branding, "logo"),
        hintergrund: bild_adresse(&state, &zeile.branding, "hintergrund"),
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
struct MarkeInput {
    /// `#rrggbb`; `null` setzt auf die Farbe der App zurück.
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    akzent: Option<Option<String>>,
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
        sqlx::query(
            "update konten.instanzen
                set branding = case when $2::jsonb = 'null'::jsonb then branding - 'akzent'
                                    else jsonb_set(branding, '{akzent}', $2::jsonb) end,
                    updated_at = now()
              where id = $1",
        )
        .bind(state.instanz.id)
        .bind(wert)
        .execute(&state.pool)
        .await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/* ---------- Bilder ---------- */

fn art_pruefen(art: &str) -> AppResult<&'static str> {
    match art {
        "logo" => Ok("logo"),
        "hintergrund" => Ok("hintergrund"),
        _ => Err(AppError::not_found("Unbekanntes Bild")),
    }
}

#[derive(Deserialize)]
struct BildQuery {
    kante: Option<u32>,
    maskierbar: Option<u8>,
}

async fn bild(
    State(state): State<AppState>,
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
    let fertig = tokio::task::spawn_blocking(move || {
        if art == "logo" {
            logo_normalisieren(&roh)
        } else {
            hintergrund_normalisieren(&roh)
        }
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
    Ok(StatusCode::NO_CONTENT)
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
    let start = marke_anhaengen(&format!("{app}/"), &zeile.slug);
    let id = if zeile.id == ERSTE {
        format!("{app}/")
    } else {
        start.clone()
    };
    let akzent = zeile
        .branding
        .get("akzent")
        .and_then(Value::as_str)
        .unwrap_or(GRUND)
        .to_string();
    let symbole: Vec<Value> = match bild_adresse(&state, &zeile.branding, "logo") {
        Some(logo) => [192u32, 512]
            .iter()
            .flat_map(|kante| {
                [
                    json!({
                        "src": format!("{logo}&kante={kante}"),
                        "sizes": format!("{kante}x{kante}"),
                        "type": "image/png",
                        "purpose": "any",
                    }),
                    json!({
                        "src": format!("{logo}&kante={kante}&maskierbar=1"),
                        "sizes": format!("{kante}x{kante}"),
                        "type": "image/png",
                        "purpose": "maskable",
                    }),
                ]
            })
            .collect(),
        None => basis_symbole(frage.basis.as_deref())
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
            .collect(),
    };
    let manifest = json!({
        "id": id,
        "name": zeile.name,
        "short_name": zeile.name.chars().take(12).collect::<String>(),
        "description": format!("{} – Messenger, Kalender, Umfragen und Mini-Spiele.", zeile.name),
        "lang": "de",
        "dir": "ltr",
        "start_url": start,
        "scope": format!("{app}/"),
        "display": "standalone",
        "display_override": ["window-controls-overlay", "standalone", "minimal-ui"],
        "orientation": "portrait",
        "background_color": GRUND,
        "theme_color": akzent,
        "categories": ["social", "productivity"],
        "icons": symbole,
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
}

async fn liste(state: &AppState) -> AppResult<Vec<InstanzDto>> {
    Ok(sqlx::query_as::<_, InstanzDto>(
        "select i.id, i.slug, i.name, i.aktiv, i.hosts, i.branding, i.created_at,
                (select count(*) from konten.mitglieder m where m.instanz_id = i.id) as mitglieder,
                (select count(*) from konten.mitglieder m
                  where m.instanz_id = i.id and m.rolle = 'admin') as admins
           from konten.instanzen i order by i.id",
    )
    .fetch_all(&state.pool)
    .await?)
}

async fn alle(State(state): State<AppState>, _admin: GlobalAdmin) -> AppResult<Json<Value>> {
    nur_mit_schalter(&state)?;
    Ok(Json(json!({ "items": liste(&state).await? })))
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
    }
    if let Some(aktiv) = input.aktiv {
        if id == ERSTE && !aktiv {
            return Err(AppError::bad_request(
                "Die erste Instanz lässt sich nicht abschalten.",
            ));
        }
        sqlx::query("update konten.instanzen set aktiv = $2, updated_at = now() where id = $1")
            .bind(id)
            .bind(aktiv)
            .execute(&state.pool)
            .await?;
        if !aktiv {
            state.instanzen.vergessen(id);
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
