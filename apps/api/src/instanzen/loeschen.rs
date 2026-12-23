//! Eine Instanz löschen – nur globale Admins, nie die erste.
//!
//! # Wann
//!
//! * **Leer** (keine Chats, Nachrichten, Anhänge, Sammlungen, Termine und
//!   höchstens ein Mitglied – das, das sie angelegt hat): sofort.
//! * **Mit Inhalt:** erst, wenn sie mindestens [`RUHE_TAGE`] Tage
//!   abgeschaltet war. Wer versehentlich abschaltet, hat einen Monat, es zu
//!   merken; wer löschen will, muss es zweimal wollen.
//!
//! # Was weggeht
//!
//! Ihr Schema (alle Chats, Profile, Sitzungen, Push-Abos, Einladungscodes,
//! wartenden Mails), ihre Dateien unter `i/<id>/` – über den Aufräumdienst
//! der Ablage, also auch auf der Storage Box –, ihre Teildateien, Bilder und
//! Mitgliedschaften und ihre Zeile im Verzeichnis. Ihre Hintergrunddienste
//! enden vorher (siehe [`super::Instanzen::anhalten`]).
//!
//! # Was bleibt: die Konten
//!
//! Wer hier seine Anmeldung („Heimat“) hat und noch woanders Mitglied ist,
//! nimmt sie dorthin mit (wie beim Entfernen aus einer Instanz). Wer NUR hier
//! Mitglied war, behält sein Konto trotzdem: Die Anmeldung zieht in eine
//! unsichtbare Ablage ohne Gemeinschaft ([`RUHE_SLUG`]). Damit meldet man
//! sich weiter an und tritt mit einem Einladungscode einer anderen Instanz
//! bei – der Server nimmt den Code bei der Anmeldung an
//! (`auth::anmeldung_abschliessen`), und die Anmeldung zieht dann in die neue
//! Instanz um. Sitzungen ziehen nicht mit: Jeder meldet sich einmal neu an.
//!
//! # Unterbrechung
//!
//! Das Löschen läuft in einer eigenen Aufgabe, damit ein abgebrochener
//! Aufruf es nicht halb liegen lässt; `loeschen_ab` merkt, dass es läuft,
//! und ein Neustart macht weiter ([`fortsetzen`]).

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;
use uuid::Uuid;

use super::{schema_fuer, InstanzZeile, ERSTE};
use crate::auth::password::random_token;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// So lange muss eine Instanz mit Inhalt abgeschaltet sein.
pub const RUHE_TAGE: i64 = 30;

/// Die Ablage für Anmeldungen ohne Gemeinschaft. Der Unterstrich steht in
/// keiner Kennung, die man anlegen kann (`slug_pruefen`) – es gibt sie nur
/// einmal und nie in einer Liste.
pub const RUHE_SLUG: &str = "_ruhend";

/// Was in einer Instanz liegt.
#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Inhalt {
    pub mitglieder: i64,
    pub chats: i64,
    pub nachrichten: i64,
    pub anhaenge: i64,
    pub sammlungen: i64,
    pub termine: i64,
}

impl Inhalt {
    pub fn leer(&self) -> bool {
        self.mitglieder <= 1
            && self.chats == 0
            && self.nachrichten == 0
            && self.anhaenge == 0
            && self.sammlungen == 0
            && self.termine == 0
    }
}

