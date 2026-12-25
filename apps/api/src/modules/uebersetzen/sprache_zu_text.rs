//! Sprachnachrichten als Text: Der Server liefert nur das Whisper-Modell aus.
//!
//! # Was hier passiert – und was nicht
//!
//! Umgewandelt wird im Browser (Whisper als ONNX in einem Web Worker, siehe
//! `apps/web/src/lib/spracheZuText/`). Die Sprachnachricht verlässt das Gerät
//! dafür nicht, und auch der Text geht nirgends hin. Der Server sieht nur,
//! dass ein Konto ein Modell herunterlädt.
//!
//! # Warum genau wie die Sprachpakete
//!
//! Dasselbe Verfahren wie [`super::geraet`]: ein fester Katalog mit Grösse
//! und sha256 je Datei (`sprache_zu_text_katalog.json`, Fassung auf einen
//! Commit festgenagelt), geholt erst beim ersten Wunsch, danach von der
//! eigenen Platte. Das Gerät fragt nie bei Hugging Face an – ein Dritter sieht
//! so keine Adressen der Mitglieder. Für die Verwaltung heisst das: nichts
//! einzurichten, solange der Server `huggingface.co` erreicht. Sonst legt man
//! die Dateien unter ihrer sha256 in die Ablage (siehe Bericht) oder zeigt mit
//! `SPRACHE_ZU_TEXT_QUELLE` auf einen eigenen Spiegel.
//!
//! # Schalter
//!
//! `SPRACHE_ZU_TEXT=aus` schaltet die Auslieferung ab; die App blendet die
//! Funktion dann aus. Gelesen aus der Umgebung, wie bei `geraet`.

use std::path::{Path as DateiPfad, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::Response;
use axum::Json;
use bytes::Bytes;
use dashmap::DashMap;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::watch;

use super::geraet::{ablage, passt, Datei};
use crate::auth::AuthUser;
use crate::drossel::Regel;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Ein Paket sind drei Dateien; 30 je Stunde reichen für jedes Gerät einer
/// Person mehrfach (auch mit ein paar Wiederaufnahmen nach Abbrüchen) und
/// machen den Server nicht zum freien Spiegel.
const BREMSE: Regel = Regel::neu(30, Duration::from_secs(3600));

/// Verbindungsaufbau zu Hugging Face.
const VERBINDEN: Duration = Duration::from_secs(30);
/// So lange darf zwischen zwei Stücken Stille herrschen. Bewusst KEINE
/// Gesamtzeit wie bei den Sprachpaketen (300 s): Turbo hat Dateien über
/// 400 MB, und auf einer langsamen Leitung dauert das länger – abbrechen soll
/// nur eine Verbindung, die wirklich steht.
const STOCKEN: Duration = Duration::from_secs(60);
/// So viel liegt auf der Platte, bevor die Antwort ans Gerät beginnt. Kleine
/// Dateien (der Wortschatz) gehen damit erst geprüft raus – ein Fehler kommt
/// dann als ordentliche Antwort an, nicht als abgerissene Übertragung.
const VORLAUF: u64 = 8 * 1024 * 1024;
/// In diesen Stücken wird geschrieben und Bescheid gegeben.
const STUECK: usize = 1024 * 1024;

static KATALOG_JSON: &str = include_str!("sprache_zu_text_katalog.json");

fn achtzig() -> u32 {
    80
}

fn neunundneunzig() -> u32 {
    99
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Paket {
    pub id: String,
    pub name: String,
    pub hinweis: String,
    /// Für die leeren Zwischenspeicher im ersten Schritt des Decoders.
    pub schichten: u32,
    pub koepfe: u32,
    pub kopfgroesse: u32,
    /// Mel-Bänder der Eingabe: 80, bei Large v3 und Turbo 128.
    #[serde(default = "achtzig")]
    pub mel: u32,
    /// Zahl der Sprachen: 99, bei Large v3 und Turbo 100 – davon hängen die
    /// Nummern der Sondertokens ab.
    #[serde(default = "neunundneunzig")]
    pub sprachen: u32,
    /// Wofür das Modell gedacht ist: `schwach` (alte Handys), `prozessor`
    /// (ohne Grafikeinheit) oder `grafik` (mit WebGPU). Die App schlägt danach vor.
    #[serde(default)]
    pub fuer: String,
    pub dateien: Vec<Datei>,
}

#[derive(Debug, Deserialize)]
pub struct Katalog {
    pub stand: String,
    pub lizenz: String,
    pub basis: String,
    pub pakete: Vec<Paket>,
}

pub fn katalog() -> &'static Katalog {
    static KATALOG: OnceLock<Katalog> = OnceLock::new();
    KATALOG
        .get_or_init(|| serde_json::from_str(KATALOG_JSON).expect("sprache_zu_text_katalog.json"))
}

/// Ob Geräte das Modell über diesen Server bekommen (Vorgabe: ja).
pub fn an() -> bool {
    !matches!(
        std::env::var("SPRACHE_ZU_TEXT")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "aus" | "false" | "0" | "nein" | "off"
    )
}

fn quelle() -> String {
    std::env::var("SPRACHE_ZU_TEXT_QUELLE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| katalog().basis.clone())
}

/// Modelle, mit denen Geräte den Inhalt verschlüsselter Dateien erfassen
/// (`modules::inhalt_geraet`): dieselbe Ablage, dieselbe Auslieferung.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SuchPaket {
    pub id: String,
    pub name: String,
    pub lizenz: String,
    pub dateien: Vec<Datei>,
}

pub fn suchmodelle() -> &'static [SuchPaket] {
    static MODELLE: OnceLock<Vec<SuchPaket>> = OnceLock::new();
    MODELLE.get_or_init(|| {
        serde_json::from_str(include_str!("suchmodelle.json")).expect("suchmodelle.json")
    })
}

