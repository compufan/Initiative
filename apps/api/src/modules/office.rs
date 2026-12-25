//! Word-, Excel- und PowerPoint-Dateien in der App bearbeiten.
//!
//! Zwei Seiten:
//!
//! * **Für die App** (`/office/…`): Gibt es den Editor hier? Eine leere Datei
//!   anlegen, eine Datei öffnen (Adresse und Ausweis), das Mitbearbeiten
//!   erlauben, frühere Stände ansehen und zurückholen.
//! * **Für Collabora** (`/wopi/files/…`): Auskunft, Holen, Speichern nach dem
//!   WOPI-Protokoll. Nur aus dem Netz der Dienste; der äussere Proxy lässt
//!   diese Adressen von draussen nicht durch (deploy/vps/Caddyfile).
//!
//! In der WOPI-Adresse steht die Familie der Datei, nicht die einzelne Kopie:
//! So landen alle, die dieselbe Datei aus verschiedenen Chats öffnen, in
//! derselben Sitzung und schreiben gemeinsam.
//!
//! Regeln und Speichern: `services/office.rs`.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use bytes::Bytes;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::auth::{AktuelleSitzung, AuthUser};
use crate::drossel::Regel;
use crate::error::{AppError, AppResult};
use crate::services::attachments::{load_attachment, to_attachment_dto};
use crate::services::office::{self, Ausgang, Zugang, ENDUNGEN, HOECHSTENS_BYTES};
use crate::state::AppState;

/// Trennt Instanz und Familie in der WOPI-Adresse (`orden~<uuid>`); auch der
/// Verteiler liest sie so.
pub const TRENNER: char = '~';
pub const WOPI_PFAD: &str = "/api/v1/wopi/files/";
/// So lange gilt ein Ausweis. Rechte werden trotzdem jedes Mal geprüft.
const GUELTIG_S: i64 = 10 * 60 * 60;
const ANLEGEN: Regel = Regel::neu(60, Duration::from_secs(60 * 60));

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/office", get(an).post(anlegen))
        .route("/office/{id}/oeffnen", post(oeffnen))
        .route("/office/{id}/mitbearbeiten", put(mitbearbeiten))
        .route("/office/{id}/fassungen", get(fassungen))
        .route("/office/{id}/fassungen/{fassung}", post(zurueckholen))
        .route("/wopi/files/{kennung}", get(auskunft))
        .route(
            "/wopi/files/{kennung}/contents",
            get(holen)
                .post(speichern)
                .layer(DefaultBodyLimit::max(HOECHSTENS_BYTES)),
        )
}

/* ---------- Für die App ---------------------------------------------------- */

/// `GET /office` – gibt es den Editor hier, und wofür?
async fn an(State(state): State<AppState>, _user: AuthUser) -> Json<Value> {
    let an = !state.config.office_url.is_empty();
    Json(json!({ "an": an, "endungen": if an { ENDUNGEN } else { &[] } }))
}

