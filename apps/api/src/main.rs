use std::net::SocketAddr;

use initiative_api::config::Config;
use initiative_api::migrate;
use initiative_api::push::vapid;
use initiative_api::state::AppState;
use initiative_api::{app, MIGRATOR};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // `initiative-api --generate-vapid-keys` prints a fresh Web-Push key pair.
    if std::env::args().any(|arg| arg == "--generate-vapid-keys") {
        let keys = vapid::generate_keys();
        println!("VAPID_PUBLIC_KEY={}", keys.public_key);
        println!("VAPID_PRIVATE_KEY={}", keys.private_key);
        // Frueher stand hier, man muesse den Public Key zusaetzlich als
        // VITE_VAPID_PUBLIC_KEY in der PWA setzen. Das stimmt seit laengerem
        // nicht mehr: Die App holt ihn zur Laufzeit von
        // /api/v1/push/public-key (modules/push.rs).
        println!("\nBeides in die Umgebung der API legen – die PWA holt den öffentlichen Schlüssel von selbst.");
        return Ok(());
    }

    // `initiative-api --generate-media-key` druckt einen frischen Schlüssel für
    // die Dateiverschlüsselung. Bewusst hier und nicht „irgendwo mit openssl“:
    // Der Server hat den Zufallsgenerator schon, und so steht in der Anleitung
    // ein Befehl, der auf jedem Rechner dasselbe tut.
    if std::env::args().any(|arg| arg == "--generate-media-key") {
        use base64::Engine;
        let bytes = initiative_api::auth::password::random_bytes(32);
        println!(
            "MEDIA_KEY={}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        );
        println!("\nDiesen Schlüssel getrennt von den Sicherungen aufbewahren.");
        println!("Ohne ihn sind alle damit abgelegten Dateien unwiederbringlich verloren.");
        return Ok(());
    }

    // `.env` im Repo-Wurzelverzeichnis, alternativ neben der Crate.
    if dotenvy::dotenv().is_err() {
        let _ = dotenvy::from_filename("apps/api/.env");
    }
    let config = Config::from_env()?;

    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
                format!("initiative_api={},tower_http=warn", config.log_level).into()
            }),
        )
        .with(tracing_subscriber::fmt::layer().with_target(false))
        // Die letzten WARN/ERROR für Verwaltung → Übersicht (ohne Felder).
        .with(initiative_api::services::uebersicht::FehlerRing)
        .init();

    // Beispielwerte aus `.env.example` (z. B. „Vorname Nachname“) gelten als
    // nicht gesetzt – das soll der Betreiber beim Start lesen, nicht erst ein
    // Besucher der Datenschutzseite.
    if !config.platzhalter.is_empty() {
        tracing::warn!(
            "Beispielwerte statt echter Angaben in {} – sie gelten als nicht gesetzt; \
             /datenschutz und /impressum zeigen eine Warnung.",
            config.platzhalter.join(", ")
        );
    }
    let addr: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;
    let run_migrations = config.run_migrations;
    let repair_migrations = config.repair_migrations;
    let state = AppState::new(config).await?;

    // Ab hier wird nichts mehr mit `?` nach oben gereicht, was den Prozess
    // beenden würde. Ein Server, der sich bei einem Problem auflöst, ist von
    // aussen nicht von einem Netzausfall zu unterscheiden: Fly nimmt die
    // Anfrage an, sucht eine Maschine, findet keine – und der Browser wartet
    // ohne Fehlermeldung. Genau das hat hier einen Ausfall unsichtbar
    // gemacht. Also: hochkommen, antworten, und sagen was fehlt.
    if run_migrations {
        if repair_migrations {
            tracing::warn!(
                "MIGRATIONS_REPAIR ist gesetzt: Prüfsummen ausgeführter Migrationen \
                 werden an die Dateien angeglichen. Nach dem Reparieren wieder entfernen."
            );
        }
        match migrate::hochfahren(&state.pool, &MIGRATOR, repair_migrations).await {
            Ok(bericht) => {
                for zeile in &bericht.angeglichen {
                    tracing::warn!("{zeile}");
                }
                tracing::info!("migrations up to date");
            }
            Err(problem) => {
                tracing::error!("{problem}");
                state.set_startup_problem(problem);
            }
        }
    }
    state.spawn_realtime_listener();
    // Das VAPID-Paar aus der Umgebung oder der Datenbank (dort notfalls neu
    // angelegt) – erst nach den Migrationen, die die Tabelle anlegen.
    state.push.vorbereiten(state.pool.clone());

    /*
     * Der Aufräumdienst für gelöschte Dateien.
     *
     * Erst NACH den Migrationen: Vorher gibt es die Tabelle `storage_muell`
     * beim allerersten Start noch nicht, und der Dienst schriebe eine
     * Warnung je Durchgang ins Protokoll, ohne dass etwas kaputt wäre.
     *
     * Fünf Minuten Takt. Häufiger bringt nichts – wer eine Nachricht löscht,
     * erwartet, dass sie weg ist, nicht dass die Bytes in derselben Sekunde
     * vom Datenträger verschwinden.
     */
    initiative_api::storage::muell::starten(
        state.pool.clone(),
        state.storage.clone(),
        std::time::Duration::from_secs(300),
    );

    /*
     * Der Aufräumdienst für Uploads in Stücken.
     *
     * Eine Sitzung, die einen Tag lang nichts mehr bekommt, ist verlassen –
     * die App wurde gelöscht, die Datei war doch zu gross. Ihre Teildatei
     * kann Gigabytes belegen, deshalb kommt der Dienst stündlich und nicht
     * erst, wenn jemand den nächsten Upload anlegt.
     */
    initiative_api::modules::stuecke::aufraeumer_starten(
        state.pool.clone(),
        state.config.upload_teile_dir.clone(),
        state.config.upload_sitzung_stunden,
        std::time::Duration::from_secs(3600),
    );

    /*
     * Der Auslagerungsdienst.
     *
     * Er läuft nur, wenn eine kalte Ablage eingerichtet ist – ohne
     * `KALT_TREIBER` sagt er das einmal ins Protokoll und legt sich hin. Damit
     * ändert sich für jede bestehende Installation nichts, solange niemand
     * etwas einstellt.
     *
     * Viertelstündlich und nicht öfter: Auslagern ist kein Notdienst. Wenn
     * die Platte in fünfzehn Minuten von hundert auf zweihundertsechsundfünfzig
     * Gigabyte läuft, hilft auch ein Minutentakt nicht mehr.
     */
    initiative_api::services::auslagern::starten(
        state.pool.clone(),
        state.speicher.clone(),
        state.config.clone(),
    );

    /*
     * Der Erinnerungsdienst.
     *
     * Erst NACH den Migrationen: Vorher gibt es `event_erinnerungen` beim
     * allerersten Start noch nicht. Mehrere Instanzen dürfen laufen – wer eine
     * Erinnerung beansprucht, entscheidet die Datenbank, nicht der Zufall der
     * Uhren. `ERINNERN_TAKT_S=0` schaltet ihn ab.
     */
    initiative_api::services::erinnern::starten(state.clone());

    /*
     * Geplante Nachrichten und selbstlöschende Nachrichten – beide erst nach
     * den Migrationen (`scheduled_messages`, `messages.expires_at`). Mehrere
     * Instanzen dürfen laufen: Beansprucht wird mit `skip locked`.
     */
    initiative_api::services::messages::geplant::starten(state.clone());
    // Der Bot-Dienst: Zeitpläne, Ansagen durch Nachsehen, Erinnerungen.
    initiative_api::services::bots::dienst::starten_dienst(state.clone());
    initiative_api::services::messages::selbstloeschen::starten(state.clone());
    // Klingeln über das Zeitlimit hinaus abschliessen, auch wenn die Instanz
    // mit dem Zeitgeber nicht mehr läuft.
    initiative_api::services::anrufe::starten(state.clone());
    // Gruppenanrufe ohne Lebenszeichen abschliessen (`services::gruppenanrufe`).
    initiative_api::services::gruppenanrufe::starten(state.clone());
    // Aufgaben: Erinnerung vor der Frist und „überfällig“ (`services::aufgaben`).
    initiative_api::services::aufgaben::starten(state.clone());
    // Ausleihe: Erinnerung vor der Rückgabe und „überfällig“ (`services::ausleihe`).
    initiative_api::services::ausleihe::starten(state.clone());
    // Chats ohne Mitglieder nach der Schonfrist löschen (`services::loeschen`).
    initiative_api::services::loeschen::starten(state.clone());
    // Kasse: Beitragserinnerungen und Wochenbericht (`services::kasse`).
    initiative_api::services::kasse::starten(state.clone());
    // Dienstpläne: einplanen, Erinnerung vor dem Dienst, Karte zu Beginn.
    initiative_api::services::dienstplaene::starten(state.clone());
    // Abonnierte Kalender holen (alle 6 h) und ausdrückliche Erinnerungen.
    initiative_api::services::kalender_abos::starten(state.clone());
    // Abwesenheit: Beginn/Ende melden, gesammelte Mitteilungen nachreichen.
    initiative_api::services::abwesenheit::starten(state.clone());
    initiative_api::services::push_warten::starten(state.clone());
    // Aufnahmedatum von Fotos/Videos für die Dateisuche (`services::aufnahme`).
    initiative_api::services::aufnahme::starten(state.clone());
    // Inhalte für „Nach Inhalt suchen“ erfassen (`services::inhalt`).
    initiative_api::services::inhalt::starten(state.clone());
    // Mails aus der Warteschlange (`mail_ausgang`) – Brevo oder Senke.
    initiative_api::mail::dienst::starten(state.clone());
    // Zeitgesteuerte Mails: Zusammenfassung, Monatsabrechnung, Platte,
    // Datenexport per Link (`services::mail_dienste`).
    initiative_api::services::mail_dienste::starten(state.clone());
    // Alarme „Sicherung fehlt“ und „Fehlerhäufung“ (`services::uebersicht`).
    initiative_api::services::uebersicht::starten(state.clone());
    // Weitere Instanzen (`INSTANZEN=an`): Kontenverzeichnis angleichen, ihre
    // Schemata migrieren, ihre Dienste starten (`instanzen::dienste` – wer
    // oben einen Dienst hinzufügt, trägt ihn dort mit ein). Im Hintergrund:
    // Die erste Instanz antwortet schon, und eine Anfrage an eine noch nicht
    // fertige Instanz wartet einfach, bis sie steht.
    if state.instanzen.an {
        let instanzen = state.instanzen.clone();
        tokio::spawn(async move { instanzen.alle_hochfahren().await });
    }

    let router = app::build(state.clone());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(
        %addr,
        storage = state.storage.kind(),
        bus = state.bus.kind(),
        push = state.push.enabled(),
        "Initiative API bereit"
    );

    // Mit Verbindungsinformationen: Ohne sie kennt die Ratenbremse die
    // Gegenstelle nicht und wuerde alle direkten Aufrufe in einen Topf werfen.
    // Hinter einem Reverse Proxy zaehlt ohnehin `X-Forwarded-For` – aber nur,
    // wenn TRUST_PROXY gesetzt ist.
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    // Offene SSH-Verbindungen zur Storage Box schliessen, statt sie von der
    // Gegenseite in den Zeitablauf laufen zu lassen (das Limit der Box ist
    // knapp, und ein schneller Neustart soll keine Geisterverbindungen
    // mitzählen).
    state.storage.beenden().await;
    if let Some(kalt) = &state.speicher.kalt {
        kalt.beenden().await;
    }
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c().await.ok();
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            signal.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutting down");
}