/// Zählt in einem Schema – voll ausgeschrieben, über den Vorrat der ersten
/// (das Schema einer abgeschalteten Instanz hat keinen eigenen).
pub async fn inhalt(pool: &PgPool, schema: &str) -> AppResult<Inhalt> {
    let mut zahlen = [0i64; 6];
    for (i, tabelle) in [
        "users",
        "conversations",
        "messages",
        "attachments",
        "collections",
        "calendar_events",
    ]
    .iter()
    .enumerate()
    {
        let da: Option<String> = sqlx::query_scalar("select to_regclass($1)::text")
            .bind(format!("{schema}.{tabelle}"))
            .fetch_one(pool)
            .await?;
        if da.is_none() {
            continue;
        }
        // Bezeichner nur aus der Zahl der Instanz und dieser Liste.
        zahlen[i] = sqlx::query_scalar(&format!("select count(*) from {schema}.{tabelle}"))
            .fetch_one(pool)
            .await?;
    }
    let [mitglieder, chats, nachrichten, anhaenge, sammlungen, termine] = zahlen;
    // „Meine Uploads“ und die Sammlung eines Chats entstehen von selbst –
    // sie zählen nicht als Inhalt, solange nichts darin liegt.
    let sammlungen = if sammlungen > 0 {
        sqlx::query_scalar(&format!(
            "select count(*) from {schema}.collections c
              where c.art = 'normal'
                 or exists (select 1 from {schema}.collection_items i where i.collection_id = c.id)"
        ))
        .fetch_one(pool)
        .await
        .unwrap_or(sammlungen)
    } else {
        0
    };
    Ok(Inhalt {
        mitglieder,
        chats,
        nachrichten,
        anhaenge,
        sammlungen,
        termine,
    })
}

/// Ob und wann sich eine Instanz löschen lässt – und was dabei mit wem
/// geschieht (für die Rückfrage in der App).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pruefung {
    pub id: i32,
    pub slug: String,
    pub name: String,
    pub aktiv: bool,
    pub leer: bool,
    pub inhalt: Inhalt,
    pub abgeschaltet_at: Option<DateTime<Utc>>,
    /// Tage bis zum Löschen (0: jetzt möglich).
    pub tage_offen: i64,
    pub darf: bool,
    pub grund: Option<String>,
    /// Konten, die nur hier Mitglied sind – sie behalten ihr Konto ohne
    /// Gemeinschaft.
    pub nur_hier: i64,
    /// Konten, die auch woanders Mitglied sind.
    pub auch_woanders: i64,
    pub wird_geloescht: bool,
}

/// Tage, die eine abgeschaltete Instanz mit Inhalt noch warten muss.
pub fn tage_offen(abgeschaltet_at: Option<DateTime<Utc>>, jetzt: DateTime<Utc>) -> i64 {
    match abgeschaltet_at {
        None => RUHE_TAGE,
        Some(seit) => {
            let vorbei = (jetzt - seit).num_seconds();
            let noetig = RUHE_TAGE * 86_400;
            if vorbei >= noetig {
                0
            } else {
                // Angefangene Tage zählen voll: „noch 1 Tag“, nicht „noch 0“.
                (noetig - vorbei + 86_399) / 86_400
            }
        }
    }
}

pub async fn pruefen(state: &AppState, id: i32) -> AppResult<Pruefung> {
    let zeile = state
        .instanzen
        .zeile(id)
        .await?
        .filter(|z| z.slug != RUHE_SLUG)
        .ok_or_else(|| AppError::not_found("Instanz nicht gefunden"))?;
    let pool = state.instanzen.haupt_pool()?;
    let inhalt = inhalt(&pool, &zeile.schema_name).await?;
    let leer = inhalt.leer();
    let offen = tage_offen(zeile.abgeschaltet_at, Utc::now());
    let grund = if id == ERSTE {
        Some("Die erste Instanz lässt sich nicht löschen.".to_string())
    } else if zeile.loeschen_ab.is_some() {
        Some("Diese Instanz wird gerade gelöscht.".to_string())
    } else if leer {
        None
    } else if zeile.aktiv {
        Some(format!(
            "Sie enthält Daten. Schalte sie zuerst ab – nach {RUHE_TAGE} Tagen lässt sie sich löschen."
        ))
    } else if offen > 0 {
        Some(format!(
            "Sie enthält Daten und ist erst seit {} Tagen abgeschaltet – löschen geht in {offen} {}.",
            RUHE_TAGE - offen,
            if offen == 1 { "Tag" } else { "Tagen" }
        ))
    } else {
        None
    };
    let (nur_hier, auch_woanders): (i64, i64) = sqlx::query_as(
        "select count(*) filter (where not woanders), count(*) filter (where woanders)
           from (select exists (select 1 from konten.mitglieder a
                                  join konten.instanzen i on i.id = a.instanz_id
                                 where a.konto_id = m.konto_id and a.instanz_id <> m.instanz_id
                                   and i.loeschen_ab is null) as woanders
                   from konten.mitglieder m where m.instanz_id = $1) t",
    )
    .bind(id)
    .fetch_one(&pool)
    .await?;
    Ok(Pruefung {
        id,
        slug: zeile.slug,
        name: zeile.name,
        aktiv: zeile.aktiv,
        leer,
        inhalt,
        abgeschaltet_at: zeile.abgeschaltet_at,
        tage_offen: if leer { 0 } else { offen },
        darf: grund.is_none(),
        grund,
        nur_hier,
        auch_woanders,
        wird_geloescht: zeile.loeschen_ab.is_some(),
    })
}

