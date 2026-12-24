//! Instanzen – mehrere vollständig getrennte Gemeinschaften auf einem Server.
//!
//! # Was eine Instanz ist
//!
//! Ein eigenes Postgres-Schema mit dem kompletten Satz Tabellen (Chats,
//! Sammlungen, Termine, Mitglieder, Einladungscodes, Push-Abos, Mails …), ein
//! eigener Verbindungsvorrat mit `search_path = instanz_<id>, public`, ein
//! eigenes Geheimnis für Tokens, ein eigener Echtzeitkanal und ein eigener
//! Präfix in der Dateiablage. Die erste Instanz ist das bestehende Schema
//! `public` – unverändert, nichts wird verschoben oder umgeschrieben.
//!
//! # Warum die Trennung im Vorrat und nicht in `where`
//!
//! Die App hat weit über tausend Abfragen. Eine Trennung über eine zusätzliche
//! Spalte hiesse, jede davon richtig zu erweitern – und eine vergessene Stelle
//! wäre ein Leck. Hier sieht eine Anfrage an Instanz B physisch nur das Schema
//! von B: Ihr Zustand (`AppState`) hat keinen anderen Vorrat. Ein Token von A
//! ist mit dem Geheimnis von A unterschrieben und scheitert in B schon an der
//! Unterschrift.
//!
//! # Was global ist
//!
//! Die Anmeldung: Benutzername, E-Mail, Passwort, Passkeys, zweiter Faktor und
//! Sitzungen. Sie liegen in der „Heimat“ eines Kontos – der Instanz, in der es
//! angelegt wurde (bei allen bestehenden Konten die erste). Das Verzeichnis
//! `konten.konten` sagt, wo; `konten.mitglieder`, wer wo Mitglied ist. Das
//! Profil (Name, Bild, Über mich, Privatsphäre) gibt es je Instanz.
//!
//! # Der Schalter
//!
//! `INSTANZEN=an`. Ohne ihn gibt es nur die erste Instanz, kein Verteiler
//! steht vor dem Router, kein Token trägt eine Instanz – alles wie bisher.

pub mod austritt;
pub mod dienste;
pub mod konten;
pub mod loeschen;
pub mod symbol;
pub mod verteiler;

use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use uuid::Uuid;

use crate::config::Config;
use crate::drossel::Drossel;
use crate::error::{AppError, AppResult};
use crate::push::PushService;
use crate::state::AppState;
use crate::storage::Storage;

/// Die erste Instanz – das bestehende Schema `public`.
pub const ERSTE: i32 = 1;
/// … und ihr Name in Adressen.
pub const ERSTE_SLUG: &str = "haupt";

/// Kopfzeile, mit der die App sagt, in welcher Instanz sie gerade ist.
pub const KOPF: &str = "x-initiative-instanz";

/// Abfrageparameter mit derselben Bedeutung – für Adressen ohne Kopfzeilen
/// (Bilder, Echtzeit-Leitung, Kalender-Abo, Links in Mails, App-Symbole).
pub const PARAMETER: &str = "instanz";

/// Was eine Anfrage über ihre Instanz weiss.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstanzInfo {
    pub id: i32,
    pub slug: String,
    pub name: String,
    pub schema: String,
}

impl InstanzInfo {
    /// Die erste Instanz, so wie sie vor jeder Datenbankabfrage feststeht.
    pub fn erste() -> Self {
        Self {
            id: ERSTE,
            slug: ERSTE_SLUG.into(),
            name: "Initiative".into(),
            schema: "public".into(),
        }
    }

    pub fn ist_erste(&self) -> bool {
        self.id == ERSTE
    }

    /// Die Instanz im Zugriffstoken: `None` bei der ersten, damit deren
    /// Tokens genau so aussehen wie vor den Instanzen.
    pub fn im_token(&self) -> Option<i32> {
        (!self.ist_erste()).then_some(self.id)
    }
}

/// Der Name des Schemas einer Instanz. Nur aus der Zahl gebaut – kein Text
/// von aussen gerät je in ein `create schema`.
pub fn schema_fuer(id: i32) -> String {
    if id == ERSTE {
        "public".into()
    } else {
        format!("instanz_{id}")
    }
}

