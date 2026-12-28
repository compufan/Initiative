//! Profile, Suche und Einstellungen.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::password::verify_password_async;
use crate::auth::AuthUser;
use crate::db::UserRow;
use crate::drossel::regeln;
use crate::dto::{ListResult, SelfUserDto, UserDto};
use crate::error::{AppError, AppResult};
use crate::realtime::Event;
use crate::services::attachments::require_eigener_anhang;
use crate::services::users::{
    contacts_of, load_user, merge_settings, to_self_user_dto, to_user_dto,
};
use crate::state::AppState;
use crate::validate::{clean, Validator};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/users", get(search))
        .route("/users/batch", get(batch))
        .route("/users/mitglieder", get(mitglieder))
        .route("/users/me", patch(update_me).delete(loeschen))
        .route("/users/me/export", get(export))
        .route(
            "/users/me/export/anfordern",
            axum::routing::post(export_anfordern),
        )
        .route(
            "/users/me/export/abholen",
            axum::routing::post(export_abholen),
        )
        .route("/users/{id}", get(by_id))
}

#[derive(Debug, Deserialize)]
struct SearchQuery {
    q: String,
    limit: Option<i64>,
}

async fn search(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<SearchQuery>,
) -> AppResult<Json<ListResult<UserDto>>> {
    let needle = query.q.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Json(ListResult::new(Vec::new())));
    }
    // Die Suche liest ueber den ganzen Bestand. Ohne Bremse holt sich ein
    // angemeldetes Konto das Verzeichnis Buchstabe fuer Buchstabe ab.
    if !state
        .drossel
        .erlaubt(&format!("suche:{}", user.id()), regeln::SUCHEN)
    {
        return Err(AppError::too_many(
            "Zu viele Suchanfragen. Warte einen Moment.",
        ));
    }
    let pattern = format!("%{needle}%");
    let rows = sqlx::query_as::<_, UserRow>(
        "select * from users
         where id <> $1 and (lower(username) like $2 or lower(display_name) like $2)
           -- Wer blockiert ist oder mich blockiert hat, taucht nicht auf – in
           -- keiner Richtung. Sonst führte die Suche zurück zu jemandem, mit
           -- dem es ohnehin keinen Chat geben kann (`einzelchats_sichern`).
           and not exists (select 1 from user_blocks b
                            where (b.blocker_id = $1 and b.blocked_id = users.id)
                               or (b.blocked_id = $1 and b.blocker_id = users.id))
         order by case when lower(username) = $3 then 0 else 1 end, display_name asc
         limit $4",
    )
    .bind(user.id())
    .bind(&pattern)
    .bind(&needle)
    .bind(query.limit.unwrap_or(20).clamp(1, 50))
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(ListResult::new(
        fuer_mich(&state, user.id(), rows.iter()).await?,
    )))
}

const MITGLIEDER_SEITE: i64 = 200;

#[derive(Debug, Deserialize)]
struct MitgliederQuery {
    /// Weiter nach dieser Zahl von Einträgen.
    #[serde(default)]
    ab: i64,
}

/// Alle Mitglieder dieser Instanz, nach Namen, seitenweise.
///
/// Der Kreis ist geschlossen: Wer drin ist, kam mit einer Einladung. Beim
/// Anlegen einer Gruppe standen trotzdem nur die da, mit denen es schon einen
/// Chat gab – wer neu war, musste jeden Namen kennen. Blockierte fehlen wie in
/// der Suche.
async fn mitglieder(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<MitgliederQuery>,
) -> AppResult<Json<ListResult<UserDto>>> {
    let rows = sqlx::query_as::<_, UserRow>(
        "select * from users
         where id <> $1
           and not exists (select 1 from user_blocks b
                            where (b.blocker_id = $1 and b.blocked_id = users.id)
                               or (b.blocked_id = $1 and b.blocker_id = users.id))
         order by lower(display_name), id
         limit $2 offset $3",
    )
    .bind(user.id())
    .bind(MITGLIEDER_SEITE)
    .bind(query.ab.max(0))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(ListResult::new(
        fuer_mich(&state, user.id(), rows.iter()).await?,
    )))
}