/// Die Pakete für Live-Untertitel (TinyASR, GPL-3.0): je Paket ein Modell für
/// einige Sprachen. Das Programm dazu liegt in der Web-App
/// (`apps/web/src/lib/tinyasr`), die Modelle kommen auf demselben Weg wie die
/// übrigen. Eine eigene Liste, weil ältere Fassungen der App in `pakete` nur
/// Whisper erwarten.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LivePaket {
    pub id: String,
    pub sprachen: Vec<String>,
    pub dateien: Vec<Datei>,
}

#[derive(Debug, Deserialize)]
pub struct LiveKatalog {
    pub lizenz: String,
    pub quelle: String,
    pub pakete: Vec<LivePaket>,
}

pub fn live_katalog() -> &'static LiveKatalog {
    static KATALOG: OnceLock<LiveKatalog> = OnceLock::new();
    KATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("tinyasr_katalog.json")).expect("tinyasr_katalog.json")
    })
}

/// Eine Stimme zum Vorlesen (Piper): das Netz und seine Beschreibung.
/// Gesprochen wird auf dem Gerät (`apps/web/src/lib/vorlesen`); hierher kommt
/// weder der Text noch, dass vorgelesen wird.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Stimme {
    pub id: String,
    pub sprache: String,
    pub name: String,
    pub lizenz: String,
    pub quelle: String,
    /// Wen die Lizenz zu nennen verlangt (CC BY).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub urheber: Option<String>,
    pub dateien: Vec<Datei>,
}

#[derive(Debug, Deserialize)]
pub struct StimmenKatalog {
    pub stimmen: Vec<Stimme>,
}

pub fn stimmen_katalog() -> &'static StimmenKatalog {
    static KATALOG: OnceLock<StimmenKatalog> = OnceLock::new();
    KATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("stimmen_katalog.json")).expect("stimmen_katalog.json")
    })
}

fn datei_suchen(sha256: &str) -> Option<&'static Datei> {
    katalog()
        .pakete
        .iter()
        .flat_map(|p| p.dateien.iter())
        .chain(suchmodelle().iter().flat_map(|p| p.dateien.iter()))
        .chain(live_katalog().pakete.iter().flat_map(|p| p.dateien.iter()))
        .chain(
            stimmen_katalog()
                .stimmen
                .iter()
                .flat_map(|p| p.dateien.iter()),
        )
        .find(|d| d.sha256 == sha256)
}

#[derive(Debug, Serialize)]
pub struct PaketAntwort {
    #[serde(flatten)]
    paket: Paket,
    groesse: u64,
}

#[derive(Debug, Serialize)]
pub struct LiveAntwort {
    #[serde(flatten)]
    paket: LivePaket,
    groesse: u64,
}

#[derive(Debug, Serialize)]
pub struct StimmeAntwort {
    #[serde(flatten)]
    stimme: Stimme,
    groesse: u64,
}

