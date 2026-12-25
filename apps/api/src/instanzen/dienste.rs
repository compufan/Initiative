//! Die Hintergrunddienste einer weiteren Instanz.
//!
//! Dieselben wie in `main.rs` für die erste – nur mit dem Zustand der
//! Instanz, also ihrem Vorrat, ihrer Ablage, ihrem Kanal und ihren
//! Mail-Einstellungen. Jeder Dienst sieht damit nur die Daten seiner Instanz.
//!
//! Nicht hier, weil sie den Server und nicht eine Instanz betreffen: die
//! Alarme „Sicherung fehlt“ und „Fehlerhäufung“ (`services::uebersicht`), das
//! Laden des VAPID-Paars (alle Instanzen teilen eines) und die Plattenwarnung
//! (`services::mail_dienste` überspringt sie ausserhalb der ersten).
//!
//! **Wer in `main.rs` einen Dienst hinzufügt, trägt ihn hier mit ein.**

use std::time::Duration;

use crate::state::AppState;

pub fn starten(state: &AppState) {
    tracing::info!(instanz = %state.instanz.slug, "Dienste der Instanz starten");
    crate::storage::muell::starten(
        state.pool.clone(),
        state.storage.clone(),
        Duration::from_secs(300),
    );
    crate::modules::stuecke::aufraeumer_starten(
        state.pool.clone(),
        state.config.upload_teile_dir.clone(),
        state.config.upload_sitzung_stunden,
        Duration::from_secs(3600),
    );
    crate::services::auslagern::starten(
        state.pool.clone(),
        state.speicher.clone(),
        state.config.clone(),
    );
    crate::services::erinnern::starten(state.clone());
    crate::services::messages::geplant::starten(state.clone());
    crate::services::bots::dienst::starten_dienst(state.clone());
    crate::services::messages::selbstloeschen::starten(state.clone());
    crate::services::anrufe::starten(state.clone());
    crate::services::gruppenanrufe::starten(state.clone());
    crate::services::aufgaben::starten(state.clone());
    crate::services::ausleihe::starten(state.clone());
    crate::services::loeschen::starten(state.clone());
    crate::services::kasse::starten(state.clone());
    crate::services::dienstplaene::starten(state.clone());
    crate::services::kalender_abos::starten(state.clone());
    crate::services::abwesenheit::starten(state.clone());
    crate::services::push_warten::starten(state.clone());
    crate::services::aufnahme::starten(state.clone());
    crate::services::inhalt::starten(state.clone());
    crate::mail::dienst::starten(state.clone());
    crate::services::mail_dienste::starten(state.clone());
}