/// Ein Eintrag im Verlauf der Instanzen (`konten.instanzen_protokoll`).
pub async fn protokoll(
    pool: &PgPool,
    zeile: (i32, &str, &str),
    aktion: &str,
    von: Option<Uuid>,
    angaben: Value,
) {
    let (id, slug, name) = zeile;
    if let Err(fehler) = sqlx::query(
        "insert into konten.instanzen_protokoll (instanz_id, slug, name, aktion, von, angaben)
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(slug)
    .bind(name)
    .bind(aktion)
    .bind(von)
    .bind(angaben)
    .execute(pool)
    .await
    {
        tracing::warn!(%fehler, aktion, instanz = id, "Verlauf nicht geschrieben");
    }
}

/// Was beim Löschen geschah.
#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bericht {
    pub umgezogen: usize,
    pub geparkt: usize,
    pub dateien: usize,
}

/**
 * Löschen beginnen: prüfen, die Kennung als Bestätigung vergleichen, die
 * Instanz sofort unerreichbar machen und das Wegräumen anstossen. Wartet auf
 * das Ende – bricht der Aufruf ab, läuft es trotzdem weiter.
 */
pub async fn loeschen(state: &AppState, id: i32, von: Uuid, kennung: &str) -> AppResult<Bericht> {
    let pruefung = pruefen(state, id).await?;
    if !pruefung.darf {
        return Err(AppError::conflict(
            pruefung
                .grund
                .unwrap_or_else(|| "Löschen geht nicht.".into()),
        ));
    }
    if kennung.trim().to_lowercase() != pruefung.slug {
        return Err(AppError::validation(vec![(
            "kennung",
            format!("Zur Bestätigung die Kennung „{}“ eintippen", pruefung.slug),
        )]));
    }
    if state.instanz.id == id {
        return Err(AppError::bad_request(
            "Du bist gerade in dieser Instanz. Wechsle zuerst in eine andere und lösche sie von dort.",
        ));
    }
    let pool = state.instanzen.haupt_pool()?;
    sqlx::query(
        "update konten.instanzen
            set loeschen_ab = now(), aktiv = false,
                abgeschaltet_at = coalesce(abgeschaltet_at, now()), updated_at = now()
          where id = $1 and id <> 1 and loeschen_ab is null",
    )
    .bind(id)
    .execute(&pool)
    .await?;
    protokoll(
        &pool,
        (id, &pruefung.slug, &pruefung.name),
        "loeschen",
        Some(von),
        json!({ "inhalt": pruefung.inhalt, "nurHier": pruefung.nur_hier }),
    )
    .await;
    state.instanzen.neu_laden().await;
    tracing::warn!(by = %von, instanz = id, slug = %pruefung.slug, "Instanz wird gelöscht");
    let erste = state.instanzen.zustand(ERSTE).await?;
    tokio::spawn(async move { ausfuehren(&erste, id).await })
        .await
        .map_err(|_| {
            AppError::internal("Löschen abgebrochen – es läuft beim nächsten Start weiter")
        })?
}

