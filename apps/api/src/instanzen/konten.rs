//! Das Kontenverzeichnis und die Mitgliedschaften.
//!
//! `konten.konten` sagt, wo die Anmeldung eines Kontos liegt (die Heimat) und
//! hält Benutzername und E-Mail über alle Instanzen eindeutig.
//! `konten.mitglieder` sagt, in welchen Instanzen es ein Profil hat. Alles
//! andere – Name, Bild, Chats, Rechte – steht in der Instanz selbst.
//!
//! Die Tabellen sind voll ausgeschrieben (`konten.…`) und damit aus dem
//! Vorrat JEDER Instanz dieselben – auch in derselben Transaktion wie das
//! Anlegen eines Profils.

use serde::Serialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::password::random_token;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Was beim Beitreten als Profil vorgeschlagen wird – aus der Instanz, in
/// der man gerade ist. Das Bild bleibt dort: Es ist eine Datei DIESER
/// Instanz und wandert nicht über die Grenze.
#[derive(Debug, Clone, Default)]
pub struct Profilvorschlag {
    pub display_name: String,
    pub bio: Option<String>,
    pub spitzname: Option<String>,
}

impl Profilvorschlag {
    pub async fn aus(pool: &PgPool, konto: Uuid) -> AppResult<Self> {
        let (display_name, bio, spitzname): (String, Option<String>, Option<String>) =
            sqlx::query_as("select display_name, bio, spitzname from users where id = $1")
                .bind(konto)
                .fetch_one(pool)
                .await?;
        Ok(Self {
            display_name,
            bio,
            spitzname,
        })
    }
}

/// Eine Mitgliedschaft, wie die App sie in den Einstellungen zeigt.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Mitgliedschaft {
    pub id: i32,
    pub slug: String,
    pub name: String,
    pub rolle: String,
    pub branding: serde_json::Value,
}

/// Die Heimat eines Kontos. Fehlt es im Verzeichnis (ein Konto der ersten
/// Instanz von vor dem Einschalten, noch nicht angeglichen), ist es die
/// Instanz, in der es angefragt wird – dort steht seine Anmeldung.
pub async fn heimat_von(state: &AppState, konto: Uuid) -> AppResult<i32> {
    let heimat: Option<i32> = sqlx::query_scalar("select heimat from konten.konten where id = $1")
        .bind(konto)
        .fetch_optional(&state.pool)
        .await?;
    Ok(heimat.unwrap_or(state.instanz.id))
}

/// Konto zu einem Anmeldenamen (Benutzername oder E-Mail) – samt Heimat.
pub async fn nachschlagen(pool: &PgPool, name: &str) -> AppResult<Option<(Uuid, i32)>> {
    let spalte = if name.contains('@') {
        "email"
    } else {
        "benutzername"
    };
    Ok(sqlx::query_as::<_, (Uuid, i32)>(&format!(
        "select id, heimat from konten.konten where {spalte} = $1"
    ))
    .bind(name.trim().to_lowercase())
    .fetch_optional(pool)
    .await?)
}

/// Die Heimat zu einem Benutzernamen oder einer Adresse – für Abläufe vor der
/// Anmeldung. Ohne Schalter oder ohne Eintrag: `state` selbst.
pub async fn heimat_fuer_name(state: &AppState, name: &str) -> AppResult<AppState> {
    if !state.instanzen.an {
        return Ok(state.clone());
    }
    match nachschlagen(&state.pool, name).await? {
        Some((_, heimat)) if heimat != state.instanz.id => state.instanzen.zustand(heimat).await,
        _ => Ok(state.clone()),
    }
}

/// Ist das Konto Mitglied dieser Instanz?
pub async fn ist_mitglied(pool: &PgPool, konto: Uuid, instanz: i32) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from konten.mitglieder where konto_id = $1 and instanz_id = $2)",
    )
    .bind(konto)
    .bind(instanz)
    .fetch_one(pool)
    .await?)
}