#[derive(Debug, Serialize)]
pub struct KatalogAntwort {
    an: bool,
    stand: String,
    lizenz: String,
    pakete: Vec<PaketAntwort>,
    /// Für Live-Untertitel, mit eigener Lizenz und Quelle.
    live: Vec<LiveAntwort>,
    #[serde(rename = "liveLizenz")]
    live_lizenz: String,
    #[serde(rename = "liveQuelle")]
    live_quelle: String,
    /// Zum Vorlesen.
    stimmen: Vec<StimmeAntwort>,
}

pub async fn katalog_abrufen(_user: AuthUser) -> Json<KatalogAntwort> {
    if !an() {
        return Json(KatalogAntwort {
            an: false,
            stand: String::new(),
            lizenz: String::new(),
            pakete: Vec::new(),
            live: Vec::new(),
            live_lizenz: String::new(),
            live_quelle: String::new(),
            stimmen: Vec::new(),
        });
    }
    let k = katalog();
    Json(KatalogAntwort {
        an: true,
        stand: k.stand.clone(),
        lizenz: k.lizenz.clone(),
        pakete: k
            .pakete
            .iter()
            .map(|p| PaketAntwort {
                groesse: p.dateien.iter().map(|d| d.groesse).sum(),
                paket: p.clone(),
            })
            .collect(),
        live: live_katalog()
            .pakete
            .iter()
            .map(|p| LiveAntwort {
                groesse: p.dateien.iter().map(|d| d.groesse).sum(),
                paket: p.clone(),
            })
            .collect(),
        live_lizenz: live_katalog().lizenz.clone(),
        live_quelle: live_katalog().quelle.clone(),
        stimmen: stimmen_katalog()
            .stimmen
            .iter()
            .map(|s| StimmeAntwort {
                groesse: s.dateien.iter().map(|d| d.groesse).sum(),
                stimme: s.clone(),
            })
            .collect(),
    })
}

/* ---------- Eine Modelldatei ausliefern ---------- */

/// Wie weit das Holen einer Datei ist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stand {
    /// So viele Bytes liegen geschrieben in der Zwischendatei.
    Laeuft(u64),
    /// Geprüft und unter dem endgültigen Namen abgelegt.
    Fertig,
    Fehler,
}

/// Laufende Downloads je sha256. Wer dieselbe Datei will, solange sie noch
/// kommt, hängt sich an – geholt wird sie trotzdem nur einmal.
fn laeufe() -> &'static DashMap<String, watch::Receiver<Stand>> {
    static LAEUFE: OnceLock<DashMap<String, watch::Receiver<Stand>>> = OnceLock::new();
    LAEUFE.get_or_init(DashMap::new)
}

fn zwischen(pfad: &DateiPfad) -> PathBuf {
    pfad.with_extension("teil")
}

/// Startet das Holen, falls es nicht schon läuft, und liefert den Stand.
/// Der Lauf gehört dem Server, nicht der Anfrage: Bricht das Gerät ab, wird
/// die Datei trotzdem fertig – das nächste Gerät bekommt sie dann sofort.
fn holen_starten(
    state: &AppState,
    datei: &'static Datei,
    pfad: PathBuf,
) -> AppResult<watch::Receiver<Stand>> {
    let client = reqwest::Client::builder()
        .connect_timeout(VERBINDEN)
        .read_timeout(STOCKEN)
        .user_agent(format!(
            "Initiative/{} (Sprachmodelle)",
            state.config.git_sha
        ))
        .build()
        .map_err(|_| AppError::internal("Laden nicht bereit"))?;
    let adresse = format!("{}/{}", quelle().trim_end_matches('/'), datei.pfad);
    Ok(match laeufe().entry(datei.sha256.clone()) {
        dashmap::Entry::Occupied(lauf) => lauf.get().clone(),
        dashmap::Entry::Vacant(frei) => {
            let (sender, empfaenger) = watch::channel(Stand::Laeuft(0));
            frei.insert(empfaenger.clone());
            tokio::spawn(async move {
                let ende = match herunterladen(&client, datei, &adresse, &pfad, &sender).await {
                    Ok(()) => Stand::Fertig,
                    Err(grund) => {
                        tracing::warn!(name = %datei.name, %grund, "Sprachmodell nicht geholt");
                        Stand::Fehler
                    }
                };
                // Erst austragen, dann Bescheid geben: Wer danach fragt,
                // startet einen frischen Lauf oder findet die fertige Datei.
                laeufe().remove(&datei.sha256);
                let _ = sender.send(ende);
            });
            empfaenger
        }
    })
}