/// Beim Start: unterbrochenes Löschen zu Ende bringen.
pub fn fortsetzen(erste: AppState) {
    tokio::spawn(async move {
        let Ok(pool) = erste.instanzen.haupt_pool() else {
            return;
        };
        let offen: Vec<i32> = sqlx::query_scalar(
            "select id from konten.instanzen where loeschen_ab is not null and id <> 1",
        )
        .fetch_all(&pool)
        .await
        .unwrap_or_default();
        for id in offen {
            if let Err(fehler) = ausfuehren(&erste, id).await {
                tracing::error!(%fehler, instanz = id, "Löschen der Instanz nicht beendet");
            }
        }
    });
}

/// Ein Vorrat NUR auf das Schema der Instanz – ohne `public` im Suchpfad:
/// Fehlt dort eine Tabelle, schlägt die Abfrage fehl, statt die der ersten
/// Instanz zu treffen.
fn vorrat_nur_fuer(state: &AppState, schema: &str) -> AppResult<PgPool> {
    let optionen: PgConnectOptions = state
        .config
        .database_url
        .parse()
        .map_err(|fehler: sqlx::Error| AppError::config(fehler.to_string()))?;
    Ok(PgPoolOptions::new()
        .max_connections(2)
        .acquire_timeout(std::time::Duration::from_secs(15))
        .connect_lazy_with(optionen.options([("search_path", schema.to_string())])))
}

/// Das eigentliche Wegräumen. Wiederholbar: Jeder Schritt verträgt, dass
/// ein früherer Lauf ihn schon getan hat.
pub async fn ausfuehren(erste: &AppState, id: i32) -> AppResult<Bericht> {
    let haupt = erste.instanzen.haupt_pool()?;
    let zeile: InstanzZeile = erste
        .instanzen
        .zeile(id)
        .await?
        .ok_or_else(|| AppError::not_found("Instanz nicht gefunden"))?;
    let schema = schema_fuer(id);
    if id == ERSTE || schema == "public" || zeile.schema_name != schema {
        return Err(AppError::internal("Diese Instanz wird nie gelöscht"));
    }
    if zeile.loeschen_ab.is_none() {
        return Err(AppError::bad_request("Löschen wurde nicht begonnen"));
    }
    // Erst anhalten: Router und Dienste weg, Vorrat zu.
    erste.instanzen.anhalten(id).await;

    let mut bericht = Bericht::default();
    let da: bool = sqlx::query_scalar(
        "select exists (select 1 from information_schema.schemata where schema_name = $1)",
    )
    .bind(&schema)
    .fetch_one(&haupt)
    .await?;
    if da {
        let pool = vorrat_nur_fuer(erste, &schema)?;
        bericht.dateien = dateien_wegraeumen(erste, id, &pool).await?;
        konten_umziehen(erste, id, &mut bericht).await?;
        pool.close().await;
        // Bezeichner aus der Zahl – sicher zum Einsetzen.
        sqlx::query(&format!("drop schema if exists {schema} cascade"))
            .execute(&haupt)
            .await?;
    } else {
        konten_umziehen(erste, id, &mut bericht).await?;
    }
    let teile = format!(
        "{}-i{id}",
        erste
            .instanzen
            .basis()
            .upload_teile_dir
            .trim_end_matches('/')
    );
    let _ = tokio::fs::remove_dir_all(&teile).await;

    sqlx::query("delete from konten.instanzen where id = $1 and id <> 1")
        .bind(id)
        .execute(&haupt)
        .await?;
    protokoll(
        &haupt,
        (id, &zeile.slug, &zeile.name),
        "geloescht",
        None,
        json!(bericht),
    )
    .await;
    erste.instanzen.neu_laden().await;
    tracing::warn!(instanz = id, slug = %zeile.slug, ?bericht, "Instanz gelöscht");
    Ok(bericht)
}

