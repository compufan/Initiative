//! Everything a request handler needs. Feature modules receive this state, so
//! they never reach for globals and stay testable in isolation.

use std::sync::{Arc, RwLock};

use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;

use crate::config::Config;
use crate::drossel::Drossel;
use crate::error::AppResult;
use crate::instanzen::{InstanzInfo, Instanzen};
use crate::push::PushService;
use crate::realtime::bus::RealtimeBus;
use crate::realtime::hub::Hub;
use crate::storage::{create_storage, Speicher, Storage};

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: Arc<Config>,
    pub storage: Arc<dyn Storage>,
    /**
     * Die rohen Ablagen – nur für den Umzug.
     *
     * Der Auslagerungsdienst braucht sie, weil er Byte für Byte kopiert:
     * durch den Tresor gelesen und wieder hineingeschrieben würde eine Datei
     * entschlüsselt und neu verschlüsselt, ohne dass sich etwas ändert ausser
     * der Rechenzeit – und durch die Weiche geschrieben landete sie wieder
     * warm, also genau dort, wo sie wegsollte.
     */
    pub speicher: Arc<Speicher>,
    pub hub: Arc<Hub>,
    pub bus: Arc<RealtimeBus>,
    pub push: Arc<PushService>,
    /// Wie oft jemand dieselbe Sache hintereinander darf – siehe `drossel`.
    pub drossel: Arc<Drossel>,
    /// Was beim Hochfahren schiefging – etwa eine nicht erreichbare Datenbank
    /// oder eine gescheiterte Migration.
    ///
    /// Der Server läuft in so einem Fall bewusst weiter, statt sich zu
    /// beenden. Ein Dienst, der sich bei einem Problem einfach auflöst,
    /// hinterlässt nichts als hängende Anfragen: Die Fly-Vermittlung nimmt
    /// die Verbindung an, wartet auf eine Maschine, die immer wieder
    /// abstürzt, und schickt nicht einmal einen Fehler. Genau das hat hier
    /// einen ganzen Ausfall unsichtbar gemacht. Wer stattdessen antwortet und
    /// sagt, was fehlt, ist in einer Minute repariert statt in einer Stunde.
    startup_problem: Arc<RwLock<Option<String>>>,
    /// Die Instanz dieses Zustands (`crate::instanzen`). Ohne Schalter immer
    /// die erste.
    pub instanz: Arc<InstanzInfo>,
    /// Alle Instanzen des Prozesses – für das, was über eine Instanz hinaus
    /// reicht: die Anmeldung in der Heimat eines Kontos, das Wechseln, das
    /// Beitreten mit Code und die Verwaltung der Instanzen.
    pub instanzen: Arc<Instanzen>,
}

impl AppState {
    pub async fn new(config: Config) -> AppResult<Self> {
        let config = Arc::new(config);
        crate::services::verschluesselung::bots::ablage_festlegen(&config);
        // `connect_lazy` statt `connect`: Der Aufbau der Verbindung darf den
        // Start nicht verhindern. Ist die Datenbank gerade weg, soll der
        // Server trotzdem hochkommen und über /healthz sagen, was fehlt.
        let pool = PgPoolOptions::new()
            .max_connections(config.database_pool_max)
            .acquire_timeout(std::time::Duration::from_secs(15))
            .connect_lazy(&config.database_url)?;

        Self::from_pool(pool, config).await
    }

    pub async fn from_pool(pool: PgPool, config: Arc<Config>) -> AppResult<Self> {
        let mut speicher = create_storage(&config, &pool)?;
        // Die rohen Treiber, die weitere Instanzen mit ihrem Präfix benutzen.
        let (roh_warm, roh_kalt) = (speicher.warm.clone(), speicher.kalt.clone());
        if config.instanzen {
            // Die erste Instanz liest und schreibt wie bisher; nur ihr
            // Auflisten übersieht die Dateien der anderen (`i/…`).
            use crate::storage::praefix::OhneFremde;
            let warm: Arc<dyn Storage> = Arc::new(OhneFremde::neu(roh_warm.clone()));
            let kalt = roh_kalt
                .clone()
                .map(|kalt| Arc::new(OhneFremde::neu(kalt)) as Arc<dyn Storage>);
            speicher = crate::storage::zusammensetzen(&config, &pool, warm, kalt);
        }
        let storage = speicher.aussen.clone();
        let bus = Arc::new(RealtimeBus::new(config.realtime_bus, pool.clone()));
        let hub = Arc::new(Hub::new(bus.clone()));
        bus.attach_hub(hub.clone());
        let push = Arc::new(PushService::new(config.clone()));
        let drossel = Arc::new(Drossel::neu(config.rate_limit));
        let instanzen = Arc::new(Instanzen::neu(
            config.clone(),
            roh_warm,
            roh_kalt,
            push.clone(),
            drossel.clone(),
        ));

        let state = Self {
            pool,
            push,
            drossel,
            config,
            storage,
            speicher: Arc::new(speicher),
            hub,
            bus,
            startup_problem: Arc::new(RwLock::new(None)),
            instanz: Arc::new(InstanzInfo::erste()),
            instanzen: instanzen.clone(),
        };
        instanzen.erste_setzen(state.clone());
        Ok(state)
    }

    /// Der Zustand einer weiteren Instanz – nur `instanzen::Instanzen::bauen`
    /// legt ihn an. Eigener Vorrat, eigener Kanal, eigene Leitungen.
    pub(crate) fn fuer_instanz(
        pool: PgPool,
        config: Arc<Config>,
        speicher: crate::storage::Speicher,
        push: Arc<PushService>,
        drossel: Arc<Drossel>,
        instanz: Arc<InstanzInfo>,
        instanzen: Arc<Instanzen>,
    ) -> Self {
        let bus = Arc::new(RealtimeBus::mit_kanal(
            config.realtime_bus,
            pool.clone(),
            format!("initiative_realtime_i{}", instanz.id),
        ));
        let hub = Arc::new(Hub::new(bus.clone()));
        bus.attach_hub(hub.clone());
        Self {
            pool,
            push,
            drossel,
            config,
            storage: speicher.aussen.clone(),
            speicher: Arc::new(speicher),
            hub,
            bus,
            startup_problem: Arc::new(RwLock::new(None)),
            instanz,
            instanzen,
        }
    }

    /**
     * Der Zustand der Heimat eines Kontos – dort liegen Passwort, Passkeys,
     * zweiter Faktor und Sitzungen. Ohne Schalter (und für jedes Konto der
     * ersten Instanz) ist das dieser Zustand selbst.
     */
    pub async fn heimat(&self, konto: uuid::Uuid) -> AppResult<AppState> {
        if !self.instanzen.an {
            return Ok(self.clone());
        }
        let heimat = crate::instanzen::konten::heimat_von(self, konto).await?;
        if heimat == self.instanz.id {
            return Ok(self.clone());
        }
        self.instanzen.zustand(heimat).await
    }

    /// Hält fest, was beim Hochfahren schiefging. `/healthz` nennt es dann.
    pub fn set_startup_problem(&self, text: impl Into<String>) {
        if let Ok(mut slot) = self.startup_problem.write() {
            *slot = Some(text.into());
        }
    }

    pub fn startup_problem(&self) -> Option<String> {
        self.startup_problem
            .read()
            .ok()
            .and_then(|slot| slot.clone())
    }

    /// Starts the LISTEN/NOTIFY task that fans events out across instances.
    pub fn spawn_realtime_listener(&self) {
        let bus = self.bus.clone();
        let url = self.config.realtime_database_url.clone();
        tokio::spawn(async move { bus.listen(url).await });
    }
}