/// Profile so, wie dieser Betrachter sie sehen darf (Privatsphäre, Sperren).
async fn fuer_mich<'a>(
    state: &AppState,
    betrachter: Uuid,
    rows: impl Iterator<Item = &'a UserRow>,
) -> AppResult<Vec<UserDto>> {
    let mut profile: Vec<UserDto> = rows.map(|row| to_user_dto(row, &state.config)).collect();
    crate::services::privatsphaere::fuer_betrachter(
        &state.pool,
        betrachter,
        profile.iter_mut(),
        false,
    )
    .await?;
    Ok(profile)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchQuery {
    /// Kennungen, durch Komma getrennt.
    ids: String,
}

/// Mehrere Personen auf einmal nachschlagen.
///
/// Vorher holte die Oberflaeche jeden Namen einzeln: Eine Ausgabenliste mit
/// acht Beteiligten waren acht Anfragen, und weil sie nacheinander durch
/// dieselbe Verbindung mussten, war die Liste spuerbar lange ohne Namen. Die
/// Antwort ist immer dieselbe Handvoll Leute – das ist eine Anfrage wert,
/// nicht acht.
///
/// Gedeckelt, damit eine geratene Adresse nicht die ganze Benutzertabelle
/// ausliest.
async fn batch(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<BatchQuery>,
) -> AppResult<Json<ListResult<UserDto>>> {
    let ids: Vec<Uuid> = query
        .ids
        .split(',')
        .filter_map(|teil| Uuid::parse_str(teil.trim()).ok())
        .take(200)
        .collect();
    if ids.is_empty() {
        return Ok(Json(ListResult::new(Vec::new())));
    }

    let rows = sqlx::query_as::<_, UserRow>("select * from users where id = any($1)")
        .bind(&ids)
        .fetch_all(&state.pool)
        .await?;

    Ok(Json(ListResult::new(
        fuer_mich(&state, user.id(), rows.iter()).await?,
    )))
}

/// Alles, was ueber mich gespeichert ist – als eine Datei.
///
/// Art. 15 und Art. 20 DSGVO geben jedem das Recht, seine Daten zu bekommen,
/// und zwar in einem gaengigen, maschinenlesbaren Format. Das ist kein
/// Beiwerk: Wer nicht sehen kann, was ueber ihn gespeichert ist, kann auch
/// nicht beurteilen, ob er einverstanden ist.
///
/// Bewusst NICHT enthalten: fremde Nachrichten aus gemeinsamen Chats. Die
/// gehoeren den anderen genauso, und ein Ausdruck aller Gespraeche waere ein
/// Ausdruck der Daten Dritter. Enthalten ist, was ICH geschrieben und
/// eingetragen habe.
async fn export(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    Ok(Json(export_daten(&state.pool, user.id()).await?))
}

/// Der Inhalt des Exports – für den direkten Abruf und für den Export per
/// Link (`services::mail_dienste`).
pub async fn export_daten(pool: &sqlx::PgPool, id: Uuid) -> AppResult<Value> {
    let konto = sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("Konto nicht gefunden"))?;

    // Je Bereich eine schlichte Liste. `json_agg` statt vieler Runden, und
    // `coalesce`, damit leere Bereiche als [] und nicht als null erscheinen.
    let sammeln = |sql: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Value>(sql)
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap_or(Value::Array(Vec::new()))
        }
    };

    let nachrichten = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', id, 'conversationId', conversation_id, 'type', type,
           'body', body, 'createdAt', created_at
         ) order by created_at), '[]'::json)
         from messages where sender_id = $1 and deleted_at is null",
    )
    .await;

    let chats = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', c.id, 'type', c.type, 'title', c.title,
           'rolle', m.role, 'dabeiSeit', m.joined_at,
           'spitzname', m.nickname, 'beiname', m.beiname, 'titel', m.titel
         ) order by m.joined_at), '[]'::json)
         from conversation_members m join conversations c on c.id = m.conversation_id
         where m.user_id = $1",
    )
    .await;

    let ausgaben = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', id, 'titel', title, 'betragCent', amount_cents,
           'waehrung', currency, 'am', spent_at
         ) order by spent_at), '[]'::json)
         from expenses where paid_by = $1 and deleted_at is null",
    )
    .await;

    let termine = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', id, 'titel', title, 'beginn', starts_at, 'ende', ends_at
         ) order by starts_at), '[]'::json)
         from calendar_events where created_by = $1 and deleted_at is null",
    )
    .await;

    // Adresse und Name genügen: Die Termine selbst stehen im Ursprungskalender.
    let kalender = sammeln(
        "select coalesce(json_agg(json_build_object(
           'name', name, 'adresse', url, 'termine', anzahl, 'seit', created_at
         ) order by created_at), '[]'::json)
         from kalender_abos where user_id = $1",
    )
    .await;

    let geraete = sammeln(
        "select coalesce(json_agg(json_build_object(
           'geraet', user_agent, 'angelegt', created_at
         ) order by created_at), '[]'::json)
         from push_subscriptions where user_id = $1",
    )
    .await;

    let mitteilungen = sammeln(
        "select coalesce(json_agg(json_build_object(
           'chat', chat, 'art', art, 'geraet', geraet, 'verschickt', gesendet_at,
           'angenommen', angenommen, 'grund', grund, 'angekommen', angekommen_at,
           'gezeigt', gezeigt
         ) order by gesendet_at), '[]'::json)
         from push_protokoll where person = $1",
    )
    .await;

    // Eigene Fehlermeldungen samt Gerätedaten, Stand und Antwort der Admins.
    // Das Bildschirmfoto als Verweis (Kennung, Typ, Grösse, Abrufpfad) – die
    // Bytes holt man mit der Anmeldung über diesen Pfad. Wer bearbeitet hat,
    // steht nicht drin: Das ist eine Angabe über die Admins, nicht über mich.
    let fehlermeldungen = sammeln(
        "select coalesce(json_agg(json_build_object(
           'id', f.id, 'beschreibung', f.beschreibung, 'geraetedaten', f.diagnose,
           'status', f.status, 'antwortDerAdmins', f.antwort,
           'bearbeitetAm', f.bearbeitet_at, 'gemeldetAm', f.created_at,
           'bildschirmfoto', case when a.id is null then null else json_build_object(
             'anhangId', a.id, 'typ', a.mime, 'groesseBytes', a.size,
             'abruf', '/api/v1/fehlermeldungen/' || f.id || '/bildschirmfoto') end
         ) order by f.created_at), '[]'::json)
         from fehlermeldungen f left join attachments a on a.id = f.bildschirmfoto_id
         where f.reporter_id = $1",
    )
    .await;

    // Stufe 4 der Inhaltssuche: Einwilligung, Vorlagen (die Zahlenreihe selbst
    // als Base64), Funde, Markierungen und eigene private Gruppen. Dateinamen
    // nur, wo ich die Datei öffnen darf – der Name gehört sonst anderen.
    let gesichter = sammeln(
        "with ich as (select * from gesicht_personen where user_id = $1),
              darf as materialized (
                select x.wurzel_id, min(coalesce(a.file_name, 'Datei')) as datei
                  from (select f.wurzel_id from gesicht_funde f join ich on ich.id = f.person_id
                        union select wurzel_id from personen_markierungen where user_id = $1) x
                  join attachments a on a.wurzel_id = x.wurzel_id and a.status = 'ready'
                 where a.besitzer_id = $1 or darf_anhang_sehen(a.id, $1)
                 group by x.wurzel_id)
         select json_build_object(
           'einwilligung', (select json_build_object('seit', erstellt_at, 'fassung', fassung,
                'andereDuerfenZuordnenSeit', durch_andere_at,
                'andereDuerfenZuordnenFassung', durch_andere_fassung)
                              from ich where art = 'konto'),
           'vorlagen', (select coalesce(json_agg(json_build_object(
                'gruppe', ich.name, 'modell', v.modell, 'angelegt', v.erstellt_at,
                'werteBase64', encode(v.vektor, 'base64'))), '[]'::json)
              from gesicht_vorlagen v join ich on ich.id = v.person_id),
           'funde', (select coalesce(json_agg(json_build_object(
                'gruppe', ich.name, 'datei', d.datei, 'zustand', f.zustand,
                'aehnlichkeit', f.aehnlichkeit, 'stelleMs', f.stelle_ms,
                'ausschnitt', f.kasten, 'vonAnderenZugeordnet', f.von_id is not null,
                'am', f.erstellt_at)), '[]'::json)
              from gesicht_funde f join ich on ich.id = f.person_id
              left join darf d on d.wurzel_id = f.wurzel_id),
           'markierungen', (select coalesce(json_agg(json_build_object(
                'datei', d.datei, 'entfernt', m.entfernt, 'am', m.erstellt_at)), '[]'::json)
              from personen_markierungen m left join darf d on d.wurzel_id = m.wurzel_id
             where m.user_id = $1))",
    )
    .await;

    Ok(json!({
        "hinweis": "Alles, was dieser Dienst über dich gespeichert hat. Nachrichten anderer Leute aus gemeinsamen Chats sind nicht enthalten – die gehören ihnen.",
        "erstelltAm": chrono::Utc::now().to_rfc3339(),
        "konto": {
            "id": konto.id,
            "benutzername": konto.username,
            "anzeigename": konto.display_name,
            "ueberMich": konto.bio,
            "spitzname": konto.spitzname,
            "geburtstag": konto.geburtstag,
            "einstellungen": konto.settings,
            "angelegtAm": konto.created_at,
            "zuletztGesehen": konto.last_seen_at,
        },
        "chats": chats,
        "meineNachrichten": nachrichten,
        "meineAusgaben": ausgaben,
        "meineTermine": termine,
        "meineAnderenKalender": kalender,
        "pushGeraete": geraete,
        "mitteilungen": mitteilungen,
        "meineFehlermeldungen": fehlermeldungen,
        "personenAufFotos": gesichter,
    }))
}