/// Holt eine Datei in die Zwischendatei, prüft Grösse und sha256 und benennt
/// erst dann um – unter dem echten Namen liegt nie Ungeprüftes.
///
/// Liegt von einem abgerissenen Versuch schon ein Anfang da, wird ab dort
/// weitergeholt (`Range`); der Anfang geht dabei mit in die Prüfsumme. Kennt
/// die Gegenseite `Range` nicht, beginnt es von vorn.
async fn herunterladen(
    client: &reqwest::Client,
    datei: &Datei,
    adresse: &str,
    pfad: &DateiPfad,
    stand: &watch::Sender<Stand>,
) -> Result<(), String> {
    if let Some(ordner) = pfad.parent() {
        tokio::fs::create_dir_all(ordner)
            .await
            .map_err(|e| format!("Ablage: {e}"))?;
    }
    let teil = zwischen(pfad);
    let mut hash = Sha256::new();
    let mut da: u64 = 0;
    if let Ok(mut alt) = tokio::fs::File::open(&teil).await {
        let mut puffer = vec![0u8; STUECK];
        loop {
            let n = alt.read(&mut puffer).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hash.update(&puffer[..n]);
            da += n as u64;
        }
    }
    if da > datei.groesse {
        da = 0;
        hash = Sha256::new();
    }
    let mut ziel = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(&teil)
        .await
        .map_err(|e| format!("Zwischendatei: {e}"))?;
    ziel.set_len(da).await.map_err(|e| e.to_string())?;
    ziel.seek(std::io::SeekFrom::Start(da))
        .await
        .map_err(|e| e.to_string())?;
    let _ = stand.send(Stand::Laeuft(da));

    if da < datei.groesse {
        let mut anfrage = client.get(adresse);
        if da > 0 {
            anfrage = anfrage.header(header::RANGE, format!("bytes={da}-"));
        }
        let antwort = anfrage
            .send()
            .await
            .and_then(|a| a.error_for_status())
            .map_err(|e| format!("nicht abrufbar: {e}"))?;
        if da > 0 && antwort.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            // Kein Weiterholen möglich: von vorn.
            da = 0;
            hash = Sha256::new();
            ziel.set_len(0).await.map_err(|e| e.to_string())?;
            ziel.seek(std::io::SeekFrom::Start(0))
                .await
                .map_err(|e| e.to_string())?;
            let _ = stand.send(Stand::Laeuft(0));
        }
        let mut strom = antwort.bytes_stream();
        let mut puffer: Vec<u8> = Vec::with_capacity(STUECK);
        loop {
            let stueck = match strom.next().await {
                Some(Ok(stueck)) => Some(stueck),
                // Abgerissen: Der Anfang bleibt liegen, der nächste Versuch
                // macht dort weiter.
                Some(Err(e)) => {
                    ziel.write_all(&puffer).await.ok();
                    ziel.flush().await.ok();
                    return Err(format!("abgerissen bei {da} Bytes: {e}"));
                }
                None => None,
            };
            if let Some(stueck) = &stueck {
                // Mehr als angekündigt ist nie die richtige Datei.
                if da + puffer.len() as u64 + stueck.len() as u64 > datei.groesse {
                    drop(ziel);
                    let _ = tokio::fs::remove_file(&teil).await;
                    return Err("länger als angekündigt".into());
                }
                hash.update(stueck);
                puffer.extend_from_slice(stueck);
            }
            if puffer.len() >= STUECK || (stueck.is_none() && !puffer.is_empty()) {
                ziel.write_all(&puffer)
                    .await
                    .map_err(|e| format!("Platte: {e}"))?;
                ziel.flush().await.map_err(|e| format!("Platte: {e}"))?;
                da += puffer.len() as u64;
                puffer.clear();
                let _ = stand.send(Stand::Laeuft(da));
            }
            if stueck.is_none() {
                break;
            }
        }
    }
    ziel.sync_all().await.map_err(|e| e.to_string())?;
    drop(ziel);
    let summe = hex::encode(hash.finalize());
    if da != datei.groesse || summe != datei.sha256 {
        // Vollständig und doch falsch – oder zu kurz und sauber beendet: Das
        // ist kein Abriss, sondern die falsche Datei. Weg damit.
        let _ = tokio::fs::remove_file(&teil).await;
        return Err(format!("Prüfsumme oder Grösse falsch ({da} Bytes)"));
    }
    tokio::fs::rename(&teil, pfad)
        .await
        .map_err(|e| format!("nicht ablegbar: {e}"))?;
    tracing::info!(name = %datei.name, groesse = da, "Sprachmodell geladen");
    Ok(())
}