/**
 * Die Dateien der Instanz wegräumen – auf demselben Weg wie jede gelöschte
 * Datei: Schlüssel in `storage_muell`, Anhangszeilen weg, dann der
 * Aufräumdienst der Ablage (`storage::muell`) mit Weiche und Tresor dieser
 * Instanz. Die Weiche löscht warm UND auf der Storage Box. Was danach unter
 * `i/<id>/` noch liegt (Miniaturen, Exporte, Reste ohne Zeile), wird aus
 * der Liste der Ablage gelöscht.
 */
async fn dateien_wegraeumen(erste: &AppState, id: i32, pool: &PgPool) -> AppResult<usize> {
    let (warm, kalt) = erste.instanzen.ablagen(id);
    let speicher =
        crate::storage::zusammensetzen(erste.instanzen.basis(), pool, warm.clone(), kalt.clone());
    let hat_anhaenge: Option<String> =
        sqlx::query_scalar("select to_regclass('attachments')::text")
            .fetch_one(pool)
            .await?;
    let mut weg = 0usize;
    if hat_anhaenge.is_some() {
        sqlx::query(
            "insert into storage_muell (storage_key, ablage)
             select storage_key, coalesce(ablage, 'lokal') from attachments
             on conflict (storage_key) do nothing",
        )
        .execute(pool)
        .await?;
        if let Err(fehler) = sqlx::query("delete from attachments").execute(pool).await {
            tracing::warn!(%fehler, instanz = id, "Anhänge nicht einzeln löschbar – leere die Tabelle");
            sqlx::query("truncate attachments cascade")
                .execute(pool)
                .await?;
        }
        for _ in 0..1000 {
            let runde = crate::storage::muell::aufraeumen(pool, &speicher.aussen).await;
            weg += runde;
            let offen: i64 =
                sqlx::query_scalar("select count(*) from storage_muell where versuche < 10")
                    .fetch_one(pool)
                    .await?;
            if offen == 0 || runde == 0 {
                break;
            }
        }
    }
    for ablage in [Some(warm), kalt].into_iter().flatten() {
        if let Some(liste) = ablage.auflisten().await? {
            for objekt in liste {
                match ablage.delete(&objekt.key).await {
                    Ok(()) => weg += 1,
                    Err(fehler) => {
                        tracing::warn!(%fehler, instanz = id, schluessel = %objekt.key, "Rest nicht gelöscht")
                    }
                }
            }
        }
    }
    Ok(weg)
}

/// Anmeldungen, deren Heimat diese Instanz ist, umziehen – in die zuletzt
/// benutzte andere Instanz, sonst in die Ruheablage.
async fn konten_umziehen(erste: &AppState, id: i32, bericht: &mut Bericht) -> AppResult<()> {
    let haupt = erste.instanzen.haupt_pool()?;
    let konten: Vec<Uuid> = sqlx::query_scalar("select id from konten.konten where heimat = $1")
        .bind(id)
        .fetch_all(&haupt)
        .await?;
    for konto in konten {
        let neu: Option<i32> = sqlx::query_scalar(
            "select m.instanz_id from konten.mitglieder m
               join konten.instanzen i on i.id = m.instanz_id
              where m.konto_id = $1 and m.instanz_id <> $2 and i.loeschen_ab is null
                and i.slug <> $3
              order by i.aktiv desc, m.zuletzt_at desc nulls last, m.instanz_id
              limit 1",
        )
        .bind(konto)
        .bind(id)
        .bind(RUHE_SLUG)
        .fetch_optional(&haupt)
        .await?;
        match neu {
            Some(neu) => {
                super::austritt::anmeldung_umziehen(erste, konto, id, neu).await?;
                bericht.umgezogen += 1;
            }
            None => {
                parken(erste, konto, id).await?;
                bericht.geparkt += 1;
            }
        }
    }
    Ok(())
}