/// Den Export per Link anfordern: asynchron erzeugt, Link per Mail an die
/// bestätigte Adresse, 24 Stunden gültig, einmal abrufbar.
async fn export_anfordern(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<(StatusCode, Json<Value>)> {
    if !state.config.mail.aktiv() {
        return Err(AppError::bad_request(
            "Auf diesem Server ist kein Mailversand eingerichtet – lade den Export direkt herunter.",
        ));
    }
    if !state.drossel.erlaubt(
        &format!("export-link:{}", user.id()),
        crate::drossel::Regel::neu(3, std::time::Duration::from_secs(3600)),
    ) {
        return Err(AppError::too_many(
            "Du hast gerade schon Exporte angefordert. Warte eine Stunde.",
        ));
    }
    let konto = load_user(&state.pool, user.id()).await?;
    if konto.email.is_none() || konto.email_bestaetigt_at.is_none() {
        return Err(AppError::bad_request(
            "Dafür brauchst du eine bestätigte E-Mail-Adresse.",
        ));
    }
    sqlx::query("insert into datenexporte (id, user_id) values ($1, $2)")
        .bind(Uuid::now_v7())
        .bind(user.id())
        .execute(&state.pool)
        .await?;

    // Gleich anstossen statt auf den Takt des Dienstes zu warten.
    let hintergrund = state.clone();
    tokio::spawn(async move {
        crate::services::mail_dienste::exporte_erzeugen(&hintergrund).await;
    });
    Ok((
        StatusCode::ACCEPTED,
        Json(
            json!({ "hinweis": "Der Export wird erstellt. Der Link kommt per E-Mail und gilt 24 Stunden." }),
        ),
    ))
}

#[derive(Debug, Deserialize)]
struct AbholenInput {
    token: String,
}

/// Den Export über den Link aus der Mail abholen – nur angemeldet und nur
/// für das eigene Konto: Ein weitergeleiteter Link nützt niemand anderem.
async fn export_abholen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<AbholenInput>,
) -> AppResult<axum::response::Response> {
    use axum::response::IntoResponse;
    let mut tx = state.pool.begin().await?;
    let token_id: Option<Uuid> = sqlx::query_scalar(
        "update email_tokens set verbraucht_at = now()
          where token_hash = $1 and zweck = 'datenexport' and user_id = $2
            and verbraucht_at is null and gueltig_bis > now()
      returning id",
    )
    .bind(crate::auth::password::sha256_hex(input.token.trim()))
    .bind(user.id())
    .fetch_optional(&mut *tx)
    .await?;
    let ungueltig = || {
        AppError::bad_request(
            "Der Link ist ungültig, abgelaufen oder schon benutzt. Fordere bitte einen neuen Export an.",
        )
    };
    let token_id = token_id.ok_or_else(ungueltig)?;
    let inhalt: Option<Value> = sqlx::query_scalar(
        "with alt as (
           select id, inhalt from datenexporte
            where token_id = $1 and user_id = $2 and status = 'fertig'
            for update)
         update datenexporte d set status = 'abgeholt', inhalt = null
           from alt where d.id = alt.id
         returning alt.inhalt",
    )
    .bind(token_id)
    .bind(user.id())
    .fetch_optional(&mut *tx)
    .await?
    .flatten();
    let inhalt = inhalt.ok_or_else(ungueltig)?;
    tx.commit().await?;
    Ok((
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/json; charset=utf-8",
            ),
            (
                axum::http::header::CONTENT_DISPOSITION,
                "attachment; filename=\"initiative-export.json\"",
            ),
            (axum::http::header::CACHE_CONTROL, "no-store"),
        ],
        serde_json::to_vec_pretty(&inhalt).unwrap_or_default(),
    )
        .into_response())
}