/// `Range: bytes=a-` oder `bytes=a-b` (ein Bereich). `None`: ganze Datei.
/// `Err`: nicht erfüllbar.
fn bereich(kopf: &HeaderMap, groesse: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(wert) = kopf.get(header::RANGE).and_then(|w| w.to_str().ok()) else {
        return Ok(None);
    };
    let Some(rest) = wert.trim().strip_prefix("bytes=") else {
        return Ok(None);
    };
    if rest.contains(',') {
        return Ok(None); // mehrere Bereiche: dann eben alles
    }
    let (von, bis) = rest.split_once('-').ok_or(())?;
    let (von, bis) = match (von.trim(), bis.trim()) {
        ("", n) => {
            // bytes=-500: die letzten 500
            let n: u64 = n.parse().map_err(|_| ())?;
            (groesse.saturating_sub(n), groesse.saturating_sub(1))
        }
        (a, "") => (a.parse().map_err(|_| ())?, groesse.saturating_sub(1)),
        (a, b) => (
            a.parse().map_err(|_| ())?,
            b.parse::<u64>()
                .map_err(|_| ())?
                .min(groesse.saturating_sub(1)),
        ),
    };
    if von >= groesse || bis < von {
        return Err(());
    }
    Ok(Some((von, bis + 1)))
}

/// Liest `[von, bis)` aus der Datei, auch während sie noch geschrieben wird:
/// Was fehlt, wird abgewartet. Bricht das Holen ab, bricht auch die Antwort
/// ab – das Gerät macht später mit `Range` weiter.
fn folgen(
    pfad: PathBuf,
    von: u64,
    bis: u64,
    groesse: u64,
    stand: Option<watch::Receiver<Stand>>,
) -> impl futures_util::Stream<Item = std::io::Result<Bytes>> {
    struct Lage {
        pfad: PathBuf,
        datei: Option<tokio::fs::File>,
        pos: u64,
        bis: u64,
        groesse: u64,
        stand: Option<watch::Receiver<Stand>>,
        aus: bool,
    }
    let lage = Lage {
        pfad,
        datei: None,
        pos: von,
        bis,
        groesse,
        stand,
        aus: false,
    };
    futures_util::stream::unfold(lage, |mut l| async move {
        if l.aus {
            return None;
        }
        match naechstes(
            &mut l.pfad,
            &mut l.datei,
            &mut l.pos,
            l.bis,
            l.groesse,
            &mut l.stand,
        )
        .await
        {
            Ok(Some(stueck)) => Some((Ok(stueck), l)),
            Ok(None) => None,
            Err(e) => {
                l.aus = true;
                Some((Err(e), l))
            }
        }
    })
}

/// Ein Stück für [`folgen`]; `Ok(None)` am Ende des Bereichs.
async fn naechstes(
    pfad: &mut PathBuf,
    datei: &mut Option<tokio::fs::File>,
    pos: &mut u64,
    bis: u64,
    groesse: u64,
    stand: &mut Option<watch::Receiver<Stand>>,
) -> std::io::Result<Option<Bytes>> {
    let abriss = || std::io::Error::other("Modelldatei nicht vollständig geholt");
    loop {
        if *pos >= bis {
            return Ok(None);
        }
        let verfuegbar = match stand.as_mut().map(|s| *s.borrow_and_update()) {
            None | Some(Stand::Fertig) => groesse,
            Some(Stand::Laeuft(n)) => n,
            Some(Stand::Fehler) => return Err(abriss()),
        };
        if verfuegbar <= *pos {
            let Some(s) = stand.as_mut() else {
                return Err(abriss());
            };
            if s.changed().await.is_err() && *s.borrow() != Stand::Fertig {
                return Err(abriss());
            }
            continue;
        }
        if datei.is_none() {
            // Erst die Zwischendatei; ist sie schon umbenannt, die fertige.
            let mut d = match tokio::fs::File::open(zwischen(pfad)).await {
                Ok(d) => d,
                Err(_) => tokio::fs::File::open(&*pfad).await?,
            };
            d.seek(std::io::SeekFrom::Start(*pos)).await?;
            *datei = Some(d);
        }
        let mehr = (verfuegbar.min(bis) - *pos).min(64 * 1024) as usize;
        let mut puffer = vec![0u8; mehr];
        let Some(d) = datei.as_mut() else {
            return Err(abriss());
        };
        let n = d.read(&mut puffer).await?;
        if n == 0 {
            return Err(abriss());
        }
        puffer.truncate(n);
        *pos += n as u64;
        return Ok(Some(Bytes::from(puffer)));
    }
}

