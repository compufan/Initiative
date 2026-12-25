//! Feature modules.
//!
//! A module owns its routes and (optionally) how its entities are embedded into
//! chat messages. The messenger is just the first module – calendar, polls and
//! mini-games are siblings. Adding an area of the app means one file here plus
//! one line in [`router`].

pub mod abwesenheit;
pub mod admin;
pub mod aemter;
pub mod anhaenge;
pub mod anrufe;
pub mod aufgaben;
pub mod ausleihe;
pub mod auth;
pub mod bearbeitung;
pub mod beitritt;
pub mod bots;
pub mod calendar;
pub mod collections;
pub mod conversations;
pub mod dateischutz;
pub mod dateisuche;
pub mod datenschutz;
pub mod dienstplaene;
pub mod dokumente;
pub mod email;
pub mod expenses;
pub mod fahrten;
pub mod fehlermeldungen;
pub mod fernsehen;
pub mod games;
pub mod gesichter;
pub mod gifs;
pub mod gruppenanrufe;
pub mod inhalt_geraet;
pub mod inhaltssuche;
pub mod instanzen;
pub mod kalender_abos;
pub mod kasse;
pub mod klingel;
pub mod loeschen;
pub mod media;
pub mod meetings;
pub mod messages;
pub mod office;
pub mod orte;
pub mod passkeys;
pub mod passwort_code;
pub mod polls;
pub mod push;
pub mod sitzungen;
pub mod sperren;
pub mod stickers;
pub mod storage_check;
pub mod stuecke;
pub mod tresor_sammlung;
pub mod uebersetzen;
pub mod uebersicht;
pub mod users;
pub mod verschluesselung;
pub mod whatsapp_import;
pub mod zusammenfassen;
pub mod zweiter_faktor;

use axum::Router;

use crate::state::AppState;

/// Registered modules, mounted under `/api/v1`.
pub fn router() -> Router<AppState> {
    Router::new()
        .merge(auth::router())
        .merge(admin::router())
        .merge(storage_check::router())
        .merge(uebersicht::router())
        .merge(passkeys::router())
        .merge(passwort_code::router())
        .merge(zweiter_faktor::router())
        .merge(verschluesselung::router())
        .merge(email::router())
        .merge(users::router())
        .merge(conversations::router())
        .merge(beitritt::router())
        .merge(abwesenheit::router())
        .merge(bots::router())
        .merge(sperren::router())
        .merge(fehlermeldungen::router())
        .merge(sitzungen::router())
        .merge(messages::router())
        .merge(loeschen::router())
        .merge(whatsapp_import::router())
        .merge(orte::router())
        .merge(uebersetzen::router())
        .merge(zusammenfassen::router())
        .merge(media::router())
        .merge(dateischutz::router())
        .merge(bearbeitung::router())
        .merge(tresor_sammlung::router())
        .merge(stuecke::router())
        .merge(gifs::router())
        .merge(stickers::router())
        .merge(anhaenge::router())
        .merge(anrufe::router())
        .merge(gruppenanrufe::router())
        .merge(collections::router())
        .merge(dateisuche::router())
        .merge(inhaltssuche::router())
        .merge(inhalt_geraet::router())
        .merge(gesichter::router())
        .merge(dokumente::router())
        .merge(office::router())
        .merge(fernsehen::router())
        .merge(calendar::router())
        .merge(aufgaben::router())
        .merge(ausleihe::router())
        .merge(fahrten::router())
        .merge(dienstplaene::router())
        .merge(expenses::router())
        .merge(kasse::router())
        .merge(aemter::router())
        .merge(kalender_abos::router())
        .merge(polls::router())
        .merge(meetings::router())
        .merge(games::router())
        .merge(push::router())
        .merge(klingel::router())
        .merge(instanzen::router())
        // Das Einmal-Ticket für die Echtzeit-Leitung; die Leitung selbst
        // hängt ausserhalb von `/api/v1` (`realtime::ws::router`).
        .merge(crate::realtime::ws::api_router())
}

pub const MODULE_KEYS: &[&str] = &[
    "auth",
    "admin",
    "passkeys",
    "users",
    "conversations",
    "messages",
    "orte",
    "media",
    "stickers",
    "collections",
    "calendar",
    "expenses",
    "polls",
    "games",
    "push",
];

/// Distinguishes "field missing" from "field explicitly set to null" in PATCH
/// bodies: `None` = untouched, `Some(None)` = clear, `Some(Some(v))` = set.
pub fn double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: serde::Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    serde::Deserialize::deserialize(deserializer).map(Some)
}