fn eingerichtet(state: &AppState) -> AppResult<()> {
    if state.config.office_url.is_empty() {
        return Err(AppError::nicht_verfuegbar(
            "Der Office-Editor ist auf diesem Server nicht eingerichtet",
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
struct Neu {
    /// `docx`, `xlsx` oder `pptx`.
    art: String,
    name: String,
}

/// `POST /office` – eine leere Datei anlegen. Sie gehört der Person, die sie
/// anlegt; mitbearbeiten dürfen alle, die sie später sehen. In den Chat oder
/// die Sammlung legt sie die App, wie jede hochgeladene Datei.
async fn anlegen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(neu): Json<Neu>,
) -> AppResult<(StatusCode, Json<crate::dto::AttachmentDto>)> {
    eingerichtet(&state)?;
    let (vorlage, mime): (&'static [u8], &str) = match neu.art.as_str() {
        "docx" => (
            include_bytes!("office_vorlagen/leer.docx"),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ),
        "xlsx" => (
            include_bytes!("office_vorlagen/leer.xlsx"),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ),
        "pptx" => (
            include_bytes!("office_vorlagen/leer.pptx"),
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ),
        _ => return Err(AppError::bad_request("Diese Art Datei gibt es nicht")),
    };
    let name: String = neu.name.trim().chars().take(120).collect();
    let name = name.trim_end_matches(&format!(".{}", neu.art)).trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Die Datei braucht einen Namen"));
    }
    let name = crate::storage::sanitise_file_name(&format!("{name}.{}", neu.art));
    if !state
        .drossel
        .erlaubt(&format!("office-neu:{}", user.id()), ANLEGEN)
    {
        return Err(AppError::too_many("Zu viele neue Dateien in kurzer Zeit"));
    }
    crate::modules::stuecke::platz_pruefen(&state, vorlage.len() as i64).await?;
    let id = Uuid::now_v7();
    let schluessel = crate::storage::storage_key_for("file", &user.id(), &format!(".{}", neu.art));
    state
        .storage
        .put(&schluessel, Bytes::from_static(vorlage), mime)
        .await?;
    let eintragen = async {
        let mut tx = state.pool.begin().await?;
        sqlx::query(
            "insert into attachments
               (id, uploader_id, kind, mime, size, file_name, storage_key, status, sha256)
             values ($1, $2, 'file', $3, $4, $5, $6, 'ready', $7)",
        )
        .bind(id)
        .bind(user.id())
        .bind(mime)
        .bind(vorlage.len() as i64)
        .bind(&name)
        .bind(&schluessel)
        .bind(hex::encode(Sha256::digest(vorlage)))
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "insert into office_dateien (wurzel_id, mitbearbeiten)
             select coalesce(wurzel_id, id), true from attachments where id = $1",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        load_attachment(&state.pool, id).await
    };
    match eintragen.await {
        Ok(zeile) => Ok((
            StatusCode::CREATED,
            Json(to_attachment_dto(&zeile, &state.config)),
        )),
        Err(fehler) => {
            let _ = state.storage.delete(&schluessel).await;
            Err(fehler)
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Oeffnen {
    #[serde(default)]
    sprache: Option<String>,
    /// Nur ansehen, auch wenn die Person schreiben dürfte. Auf dem Handy der
    /// Anfang: Collabora meldet es dort als schreibend an, lässt es aber erst
    /// nach einem Tipp auf den Stift schreiben. Bliebe nur so ein Handy übrig,
    /// scheiterte das letzte Speichern der anderen (nachgemessen, 26.04.7).
    #[serde(default)]
    nur_lesen: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Offen {
    /// Wohin das Formular mit dem Ausweis geht (Ziel: das iframe).
    adresse: String,
    /// Die Herkunft des Editors – nur von dort nimmt die App Meldungen an.
    herkunft: String,
    ausweis: String,
    /// Bis wann er gilt, in Millisekunden seit 1970.
    gueltig_bis: i64,
    name: Option<String>,
    schreiben: bool,
    besitzer: bool,
    mitbearbeiten: bool,
}

/// `POST /office/{id}/oeffnen` – Adresse und Ausweis für den Editor.
async fn oeffnen(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    Path(id): Path<Uuid>,
    Json(wunsch): Json<Oeffnen>,
) -> AppResult<Json<Offen>> {
    eingerichtet(&state)?;
    let zugang = office::zugang(&state, id, ich.user).await?;
    let endung = office::endung(zugang.datei.file_name.as_deref()).unwrap_or_default();
    let pfad = editor_pfad(&state.config.office_url, &endung).await?;
    let bis = chrono::Utc::now().timestamp() + GUELTIG_S;
    let ausweis = Ausweis {
        person: ich.user,
        datei: id,
        sitzung: ich.sitzung,
        bis,
        nur_lesen: wunsch.nur_lesen,
    };
    let quelle = format!(
        "{}{WOPI_PFAD}{}{TRENNER}{}",
        state.config.office_wopi, state.instanz.slug, zugang.wurzel
    );
    let sprache = match wunsch.sprache.as_deref() {
        Some("en") => "en",
        _ => "de",
    };
    Ok(Json(Offen {
        adresse: format!(
            "{}{pfad}?WOPISrc={}&lang={sprache}",
            state.config.office_adresse,
            urlencoding::encode(&quelle)
        ),
        herkunft: state.config.office_adresse.clone(),
        ausweis: ausweis.schreiben(&state),
        gueltig_bis: bis * 1000,
        name: zugang.datei.file_name.clone(),
        schreiben: zugang.schreiben,
        besitzer: zugang.besitzer,
        mitbearbeiten: zugang.mitbearbeiten,
    }))
}

/// Unter welchem Pfad öffnet Collabora diese Endung? Steht in seiner Auskunft
/// (`/hosting/discovery`) und ändert sich mit jeder Fassung des Dienstes.
async fn editor_pfad(url: &str, endung: &str) -> AppResult<String> {
    /// Wann gefragt, und welche Endung welchen Pfad öffnet.
    type Gemerkt = Option<(Instant, HashMap<String, String>)>;
    static GEMERKT: LazyLock<Mutex<Gemerkt>> = LazyLock::new(Mutex::default);
    static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default()
    });
    let gemerkt = GEMERKT
        .lock()
        .unwrap_or_else(|v| v.into_inner())
        .as_ref()
        .filter(|(seit, _)| seit.elapsed() < Duration::from_secs(60))
        .and_then(|(_, pfade)| pfade.get(endung).cloned());
    if let Some(pfad) = gemerkt {
        return Ok(pfad);
    }
    let fort = |grund: String| {
        tracing::warn!(%grund, "Office-Editor nicht erreichbar");
        AppError::nicht_verfuegbar(
            "Der Office-Editor antwortet gerade nicht – bitte gleich noch einmal",
        )
    };
    let text = match HTTP.get(format!("{url}/hosting/discovery")).send().await {
        Ok(antwort) if antwort.status().is_success() => antwort
            .text()
            .await
            .map_err(|f| fort(f.without_url().to_string()))?,
        Ok(antwort) => return Err(fort(antwort.status().to_string())),
        Err(fehler) => return Err(fort(fehler.without_url().to_string())),
    };
    let pfade = pfade_lesen(&text);
    let pfad = pfade
        .get(endung)
        .cloned()
        .ok_or_else(|| fort(format!("keine Adresse für {endung}")))?;
    *GEMERKT.lock().unwrap_or_else(|v| v.into_inner()) = Some((Instant::now(), pfade));
    Ok(pfad)
}

/// Endung → Pfad des Editors, aus `<action name="edit" ext="…" urlsrc="…"/>`.
fn pfade_lesen(xml: &str) -> HashMap<String, String> {
    let feld = |stueck: &str, name: &str| -> Option<String> {
        let (_, rest) = stueck.split_once(&format!(" {name}=\""))?;
        rest.split_once('"').map(|(wert, _)| wert.to_string())
    };
    let mut pfade = HashMap::new();
    for stueck in xml.split("<action").skip(1) {
        let stueck = stueck.split('>').next().unwrap_or_default();
        let (Some(name), Some(ext), Some(ziel)) = (
            feld(stueck, "name"),
            feld(stueck, "ext"),
            feld(stueck, "urlsrc"),
        ) else {
            continue;
        };
        if name != "edit" {
            continue;
        }
        let ohne_abfrage = ziel.split('?').next().unwrap_or_default();
        if let Some(stelle) = ohne_abfrage.find("/browser/") {
            pfade.insert(ext, ohne_abfrage[stelle..].to_string());
        }
    }
    pfade
}

#[derive(Deserialize)]
struct An {
    an: bool,
}

/// `PUT /office/{id}/mitbearbeiten` – nur die Besitzerin.
async fn mitbearbeiten(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(wunsch): Json<An>,
) -> AppResult<StatusCode> {
    let zugang = office::zugang(&state, id, user.id()).await?;
    if !zugang.besitzer {
        return Err(AppError::forbidden("Das entscheidet, wem die Datei gehört"));
    }
    sqlx::query(
        "insert into office_dateien (wurzel_id, mitbearbeiten) values ($1, $2)
         on conflict (wurzel_id) do update set mitbearbeiten = excluded.mitbearbeiten",
    )
    .bind(zugang.wurzel)
    .bind(wunsch.an)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct FassungDto {
    id: Uuid,
    size: i64,
    stand_at: chrono::DateTime<chrono::Utc>,
    person: Option<String>,
}

/// `GET /office/{id}/fassungen` – für alle, die ändern dürfen.
async fn fassungen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Vec<FassungDto>>> {
    let zugang = nur_mit_schreiben(&state, id, user.id()).await?;
    Ok(Json(
        sqlx::query_as(
            "select f.id, f.size, f.stand_at, u.display_name as person
               from office_fassungen f left join users u on u.id = f.person
              where f.wurzel_id = $1 order by f.stand_at desc, f.id desc",
        )
        .bind(zugang.wurzel)
        .fetch_all(&state.pool)
        .await?,
    ))
}

async fn nur_mit_schreiben(state: &AppState, id: Uuid, person: Uuid) -> AppResult<Zugang> {
    let zugang = office::zugang(state, id, person).await?;
    if !zugang.schreiben {
        return Err(AppError::forbidden("Du darfst diese Datei nur ansehen"));
    }
    Ok(zugang)
}

/// `POST /office/{id}/fassungen/{fassung}` – einen früheren Stand zurückholen.
/// Er wird eine neue Fassung; was jetzt gilt, bleibt als früherer Stand.
async fn zurueckholen(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, fassung)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    let zugang = nur_mit_schreiben(&state, id, user.id()).await?;
    let schluessel: String = sqlx::query_scalar(
        "select storage_key from office_fassungen where id = $1 and wurzel_id = $2",
    )
    .bind(fassung)
    .bind(zugang.wurzel)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("Diese Fassung gibt es nicht mehr"))?;
    let inhalt = office::lesen(&state, &schluessel).await?;
    // Nicht über etwas hinweg, das in diesem Augenblick gespeichert wurde.
    let stand = office::stand_text(zugang.stand);
    match office::ersetzen(&state, &zugang, user.id(), inhalt, Some(&stand), true).await? {
        Ausgang::Gespeichert(_) => {
            office::nachziehen(&state, zugang.wurzel).await?;
            Ok(StatusCode::NO_CONTENT)
        }
        Ausgang::Veraltet => Err(AppError::conflict(
            "Die Datei wurde gerade geändert – bitte noch einmal",
        )),
    }
}

/* ---------- Der Ausweis ---------------------------------------------------- */

struct Ausweis {
    person: Uuid,
    /// Die Kopie, über die geöffnet wurde: An ihr hängt das Recht.
    datei: Uuid,
    sitzung: Option<Uuid>,
    bis: i64,
    nur_lesen: bool,
}

impl Ausweis {
    const LAENGE: usize = 16 * 3 + 8 + 1;

    fn mac(state: &AppState, rumpf: &[u8]) -> Hmac<Sha256> {
        let mut mac = Hmac::<Sha256>::new_from_slice(state.config.jwt_secret.as_bytes())
            .expect("HMAC nimmt jede Länge");
        mac.update(b"office:");
        mac.update(state.instanz.slug.as_bytes());
        mac.update(b":");
        mac.update(rumpf);
        mac
    }

    fn schreiben(&self, state: &AppState) -> String {
        let mut roh = Vec::with_capacity(Self::LAENGE + 32);
        roh.extend_from_slice(self.person.as_bytes());
        roh.extend_from_slice(self.datei.as_bytes());
        roh.extend_from_slice(self.sitzung.unwrap_or_default().as_bytes());
        roh.extend_from_slice(&self.bis.to_be_bytes());
        roh.push(self.nur_lesen.into());
        let siegel = Self::mac(state, &roh).finalize().into_bytes();
        roh.extend_from_slice(&siegel);
        URL_SAFE_NO_PAD.encode(roh)
    }

    fn lesen(state: &AppState, wert: &str) -> Option<Self> {
        let roh = URL_SAFE_NO_PAD.decode(wert).ok()?;
        if roh.len() != Self::LAENGE + 32 {
            return None;
        }
        let (rumpf, siegel) = roh.split_at(Self::LAENGE);
        Self::mac(state, rumpf).verify_slice(siegel).ok()?;
        let kennung = |ab: usize| Uuid::from_slice(&rumpf[ab..ab + 16]).ok();
        let bis = i64::from_be_bytes(rumpf[48..56].try_into().ok()?);
        (bis > chrono::Utc::now().timestamp()).then_some(Self {
            person: kennung(0)?,
            datei: kennung(16)?,
            sitzung: kennung(32).filter(|s| !s.is_nil()),
            bis,
            nur_lesen: rumpf[56] != 0,
        })
    }
}

#[derive(Deserialize)]
struct WopiAbfrage {
    #[serde(default)]
    access_token: String,
}

/// Wer fragt, und was darf diese Person jetzt? 401 heisst für Collabora „der
/// Ausweis gilt nicht (mehr)“, 404 „keine solche Datei“.
async fn wopi_zugang(
    state: &AppState,
    kennung: &str,
    abfrage: &WopiAbfrage,
) -> AppResult<(Uuid, Zugang)> {
    eingerichtet(state)?;
    let ungueltig = || AppError::unauthorized("Der Ausweis gilt nicht mehr");
    let ausweis = Ausweis::lesen(state, &abfrage.access_token).ok_or_else(ungueltig)?;
    if !crate::auth::sitzungen::lebt(state, ausweis.person, ausweis.sitzung).await? {
        return Err(ungueltig());
    }
    let mut zugang = office::zugang(state, ausweis.datei, ausweis.person).await?;
    zugang.schreiben &= !ausweis.nur_lesen;
    let passt = kennung.split_once(TRENNER).is_some_and(|(slug, wurzel)| {
        slug == state.instanz.slug && Uuid::parse_str(wurzel).is_ok_and(|w| w == zugang.wurzel)
    });
    if !passt {
        return Err(ungueltig());
    }
    Ok((ausweis.person, zugang))
}

/* ---------- Für Collabora (WOPI) ------------------------------------------- */

/// CheckFileInfo.
async fn auskunft(
    State(state): State<AppState>,
    Path(kennung): Path<String>,
    Query(abfrage): Query<WopiAbfrage>,
) -> AppResult<Json<Value>> {
    let (person, zugang) = wopi_zugang(&state, &kennung, &abfrage).await?;
    let name: Option<String> = sqlx::query_scalar("select display_name from users where id = $1")
        .bind(person)
        .fetch_optional(&state.pool)
        .await?;
    let stand = office::stand_text(zugang.stand);
    Ok(Json(json!({
        "BaseFileName": zugang.datei.file_name,
        "OwnerId": zugang.datei.besitzer_id.unwrap_or(zugang.wurzel).simple().to_string(),
        "Size": zugang.datei.size,
        "UserId": person.simple().to_string(),
        "UserFriendlyName": name.unwrap_or_default(),
        "UserCanWrite": zugang.schreiben,
        "Version": stand,
        "LastModifiedTime": stand,
        "PostMessageOrigin": herkunft(&state.config.public_app_url),
        // „Speichern unter“ und Umbenennen kennt die App selbst.
        "UserCanNotWriteRelative": true,
        "UserCanRename": false,
        "SupportsRename": false,
        "SupportsLocks": false,
        "EnableOwnerTermination": false,
        "EnableInsertRemoteImage": false,
    })))
}

/// Schema und Wirt einer Adresse, ohne Pfad.
fn herkunft(adresse: &str) -> String {
    let ab = adresse.find("://").map_or(0, |i| i + 3);
    match adresse[ab..].find('/') {
        Some(ende) => adresse[..ab + ende].to_string(),
        None => adresse.to_string(),
    }
}

/// GetFile.
async fn holen(
    State(state): State<AppState>,
    Path(kennung): Path<String>,
    Query(abfrage): Query<WopiAbfrage>,
) -> AppResult<Response> {
    let (_, zugang) = wopi_zugang(&state, &kennung, &abfrage).await?;
    let objekt = state
        .storage
        .read(&zugang.datei.storage_key, None)
        .await?
        .ok_or_else(|| AppError::not_found("Datei nicht gefunden"))?;
    let mut antwort = Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CACHE_CONTROL, "no-store");
    if let Some(groesse) = objekt.size {
        antwort = antwort.header(header::CONTENT_LENGTH, groesse);
    }
    antwort
        .body(Body::from_stream(objekt.stream))
        .map_err(|f| AppError::internal(f.to_string()))
}

/// PutFile.
async fn speichern(
    State(state): State<AppState>,
    Path(kennung): Path<String>,
    Query(abfrage): Query<WopiAbfrage>,
    kopf: HeaderMap,
    inhalt: Bytes,
) -> AppResult<Response> {
    let (person, zugang) = wopi_zugang(&state, &kennung, &abfrage).await?;
    if !zugang.schreiben {
        return Err(AppError::unauthorized("Du darfst diese Datei nur ansehen"));
    }
    let feld = |name: &str| kopf.get(name).and_then(|w| w.to_str().ok());
    let wahr = |name: &str| feld(name).is_some_and(|w| w.eq_ignore_ascii_case("true"));
    // Fehlt der Stand, hat jemand in Collabora „trotzdem überschreiben“ gewählt.
    let erwartet = feld("x-cool-wopi-timestamp");
    match office::ersetzen(&state, &zugang, person, inhalt, erwartet, false).await? {
        Ausgang::Gespeichert(stand) => {
            office::spaeter_nachziehen(&state, zugang.wurzel, wahr("x-cool-wopi-isexitsave"));
            Ok(Json(json!({ "LastModifiedTime": office::stand_text(stand) })).into_response())
        }
        // 1010: Collabora fragt die Person, statt etwas zu überschreiben.
        Ausgang::Veraltet => Ok((
            StatusCode::CONFLICT,
            Json(json!({ "COOLStatusCode": 1010 })),
        )
            .into_response()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn liest_die_adressen_des_editors() {
        let xml = r#"<net-zone><app name="writer">
            <action default="true" ext="docx" name="edit" urlsrc="https://x:8443/browser/0e6f/cool.html?"/>
            <action ext="docx" name="view" urlsrc="https://x:8443/browser/0e6f/anders.html?permission=readonly&amp;"/>
            <action ext="png" name="view" urlsrc="https://x:8443/browser/0e6f/cool.html?"/></app></net-zone>"#;
        let pfade = pfade_lesen(xml);
        assert_eq!(pfade.len(), 1);
        assert_eq!(pfade["docx"], "/browser/0e6f/cool.html");
    }

    #[test]
    fn herkunft_ohne_pfad() {
        assert_eq!(herkunft("https://a.de/i/orden"), "https://a.de");
        assert_eq!(herkunft("http://localhost:5173"), "http://localhost:5173");
    }
}