/// Alle aktiven Instanzen, in denen das Konto Mitglied ist.
pub async fn meine(pool: &PgPool, konto: Uuid) -> AppResult<Vec<Mitgliedschaft>> {
    Ok(sqlx::query_as::<_, Mitgliedschaft>(
        "select i.id, i.slug, i.name, m.rolle, i.branding
           from konten.mitglieder m
           join konten.instanzen i on i.id = m.instanz_id
          where m.konto_id = $1 and i.aktiv
          order by m.zuletzt_at desc nulls last, i.id",
    )
    .bind(konto)
    .fetch_all(pool)
    .await?)
}

/// Kennt das Konto das Admin-Passwort (globaler Admin)?
pub async fn ist_global_admin(pool: &PgPool, konto: Uuid) -> bool {
    sqlx::query_scalar::<_, bool>(
        "select exists (select 1 from konten.globale_admins where konto_id = $1)",
    )
    .bind(konto)
    .fetch_one(pool)
    .await
    .unwrap_or(false)
}

/// Ein neues Konto ins Verzeichnis – in der Transaktion, die es anlegt.
/// Scheitert an der Eindeutigkeit, wenn Name oder Adresse in einer anderen
/// Instanz schon vergeben sind.
pub async fn eintragen(
    conn: &mut sqlx::PgConnection,
    konto: Uuid,
    heimat: i32,
    benutzername: &str,
    email: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        "insert into konten.konten (id, heimat, benutzername, email) values ($1, $2, lower($3), lower($4))",
    )
    .bind(konto)
    .bind(heimat)
    .bind(benutzername)
    .bind(email)
    .execute(&mut *conn)
    .await
    .map_err(|fehler| {
        if crate::mail::eindeutig_verletzt(&fehler) {
            AppError::conflict("Benutzername oder E-Mail-Adresse ist bereits vergeben")
        } else {
            fehler.into()
        }
    })?;
    sqlx::query(
        "insert into konten.mitglieder (konto_id, instanz_id, zuletzt_at) values ($1, $2, now())
         on conflict do nothing",
    )
    .bind(konto)
    .bind(heimat)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Ist der Benutzername schon in irgendeiner Instanz vergeben?
pub async fn name_vergeben(pool: &PgPool, benutzername: &str) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from konten.konten where benutzername = lower($1))",
    )
    .bind(benutzername)
    .fetch_one(pool)
    .await?)
}

/// Gehört die Adresse schon zu einem Konto (in irgendeiner Instanz)?
pub async fn adresse_vergeben(pool: impl sqlx::PgExecutor<'_>, email: &str) -> AppResult<bool> {
    Ok(
        sqlx::query_scalar("select exists (select 1 from konten.konten where email = lower($1))")
            .bind(email)
            .fetch_one(pool)
            .await?,
    )
}

/**
 * Der Zustand der Instanz, in deren Schema eine Abfrage `select exists (…)`
 * mit `kennung` wahr ist – für Abläufe ohne Anmeldung, die nur eine Kennung
 * mitbringen (Anfrage des zweiten Faktors, Passkey). Zuerst die eigene
 * Instanz, dann die anderen; findet keine etwas, bleibt es die eigene.
 */
pub async fn zustand_mit<T>(state: &AppState, abfrage: &str, kennung: T) -> AppResult<AppState>
where
    T: for<'q> sqlx::Encode<'q, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Clone + Send + Sync,
{
    if !state.instanzen.an {
        return Ok(state.clone());
    }
    let hier: bool = sqlx::query_scalar(abfrage)
        .bind(kennung.clone())
        .fetch_one(&state.pool)
        .await?;
    if hier {
        return Ok(state.clone());
    }
    for id in state.instanzen.aktive_kennungen().await {
        if id == state.instanz.id {
            continue;
        }
        let andere = state.instanzen.zustand(id).await?;
        let dort: bool = sqlx::query_scalar(abfrage)
            .bind(kennung.clone())
            .fetch_one(&andere.pool)
            .await?;
        if dort {
            return Ok(andere);
        }
    }
    Ok(state.clone())
}

