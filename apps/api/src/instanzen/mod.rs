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
            slug: "haupt".into(),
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

/// `?instanz=<slug>` an eine Adresse hängen – vor einem `#…`.
pub fn marke_anhaengen(adresse: &str, slug: &str) -> String {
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
            anlegen: tokio::sync::Mutex::new(()),
        }
    }

    /// Hält den Zustand der ersten Instanz fest – nur mit Schalter.
    pub(crate) fn erste_setzen(&self, state: AppState) {
        if self.an {
            let _ = self.erste.set(state);
        }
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
        let Ok(zeilen) = sqlx::query_as::<_, (i32, String, Vec<String>)>(
            "select id, slug, hosts from konten.instanzen where aktiv",
        )
        .fetch_all(&pool)
        .await
        else {
            return;
        };
        let mut namen = HashMap::new();
        let mut wirte = HashMap::new();
        for (id, slug, hosts) in zeilen {
            namen.insert(slug, id);
            for host in hosts {
                wirte.insert(host.to_ascii_lowercase(), id);
            }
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
        Ok(sqlx::query_as::<_, InstanzZeile>(
            "select id, slug, name, schema_name, aktiv, hosts, branding
               from konten.instanzen where id = $1",
        )
        .bind(id)
        .fetch_optional(&pool)
        .await?)
    }

    pub async fn alle(&self) -> AppResult<Vec<InstanzZeile>> {
        let pool = self.haupt_pool()?;
        Ok(sqlx::query_as::<_, InstanzZeile>(
            "select id, slug, name, schema_name, aktiv, hosts, branding
               from konten.instanzen order by id",
        )
        .fetch_all(&pool)
        .await?)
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
        let pool = PgPoolOptions::new()
            .max_connections(config.database_pool_max)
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
            "https://a.example/chats/1?instanz=verein"
        );
        assert_eq!(
            marke_anhaengen("https://a.example/x?y=1#t=abc", "verein"),
            "https://a.example/x?y=1&instanz=verein#t=abc"
        );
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