/// Das eigene Konto loeschen.
///
/// Art. 17 DSGVO. Bisher konnte das nur ein Verwalter fuer andere – das eigene
/// Konto loszuwerden war schlicht nicht vorgesehen, und niemand sollte darum
/// bitten muessen.
///
/// Was dabei geschieht, ist bewusst hart: `delete from users` mit den
/// Fremdschluessel-Kaskaden aus der Datenbank. Nachrichten bleiben stehen,
/// verlieren aber ihren Absender (`on delete set null`) – sonst risse man
/// fremden Leuten Loecher in ihre Gespraeche. Wer auch seine Texte entfernt
/// haben will, loescht sie vorher; darauf weist die Oberflaeche hin.
///
/// Das Passwort wird verlangt, damit ein vergessenes offenes Geraet nicht
/// genuegt, um jemandem sein Konto zu nehmen.
async fn loeschen(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<LoeschInput>,
) -> AppResult<StatusCode> {
    // Dieselbe Bremse wie beim Passwortwechsel und mit demselben Zähler: Ohne
    // sie war das hier ein ungebremster Weg, das Passwort zu einem
    // abgegriffenen Zugang zu erraten – und jeder Versuch kostet den Server
    // eine volle Argon2-Rechnung.
    if !state
        .drossel
        .erlaubt(&format!("pw:{}", user.id()), regeln::PASSWORT)
    {
        return Err(AppError::too_many(
            "Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.",
        ));
    }
    let konto = sqlx::query_as::<_, UserRow>("select * from users where id = $1")
        .bind(user.id())
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Konto nicht gefunden"))?;

    // Mit Instanzen liegt das Passwort in der Heimat des Kontos.
    let hash = if state.instanzen.an {
        crate::instanzen::austritt::passwort_hash(&state, user.id()).await?
    } else {
        konto.password_hash.clone()
    };
    if !verify_password_async(input.password, hash).await {
        return Err(AppError::unauthorized("Das Passwort stimmt nicht."));
    }

    // Der letzte Verwalter darf nicht gehen – sonst kaeme niemand mehr in die
    // Verwaltung hinein, ausser ueber die Datenbank.
    let bin_verwalter: bool = sqlx::query_scalar("select is_admin from users where id = $1")
        .bind(user.id())
        .fetch_optional(&state.pool)
        .await?
        .unwrap_or(false);
    if bin_verwalter {
        let admins: i64 = sqlx::query_scalar("select count(*) from users where is_admin")
            .fetch_one(&state.pool)
            .await?;
        if admins <= 1 {
            return Err(AppError::bad_request(
                "Das ist das letzte Konto mit Verwaltungsrechten. Mach jemand anderen zum Verwalter, bevor du gehst.",
            ));
        }
    }

    // Mit Besitzübergabe in den Gruppen, die dabei ihren Besitzer verlieren.
    // Die Bestätigung geht an die zuletzt bestätigte Adresse. Adresse, Name
    // und Ortszeit werden VOR dem Löschen gelesen und nur in die Mail
    // übernommen – die Zeile in der Warteschlange trägt kein Konto mehr
    // (`user_id` leer) und wird nach dem Versand geleert wie jede andere.
    //
    // Kein zusätzlicher Bestätigungslink VOR dem Löschen: Das Passwort ist
    // schon die Bestätigung, und ein Mail-Schritt sperrte gerade die aus, die
    // keinen Zugriff mehr auf ihr Postfach haben – Art. 17 DSGVO darf nicht
    // an einem Postfach hängen. Die Mail danach deckt den Missbrauchsfall ab.
    let abschied = {
        let mut conn = state.pool.acquire().await?;
        match crate::mail::arten::empfaenger(&mut conn, &[user.id()])
            .await?
            .pop()
        {
            Some(ziel) => {
                let zeit = crate::mail::arten::ortszeit(
                    &mut conn,
                    chrono::Utc::now(),
                    ziel.zeitzone(),
                    true,
                )
                .await?;
                Some((ziel.email, ziel.name, zeit))
            }
            None => None,
        }
    };

    crate::services::conversations::konto_loeschen(&state, user.id()).await?;
    // Mit Instanzen: auch die Profile in den anderen Instanzen und der
    // Eintrag im Verzeichnis – das Konto ist danach überall weg.
    crate::instanzen::austritt::ueberall_loeschen(&state, user.id()).await?;

    if let Some((adresse, name, zeit)) = abschied {
        let eingereiht: AppResult<()> = async {
            let mut tx = state.pool.begin().await?;
            crate::mail::einreihen(
                &mut tx,
                &state.config.mail,
                crate::mail::NeueMail {
                    user_id: None,
                    an: &adresse,
                    vorlage: "konto_geloescht",
                    werte: json!({ "name": name, "zeit": zeit }),
                    token_id: None,
                    anhaenge: Vec::new(),
                },
            )
            .await?;
            tx.commit().await?;
            Ok(())
        }
        .await;
        if let Err(fehler) = eingereiht {
            tracing::warn!(%fehler, "Löschbestätigung nicht eingereiht");
        }
    }

    tracing::info!(user = %user.id(), "Konto auf eigenen Wunsch geloescht");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct LoeschInput {
    password: String,
}

async fn by_id(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<UserDto>> {
    let row = load_user(&state.pool, id).await?;
    let profil = fuer_mich(&state, user.id(), std::iter::once(&row))
        .await?
        .pop()
        .ok_or_else(|| AppError::not_found("Benutzer nicht gefunden"))?;
    Ok(Json(profil))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProfileInput {
    display_name: Option<String>,
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    bio: Option<Option<String>>,
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    avatar_attachment_id: Option<Option<Uuid>>,
    settings: Option<Value>,
    /// Geburtstag `MM-TT` (freiwillig); `null` löscht ihn.
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    geburtstag: Option<Option<String>>,
    /// Spitzname im Profil (höchstens 32 Zeichen); leer oder `null` löscht ihn.
    #[serde(default, deserialize_with = "crate::modules::double_option")]
    spitzname: Option<Option<String>>,
    /// Sprache der Oberfläche: `auto`, `de` oder `en`.
    sprache: Option<String>,
    /// Was das Gerät spricht: `de` oder `en`.
    sprache_geraet: Option<String>,
}

async fn update_me(
    State(state): State<AppState>,
    user: AuthUser,
    Json(input): Json<UpdateProfileInput>,
) -> AppResult<Json<SelfUserDto>> {
    // Gibt es das Konto noch? (`not_found` statt eines Fehlers in der Transaktion.)
    load_user(&state.pool, user.id()).await?;

    let display_name = clean(input.display_name);
    if let Some(name) = &display_name {
        Validator::new()
            .length("displayName", name, 1, crate::constants::DISPLAY_NAME_MAX)
            .finish()?;
    }

    // Ein Profilbild muss die eigene Datei sein – sonst wäre eine geratene
    // Anhangskennung ein Mittel, eine fremde Datei allen zu zeigen, die mich
    // sehen. Siehe `require_eigener_anhang`.
    if let Some(Some(anhang)) = input.avatar_attachment_id {
        require_eigener_anhang(&state.pool, anhang, user.id()).await?;
    }
    if let Some(Some(bio)) = &input.bio {
        Validator::new()
            .length("bio", bio, 0, crate::constants::BIO_MAX)
            .finish()?;
    }
    let geburtstag = input
        .geburtstag
        .clone()
        .map(|g| g.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()));
    if let Some(Some(tag)) = &geburtstag {
        Validator::new()
            .require(
                "geburtstag",
                geburtstag_gueltig(tag),
                "Geburtstag als MM-TT (z. B. 05-17)",
            )
            .finish()?;
    }

    let spitzname = input
        .spitzname
        .clone()
        .map(|s| s.and_then(|t| crate::modules::conversations::kurzname(&t)));
    if let Some(Some(name)) = &spitzname {
        Validator::new()
            .length("spitzname", name, 0, crate::constants::KURZNAME_MAX)
            .finish()?;
    }

    let mut pruefer = Validator::new();
    if let Some(wahl) = &input.sprache {
        pruefer.one_of("sprache", wahl, &["auto", "de", "en"]);
    }
    if let Some(geraet) = &input.sprache_geraet {
        pruefer.one_of("spracheGeraet", geraet, &["de", "en"]);
    }
    pruefer.finish()?;

    // Lesen, Mischen und Schreiben der Einstellungen in EINER Transaktion,
    // die Zeile gesperrt: Zwei gleichzeitige Änderungen (zweites Gerät, offline
    // nachgespielt) lasen sonst beide den alten Stand, und die zweite schrieb
    // die erste weg. Ein Nachspielen derselben Änderung ändert nichts mehr.
    let mut tx = state.pool.begin().await?;
    let settings = match input.settings {
        Some(patch) => {
            // Das Strichmännchen für Pressen liegt in den Modul-Einstellungen,
            // die sonst frei sind. Es geht an alle Mitspielenden hinaus und wird
            // dort gezeichnet – deshalb nur geprüft und nur in den Grenzen.
            let mut patch = patch;
            if let Some(figur) = patch
                .get_mut("modules")
                .and_then(Value::as_object_mut)
                .and_then(|m| m.get_mut("pressenFigur"))
            {
                if !figur.is_null() {
                    *figur = crate::games::pressen_figur::pruefen(figur)
                        .map_err(|meldung| AppError::bad_request(&meldung))?;
                }
            }
            // Die Privatsphäre filtert der Server – ein kaputter Wert darf dort
            // nicht still als „alle“ gelesen werden, ohne dass jemand es merkt.
            if let Some(privat) = patch.get("privacy") {
                privatsphaere_pruefen(privat)?;
            }
            // Die Mail-Einstellungen liest der Server in Diensten; ein falscher
            // Typ darf dort nicht still als „aus“ oder als Fehler enden.
            if let Some(mail) = patch.get("mail") {
                mail_einstellungen_pruefen(&state, mail).await?;
            }
            let gesperrt: Value =
                sqlx::query_scalar("select settings from users where id = $1 for update")
                    .bind(user.id())
                    .fetch_one(&mut *tx)
                    .await?;
            let mut merged = merge_settings(&gesperrt);
            if let (Some(target), Some(source)) = (merged.as_object_mut(), patch.as_object()) {
                for (key, value) in source {
                    if key == "notifications"
                        || key == "modules"
                        || key == "privacy"
                        || key == "mail"
                    {
                        if let (Some(existing), Some(incoming)) = (
                            target.get_mut(key).and_then(Value::as_object_mut),
                            value.as_object(),
                        ) {
                            for (inner_key, inner_value) in incoming {
                                existing.insert(inner_key.clone(), inner_value.clone());
                            }
                            continue;
                        }
                    }
                    target.insert(key.clone(), value.clone());
                }
            }
            Some(merged)
        }
        None => None,
    };

    let updated = sqlx::query_as::<_, UserRow>(
        "update users set
           display_name = coalesce($2, display_name),
           bio = case when $3 then $4 else bio end,
           avatar_attachment_id = case when $5 then $6 else avatar_attachment_id end,
           settings = coalesce($7, settings),
           geburtstag = case when $8 then $9 else geburtstag end,
           spitzname = case when $10 then $11 else spitzname end,
           sprache = coalesce($12, sprache),
           sprache_geraet = coalesce($13, sprache_geraet),
           updated_at = now()
         where id = $1
         returning *",
    )
    .bind(user.id())
    .bind(&display_name)
    .bind(input.bio.is_some())
    .bind(input.bio.clone().flatten())
    .bind(input.avatar_attachment_id.is_some())
    .bind(input.avatar_attachment_id.flatten())
    .bind(&settings)
    .bind(geburtstag.is_some())
    .bind(geburtstag.flatten())
    .bind(spitzname.is_some())
    .bind(spitzname.flatten())
    .bind(&input.sprache)
    .bind(&input.sprache_geraet)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| match error {
        sqlx::Error::RowNotFound => AppError::not_found("Benutzer nicht gefunden"),
        other => AppError::from(other),
    })?;
    tx.commit().await?;

    // Everyone sharing a chat sees the new profile instantly – jeder in der
    // Fassung, die ihm zusteht: Kontakte sind sie alle (sie teilen einen
    // Chat), also unterscheidet nur, ob ich jemanden blockiert habe.
    let contacts = contacts_of(&state.pool, user.id()).await?;
    let sperren =
        crate::services::privatsphaere::sperren_von(&state.pool, user.id(), &contacts).await?;
    let einstellungen = crate::services::privatsphaere::Privatsphaere::aus_einstellungen(
        &merge_settings(&updated.settings),
    );
    let (gesperrt, offen): (Vec<Uuid>, Vec<Uuid>) = contacts
        .into_iter()
        .partition(|id| sperren.von_mir.contains(id));
    for (empfaenger, sperrt) in [(offen, false), (gesperrt, true)] {
        if empfaenger.is_empty() {
            continue;
        }
        let mut dto = to_user_dto(&updated, &state.config);
        crate::services::privatsphaere::maskieren(&mut dto, &einstellungen, true, sperrt);
        state
            .hub
            .publish(empfaenger, Event::user_updated(&dto))
            .await;
    }

    Ok(Json(to_self_user_dto(&updated, &state.config)))
}

/// Nur bekannte Schlüssel mit gültigen Werten (siehe `privacySettingsSchema`).
fn privatsphaere_pruefen(privat: &Value) -> AppResult<()> {
    let Some(felder) = privat.as_object() else {
        return Err(AppError::bad_request("`privacy` muss ein Objekt sein"));
    };
    for (schluessel, wert) in felder {
        let gueltig = match schluessel.as_str() {
            "lastSeen" | "online" | "bio" | "spitzname" | "geburtstag" => wert
                .as_str()
                .is_some_and(|w| ["alle", "kontakte", "niemand"].contains(&w)),
            "readReceipts" | "typing" => wert.is_boolean(),
            "bilderInSammlungen" => wert
                .as_str()
                .is_some_and(|w| ["nurIch", "ohneErweitern", "frei"].contains(&w)),
            _ => false,
        };
        if !gueltig {
            return Err(AppError::bad_request(format!(
                "Ungültige Privatsphäre-Einstellung „{schluessel}“"
            )));
        }
    }
    Ok(())
}

/// `MM-TT` mit einem Tag, den es in einem Schaltjahr gibt (29.02. erlaubt).
fn geburtstag_gueltig(tag: &str) -> bool {
    let Some((m, t)) = tag.split_once('-') else {
        return false;
    };
    if m.len() != 2 || t.len() != 2 {
        return false;
    }
    match (m.parse::<u32>(), t.parse::<u32>()) {
        (Ok(m), Ok(t)) => chrono::NaiveDate::from_ymd_opt(2024, m, t).is_some(),
        _ => false,
    }
}

/// Prüft `settings.mail` (Einstellungen → E-Mails). Unbekannte Schlüssel
/// werden abgewiesen statt mitgeschleppt: Ein Tippfehler im Client soll
/// auffallen, nicht eine Mail-Art heimlich eingeschaltet lassen.
async fn mail_einstellungen_pruefen(state: &AppState, mail: &Value) -> AppResult<()> {
    let fehler = |text: &str| AppError::validation(vec![("settings.mail", text.to_string())]);
    let Some(karte) = mail.as_object() else {
        return Err(fehler("muss ein Objekt sein"));
    };
    for (schluessel, wert) in karte {
        match schluessel.as_str() {
            "erinnerungen"
            | "zusammenfassung"
            | "zusammenfassungNurAnzahl"
            | "ausgaben"
            | "beitraege"
            | "verwaltung"
            | "bots"
            | "rundmails" => {
                if !wert.is_boolean() {
                    return Err(fehler("Schalter müssen wahr oder falsch sein"));
                }
            }
            "termine" => {
                if !matches!(wert.as_str(), Some("aus" | "immer" | "selten")) {
                    return Err(fehler("termine: aus, immer oder selten"));
                }
            }
            "zusammenfassungTag" => {
                if !wert.as_i64().is_some_and(|t| (1..=7).contains(&t)) {
                    return Err(fehler("zusammenfassungTag: 1 (Montag) bis 7 (Sonntag)"));
                }
            }
            "zusammenfassungStunde" => {
                if !wert.as_i64().is_some_and(|t| (0..=23).contains(&t)) {
                    return Err(fehler("zusammenfassungStunde: 0 bis 23"));
                }
            }
            "zeitzone" => {
                let zone = wert.as_str().unwrap_or("");
                let bekannt: bool = zone.len() <= 64
                    && sqlx::query_scalar(
                        "select exists (select 1 from pg_timezone_names where name = $1)",
                    )
                    .bind(zone)
                    .fetch_one(&state.pool)
                    .await?;
                if !bekannt {
                    return Err(fehler("unbekannte Zeitzone"));
                }
            }
            _ => return Err(fehler("unbekannte Einstellung")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod geburtstag_tests {
    #[test]
    fn form() {
        assert!(super::geburtstag_gueltig("02-29"));
        assert!(super::geburtstag_gueltig("12-31"));
        assert!(!super::geburtstag_gueltig("02-30"));
        assert!(!super::geburtstag_gueltig("2-3"));
        assert!(!super::geburtstag_gueltig("13-01"));
    }
}