/// Die Anmelde-Adresse im Verzeichnis nachführen (in der Transaktion der
/// Heimat). Gehört sie schon einem anderen Konto – in irgendeiner Instanz –,
/// scheitert es mit derselben Meldung wie in einer einzelnen Instanz.
pub async fn adresse_eintragen(
    conn: &mut sqlx::PgConnection,
    konto: Uuid,
    email: Option<&str>,
) -> AppResult<()> {
    let ergebnis = sqlx::query("update konten.konten set email = lower($2) where id = $1")
        .bind(konto)
        .bind(email)
        .execute(&mut *conn)
        .await;
    match ergebnis {
        Err(sqlx::Error::Database(fehler)) if fehler.is_unique_violation() => Err(
            AppError::conflict("Diese E-Mail-Adresse gehört schon zu einem anderen Konto."),
        ),
        other => other.map(|_| ()).map_err(Into::into),
    }
}

/**
 * Die (bestätigte) Adresse aus der Heimat in die Profile der anderen
 * Instanzen spiegeln – dorthin gehen deren Benachrichtigungen. Ohne Schalter
 * nichts. Fehler nur ins Protokoll: Die Änderung in der Heimat steht.
 */
pub async fn adresse_spiegeln(heimat: &AppState, konto: Uuid) {
    if !heimat.instanzen.an {
        return;
    }
    let zeile: Option<(Option<String>, Option<chrono::DateTime<chrono::Utc>>)> =
        sqlx::query_as("select email, email_bestaetigt_at from users where id = $1")
            .bind(konto)
            .fetch_optional(&heimat.pool)
            .await
            .ok()
            .flatten();
    let Some((email, bestaetigt)) = zeile else {
        return;
    };
    let orte: Vec<i32> = sqlx::query_scalar(
        "select instanz_id from konten.mitglieder where konto_id = $1 and instanz_id <> $2",
    )
    .bind(konto)
    .bind(heimat.instanz.id)
    .fetch_all(&heimat.pool)
    .await
    .unwrap_or_default();
    for id in orte {
        let Ok(dort) = heimat.instanzen.zustand(id).await else {
            continue;
        };
        if let Err(fehler) = sqlx::query(
            "update users set email = $2, email_bestaetigt_at = $3, updated_at = now() where id = $1",
        )
        .bind(konto)
        .bind(&email)
        .bind(bestaetigt)
        .execute(&dort.pool)
        .await
        {
            tracing::warn!(%fehler, %konto, instanz = id, "Adresse nicht gespiegelt");
        }
    }
}

/**
 * Globaler Admin an oder aus (Admin-Passwort eingegeben bzw. Adminmodus
 * beendet). Mit Instanzen zieht die Rolle in dieser Instanz mit.
 *
 * Ohne Schalter nur „nach bestem Bemühen“: Fehlt das Schema `konten` (eine
 * Datenbank, deren Migrationen noch nicht liefen), bleibt es beim Protokoll –
 * die Anmeldung als Admin soll daran nicht scheitern.
 */
pub async fn global_setzen(state: &AppState, konto: Uuid, an: bool) -> AppResult<()> {
    let ergebnis = if an {
        sqlx::query(
            "insert into konten.globale_admins (konto_id) values ($1) on conflict do nothing",
        )
        .bind(konto)
        .execute(&state.pool)
        .await
    } else {
        sqlx::query("delete from konten.globale_admins where konto_id = $1")
            .bind(konto)
            .execute(&state.pool)
            .await
    };
    if let Err(fehler) = ergebnis {
        if state.instanzen.an {
            return Err(fehler.into());
        }
        tracing::warn!(%fehler, "globale Admins nicht nachgeführt");
        return Ok(());
    }
    if state.instanzen.an {
        sqlx::query(
            "update konten.mitglieder set rolle = case when $3 then 'admin' else 'mitglied' end
              where konto_id = $1 and instanz_id = $2",
        )
        .bind(konto)
        .bind(state.instanz.id)
        .bind(an)
        .execute(&state.pool)
        .await?;
    }
    Ok(())
}