/// Die Ruheablage – beim ersten Gebrauch angelegt (Schema samt Migrationen),
/// abgeschaltet: keine Dienste, nicht erreichbar, in keiner Liste.
pub async fn ruhe_zustand(state: &AppState) -> AppResult<AppState> {
    let pool = state.instanzen.haupt_pool()?;
    let vorhanden: Option<i32> =
        sqlx::query_scalar("select id from konten.instanzen where slug = $1")
            .bind(RUHE_SLUG)
            .fetch_optional(&pool)
            .await?;
    let id = match vorhanden {
        Some(id) => id,
        None => {
            let id: i32 = sqlx::query_scalar("select nextval('konten.instanzen_id_seq')::int")
                .fetch_one(&pool)
                .await?;
            sqlx::query(
                "insert into konten.instanzen (id, slug, name, schema_name, aktiv, abgeschaltet_at)
                 values ($1, $2, 'Konten ohne Instanz', $3, false, now())
                 on conflict (slug) do nothing",
            )
            .bind(id)
            .bind(RUHE_SLUG)
            .bind(schema_fuer(id))
            .execute(&pool)
            .await?;
            sqlx::query_scalar("select id from konten.instanzen where slug = $1")
                .bind(RUHE_SLUG)
                .fetch_one(&pool)
                .await?
        }
    };
    state.instanzen.zustand(id).await
}

/// Ist das die Ruheablage?
pub fn ist_ruhe(state: &AppState) -> bool {
    state.instanz.slug == RUHE_SLUG
}

/// Ein Konto ohne andere Mitgliedschaft in die Ruheablage: ein schlichtes
/// Profil dort, dann Passwort, Passkeys und zweiter Faktor hinterher.
async fn parken(erste: &AppState, konto: Uuid, alt: i32) -> AppResult<()> {
    let ruhe = ruhe_zustand(erste).await?;
    let alt_schema = schema_fuer(alt);
    let ruhe_schema = schema_fuer(ruhe.instanz.id);
    sqlx::query(&format!(
        "insert into {ruhe_schema}.users (id, username, display_name, password_hash, calendar_token,
                                          email, email_bestaetigt_at)
         select id, username, display_name, '!konto', $2, email, email_bestaetigt_at
           from {alt_schema}.users where id = $1
         on conflict (id) do nothing"
    ))
    .bind(konto)
    .bind(random_token(24))
    .execute(&ruhe.pool)
    .await?;
    super::austritt::anmeldung_umziehen(erste, konto, alt, ruhe.instanz.id).await
}

/**
 * Nach dem Beitritt aus der Ruheablage: Die Anmeldung zieht in die neue
 * Instanz, das Profil in der Ruheablage verschwindet.
 */
pub async fn aus_ruhe_holen(ruhe: &AppState, konto: Uuid, ziel: &AppState) -> AppResult<()> {
    super::austritt::anmeldung_umziehen(ziel, konto, ruhe.instanz.id, ziel.instanz.id).await?;
    sqlx::query("delete from users where id = $1")
        .bind(konto)
        .execute(&ruhe.pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dreissig_tage_zaehlen_voll() {
        let jetzt = Utc::now();
        assert_eq!(tage_offen(None, jetzt), RUHE_TAGE);
        assert_eq!(tage_offen(Some(jetzt), jetzt), RUHE_TAGE);
        assert_eq!(
            tage_offen(Some(jetzt - chrono::Duration::hours(1)), jetzt),
            RUHE_TAGE
        );
        assert_eq!(
            tage_offen(Some(jetzt - chrono::Duration::days(29)), jetzt),
            1
        );
        assert_eq!(
            tage_offen(Some(jetzt - chrono::Duration::days(30)), jetzt),
            0
        );
    }

    #[test]
    fn leer_heisst_hoechstens_ein_mitglied_und_kein_inhalt() {
        let mut inhalt = Inhalt {
            mitglieder: 1,
            ..Inhalt::default()
        };
        assert!(inhalt.leer());
        inhalt.mitglieder = 2;
        assert!(!inhalt.leer());
        inhalt.mitglieder = 1;
        inhalt.termine = 1;
        assert!(!inhalt.leer());
    }
}