pub async fn datei_abrufen(
    State(state): State<AppState>,
    user: AuthUser,
    Path(sha256): Path<String>,
    kopf: HeaderMap,
) -> AppResult<Response> {
    if !an() {
        return Err(AppError::nicht_verfuegbar(
            "Sprachnachrichten als Text sind auf diesem Server aus.",
        ));
    }
    let Some(datei) = datei_suchen(&sha256) else {
        return Err(AppError::not_found("Unbekannte Modelldatei"));
    };
    if !state
        .drossel
        .erlaubt(&format!("sprache-zu-text:{}", user.id()), BREMSE)
    {
        return Err(AppError::too_many(
            "Zu viele Modelle in kurzer Zeit. Versuch es in einer Stunde noch einmal.",
        ));
    }
    let Ok(bereich) = bereich(&kopf, datei.groesse) else {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{}", datei.groesse))
            .body(Body::empty())
            .map_err(|_| AppError::internal("Antwort nicht baubar"));
    };
    let (von, bis) = bereich.unwrap_or((0, datei.groesse));

    let pfad = ablage().join(&datei.sha256);
    let stand = if passt(&pfad, datei).await {
        None
    } else {
        let mut stand = holen_starten(&state, datei, pfad.clone())?;
        // Warten, bis genug da ist (oder alles, bei kleinen Dateien).
        let noetig = (von + VORLAUF).min(datei.groesse);
        loop {
            let jetzt = *stand.borrow_and_update();
            match jetzt {
                Stand::Fertig => break,
                Stand::Laeuft(n) if n >= noetig && n > von => break,
                Stand::Fehler => {
                    return Err(AppError::upstream(
                        "Das Sprachmodell kam nicht vollständig oder beschädigt an. Versuch es später noch einmal.",
                    ))
                }
                Stand::Laeuft(_) => {}
            }
            if stand.changed().await.is_err() && *stand.borrow() != Stand::Fertig {
                if passt(&pfad, datei).await {
                    break;
                }
                return Err(AppError::upstream(
                    "Das Sprachmodell kam nicht vollständig oder beschädigt an. Versuch es später noch einmal.",
                ));
            }
        }
        Some(stand)
    };

    let mut antwort = Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, bis - von)
        .header(header::ACCEPT_RANGES, "bytes")
        // Der Name ist die Prüfsumme: Unter dieser Adresse ändert sich nie
        // etwas, das Gerät darf die Antwort für immer behalten.
        .header(
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        );
    if bereich.is_some() {
        antwort = antwort.status(StatusCode::PARTIAL_CONTENT).header(
            header::CONTENT_RANGE,
            format!("bytes {von}-{}/{}", bis - 1, datei.groesse),
        );
    }
    antwort
        .body(Body::from_stream(folgen(
            pfad,
            von,
            bis,
            datei.groesse,
            stand,
        )))
        .map_err(|_| AppError::internal("Antwort nicht baubar"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_katalog_ist_lesbar() {
        let k = live_katalog();
        assert!(k.lizenz.starts_with("GPL-3.0"));
        for p in &k.pakete {
            assert!(!p.sprachen.is_empty(), "{}", p.id);
            for typ in ["modell", "vad"] {
                assert_eq!(p.dateien.iter().filter(|d| d.typ == typ).count(), 1);
            }
            for d in &p.dateien {
                assert_eq!(d.sha256.len(), 64);
                assert!(!d.pfad.contains("/main/") && !d.pfad.contains(".."));
                assert!(datei_suchen(&d.sha256).is_some());
            }
        }
        // Jede Sprache genau einmal, sonst wäre nicht klar, welches Paket gilt.
        let mut alle: Vec<_> = k.pakete.iter().flat_map(|p| &p.sprachen).collect();
        let zahl = alle.len();
        alle.sort();
        alle.dedup();
        assert_eq!(alle.len(), zahl);
        for noetig in ["de", "en", "fr", "tr", "uk"] {
            assert!(alle.iter().any(|s| *s == noetig), "{noetig}");
        }
    }

    #[test]
    fn stimmen_sind_lesbar_und_frei() {
        let k = stimmen_katalog();
        for s in &k.stimmen {
            for typ in ["stimme", "config"] {
                assert_eq!(s.dateien.iter().filter(|d| d.typ == typ).count(), 1);
            }
            // Viele Piper-Stimmen sind nur nicht kommerziell frei.
            assert!(
                ["CC0-1.0", "CC-BY-4.0", "Apache-2.0", "public domain"]
                    .contains(&s.lizenz.as_str()),
                "{}: {}",
                s.id,
                s.lizenz
            );
            assert_eq!(
                s.lizenz.starts_with("CC-BY"),
                s.urheber.is_some(),
                "{}",
                s.id
            );
            for d in &s.dateien {
                assert_eq!(d.sha256.len(), 64);
                assert!(!d.pfad.contains("/main/") && !d.pfad.contains(".."));
                assert!(datei_suchen(&d.sha256).is_some());
            }
        }
        assert!(k.stimmen.iter().any(|s| s.sprache == "de"));
    }

    #[test]
    fn katalog_ist_lesbar() {
        let k = katalog();
        assert!(!k.pakete.is_empty());
        for p in &k.pakete {
            for typ in ["encoder", "decoder", "vocab"] {
                assert!(
                    p.dateien.iter().any(|d| d.typ == typ),
                    "{} ohne {typ}",
                    p.id
                );
            }
            for d in &p.dateien {
                assert_eq!(d.sha256.len(), 64);
                assert!(d.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
                // Auf einen Commit festgenagelt, nie auf einen Zweig.
                assert!(!d.pfad.contains("/main/"), "{}", d.pfad);
                assert!(!d.pfad.contains(".."), "{}", d.pfad);
            }
        }
        assert!(datei_suchen(&k.pakete[0].dateien[0].sha256).is_some());
        assert!(datei_suchen(&"0".repeat(64)).is_none());
        // Turbo: 128 Mel-Bänder, 100 Sprachen – sonst stimmen die Tokens nicht.
        let turbo = k
            .pakete
            .iter()
            .find(|p| p.id == "whisper-large-v3-turbo")
            .expect("Turbo im Katalog");
        assert_eq!((turbo.mel, turbo.sprachen), (128, 100));
        assert_eq!(turbo.fuer, "grafik");
        let small = k.pakete.iter().find(|p| p.id == "whisper-small").unwrap();
        assert_eq!((small.mel, small.sprachen), (80, 99));
    }

    fn kopf(range: &str) -> HeaderMap {
        let mut k = HeaderMap::new();
        k.insert(header::RANGE, range.parse().unwrap());
        k
    }

    #[test]
    fn bereiche() {
        assert_eq!(bereich(&HeaderMap::new(), 100), Ok(None));
        assert_eq!(bereich(&kopf("bytes=10-"), 100), Ok(Some((10, 100))));
        assert_eq!(bereich(&kopf("bytes=10-19"), 100), Ok(Some((10, 20))));
        assert_eq!(bereich(&kopf("bytes=90-500"), 100), Ok(Some((90, 100))));
        assert_eq!(bereich(&kopf("bytes=-30"), 100), Ok(Some((70, 100))));
        assert_eq!(bereich(&kopf("bytes=100-"), 100), Err(()));
        assert_eq!(bereich(&kopf("bytes=20-10"), 100), Err(()));
        assert_eq!(bereich(&kopf("bytes=0-1,5-6"), 100), Ok(None));
        assert_eq!(bereich(&kopf("zeilen=1-2"), 100), Ok(None));
    }

    /// Ein Dienst, der beim ersten Mal mittendrin abreisst und beim zweiten
    /// Mal ab der gewünschten Stelle weitergibt – wie eine wackelige Leitung.
    #[tokio::test]
    async fn holt_nach_abriss_weiter_und_folgt_der_wachsenden_datei() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::{Arc, Mutex};

        let inhalt: Arc<Vec<u8>> = Arc::new((0..3_000_000u32).map(|i| (i % 251) as u8).collect());
        let anfragen = Arc::new(AtomicUsize::new(0));
        let bereiche = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let (i2, a2, b2) = (inhalt.clone(), anfragen.clone(), bereiche.clone());
        let dienst = axum::Router::new().fallback(move |kopf: HeaderMap| {
            let (inhalt, anfragen, bereiche) = (i2.clone(), a2.clone(), b2.clone());
            async move {
                let nr = anfragen.fetch_add(1, Ordering::SeqCst);
                let range = kopf
                    .get(header::RANGE)
                    .map(|w| w.to_str().unwrap().to_string());
                bereiche.lock().unwrap().push(range.clone());
                if nr == 0 {
                    // Die erste Hälfte in kleinen Stücken (jedes geht wirklich
                    // hinaus, bevor das nächste kommt), dann Abriss.
                    let stuecke: Vec<Bytes> = inhalt[..1_500_000]
                        .chunks(100_000)
                        .map(Bytes::copy_from_slice)
                        .collect();
                    let strom =
                        futures_util::stream::unfold(stuecke.into_iter(), |mut rest| async move {
                            tokio::time::sleep(Duration::from_millis(20)).await;
                            rest.next()
                                .map(|stueck| (Ok::<_, std::io::Error>(stueck), rest))
                        })
                        .chain(futures_util::stream::once(async {
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            Err(std::io::Error::other("Leitung weg"))
                        }));
                    return Response::builder()
                        .header(header::CONTENT_LENGTH, inhalt.len())
                        .body(Body::from_stream(strom))
                        .unwrap();
                }
                let ab: usize = range
                    .as_deref()
                    .and_then(|r| r.strip_prefix("bytes="))
                    .and_then(|r| r.strip_suffix('-'))
                    .map(|r| r.parse().unwrap())
                    .unwrap_or(0);
                Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {ab}-{}/{}", inhalt.len() - 1, inhalt.len()),
                    )
                    .body(Body::from(inhalt[ab..].to_vec()))
                    .unwrap()
            }
        });
        let lauscher = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let adresse = format!("http://{}/datei", lauscher.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(lauscher, dienst).await.unwrap() });

        let datei = Datei {
            typ: "encoder".into(),
            name: "probe.onnx".into(),
            groesse: inhalt.len() as u64,
            sha256: hex::encode(Sha256::digest(inhalt.as_slice())),
            pfad: "probe".into(),
        };
        let ordner = std::env::temp_dir().join(format!("stt-probe-{}", uuid::Uuid::now_v7()));
        let pfad = ordner.join(&datei.sha256);
        // Ohne Proxy aus der Umgebung: Der Dienst läuft auf diesem Rechner.
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // 1. Abriss: Fehler, aber der Anfang bleibt liegen.
        let (sender, _) = watch::channel(Stand::Laeuft(0));
        assert!(herunterladen(&client, &datei, &adresse, &pfad, &sender)
            .await
            .is_err());
        assert!(!pfad.exists());
        let anfang = std::fs::metadata(zwischen(&pfad)).unwrap().len();
        assert!(anfang > 0 && anfang < datei.groesse, "{anfang}");

        // 2. Weiter ab dort; wer gleichzeitig liest, bekommt alles in Reihe.
        let (sender, empfaenger) = watch::channel(Stand::Laeuft(0));
        let leser = tokio::spawn(
            folgen(
                pfad.clone(),
                0,
                datei.groesse,
                datei.groesse,
                Some(empfaenger),
            )
            .map(|s| s.unwrap().to_vec())
            .concat(),
        );
        herunterladen(&client, &datei, &adresse, &pfad, &sender)
            .await
            .unwrap();
        // Der Leser darf schon fertig sein (dann hört keiner mehr zu).
        let _ = sender.send(Stand::Fertig);
        drop(sender);
        let gelesen = leser.await.unwrap();
        assert_eq!(gelesen.len(), inhalt.len());
        assert!(gelesen == *inhalt);
        assert_eq!(std::fs::read(&pfad).unwrap(), *inhalt);
        assert!(!zwischen(&pfad).exists());
        let b = bereiche.lock().unwrap().clone();
        assert_eq!(b[0], None);
        assert_eq!(b[1].as_deref(), Some(format!("bytes={anfang}-").as_str()));

        // 3. Ein Ausschnitt aus der fertigen Datei.
        let stueck: Vec<u8> = folgen(pfad.clone(), 10, 20, datei.groesse, None)
            .map(|s| s.unwrap().to_vec())
            .concat()
            .await;
        assert_eq!(stueck, inhalt[10..20]);

        // 4. Falsche Bytes in voller Länge: verworfen, nichts bleibt.
        let falsch = Datei {
            sha256: "0".repeat(64),
            ..datei.clone()
        };
        let pfad2 = ordner.join("falsch");
        let (sender, _) = watch::channel(Stand::Laeuft(0));
        assert!(herunterladen(&client, &falsch, &adresse, &pfad2, &sender)
            .await
            .is_err());
        assert!(!pfad2.exists() && !zwischen(&pfad2).exists());
        let _ = std::fs::remove_dir_all(&ordner);
    }
}