/// Diese Instanz wurde gerade benutzt (Anmeldung, Erneuerung) – für die
/// Reihenfolge im Wechsler und die Wahl ohne ausdrückliche Angabe.
pub async fn benutzt(state: &AppState, konto: Uuid) {
    if !state.instanzen.an {
        return;
    }
    if let Err(fehler) = sqlx::query(
        "update konten.mitglieder set zuletzt_at = now() where konto_id = $1 and instanz_id = $2",
    )
    .bind(konto)
    .bind(state.instanz.id)
    .execute(&state.pool)
    .await
    {
        tracing::debug!(%fehler, "zuletzt benutzt nicht vermerkt");
    }
}

/// Der Erneuerungs-Token trägt seine Heimat hinter einem Punkt (`….h3`),
/// damit `/auth/refresh` in jeder Instanz die Sitzung findet. Tokens der
/// ersten Instanz bleiben ohne Zusatz – genau wie bisher.
pub fn mit_heimat(token: String, heimat: &AppState) -> String {
    if heimat.instanz.ist_erste() {
        token
    } else {
        format!("{token}.h{}", heimat.instanz.id)
    }
}

/// Die Heimat aus einem Erneuerungs-Token (siehe [`mit_heimat`]).
pub fn heimat_aus_token(token: &str) -> i32 {
    token
        .rsplit_once(".h")
        .and_then(|(_, zahl)| zahl.parse().ok())
        .unwrap_or(crate::instanzen::ERSTE)
}

/**
 * Die Instanz, zu der ein Einladungscode gehört – gesucht in allen aktiven
 * Instanzen (der Code steht in IHRER Tabelle `invite_codes`, die Notnagel-
 * Codes aus `INVITE_CODES` gelten für die erste). `None`: nirgends gültig.
 */
pub async fn instanz_fuer_code(state: &AppState, code: &str) -> AppResult<Option<AppState>> {
    let code = code.trim().to_uppercase();
    if code.is_empty() {
        return Ok(None);
    }
    if crate::modules::auth::invite_code_is_valid(state, &code).await? {
        return Ok(Some(state.clone()));
    }
    for id in state.instanzen.aktive_kennungen().await {
        if id == state.instanz.id {
            continue;
        }
        let andere = state.instanzen.zustand(id).await?;
        let aus_umgebung = andere
            .config
            .invite_codes
            .iter()
            .any(|c| c.to_uppercase() == code);
        if aus_umgebung || crate::modules::auth::invite_code_is_valid(&andere, &code).await? {
            return Ok(Some(andere));
        }
    }
    Ok(None)
}

/**
 * Einer Instanz beitreten: Profil in IHREM Schema anlegen (mit derselben
 * Kennung wie überall), Mitgliedschaft vermerken.
 *
 * Das Profil bekommt Benutzername und E-Mail aus dem Verzeichnis (beides gilt
 * überall), Anzeigename, „Über mich“ und Spitzname aus dem Vorschlag. Das
 * Passwort steht hier NICHT: `!konto` ist kein Argon2-Hash, eine Prüfung
 * dagegen scheitert immer – angemeldet wird in der Heimat.
 */