/// Das Geheimnis einer Instanz für Tokens (Zugang, Medien-Keks, Tickets …).
///
/// Die erste behält `JWT_SECRET` – ihre Tokens bleiben gültig. Jede weitere
/// bekommt ein davon abgeleitetes: Ein Token aus A trägt dann eine
/// Unterschrift, die in B nicht passt, ganz gleich, wie es nach B gelangt.
pub fn geheimnis_fuer(basis: &str, id: i32) -> String {
    if id == ERSTE {
        return basis.to_string();
    }
    use hmac::{Hmac, Mac};
    let mut mac =
        Hmac::<sha2::Sha256>::new_from_slice(basis.as_bytes()).expect("HMAC nimmt jede Länge");
    mac.update(format!("initiative-instanz:{id}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Adresse des App-Symbols einer Instanz (`GET /instanz/symbol`), mit Stand –
/// ein neues Logo oder ein neuer Name ergibt eine neue Adresse.
/// `abzeichen`: das kleine Zeichen für die Statusleiste.
pub fn symbol_adresse(
    basis: &Config,
    slug: &str,
    name: &str,
    branding: &serde_json::Value,
    kante: u32,
    abzeichen: bool,
) -> String {
    marke_anhaengen(
        &format!(
            "{}/api/v1/instanz/symbol?kante={kante}{}&v={}",
            basis.public_api_url.trim_end_matches('/'),
            if abzeichen { "&abzeichen=1" } else { "" },
            symbol::stand(name, slug, branding, abzeichen)
        ),
        slug,
    )
}

/**
 * Was die Mitteilungen einer Instanz tragen: ihren Namen, ihr Symbol und ihr
 * Abzeichen. Die erste behält beides von der App (der Dienst-Arbeiter setzt
 * es ohne Angabe), ausser ihre Admins haben eigenes hochgeladen. Jede weitere
 * hat immer ihr eigenes – das hochgeladene oder das aus ihren
 * Anfangsbuchstaben.
 */
pub fn push_marke(
    basis: &Config,
    id: i32,
    slug: &str,
    name: &str,
    branding: &serde_json::Value,
) -> crate::push::PushMarke {
    let erste = id == ERSTE;
    crate::push::PushMarke {
        name: name.to_string(),
        symbol: (!erste || branding.get("logoStand").is_some())
            .then(|| symbol_adresse(basis, slug, name, branding, 192, false)),
        abzeichen: (!erste || branding.get("abzeichenStand").is_some())
            .then(|| symbol_adresse(basis, slug, name, branding, 96, true)),
    }
}

/// Unter diesem Pfad läuft die App einer Instanz: `/i/<slug>/…`.
pub const APP_PFAD: &str = "/i/";

/// Was der Server (oder eine eigene Seite) beantwortet und nicht die App.
const KEINE_APP: [&str; 8] = [
    "api",
    "ws",
    "livekit",
    "tv",
    "datenschutz",
    "impressum",
    "healthz",
    "readyz",
];

/// Wo in einer Adresse der Pfad beginnt (`https://host` oder nur ein Pfad).
fn pfad_beginn(adresse: &str) -> usize {
    match adresse.find("://") {
        Some(schema) => {
            let ab = schema + 3;
            adresse[ab..]
                .find(['/', '?', '#'])
                .map_or(adresse.len(), |i| ab + i)
        }
        None => 0,
    }
}

/// Führt die Adresse in die App (statt zur API oder einer Seite des Servers)?
pub fn ist_app_adresse(adresse: &str) -> bool {
    let pfad = &adresse[pfad_beginn(adresse)..];
    let erstes = pfad
        .trim_start_matches('/')
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    !KEINE_APP.contains(&erstes)
}

/**
 * Die Instanz in eine Adresse schreiben.
 *
 * **App:** als Pfad, `/i/<slug>/chats/1`. Android ordnet installierte Apps
 * nach ihrem Bereich (`scope`) zu; mit einem gemeinsamen Bereich `/` und nur
 * `?instanz=` hielt Chrome jede weitere Instanz für „bereits installiert“ und
 * öffnete Mitteilungen in irgendeiner der Apps.
 *
 * **API und Seiten des Servers:** `?instanz=<slug>`, vor einem `#…`.
 */
pub fn marke_anhaengen(adresse: &str, slug: &str) -> String {
    if ist_app_adresse(adresse) {
        let (herkunft, pfad) = adresse.split_at(pfad_beginn(adresse));
        let rest = pfad.strip_prefix('/').unwrap_or(pfad);
        return format!("{herkunft}{APP_PFAD}{}/{rest}", urlencoding::encode(slug));
    }
    let (vorne, anker) = match adresse.split_once('#') {
        Some((vorne, anker)) => (vorne, Some(anker)),
        None => (adresse, None),
    };
    let trenner = if vorne.contains('?') { '&' } else { '?' };
    let mut aus = format!("{vorne}{trenner}{PARAMETER}={}", urlencoding::encode(slug));
    if let Some(anker) = anker {
        aus.push('#');
        aus.push_str(anker);
    }
    aus
}

/// Ein Slug: klein, Buchstaben, Ziffern, Bindestrich, 2 bis 40 Zeichen.
pub fn slug_pruefen(roh: &str) -> AppResult<String> {
    let slug = roh.trim().to_lowercase();
    let gut = (2..=40).contains(&slug.len())
        && slug
            .chars()
            .all(|z| z.is_ascii_lowercase() || z.is_ascii_digit() || z == '-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug.parse::<i64>().is_err();
    if !gut {
        return Err(AppError::validation(vec![(
            "slug",
            "2 bis 40 Zeichen: kleine Buchstaben, Ziffern und Bindestriche (nicht nur Ziffern)"
                .to_string(),
        )]));
    }
    Ok(slug)
}

/// Eine Zeile aus `konten.instanzen`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct InstanzZeile {
    pub id: i32,
    pub slug: String,
    pub name: String,
    pub schema_name: String,
    pub aktiv: bool,
    pub hosts: Vec<String>,
    pub branding: serde_json::Value,
    pub abgeschaltet_at: Option<chrono::DateTime<chrono::Utc>>,
    /// Gesetzt, solange die Instanz gelöscht wird (siehe [`loeschen`]).
    pub loeschen_ab: Option<chrono::DateTime<chrono::Utc>>,
}

/// Was aus `konten.instanzen` gelesen wird – für [`InstanzZeile`].
const ZEILE: &str = "select id, slug, name, schema_name, aktiv, hosts, branding,
                            abgeschaltet_at, loeschen_ab
                       from konten.instanzen";

/// Der Name, den die Gemeinschaft trägt – in Mails, Mitteilungen, Kalendern
/// und Seiten des Servers. Ohne Schalter „Initiative“ wie bisher; mit Schalter
/// der Name der Instanz (auch der ersten, wenn ein globaler Admin sie
/// umbenennt), frisch aus dem Verzeichnis statt aus dem beim Hochfahren
/// gebauten Zustand – ein Umbenennen wirkt so sofort.
pub fn name_von(state: &AppState) -> String {
    if !state.instanzen.an {
        return InstanzInfo::erste().name;
    }
    state
        .instanzen
        .anzeigename(state.instanz.id)
        .unwrap_or_else(|| state.instanz.name.clone())
}

/**
 * Alle Instanzen dieses Prozesses – ihre Zustände und Router.
 *
 * Jede `AppState` trägt einen Verweis hierher. Mit ausgeschaltetem Schalter
 * steht hier nur, dass er aus ist: Es wird nichts nachgeschlagen, nichts
 * gebaut, und der Zustand der ersten Instanz wird nicht festgehalten (sonst
 * hielten Tests, die viele Zustände anlegen, alle Vorräte ewig am Leben).
 */
pub struct Instanzen {
    pub an: bool,
    basis: Arc<Config>,
    warm: Arc<dyn Storage>,
    kalt: Option<Arc<dyn Storage>>,
    push: Arc<PushService>,
    drossel: Arc<Drossel>,
    erste: OnceLock<AppState>,
    zustaende: RwLock<HashMap<i32, AppState>>,
    router: RwLock<HashMap<i32, axum::Router>>,
    /// Slug → Kennung, nur aktive Instanzen.
    namen: RwLock<HashMap<String, i32>>,
    /// Hostname → Kennung (Rückfall „eine Subdomain je Instanz“).
    wirte: RwLock<HashMap<String, i32>>,
    /// Kennung → Name und Marke, alle Zeilen (für [`name_von`] und die
    /// Symbole in Mitteilungen).
    marken: RwLock<HashMap<i32, (String, String, serde_json::Value)>>,
    anlegen: tokio::sync::Mutex<()>,
}

impl Instanzen {
    pub fn neu(
        basis: Arc<Config>,
        warm: Arc<dyn Storage>,
        kalt: Option<Arc<dyn Storage>>,
        push: Arc<PushService>,
        drossel: Arc<Drossel>,
    ) -> Self {
        Self {
            an: basis.instanzen,
            basis,
            warm,
            kalt,
            push,
            drossel,
            erste: OnceLock::new(),
            zustaende: RwLock::new(HashMap::new()),
            router: RwLock::new(HashMap::new()),
            namen: RwLock::new(HashMap::new()),
            wirte: RwLock::new(HashMap::new()),
            marken: RwLock::new(HashMap::new()),
            anlegen: tokio::sync::Mutex::new(()),
        }
    }

    /// Hält den Zustand der ersten Instanz fest – nur mit Schalter.
    pub(crate) fn erste_setzen(&self, state: AppState) {
        if self.an {
            // Auch die Mitteilungen der ersten tragen ihre Instanz: Der
            // Dienst-Arbeiter öffnet beim Tippen sonst irgendein Fenster.
            state.push.instanz_setzen(&InstanzInfo::erste().slug);
            let _ = self.erste.set(state);
        }
    }

    /// Die Einstellungen, mit denen jede Instanz beginnt.
    pub(crate) fn basis(&self) -> &Arc<Config> {
        &self.basis
    }

    /// Die rohen Ablagen einer Instanz mit ihrem Präfix `i/<id>/` – ohne
    /// Weiche und Tresor (für das Löschen; siehe [`loeschen`]).
    pub(crate) fn ablagen(&self, id: i32) -> (Arc<dyn Storage>, Option<Arc<dyn Storage>>) {
        let praefix = format!("i/{id}/");
        let warm: Arc<dyn Storage> = Arc::new(crate::storage::praefix::Praefix::neu(
            self.warm.clone(),
            praefix.clone(),
        ));
        let kalt = self.kalt.clone().map(|kalt| {
            Arc::new(crate::storage::praefix::Praefix::neu(kalt, praefix.clone()))
                as Arc<dyn Storage>
        });
        (warm, kalt)
    }

    /// Name einer Instanz (aus dem zuletzt gelesenen Verzeichnis).
    pub fn anzeigename(&self, id: i32) -> Option<String> {
        self.marken
            .read()
            .ok()
            .and_then(|liste| liste.get(&id).map(|(_, name, _)| name.clone()))
    }

    /// Kennung, Name und Marke (`branding`) einer Instanz – zwischengespeichert.
    pub fn marke(&self, id: i32) -> Option<(String, String, serde_json::Value)> {
        self.marken
            .read()
            .ok()
            .and_then(|liste| liste.get(&id).cloned())
    }

    /// Der Vorrat der ersten Instanz (`public`) – dort liegen auch die
    /// globalen Tabellen (`konten.*`).
    pub fn haupt_pool(&self) -> AppResult<PgPool> {
        self.erste
            .get()
            .map(|state| state.pool.clone())
            .ok_or_else(|| AppError::internal("Instanzen sind nicht eingeschaltet"))
    }

    /// Der Zustand einer Instanz – gebaut beim ersten Gebrauch.
    pub async fn zustand(&self, id: i32) -> AppResult<AppState> {
        if !self.an {
            return Err(AppError::not_found("Instanz nicht gefunden"));
        }
        if id == ERSTE {
            return self
                .erste
                .get()
                .cloned()
                .ok_or_else(|| AppError::internal("Erste Instanz fehlt"));
        }
        if let Some(state) = self.zwischengespeichert(id) {
            return Ok(state);
        }
        let _sperre = self.anlegen.lock().await;
        if let Some(state) = self.zwischengespeichert(id) {
            return Ok(state);
        }
        let zeile = self
            .zeile(id)
            .await?
            .ok_or_else(|| AppError::not_found("Instanz nicht gefunden"))?;
        let state = self.bauen(&zeile).await?;
        if let Ok(mut liste) = self.zustaende.write() {
            liste.insert(id, state.clone());
        }
        Ok(state)
    }

    fn zwischengespeichert(&self, id: i32) -> Option<AppState> {
        self.zustaende
            .read()
            .ok()
            .and_then(|liste| liste.get(&id).cloned())
    }

    /// Der Router einer aktiven Instanz (für den Verteiler).
    pub async fn router(&self, id: i32) -> AppResult<axum::Router> {
        if let Some(router) = self.router.read().ok().and_then(|r| r.get(&id).cloned()) {
            return Ok(router);
        }
        if id != ERSTE && !self.ist_aktiv(id).await {
            return Err(AppError::not_found("Diese Instanz gibt es nicht (mehr)."));
        }
        let state = self.zustand(id).await?;
        let router = crate::app::build_einzeln(state);
        if let Ok(mut liste) = self.router.write() {
            liste.insert(id, router.clone());
        }
        Ok(router)
    }

    async fn ist_aktiv(&self, id: i32) -> bool {
        if self
            .namen
            .read()
            .map(|namen| namen.values().any(|wert| *wert == id))
            .unwrap_or(false)
        {
            return true;
        }
        self.neu_laden().await;
        self.namen
            .read()
            .map(|namen| namen.values().any(|wert| *wert == id))
            .unwrap_or(false)
    }

    /// Slug (oder Zahl) → Kennung einer aktiven Instanz.
    pub async fn kennung(&self, angabe: &str) -> Option<i32> {
        let angabe = angabe.trim().to_lowercase();
        if angabe.is_empty() {
            return None;
        }
        if let Some(id) = self.nachschlagen(&angabe) {
            return Some(id);
        }
        self.neu_laden().await;
        self.nachschlagen(&angabe)
    }

    fn nachschlagen(&self, angabe: &str) -> Option<i32> {
        let namen = self.namen.read().ok()?;
        if let Some(id) = namen.get(angabe) {
            return Some(*id);
        }
        let zahl: i32 = angabe.parse().ok()?;
        namen.values().any(|id| *id == zahl).then_some(zahl)
    }

    /// Die Kennungen aller aktiven Instanzen (frisch gelesen).
    pub async fn aktive_kennungen(&self) -> Vec<i32> {
        self.neu_laden().await;
        let mut ids: Vec<i32> = self
            .namen
            .read()
            .map(|namen| namen.values().copied().collect())
            .unwrap_or_default();
        ids.sort_unstable();
        ids
    }

    /// Hostname → Instanz, falls eine Subdomain eingetragen ist.
    pub fn wirt(&self, host: &str) -> Option<i32> {
        let host = host
            .split(':')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        self.wirte.read().ok()?.get(&host).copied()
    }

    /// Liest Slugs und Hostnamen neu ein (nach Anlegen, Umbenennen, Löschen).
    pub async fn neu_laden(&self) {
        let Ok(pool) = self.haupt_pool() else {
            return;
        };
        let Ok(zeilen) =
            sqlx::query_as::<_, (i32, String, String, Vec<String>, bool, serde_json::Value)>(
                "select id, slug, name, hosts, aktiv and loeschen_ab is null, branding
               from konten.instanzen",
            )
            .fetch_all(&pool)
            .await
        else {
            return;
        };
        let mut namen = HashMap::new();
        let mut wirte = HashMap::new();
        let mut marken = HashMap::new();
        for (id, slug, name, hosts, aktiv, branding) in zeilen {
            marken.insert(id, (slug.clone(), name, branding));
            if !aktiv {
                continue;
            }
            namen.insert(slug, id);
            for host in hosts {
                wirte.insert(host.to_ascii_lowercase(), id);
            }
        }
        // Name und Symbol in die Mitteilungen der laufenden Instanzen.
        let mut laufend: Vec<AppState> = self
            .zustaende
            .read()
            .map(|liste| liste.values().cloned().collect())
            .unwrap_or_default();
        laufend.extend(self.erste.get().cloned());
        for state in laufend {
            if let Some((slug, name, branding)) = marken.get(&state.instanz.id) {
                state.push.marke_setzen(push_marke(
                    &self.basis,
                    state.instanz.id,
                    slug,
                    name,
                    branding,
                ));
            }
        }
        if let Ok(mut alt) = self.marken.write() {
            *alt = marken;
        }
        if let Ok(mut alt) = self.namen.write() {
            *alt = namen;
        }
        if let Ok(mut alt) = self.wirte.write() {
            *alt = wirte;
        }
    }

    pub async fn zeile(&self, id: i32) -> AppResult<Option<InstanzZeile>> {
        let pool = self.haupt_pool()?;
        Ok(
            sqlx::query_as::<_, InstanzZeile>(&format!("{ZEILE} where id = $1"))
                .bind(id)
                .fetch_optional(&pool)
                .await?,
        )
    }

    pub async fn alle(&self) -> AppResult<Vec<InstanzZeile>> {
        let pool = self.haupt_pool()?;
        Ok(
            sqlx::query_as::<_, InstanzZeile>(&format!("{ZEILE} order by id"))
                .fetch_all(&pool)
                .await?,
        )
    }

    /**
     * Eine Instanz anhalten: Router und Zustand vergessen und ihren Vorrat
     * schliessen. Damit enden auch ihre Hintergrunddienste (jeder prüft vor
     * seinem Durchgang `pool.is_closed()`) – eine abgeschaltete Instanz
     * verschickt keine Mails und Erinnerungen mehr, und eine gelöschte greift
     * nie über den `search_path` in `public` durch.
     *
     * Wer danach noch fragt (Anmeldung mit Heimat dort), bekommt einen
     * frischen Zustand ohne Dienste. Nie für die erste.
     */
    pub async fn anhalten(&self, id: i32) {
        if id == ERSTE {
            return;
        }
        if let Ok(mut liste) = self.router.write() {
            liste.remove(&id);
        }
        let alt = self
            .zustaende
            .write()
            .ok()
            .and_then(|mut liste| liste.remove(&id));
        if let Some(alt) = alt {
            // `close` markiert sofort als geschlossen und wartet dann auf die
            // ausgeliehenen Verbindungen – nicht ewig.
            let _ =
                tokio::time::timeout(std::time::Duration::from_secs(10), alt.pool.close()).await;
        }
    }

    /// Wieder eingeschaltet: einen Zustand ohne Dienste (aus der Zeit des
    /// Abschaltens) gegen einen mit Diensten tauschen.
    pub async fn wieder_starten(&self, id: i32) -> AppResult<()> {
        self.anhalten(id).await;
        self.neu_laden().await;
        self.zustand(id).await.map(|_| ())
    }

    /// Ein Name hat sich geändert: Zustand und Router neu bauen lassen, damit
    /// Mails und Links ihn tragen. Laufende Dienste der alten Fassung lesen
    /// ihren Vorrat weiter – er ist derselbe.
    pub fn vergessen(&self, id: i32) {
        if id == ERSTE {
            return;
        }
        if let Ok(mut liste) = self.router.write() {
            liste.remove(&id);
        }
    }

    /**
     * Beim Start: alle aktiven Instanzen ausser der ersten hochfahren –
     * Schema migrieren, Zustand bauen, Dienste starten. Ein Fehler in einer
     * Instanz hält die anderen nicht auf; er steht im Protokoll und unter
     * `/readyz`.
     */
    pub async fn alle_hochfahren(&self) {
        if !self.an {
            return;
        }
        if let Ok(pool) = self.haupt_pool() {
            if let Err(fehler) = konten::verzeichnis_angleichen(&pool).await {
                tracing::warn!(%fehler, "Kontenverzeichnis nicht angeglichen");
            }
        }
        self.neu_laden().await;
        // Ein unterbrochenes Löschen zu Ende bringen – im Hintergrund.
        if let Some(erste) = self.erste.get() {
            loeschen::fortsetzen(erste.clone());
        }
        let ids: Vec<i32> = self
            .namen
            .read()
            .map(|namen| namen.values().copied().filter(|id| *id != ERSTE).collect())
            .unwrap_or_default();
        for id in ids {
            if let Err(fehler) = self.zustand(id).await {
                tracing::error!(instanz = id, %fehler, "Instanz kam nicht hoch");
                if let Some(erste) = self.erste.get() {
                    erste.set_startup_problem(format!("Instanz {id}: {fehler}"));
                }
            }
        }
    }

    /**
     * Eine neue Instanz anlegen: Zeile, Schema, Migrationen, Zustand, Dienste.
     * Wer sie anlegt, wird ihr erstes Mitglied und ihr Admin.
     */
    pub async fn anlegen(
        &self,
        slug: &str,
        name: &str,
        von: Uuid,
        profil: Option<&konten::Profilvorschlag>,
    ) -> AppResult<InstanzZeile> {
        let slug = slug_pruefen(slug)?;
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 60 {
            return Err(AppError::validation(vec![(
                "name",
                "1 bis 60 Zeichen".to_string(),
            )]));
        }
        let pool = self.haupt_pool()?;
        let id: i32 = sqlx::query_scalar("select nextval('konten.instanzen_id_seq')::int")
            .fetch_one(&pool)
            .await?;
        sqlx::query(
            "insert into konten.instanzen (id, slug, name, schema_name, erstellt_von)
             values ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(&slug)
        .bind(name)
        .bind(schema_fuer(id))
        .bind(von)
        .execute(&pool)
        .await
        .map_err(|fehler| {
            if crate::mail::eindeutig_verletzt(&fehler) {
                AppError::conflict("Diese Kennung ist schon vergeben")
            } else {
                fehler.into()
            }
        })?;
        // Bezeichner aus einer Zahl – sicher zum Einsetzen.
        sqlx::query(&format!("create schema if not exists {}", schema_fuer(id)))
            .execute(&pool)
            .await?;
        self.neu_laden().await;
        let state = self.zustand(id).await?;
        konten::beitreten(&state, von, profil, true).await?;
        self.zeile(id)
            .await?
            .ok_or_else(|| AppError::internal("Instanz verschwand beim Anlegen"))
    }

    /// Baut den Zustand einer Instanz: Vorrat, Einstellungen, Ablage, Dienste.
    async fn bauen(&self, zeile: &InstanzZeile) -> AppResult<AppState> {
        let erste = self
            .erste
            .get()
            .ok_or_else(|| AppError::internal("Erste Instanz fehlt"))?;
        let schema = schema_fuer(zeile.id);
        if zeile.schema_name != schema {
            return Err(AppError::internal("Schema einer Instanz passt nicht"));
        }
        // Wird gelöscht: Ein neuer Zustand liefe die Migrationen – und legte
        // das Schema, das gerade weggeräumt wird, wieder an.
        if zeile.loeschen_ab.is_some() {
            return Err(AppError::not_found("Diese Instanz wird gerade gelöscht."));
        }
        let mut config = (*self.basis).clone();
        config.instanz_marke = Some(zeile.slug.clone());
        config.jwt_secret = geheimnis_fuer(&self.basis.jwt_secret, zeile.id);
        config.mail.absender_name = zeile.name.clone();
        // Die Notnagel-Codes aus INVITE_CODES gelten nur für die erste.
        config.invite_codes = Vec::new();
        // Eigene Teildateien: Der Aufräumer jeder Instanz löscht, was ER nicht
        // kennt – im gemeinsamen Verzeichnis wären das die Uploads der anderen.
        config.upload_teile_dir = format!(
            "{}-i{}",
            self.basis.upload_teile_dir.trim_end_matches('/'),
            zeile.id
        );
        config.database_pool_max = self.basis.database_pool_max.clamp(2, 5);
        let config = Arc::new(config);

        let optionen: PgConnectOptions = self
            .basis
            .database_url
            .parse()
            .map_err(|fehler: sqlx::Error| AppError::config(fehler.to_string()))?;
        let optionen = optionen.options([("search_path", format!("{schema},public"))]);
        // Jede Instanz hat ihren eigenen Vorrat. Ruhende Verbindungen schliessen
        // nach kurzer Zeit wieder: Sonst hielten zehn, zwanzig Instanzen je
        // fünf Verbindungen dauerhaft offen, und Postgres (Standard: 100)
        // lehnte neue ab – eine neue Instanz liess sich dann nicht mehr anlegen.
        let pool = PgPoolOptions::new()
            .max_connections(config.database_pool_max)
            .min_connections(0)
            .idle_timeout(std::time::Duration::from_secs(20))
            .acquire_timeout(std::time::Duration::from_secs(15))
            .connect_lazy_with(optionen);

        if config.run_migrations {
            sqlx::query(&format!("create schema if not exists {schema}"))
                .execute(&pool)
                .await?;
            let bericht = crate::migrate::hochfahren_im_faden(
                pool.clone(),
                &crate::MIGRATOR,
                config.repair_migrations,
            )
            .await
            .map_err(AppError::internal)?;
            for zeile in &bericht.angeglichen {
                tracing::warn!("{zeile}");
            }
            konten::schema_pruefen(&pool, &schema).await?;
        }

        let praefix = format!("i/{}/", zeile.id);
        let warm: Arc<dyn Storage> = Arc::new(crate::storage::praefix::Praefix::neu(
            self.warm.clone(),
            praefix.clone(),
        ));
        let kalt = self.kalt.clone().map(|kalt| {
            Arc::new(crate::storage::praefix::Praefix::neu(kalt, praefix.clone()))
                as Arc<dyn Storage>
        });
        let speicher = crate::storage::zusammensetzen(&config, &pool, warm, kalt);

        let info = InstanzInfo {
            id: zeile.id,
            slug: zeile.slug.clone(),
            name: zeile.name.clone(),
            schema,
        };
        let push = Arc::new(self.push.fuer_instanz(&info.slug, erste.pool.clone()));
        push.marke_setzen(push_marke(
            &self.basis,
            zeile.id,
            &zeile.slug,
            &zeile.name,
            &zeile.branding,
        ));
        let state = AppState::fuer_instanz(
            pool,
            config,
            speicher,
            push,
            self.drossel.clone(),
            Arc::new(info),
            erste.instanzen.clone(),
        );
        if zeile.aktiv {
            state.spawn_realtime_listener();
            dienste::starten(&state);
        }
        Ok(state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn die_marke_steht_vor_dem_anker() {
        assert_eq!(
            marke_anhaengen("https://a.example/chats/1", "verein"),
            "https://a.example/i/verein/chats/1"
        );
        assert_eq!(
            marke_anhaengen("https://a.example/x?y=1#t=abc", "verein"),
            "https://a.example/i/verein/x?y=1#t=abc"
        );
        for (adresse, wie) in [
            ("https://a.example/", "https://a.example/i/verein/"),
            ("https://a.example", "https://a.example/i/verein/"),
            ("/chats", "/i/verein/chats"),
            (
                "https://a.example/api/v1/x?y=1#z",
                "https://a.example/api/v1/x?y=1&instanz=verein#z",
            ),
            ("/datenschutz", "/datenschutz?instanz=verein"),
            ("/apikurs", "/i/verein/apikurs"),
        ] {
            assert_eq!(marke_anhaengen(adresse, "verein"), wie);
        }
    }

    #[test]
    fn die_erste_behaelt_ihr_geheimnis() {
        assert_eq!(
            geheimnis_fuer("geheimgeheimgeheim", 1),
            "geheimgeheimgeheim"
        );
        let zwei = geheimnis_fuer("geheimgeheimgeheim", 2);
        let drei = geheimnis_fuer("geheimgeheimgeheim", 3);
        assert_ne!(zwei, drei);
        assert_ne!(zwei, "geheimgeheimgeheim");
    }

    #[test]
    fn slugs_sind_streng() {
        assert_eq!(slug_pruefen(" Verein-2 ").unwrap(), "verein-2");
        assert!(slug_pruefen("a").is_err());
        assert!(slug_pruefen("12").is_err());
        assert!(slug_pruefen("ä-b").is_err());
        assert!(slug_pruefen("-x").is_err());
        assert!(slug_pruefen("x y").is_err());
    }

    #[test]
    fn schemata_kommen_nur_aus_zahlen() {
        assert_eq!(schema_fuer(1), "public");
        assert_eq!(schema_fuer(7), "instanz_7");
    }
}