pub async fn beitreten(
    ziel: &AppState,
    konto: Uuid,
    profil: Option<&Profilvorschlag>,
    admin: bool,
) -> AppResult<()> {
    let (benutzername, email): (String, Option<String>) =
        sqlx::query_as("select benutzername, email from konten.konten where id = $1")
            .bind(konto)
            .fetch_optional(&ziel.pool)
            .await?
            .ok_or_else(|| AppError::not_found("Konto nicht im Verzeichnis"))?;
    let profil = profil.cloned().unwrap_or_else(|| Profilvorschlag {
        display_name: benutzername.clone(),
        ..Profilvorschlag::default()
    });
    // Ob die Adresse bestätigt ist, weiss die Heimat (dort liegt sie); die
    // Sprache nimmt die Person von dort mit.
    type AusDerHeimat = (
        Option<chrono::DateTime<chrono::Utc>>,
        Option<String>,
        String,
    );
    let aus_der_heimat: Option<AusDerHeimat> = match ziel.heimat(konto).await {
        Ok(heimat) if heimat.instanz.id != ziel.instanz.id => {
            sqlx::query_as(
                "select email_bestaetigt_at, sprache, sprache_geraet from users where id = $1",
            )
            .bind(konto)
            .fetch_optional(&heimat.pool)
            .await?
        }
        _ => None,
    };
    let (bestaetigt, sprache, sprache_geraet) =
        aus_der_heimat.unwrap_or_else(|| (None, None, "de".into()));
    let mut tx = ziel.pool.begin().await?;
    sqlx::query(
        "insert into users (id, username, display_name, bio, spitzname, password_hash,
                            calendar_token, email, email_bestaetigt_at, is_admin, sprache,
                            sprache_geraet)
         values ($1, $2, $3, $4, $5, '!konto', $6, $7, $9, $8, $10, $11)
         on conflict (id) do update set is_admin = users.is_admin or excluded.is_admin",
    )
    .bind(konto)
    .bind(&benutzername)
    .bind(profil.display_name.trim())
    .bind(&profil.bio)
    .bind(&profil.spitzname)
    .bind(random_token(24))
    .bind(&email)
    .bind(admin)
    .bind(bestaetigt)
    .bind(sprache)
    .bind(sprache_geraet)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into konten.mitglieder (konto_id, instanz_id, rolle, zuletzt_at)
         values ($1, $2, case when $3 then 'admin' else 'mitglied' end, now())
         on conflict (konto_id, instanz_id) do update
           set rolle = case when $3 then 'admin' else konten.mitglieder.rolle end",
    )
    .bind(konto)
    .bind(ziel.instanz.id)
    .bind(admin)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/**
 * Das Verzeichnis an die erste Instanz angleichen – beim Start mit Schalter.
 *
 * Solange der Schalter aus war, kamen dort Konten hinzu (und gingen), ohne
 * dass jemand das Verzeichnis anfasste. Hier werden sie nachgetragen: Heimat
 * 1, Mitglied in 1, und Admins der ersten Instanz sind dort Admins. Wer aus
 * der ersten Instanz verschwunden ist, verliert dort die Mitgliedschaft.
 * Wiederholbar und schnell (zwei `insert … select`).
 */
pub async fn verzeichnis_angleichen(pool: &PgPool) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    let nachgetragen = sqlx::query(
        "insert into konten.konten (id, heimat, benutzername, email)
         select u.id, 1, lower(u.username), lower(u.email) from public.users u
          where not exists (select 1 from konten.konten k where k.id = u.id)
            and not exists (select 1 from konten.konten k where k.benutzername = lower(u.username))
            and (u.email is null or not exists (select 1 from konten.konten k where k.email = lower(u.email)))",
    )
    .execute(&mut *tx)
    .await?
    .rows_affected();
    sqlx::query(
        "insert into konten.mitglieder (konto_id, instanz_id, rolle)
         select u.id, 1, case when u.is_admin then 'admin' else 'mitglied' end
           from public.users u join konten.konten k on k.id = u.id
         on conflict (konto_id, instanz_id) do update set rolle = excluded.rolle",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "delete from konten.mitglieder m
          where m.instanz_id = 1
            and not exists (select 1 from public.users u where u.id = m.konto_id)",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "delete from konten.konten k
          where k.heimat = 1
            and not exists (select 1 from public.users u where u.id = k.id)
            and not exists (select 1 from konten.mitglieder m where m.konto_id = k.id)",
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if nachgetragen > 0 {
        tracing::info!(nachgetragen, "Kontenverzeichnis angeglichen");
    }
    let doppelt: i64 = sqlx::query_scalar(
        "select count(*) from public.users u
          where not exists (select 1 from konten.konten k where k.id = u.id)",
    )
    .fetch_one(pool)
    .await?;
    if doppelt > 0 {
        tracing::warn!(
            doppelt,
            "Konten der ersten Instanz, deren Name oder Adresse in einer anderen Instanz \
             schon vergeben ist – sie melden sich nur in der ersten an"
        );
    }
    Ok(())
}

/**
 * Prüft nach den Migrationen, dass das Schema einer Instanz vollständig ist:
 * Jede Tabelle der ersten Instanz muss es dort auch geben. Fehlte eine,
 * fände eine Abfrage sie über den `search_path` in `public` – ein Leck in
 * die erste Instanz. Dann lieber gar nicht hochfahren.
 *
 * Ausserdem: Einige alte Migrationen prüfen ihre Check-Bedingungen nur über
 * den Namen (`pg_constraint where conname = …`) und finden sie in `public`,
 * sodass sie in einer neuen Instanz fehlen. Sie werden hier aus `public`
 * nachgetragen (mit unqualifizierten Namen, also auf die Tabellen DIESER
 * Instanz bezogen).
 */
pub async fn schema_pruefen(pool: &PgPool, schema: &str) -> AppResult<()> {
    let fehlend: Vec<String> = sqlx::query_scalar(
        "select p.table_name::text from information_schema.tables p
          where p.table_schema = 'public' and p.table_type = 'BASE TABLE'
            and not exists (select 1 from information_schema.tables i
                             where i.table_schema = $1 and i.table_name = p.table_name)
          order by 1",
    )
    .bind(schema)
    .fetch_all(pool)
    .await?;
    if !fehlend.is_empty() {
        return Err(AppError::internal(format!(
            "Schema {schema}: Tabellen fehlen ({}) – die Instanz bleibt aus",
            fehlend.join(", ")
        )));
    }
    let checks: Vec<(String, String, String)> = sqlx::query_as(
        "select t.relname::text, c.conname::text,
                pg_get_constraintdef(c.oid, true)
           from pg_constraint c
           join pg_class t on t.oid = c.conrelid
           join pg_namespace n on n.oid = t.relnamespace
          where n.nspname = 'public' and c.contype = 'c'
            and exists (select 1 from pg_class t2 join pg_namespace n2 on n2.oid = t2.relnamespace
                         where n2.nspname = $1 and t2.relname = t.relname)
            and not exists (select 1 from pg_constraint c2
                              join pg_class t2 on t2.oid = c2.conrelid
                              join pg_namespace n2 on n2.oid = t2.relnamespace
                             where n2.nspname = $1 and t2.relname = t.relname
                               and c2.conname = c.conname)",
    )
    .bind(schema)
    .fetch_all(pool)
    .await?;
    for (tabelle, name, bedingung) in checks {
        // Nur CHECK-Bedingungen, deren Text keine Schemanamen enthält –
        // alles andere wäre ein Bezug über die Grenze.
        if bedingung.contains("public.") || !bedingung.starts_with("CHECK") {
            continue;
        }
        let befehl = format!(
            "alter table {schema}.\"{}\" add constraint \"{}\" {bedingung} not valid",
            tabelle.replace('"', ""),
            name.replace('"', "")
        );
        if let Err(fehler) = sqlx::query(&befehl).execute(pool).await {
            tracing::warn!(%fehler, tabelle, name, "Bedingung nicht nachgetragen");
        }
    }
    Ok(())
}
