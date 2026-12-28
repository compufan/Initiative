//! Registrierung, Login und Token-Rotation.

use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::auth::password::{
    hash_password, hash_password_async, random_token, sha256_hex, verify_password_async,
};
use crate::auth::{erneuerungskeks, jwt, medienkeks, AktuelleSitzung, AuthUser};
use crate::config::{Config, RegistrationMode};
use crate::db::UserRow;
use crate::drossel::{regeln, Absender};
use crate::dto::AuthSession;
use crate::error::{AppError, AppResult};
use crate::modules::sitzungen::{self as sitzungsfolgen, Weg};
use crate::services::users::{load_user, to_self_user_dto};
use crate::state::AppState;
use crate::validate::{check_password, normalise_username, Validator};

/**
 * Ein echter Argon2-Hash, gegen den geprüft wird, wenn es das Konto nicht gibt.
 *
 * Hier stand vorher ein von Hand geschriebener Hash mit dem Kommentar, er sorge
 * für gleiche Antwortzeiten. Er war **ungültig**: Der Hashteil ist nicht
 * kanonisch base64-kodiert, `PasswordHash::new` scheiterte am Einlesen, und
 * `verify_password` gab sofort `false` zurück, ohne Argon2 auch nur
 * anzuwerfen.
 *
 * Gemessen: 8 µs für einen unbekannten Namen, 505 ms für einen bekannten. Ein
 * einziges `curl -w %{time_total}` genügte, um die Mitgliederliste
 * abzuklappern. Die Schutzmassnahme stand nur im Kommentar.
 *
 * Jetzt wird der Hash beim ersten Gebrauch wirklich erzeugt – damit rechnet
 * der Vergleich genauso lange wie ein echter.
 */
static DUMMY_HASH: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    hash_password("kein-konto-mit-diesem-namen")
        .unwrap_or_else(|_| String::from("$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$c29tZXNhbHQ"))
});

/// Immer derselbe Satz – er darf nicht verraten, welche Grenze gegriffen hat.
fn zu_schnell() -> AppError {
    AppError::too_many("Zu viele Versuche. Warte einen Moment und versuch es dann noch einmal.")
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        // `DELETE` auf derselben Adresse meldet über den Keks ab: Der Keks
        // gilt nur für diesen einen Pfad (siehe `erneuerungskeks`).
        .route("/auth/refresh", post(refresh).delete(abmelden_keks))
        .route("/auth/logout", post(logout))
        .route("/auth/me", get(me))
        .route("/auth/password", post(change_password))
        .route("/auth/calendar-token/rotate", post(rotate_calendar_token))
}

/// Der längste Anmeldename: eine E-Mail-Adresse (RFC 5321).
pub(crate) const ANMELDENAME_MAX: usize = 254;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterInput {
    username: String,
    password: String,
    display_name: String,
    invite_code: Option<String>,
    /// Pflicht, wenn `mail.pflicht` (Produktion); die Oberfläche fragt immer.
    email: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginInput {
    username: String,
    password: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RefreshInput {
    refresh_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangePasswordInput {
    current_password: String,
    new_password: String,
}

/// Eine neue Sitzung – ein neues Gerät in der Geräteliste.
///
/// `kopf` liefert den `User-Agent`, aus dem die Liste „Firefox auf Linux“
/// macht. Gekürzt, weil er vom Client kommt und in die Datenbank geht.
pub(crate) async fn issue_session(
    state: &AppState,
    user: &UserRow,
    kopf: &HeaderMap,
) -> AppResult<AuthSession> {
    // Die Sitzung liegt in der Heimat des Kontos (`crate::instanzen`) – sie
    // gilt für alle seine Instanzen. Ohne Schalter ist das `state` selbst.
    let heimat = state.heimat(user.id).await?;
    let refresh_token = crate::instanzen::konten::mit_heimat(random_token(48), &heimat);
    let sitzung = Uuid::now_v7();
    let geraet = kopf
        .get(header::USER_AGENT)
        .and_then(|wert| wert.to_str().ok())
        .map(|wert| wert.chars().take(300).collect::<String>());
    let expires_at = chrono::Utc::now()
        + chrono::Duration::seconds(state.config.refresh_token_ttl.as_secs() as i64);
    sqlx::query(
        "insert into refresh_tokens
           (id, user_id, token_hash, expires_at, sitzung_id, user_agent, angemeldet_at, zuletzt_aktiv)
         values ($1, $2, $3, $4, $5, $6, now(), now())",
    )
    .bind(Uuid::now_v7())
    .bind(user.id)
    .bind(sha256_hex(&refresh_token))
    .bind(expires_at)
    .bind(sitzung)
    .bind(&geraet)
    .execute(&heimat.pool)
    .await?;
    // Sicherheitshinweis bei unbekanntem Gerät. Scheitert er, scheitert nicht
    // die Anmeldung – ein ausgefallener Hinweis ist das kleinere Übel als ein
    // ausgesperrtes Mitglied.
    if let Err(fehler) = crate::mail::arten::anmeldung_pruefen(
        &heimat.pool,
        &heimat.config.mail,
        user.id,
        geraet.as_deref(),
    )
    .await
    {
        tracing::warn!(%fehler, user = %user.id, "Gerät nicht geprüft");
    }
    Ok(sitzung_mit(state, user, refresh_token, sitzung))
}

/// Den Nachfolger eines Erneuerungs-Tokens ablegen – nur als Hash, in derselben
/// Sitzung wie der Vorgänger (Gerät, Anmeldezeit). `false`, wenn es ihn schon
/// gibt (zwei gleichzeitige Rotationen desselben Vorgängers).
async fn refresh_speichern<'e, E>(
    executor: E,
    config: &Config,
    vorgaenger: Uuid,
    token: &str,
) -> AppResult<bool>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let expires_at =
        chrono::Utc::now() + chrono::Duration::seconds(config.refresh_token_ttl.as_secs() as i64);
    let neu = sqlx::query(
        "insert into refresh_tokens
           (id, user_id, token_hash, expires_at, sitzung_id, user_agent, angemeldet_at, zuletzt_aktiv)
         select $1, user_id, $2, $3, coalesce(sitzung_id, id), user_agent,
                coalesce(angemeldet_at, created_at), now()
           from refresh_tokens where id = $4
         on conflict (token_hash) do nothing",
    )
    .bind(Uuid::now_v7())
    .bind(sha256_hex(token))
    .bind(expires_at)
    .bind(vorgaenger)
    .execute(executor)
    .await?;
    Ok(neu.rows_affected() > 0)
}

/// Die Antwort einer Sitzung: frisches Zugriffstoken zum gegebenen
/// Erneuerungs-Token. Das Zugriffstoken trägt die Sitzung (`sid`), damit die
/// Geräteliste das aktuelle Gerät kennt und ein abgemeldetes sofort abweist.
fn sitzung_mit(
    state: &AppState,
    user: &UserRow,
    refresh_token: String,
    sitzung: Uuid,
) -> AuthSession {
    let access_token = jwt::encode_fuer_instanz(
        &user.id.to_string(),
        "access",
        &state.config.jwt_secret,
        state.config.access_token_ttl.as_secs() as i64,
        Some(&sitzung.to_string()),
        state.instanz.im_token(),
    );
    AuthSession {
        sitzung,
        access_token,
        expires_in: state.config.access_token_ttl.as_secs() as i64,
        refresh_token: Some(refresh_token),
        user: to_self_user_dto(user, &state.config),
        passwort_hinweis: None,
        instanz: state.instanzen.an.then(|| {
            json!({
                "id": state.instanz.id,
                "slug": state.instanz.slug,
                "name": state.instanz.name,
            })
        }),
    }
}

/**
 * Wie lange ein gerade rotierter Erneuerungs-Token noch einmal gilt.
 *
 * Ohne Frist war jede zweite Vorlage eines verbrannten Tokens „Diebstahl“ und
 * beendete alle Sitzungen des Kontos – auch wenn nur die Antwort der ersten
 * Erneuerung unterwegs verloren ging (Funkloch, Tab geschlossen, App im
 * Hintergrund eingefroren). Das Gerät hatte dann den alten Token und nichts
 * sonst, und der Mensch war überall abgemeldet.
 */
const NACHFRIST_SEKUNDEN: i64 = 30;

/**
 * Der Nachfolger eines Erneuerungs-Tokens: aus ihm und dem Server-Geheimnis
 * abgeleitet statt zufällig.
 *
 * Dadurch lässt sich in der Nachfrist **dieselbe** neue Sitzung noch einmal
 * ausliefern, ohne den Klartext irgendwo aufzuheben – gespeichert bleibt nur
 * der Hash. Und es entsteht keine zweite, unabhängige Kette: Wer den alten
 * Token in der Frist vorlegt, bekommt denselben Nachfolger wie das Gerät. Legt
 * später einer der beiden ein verbranntes Stück vor, greift die
 * Wiederverwendungserkennung wie zuvor. Vorhersagen kann den Nachfolger nur,
 * wer den Vorgänger UND das Geheimnis kennt.
 */
fn nachfolger(geheimnis: &str, token: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac =
        Hmac::<sha2::Sha256>::new_from_slice(geheimnis.as_bytes()).expect("HMAC nimmt jede Länge");
    mac.update(b"refresh-nachfolger:");
    mac.update(token.as_bytes());
    use base64::Engine as _;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

/// In der Nachfrist: der lebende Nachfolger dieses Tokens, falls es einen
/// gibt. Folgt der Kette, solange jedes Glied selbst erst in der Frist
/// rotiert wurde – zwei Tabs, die kurz nacheinander erneuern, sind keine
/// Ausnahme. Ein Glied, das durch Abmelden oder Passwortwechsel widerrufen
/// wurde, hat keinen lebenden Nachfolger; dann gibt es auch hier keinen.
async fn nachfolger_in_frist(
    state: &AppState,
    token: &str,
    user_id: Uuid,
) -> AppResult<Option<String>> {
    let mut aktuell = token.to_string();
    // Mehr Glieder in dreissig Sekunden erzeugt kein Gerät; die Grenze hält
    // die Schleife endlich.
    for _ in 0..8 {
        let naechster = crate::instanzen::konten::mit_heimat(
            nachfolger(&state.config.jwt_secret, &aktuell),
            state,
        );
        let zeile = sqlx::query_as::<_, (Uuid, bool, Option<bool>, bool)>(
            "select user_id,
                    revoked_at is null,
                    revoked_at > now() - make_interval(secs => $2),
                    expires_at > now()
               from refresh_tokens where token_hash = $1",
        )
        .bind(sha256_hex(&naechster))
        .bind(NACHFRIST_SEKUNDEN as f64)
        .fetch_optional(&state.pool)
        .await?;
        match zeile {
            Some((besitzer, _, _, _)) if besitzer != user_id => return Ok(None),
            Some((_, true, _, true)) => return Ok(Some(naechster)),
            Some((_, false, Some(true), true)) => aktuell = naechster,
            _ => return Ok(None),
        }
    }
    Ok(None)
}

/**
 * Nach der Nachfrist: Hat das Gerät die Antwort seiner letzten Erneuerung nie
 * bekommen (oder nicht behalten)?
 *
 * iOS friert eine Web-App ein, sobald man sie verlässt – auch mitten in der
 * Erneuerung, und der neue Keks kommt dann nicht an. Beim nächsten Start,
 * Stunden später, legt sie das alte Stück vor. Als Diebstahl gewertet war das
 * eine Abmeldung auf allen Geräten.
 *
 * Erkennbar ist es daran, dass der direkte Nachfolger noch lebt: Niemand hat
 * ihn je eingelöst. Dann bekommt das Gerät genau ihn. Sobald er eingelöst ist,
 * benutzen zwei dieselbe Kette, und die Wiederverwendungserkennung greift.
 */
async fn nie_angekommener_nachfolger(
    state: &AppState,
    token: &str,
    user_id: Uuid,
) -> AppResult<Option<String>> {
    let naechster =
        crate::instanzen::konten::mit_heimat(nachfolger(&state.config.jwt_secret, token), state);
    let lebt: bool = sqlx::query_scalar(
        "select exists (select 1 from refresh_tokens
                         where token_hash = $1 and user_id = $2
                           and revoked_at is null and expires_at > now())",
    )
    .bind(sha256_hex(&naechster))
    .bind(user_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(lebt.then_some(naechster))
}

/**
 * Die Sitzung samt Medien-Keks und Erneuerungs-Keks ausliefern.
 *
 * Der Medien-Keks geht bei JEDER Sitzungsantwort mit – beim Anmelden, beim
 * Registrieren und bei jeder Erneuerung. Das ist zugleich der Übergang für
 * Sitzungen, die es schon gibt: Sie bekommen ihn bei der nächsten Erneuerung,
 * ohne dass sich jemand neu anmelden müsste.
 *
 * Ebenso der Erneuerungs-Keks (`erneuerungskeks`): Auch ein Client, der den
 * Token noch im Rumpf schickt, bekommt ihn gesetzt – so zieht eine bestehende
 * Sitzung beim nächsten Erneuern von selbst in den Keks um. Den Token im
 * Rumpf gibt es nur noch für Clients, die nicht ausdrücklich den Keks wollen,
 * oder wenn sich kein Keks setzen lässt (fremde Stelle über http).
 *
 * Bekommt ein Keks kein Beiwerk (App und API auf fremden Stellen ohne TLS),
 * bleibt seine Kopfzeile weg. Ein Keks, den der Browser ohnehin verwirft,
 * wäre nur Rauschen in der Antwort.
 */
pub(crate) fn ausliefern(
    config: &Config,
    kopf: &HeaderMap,
    user_id: Uuid,
    mut sitzung: AuthSession,
) -> Response {
    let mut kekse: Vec<String> = Vec::new();
    if let Some(keks) = medienkeks::setzen(config, user_id, sitzung.sitzung) {
        kekse.push(keks);
    }
    if let Some(token) = sitzung.refresh_token.as_deref() {
        if let Some(keks) = erneuerungskeks::setzen(config, token) {
            kekse.push(keks);
            if erneuerungskeks::will_keks(kopf) {
                sitzung.refresh_token = None;
            }
        }
    }
    let mut antwort = Json(sitzung).into_response();
    for keks in kekse {
        if let Ok(wert) = header::HeaderValue::from_str(&keks) {
            antwort.headers_mut().append(header::SET_COOKIE, wert);
        }
    }
    antwort
}

async fn register(
    State(state): State<AppState>,
    absender: Absender,
    kopf: HeaderMap,
    Json(input): Json<RegisterInput>,
) -> AppResult<(StatusCode, Response)> {
    // Ohne Bremse liesse sich ein Einladungscode durchprobieren – und mit ihm
    // steht die Tuer zur ganzen App offen.
    if !state
        .drossel
        .erlaubt(&format!("register:{absender}"), regeln::REGISTRIEREN)
    {
        return Err(zu_schnell());
    }

    // Codes werden gross mit Bindestrichen ausgegeben; wer sie klein oder mit
    // Leerzeichen abtippt, meint trotzdem denselben.
    let code = input
        .invite_code
        .as_deref()
        .map(|roh| roh.trim().to_uppercase())
        .unwrap_or_default();
    // Mit Instanzen gehört ein Code zu genau einer Instanz – dort wird das
    // Konto angelegt, ganz gleich, in welcher die App gerade steht.
    let state = if state.instanzen.an && !code.is_empty() {
        crate::instanzen::konten::instanz_fuer_code(&state, &code)
            .await?
            .unwrap_or(state)
    } else {
        state
    };
    let mut code_aus_umgebung = false;
    match state.config.registration_mode {
        RegistrationMode::Closed => {
            return Err(AppError::forbidden("Registrierung ist deaktiviert"))
        }
        RegistrationMode::Invite => {
            code_aus_umgebung = !code.is_empty()
                && state
                    .config
                    .invite_codes
                    .iter()
                    .any(|c| c.to_uppercase() == code);
            // Von Admins angelegte Codes stehen in der Datenbank; INVITE_CODES
            // bleibt als Notnagel bestehen, falls niemand mehr hineinkommt.
            // Diese Vorprüfung spart nur das teure Hashen – verbindlich ist
            // erst das Einlösen in der Transaktion unten.
            if !code_aus_umgebung && !invite_code_is_valid(&state, &code).await? {
                return Err(AppError::forbidden("Ungültiger Einladungscode"));
            }
        }
        RegistrationMode::Open => {}
    }

    let username = normalise_username(&input.username)?;
    check_password(&input.password)?;
    let display_name = input.display_name.trim().to_string();
    Validator::new()
        .length(
            "displayName",
            &display_name,
            1,
            crate::constants::DISPLAY_NAME_MAX,
        )
        .finish()?;
    let email = match input
        .email
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty())
    {
        Some(roh) => Some(crate::mail::email_normalisieren(roh)?),
        None if state.config.mail.pflicht => {
            return Err(AppError::validation(vec![(
                "email",
                "Bitte gib deine E-Mail-Adresse an.".to_string(),
            )]))
        }
        None => None,
    };

    // Mit Instanzen: Name und Adresse gelten über alle Instanzen. Gehört die
    // Adresse schon einem Konto und kam ein Code mit, ist der Weg „Anmelden
    // und beitreten“ – kein zweites Konto für denselben Menschen.
    if state.instanzen.an {
        if let Some(email) = &email {
            if crate::instanzen::konten::adresse_vergeben(&state.pool, email).await? {
                return Err(if code.is_empty() {
                    AppError::conflict("Diese E-Mail-Adresse gehört schon zu einem anderen Konto.")
                } else {
                    AppError::mit_code(
                        StatusCode::CONFLICT,
                        "konto_vorhanden",
                        "Zu dieser E-Mail-Adresse gibt es schon ein Konto. Melde dich an – der Code bringt dich dann in die neue Instanz.",
                    )
                });
            }
        }
        if crate::instanzen::konten::name_vergeben(&state.pool, &username).await? {
            return Err(AppError::conflict("Benutzername ist bereits vergeben"));
        }
    }
    let existing: Option<(Uuid,)> = sqlx::query_as("select id from users where username = $1")
        .bind(&username)
        .fetch_optional(&state.pool)
        .await?;
    if existing.is_some() {
        return Err(AppError::conflict("Benutzername ist bereits vergeben"));
    }
    if let Some(email) = &email {
        let vergeben: bool =
            sqlx::query_scalar("select exists (select 1 from users where email = $1)")
                .bind(email)
                .fetch_one(&state.pool)
                .await?;
        if vergeben {
            return Err(AppError::conflict(
                "Diese E-Mail-Adresse gehört schon zu einem anderen Konto.",
            ));
        }
    }

    let password_hash = hash_password_async(input.password).await?;

    // Konto, Einlösung des Codes und Bestätigungsmail in EINER Transaktion:
    // Ist der Code inzwischen aufgebraucht, gibt es kein Konto; gibt es das
    // Konto, ist die Nutzung gezählt und die Mail eingereiht.
    let mut tx = state.pool.begin().await?;
    let user = sqlx::query_as::<_, UserRow>(
        "insert into users (id, username, display_name, password_hash, calendar_token, email,
                            sprache_geraet)
         values ($1, $2, $3, $4, $5, $6, $7)
         returning *",
    )
    .bind(Uuid::now_v7())
    .bind(&username)
    .bind(&display_name)
    .bind(password_hash)
    .bind(random_token(24))
    .bind(&email)
    // Für die Bestätigungs-Mail: die Sprache, in der sich jemand anmeldet.
    .bind(crate::sprache::Sprache::aus_kopf(&kopf).code())
    .fetch_one(&mut *tx)
    .await
    .map_err(|fehler| {
        if crate::mail::eindeutig_verletzt(&fehler) {
            AppError::conflict("Benutzername oder E-Mail-Adresse ist bereits vergeben")
        } else {
            fehler.into()
        }
    })?;

    if state.instanzen.an {
        crate::instanzen::konten::eintragen(
            &mut tx,
            user.id,
            state.instanz.id,
            &username,
            email.as_deref(),
        )
        .await?;
    }

    if state.config.registration_mode == RegistrationMode::Invite
        && !redeem_invite_code(&mut tx, &code, user.id).await?
        && !code_aus_umgebung
    {
        return Err(AppError::forbidden(
            "Dieser Einladungscode ist aufgebraucht, abgelaufen oder zurückgezogen.",
        ));
    }
    if let Some(email) = &email {
        crate::modules::email::bestaetigung_einreihen(
            &mut tx,
            &state,
            user.id,
            &display_name,
            email,
        )
        .await?;
    }
    tx.commit().await?;

    let sitzung = issue_session(&state, &user, &kopf).await?;
    Ok((
        StatusCode::CREATED,
        ausliefern(&state.config, &kopf, user.id, sitzung),
    ))
}

/// Prüft, ob ein von einem Admin angelegter Code noch eingelöst werden darf.
pub(crate) async fn invite_code_is_valid(state: &AppState, code: &str) -> AppResult<bool> {
    if code.is_empty() {
        return Ok(false);
    }
    let usable: Option<bool> = sqlx::query_scalar(
        "select true from invite_codes
          where code = $1
            and revoked_at is null
            and (expires_at is null or expires_at > now())
            and (max_uses is null or uses < max_uses)",
    )
    .bind(code)
    .fetch_optional(&state.pool)
    .await?;
    Ok(usable.unwrap_or(false))
}

/// Zählt die Einlösung – in der Transaktion der Registrierung. Das `where`
/// wiederholt die Bedingungen: Die zweite von zwei gleichzeitigen
/// Registrierungen wartet an der Zeilensperre, prüft danach neu und findet
/// das Limit erreicht. `false` heisst: nichts eingelöst.
pub(crate) async fn redeem_invite_code(
    conn: &mut sqlx::PgConnection,
    code: &str,
    user_id: Uuid,
) -> AppResult<bool> {
    if code.is_empty() {
        return Ok(false);
    }
    let consumed = sqlx::query(
        "update invite_codes
            set uses = uses + 1
          where code = $1
            and revoked_at is null
            and (expires_at is null or expires_at > now())
            and (max_uses is null or uses < max_uses)",
    )
    .bind(code)
    .execute(&mut *conn)
    .await?;

    // Kein Treffer heißt: aufgebraucht – oder der Code kam aus INVITE_CODES.
    if consumed.rows_affected() == 0 {
        return Ok(false);
    }
    sqlx::query("insert into invite_redemptions (code, user_id) values ($1, $2)")
        .bind(code)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    Ok(true)
}

async fn login(
    State(state): State<AppState>,
    absender: Absender,
    kopf: HeaderMap,
    Json(input): Json<LoginInput>,
) -> AppResult<Response> {
    let username = input.username.trim().to_lowercase();

    // Zwei Schlüssel, weil es zwei Angriffe gibt: von einer Adresse aus viele
    // Konten durchprobieren, und von vielen Adressen aus ein Konto. Beide
    // Zähler laufen, beide bremsen.
    let von = format!("login:ip:{absender}");
    let konto = format!("login:konto:{username}");
    if !state.drossel.erlaubt(&von, regeln::ANMELDEN_ADRESSE) {
        return Err(zu_schnell());
    }
    // Länger ist kein Name und keine Adresse. Vor dem zweiten Zähler, sonst
    // hielte er Megabytes als Schlüssel fest.
    if username.len() > ANMELDENAME_MAX {
        return Err(AppError::unauthorized(
            "Benutzername oder Passwort ist falsch",
        ));
    }
    if !state.drossel.erlaubt(&konto, regeln::ANMELDEN) {
        return Err(zu_schnell());
    }

    // Benutzername ODER E-Mail: Ein Benutzername enthält nie ein `@`
    // (`normalise_username`), also entscheidet das Zeichen, wo gesucht wird.
    let spalte = if username.contains('@') {
        "email"
    } else {
        "username"
    };
    // Mit Instanzen steht die Anmeldung in der Heimat des Kontos – das
    // Verzeichnis sagt, wo. Ohne Eintrag (oder ohne Schalter) wie bisher hier.
    let heimat = crate::instanzen::konten::heimat_fuer_name(&state, &username).await?;
    let user = sqlx::query_as::<_, UserRow>(&format!("select * from users where {spalte} = $1"))
        .bind(&username)
        .fetch_optional(&heimat.pool)
        .await?;

    // Auch ohne Konto einmal richtig rechnen, damit die Antwortzeit nicht
    // verraet, ob es den Namen gibt.
    let valid = match &user {
        Some(user) => {
            verify_password_async(input.password.clone(), user.password_hash.clone()).await
        }
        None => {
            let _ = verify_password_async(input.password, DUMMY_HASH.clone()).await;
            false
        }
    };

    let Some(user) = user.filter(|_| valid) else {
        return Err(AppError::unauthorized(
            "Benutzername oder Passwort ist falsch",
        ));
    };

    // Wer sich zweimal vertippt und dann richtig liegt, faengt bei null an.
    // Sonst zaehlt die Bremse die Fehlversuche eines ganzen Tages zusammen.
    // Bei der Adresse zählt nur dieser eine Versuch nicht: Sonst machte eine
    // Anmeldung am eigenen Konto den Weg zu den fremden wieder frei.
    state.drossel.zurueckgeben(&von, regeln::ANMELDEN_ADRESSE);
    state.drossel.zuruecksetzen(&konto);

    let _ = sqlx::query("update users set last_seen_at = now() where id = $1")
        .bind(user.id)
        .execute(&heimat.pool)
        .await;
    let _ = sqlx::query("delete from refresh_tokens where expires_at < now() - interval '7 days'")
        .execute(&heimat.pool)
        .await;

    // Zweiter Faktor eingeschaltet: noch keine Sitzung, nur eine kurzlebige
    // Anfrage, die erst der Code einlöst (`zweiter_faktor::anmelden`).
    if let Some(anfrage) =
        crate::modules::zweiter_faktor::anfrage_falls_noetig(&heimat, user.id).await?
    {
        return Ok(anfrage);
    }

    anmeldung_abschliessen(&state, &heimat, user, &kopf).await
}

/**
 * Nach geprüfter Anmeldung (Passwort, zweiter Faktor, Passkey): die Sitzung
 * ausstellen – für die Instanz, in der die App steht, wenn das Konto dort
 * Mitglied ist, sonst für seine zuletzt benutzte. Ohne Schalter ist das alles
 * `state`, so wie bisher.
 */
pub(crate) async fn anmeldung_abschliessen(
    state: &AppState,
    heimat: &AppState,
    user: UserRow,
    kopf: &HeaderMap,
) -> AppResult<Response> {
    let ziel = match ziel_fuer(state, user.id).await {
        Ok(ziel) => ziel,
        // Ohne Mitgliedschaft (etwa weil die einzige Instanz gelöscht wurde):
        // Kommt ein Einladungscode mit, tritt das Konto damit bei.
        Err(
            fehler @ AppError::Api {
                code: "keine_mitgliedschaft",
                ..
            },
        ) => beitreten_bei_anmeldung(heimat, user.id, kopf)
            .await?
            .ok_or(fehler)?,
        Err(fehler) => return Err(fehler),
    };
    crate::instanzen::konten::benutzt(&ziel, user.id).await;
    let user = if ziel.instanz.id == heimat.instanz.id {
        user
    } else {
        load_user(&ziel.pool, user.id).await?
    };
    let mut sitzung = issue_session(&ziel, &user, kopf).await?;
    sitzung.passwort_hinweis =
        crate::modules::passwort_code::hinweis_abholen(&heimat.pool, user.id).await;
    Ok(ausliefern(&ziel.config, kopf, user.id, sitzung))
}

/// Kopf, mit dem die App bei der Anmeldung einen Einladungscode mitgibt –
/// für ein Konto, das zu keiner Instanz (mehr) gehört.
pub const BEITRITT_KOPF: &str = "x-initiative-beitritt";

/**
 * Anmelden und beitreten in einem: Das Konto hat keine Mitgliedschaft, aber
 * die App schickt einen Code mit (`BEITRITT_KOPF`). Ist er gültig, tritt das
 * Konto der Instanz des Codes bei; kam es aus der Ruheablage (seine Instanz
 * wurde gelöscht), zieht die Anmeldung dorthin um. `None`: kein Code.
 */
async fn beitreten_bei_anmeldung(
    heimat: &AppState,
    konto: Uuid,
    kopf: &HeaderMap,
) -> AppResult<Option<AppState>> {
    let Some(code) = kopf
        .get(BEITRITT_KOPF)
        .and_then(|wert| wert.to_str().ok())
        .map(|roh| roh.trim().to_uppercase())
        .filter(|code| !code.is_empty())
    else {
        return Ok(None);
    };
    let ziel = crate::instanzen::konten::instanz_fuer_code(heimat, &code)
        .await?
        .ok_or_else(|| {
            AppError::bad_request("Dieser Einladungscode ist ungültig oder abgelaufen.")
        })?;
    let profil = crate::instanzen::konten::Profilvorschlag::aus(&heimat.pool, konto).await?;
    crate::instanzen::austritt::beitreten_mit_code(&ziel, konto, &profil, &code).await?;
    if crate::instanzen::loeschen::ist_ruhe(heimat) {
        crate::instanzen::loeschen::aus_ruhe_holen(heimat, konto, &ziel).await?;
    }
    tracing::info!(%konto, instanz = ziel.instanz.id, "bei der Anmeldung beigetreten");
    Ok(Some(ziel))
}

/// Die Instanz, für die eine neue Sitzung gilt: die angefragte, wenn das
/// Konto dort Mitglied ist, sonst die zuletzt benutzte. Ohne Mitgliedschaft
/// irgendwo: `keine_mitgliedschaft`.
pub(crate) async fn ziel_fuer(state: &AppState, konto: Uuid) -> AppResult<AppState> {
    if !state.instanzen.an {
        return Ok(state.clone());
    }
    use crate::instanzen::konten;
    if konten::ist_mitglied(&state.pool, konto, state.instanz.id).await?
        || (state.instanz.ist_erste() && load_user(&state.pool, konto).await.is_ok())
    {
        return Ok(state.clone());
    }
    let meine = konten::meine(&state.pool, konto).await?;
    match meine.first() {
        Some(erste) => state.instanzen.zustand(erste.id).await,
        None => Err(AppError::mit_code(
            StatusCode::FORBIDDEN,
            "keine_mitgliedschaft",
            "Dieses Konto gehört zu keiner Instanz (mehr).",
        )),
    }
}

/**
 * Woher der Erneuerungs-Token kommt: aus dem Rumpf (ältere Clients, native
 * Werkzeuge) oder aus dem Keks.
 *
 * Der Rumpf gewinnt: Ein Client, der ihn schickt, meint ihn – das ist auch der
 * Weg, auf dem der Web-Client einen alten Token aus `localStorage` ein letztes
 * Mal vorlegt und dafür den Keks bekommt. Der Rumpf braucht keine
 * CSRF-Prüfung, denn der Token darin IST der Nachweis; der Keks dagegen kommt
 * von selbst mit und gilt nur zusammen mit dem eigenen Kopf und einer
 * bekannten Herkunft (`erneuerungskeks::anfrage_vertrauenswuerdig`).
 */
fn vorgelegter_token(
    config: &Config,
    kopf: &HeaderMap,
    rumpf: Option<RefreshInput>,
) -> AppResult<String> {
    if let Some(token) = rumpf.and_then(|rumpf| rumpf.refresh_token) {
        return Ok(token);
    }
    let token = erneuerungskeks::aus_kopfzeilen(kopf)
        .ok_or_else(|| AppError::unauthorized("Kein Refresh-Token"))?;
    if !erneuerungskeks::anfrage_vertrauenswuerdig(config, kopf) {
        return Err(AppError::forbidden(
            "Diese Anfrage darf die Sitzung nicht erneuern",
        ));
    }
    Ok(token)
}

async fn refresh(
    State(state): State<AppState>,
    absender: Absender,
    kopf: HeaderMap,
    rumpf: Option<Json<RefreshInput>>,
) -> AppResult<Response> {
    if !state
        .drossel
        .erlaubt(&format!("refresh:{absender}"), regeln::ERNEUERN)
    {
        return Err(zu_schnell());
    }
    let token = vorgelegter_token(&state.config, &kopf, rumpf.map(|Json(rumpf)| rumpf))?;
    let hash = sha256_hex(&token);
    // Mit Instanzen: Die Sitzung liegt in der Heimat des Kontos (sie steht im
    // Token), das neue Zugriffstoken gilt für die Instanz dieser Anfrage
    // (`ziel`). Ohne Schalter sind beide `state`.
    let ziel = state.clone();
    let state = if state.instanzen.an {
        let heimat = crate::instanzen::konten::heimat_aus_token(&token);
        if heimat == state.instanz.id {
            state
        } else {
            state
                .instanzen
                .zustand(heimat)
                .await
                .map_err(|_| AppError::unauthorized("Sitzung abgelaufen, bitte neu anmelden"))?
        }
    } else {
        state
    };

    let row = sqlx::query_as::<_, crate::db::RefreshTokenRow>(
        "select id, user_id, token_hash, expires_at, revoked_at, sitzung_id
         from refresh_tokens where token_hash = $1",
    )
    .bind(&hash)
    .fetch_optional(&state.pool)
    .await?;

    let Some(row) = row else {
        return Err(AppError::unauthorized(
            "Sitzung abgelaufen, bitte neu anmelden",
        ));
    };
    if row.expires_at <= chrono::Utc::now() {
        return Err(AppError::unauthorized(
            "Sitzung abgelaufen, bitte neu anmelden",
        ));
    }
    // Ein Zugriffstoken nur für eine Instanz, in der das Konto ein Profil
    // hat – und das VOR dem Rotieren, sonst ginge der Nachfolger verloren.
    // Ohne ausdrückliche Wahl (Kopf oder Subdomain) nimmt der Server dann die
    // zuletzt benutzte Instanz, wie bei der Anmeldung.
    let ziel = if ziel.instanz.id != state.instanz.id
        && load_user(&ziel.pool, row.user_id).await.is_err()
    {
        let ausdruecklich = kopf.contains_key(crate::instanzen::KOPF)
            || kopf
                .get(axum::http::header::HOST)
                .and_then(|wert| wert.to_str().ok())
                .and_then(|host| ziel.instanzen.wirt(host))
                .is_some();
        if ausdruecklich {
            return Err(AppError::mit_code(
                StatusCode::FORBIDDEN,
                "keine_mitgliedschaft",
                "In dieser Instanz bist du (noch) kein Mitglied.",
            ));
        }
        ziel_fuer(&ziel, row.user_id).await?
    } else {
        ziel
    };
    crate::instanzen::konten::benutzt(&ziel, row.user_id).await;

    // Rotation: Der vorgelegte Token wird verbrannt, bevor es einen neuen
    // gibt. Nur wer ihn hier wirklich verbrennt, rotiert – ein zweiter,
    // gleichzeitiger Aufruf mit demselben Token geht in die Nachfrist unten.
    //
    // Verbrennen und Nachfolger anlegen in EINER Transaktion: Ein
    // gleichzeitiger Aufruf wartet an der Zeilensperre, bis beides steht, und
    // findet danach den Nachfolger. Getrennt sah er den Token verbrannt, aber
    // noch keinen Nachfolger – und hielt das für Diebstahl.
    let naechster =
        crate::instanzen::konten::mit_heimat(nachfolger(&state.config.jwt_secret, &token), &state);
    let verbrannt = if row.revoked_at.is_none() {
        let mut tx = state.pool.begin().await?;
        let verbrannt = sqlx::query(
            "update refresh_tokens set revoked_at = now() where id = $1 and revoked_at is null",
        )
        .bind(row.id)
        .execute(&mut *tx)
        .await?
        .rows_affected()
            > 0;
        if verbrannt {
            refresh_speichern(&mut *tx, &state.config, row.id, &naechster).await?;
        }
        tx.commit().await?;
        verbrannt
    } else {
        false
    };

    if !verbrannt {
        // In der Nachfrist: dieselbe neue Sitzung noch einmal – siehe
        // `NACHFRIST_SEKUNDEN` und `nachfolger`. War der Token beim Lesen
        // noch nicht verbrannt, hat ihn gerade eben ein gleichzeitiger Aufruf
        // rotiert – das liegt sicher in der Frist.
        let in_frist = row.revoked_at.is_none_or(|wann| {
            wann > chrono::Utc::now() - chrono::Duration::seconds(NACHFRIST_SEKUNDEN)
        });
        let naechster = if in_frist {
            nachfolger_in_frist(&state, &token, row.user_id).await?
        } else {
            nie_angekommener_nachfolger(&state, &token, row.user_id).await?
        };
        if let Some(naechster) = naechster {
            let user = load_user(&ziel.pool, row.user_id).await?;
            let sitzung = sitzung_mit(&ziel, &user, naechster, row.sitzung_id.unwrap_or(row.id));
            return Ok(ausliefern(&ziel.config, &kopf, user.id, sitzung));
        }

        // Ein schon eingeloester, aber noch nicht abgelaufener Token, der
        // erneut vorgelegt wird, obwohl auch sein Nachfolger schon eingeloest
        // ist – ausserhalb der Nachfrist –, ist der Beweis,
        // dass zwei Parteien dieselbe Kette benutzen: Wer ihn abgegriffen hat,
        // hat ihn eingeloest, und das echte Geraet kommt mit dem alten Stueck
        // hinterher (oder umgekehrt).
        //
        // Bisher gab es dafuer nur ein 401. Das Geraet meldete sich neu an,
        // merkte nichts - und der Dieb behielt seine rotierende Kette sechzig
        // Tage lang. Jetzt endet die ganze Sitzung, fuer beide.
        tracing::warn!(
            user_id = %row.user_id,
            "wiederverwendeter Refresh-Token - alle Sitzungen dieses Kontos werden beendet"
        );
        let mut tx = state.pool.begin().await?;
        // Löschen: Die übrigen Geräte legen ihr Stück nach dem nächsten 401
        // vor. Widerrufen gälte es wieder als Diebstahl und beendete auch die
        // Sitzung, mit der man sich inzwischen neu angemeldet hat.
        let ketten: Vec<Uuid> = sqlx::query_scalar(
            "delete from refresh_tokens where user_id = $1
              returning coalesce(sitzung_id, id)",
        )
        .bind(row.user_id)
        .fetch_all(&mut *tx)
        .await?;
        sitzungsfolgen::push_loesen(&mut tx, row.user_id, Weg::Alle).await?;
        tx.commit().await?;
        sitzungsfolgen::nach_dem_ende(&state, row.user_id, &ketten, Weg::Alle).await;
        return Err(AppError::unauthorized(
            "Sitzung abgelaufen, bitte neu anmelden",
        ));
    }

    // Aufraeumen auch hier, nicht nur beim Anmelden: Bei sechzig Tagen
    // Laufzeit und Erneuerung alle Viertelstunde sammelt jedes aktive Geraet
    // Tausende Zeilen an, bevor die erste ueberhaupt loeschfaehig waere.
    // Widerrufene braucht nach zwei Tagen niemand mehr - ausser dem letzten
    // jeder Kette: Mit ihm meldet sich ein Geraet, dessen neues Stueck nie
    // ankam (`nie_angekommener_nachfolger`).
    let _ = sqlx::query(
        "delete from refresh_tokens t
          where t.expires_at < now() - interval '7 days'
             or (t.revoked_at < now() - interval '2 days'
                 and exists (select 1 from refresh_tokens n
                              where n.sitzung_id = coalesce(t.sitzung_id, t.id)
                                and n.revoked_at > t.revoked_at))",
    )
    .execute(&state.pool)
    .await;

    let user = load_user(&ziel.pool, row.user_id).await?;
    let sitzung = sitzung_mit(&ziel, &user, naechster, row.sitzung_id.unwrap_or(row.id));
    Ok(ausliefern(&ziel.config, &kopf, user.id, sitzung))
}

async fn logout(
    State(state): State<AppState>,
    Json(input): Json<RefreshInput>,
) -> AppResult<Response> {
    if let Some(token) = input.refresh_token {
        sitzung_abmelden(&sitzungs_zustand(&state, &token).await, &token).await?;
    }
    Ok(kekse_weg(&state.config))
}

/// Abmelden über den Keks: `DELETE /auth/refresh`.
///
/// Auf dem Pfad des Kekses, weil er nur dorthin mitgeschickt wird. Mit
/// derselben CSRF-Prüfung wie das Erneuern – sonst könnte eine fremde Seite
/// jeden abmelden, der sie besucht. Ohne Keks gibt es nichts zu widerrufen;
/// geräumt wird trotzdem.
async fn abmelden_keks(State(state): State<AppState>, kopf: HeaderMap) -> AppResult<Response> {
    if let Some(token) = erneuerungskeks::aus_kopfzeilen(&kopf) {
        if !erneuerungskeks::anfrage_vertrauenswuerdig(&state.config, &kopf) {
            return Err(AppError::forbidden("Diese Anfrage darf nicht abmelden"));
        }
        sitzung_abmelden(&sitzungs_zustand(&state, &token).await, &token).await?;
    }
    Ok(kekse_weg(&state.config))
}

/// Dieses Gerät abmelden: die ganze Kette zu diesem Erneuerungs-Token, ihr
/// Zugriffstoken, ihre Push-Abos und ihre offenen Leitungen.
async fn sitzung_abmelden(state: &AppState, token: &str) -> AppResult<()> {
    let kette: Option<(Uuid, Uuid)> = sqlx::query_as(
        "select user_id, coalesce(sitzung_id, id) from refresh_tokens where token_hash = $1",
    )
    .bind(sha256_hex(token))
    .fetch_optional(&state.pool)
    .await?;
    match kette {
        Some((user_id, sitzung)) => sitzungsfolgen::widerrufen(state, user_id, &[sitzung]).await,
        None => Ok(()),
    }
}

/// Wo die Sitzung zu einem Erneuerungs-Token liegt (seine Heimat).
async fn sitzungs_zustand(state: &AppState, token: &str) -> AppState {
    let heimat = crate::instanzen::konten::heimat_aus_token(token);
    if !state.instanzen.an || heimat == state.instanz.id {
        return state.clone();
    }
    state
        .instanzen
        .zustand(heimat)
        .await
        .unwrap_or_else(|_| state.clone())
}

/// Beide Kekse gehen mit. Sonst bliebe auf einem geteilten Gerät ein Ausweis
/// liegen, der noch Wochen gilt – ausgerechnet beim Abmelden.
fn kekse_weg(config: &Config) -> Response {
    let mut antwort = StatusCode::NO_CONTENT.into_response();
    for keks in [
        medienkeks::loeschen(config),
        erneuerungskeks::loeschen(config),
    ]
    .into_iter()
    .flatten()
    {
        if let Ok(wert) = header::HeaderValue::from_str(&keks) {
            antwort.headers_mut().append(header::SET_COOKIE, wert);
        }
    }
    antwort
}

async fn me(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<crate::dto::SelfUserDto>> {
    // Gibt es das Konto nicht mehr, ist der Token wertlos – und das muss auch
    // so heissen. „Nicht gefunden“ liest der Client als Stoerung und bleibt
    // angemeldet; nach einer Kontoloeschung auf einem anderen Geraet stuende
    // hier weiter eine Oberflaeche voller Daten, die es nicht mehr gibt.
    let row = load_user(&state.pool, user.id())
        .await
        .map_err(|_| AppError::unauthorized("Dieses Konto gibt es nicht mehr."))?;
    Ok(Json(to_self_user_dto(&row, &state.config)))
}

/// Kommt die Anfrage von einer Seite unter demselben Namen wie die API? Dann
/// nimmt der Browser einen Keks aus der Antwort an, auch wenn der Client ihn
/// nicht eigens verlangt (`erneuerungskeks::will_keks`).
fn vom_selben_wirt(kopf: &HeaderMap) -> bool {
    let wert = |name| kopf.get(name).and_then(|wert| wert.to_str().ok());
    match (wert(header::ORIGIN), wert(header::HOST)) {
        (Some(herkunft), Some(host)) => herkunft
            .split_once("://")
            .is_some_and(|(_, wirt)| wirt.eq_ignore_ascii_case(host)),
        _ => false,
    }
}

/// So lange gilt nach „Passwort ändern“ die alte Sitzung des eigenen Geräts
/// noch: Seine neue kommt erst mit der Antwort an.
const UEBERGABE: std::time::Duration = std::time::Duration::from_secs(5);

/**
 * Passwort ändern: Alle Sitzungen enden, sofort.
 *
 * Auch die eigene – ihr Token könnte ja gerade der abgegriffene sein. Das
 * Gerät, das hier ändert, bekommt mit der Antwort eine neue (als Keks) und
 * bleibt so angemeldet: Sein Zugriffstoken wird beim nächsten Aufruf
 * abgelehnt, und die App erneuert mit dem neuen Keks. Ein Client ohne Browser
 * meldet sich neu an.
 */
async fn change_password(
    State(state): State<AppState>,
    ich: AktuelleSitzung,
    kopf: HeaderMap,
    Json(input): Json<ChangePasswordInput>,
) -> AppResult<Response> {
    let user = AuthUser(ich.user);
    let ort = state.clone();
    // Das Passwort gilt für alle Instanzen – es liegt in der Heimat.
    let state = state.heimat(user.id()).await?;
    // Angemeldet, aber ein bequemer Weg, das alte Passwort zu erraten – etwa
    // an einem Geraet, das jemand kurz unbeaufsichtigt liess.
    if !state
        .drossel
        .erlaubt(&format!("pw:{}", user.id()), regeln::PASSWORT)
    {
        return Err(zu_schnell());
    }
    let row = load_user(&state.pool, user.id()).await?;
    if !verify_password_async(input.current_password, row.password_hash.clone()).await {
        return Err(AppError::unauthorized("Aktuelles Passwort ist falsch"));
    }
    check_password(&input.new_password)?;

    let password_hash = hash_password_async(input.new_password).await?;
    // Passwort, Abmelden der anderen Geräte und Hinweis-Mail gemeinsam – sonst
    // könnte ein Fehler dazwischen das neue Passwort setzen und die alten
    // Sitzungen leben lassen.
    let mut tx = state.pool.begin().await?;
    sqlx::query("update users set password_hash = $1, updated_at = now() where id = $2")
        .bind(password_hash)
        .bind(row.id)
        .execute(&mut *tx)
        .await?;
    // Die eigene Sitzung, falls dieses Gerät gleich eine neue bekommt.
    let eigene = ich
        .sitzung
        .filter(|_| vom_selben_wirt(&kopf) || erneuerungskeks::will_keks(&kopf))
        .filter(|_| erneuerungskeks::beiwerk(&ort.config).is_some());
    // Löschen statt widerrufen: Das noch gültige Stück eines anderen Geräts
    // gälte beim Vorlegen sonst als Diebstahl und beendete auch die neue
    // Sitzung (siehe `modules::sitzungen::widerrufen`).
    let ketten: Vec<Uuid> = sqlx::query_scalar(
        "delete from refresh_tokens
          where user_id = $1 and coalesce(sitzung_id, id) is distinct from $2
          returning coalesce(sitzung_id, id)",
    )
    .bind(row.id)
    .bind(eigene)
    .fetch_all(&mut *tx)
    .await?;
    if let Some(eigene) = eigene {
        // Steht das Ende schon hier fest, gilt es auch nach einem Absturz.
        sqlx::query(
            "update refresh_tokens set expires_at = least(expires_at, now() + interval '10 seconds')
              where user_id = $1 and coalesce(sitzung_id, id) = $2",
        )
        .bind(row.id)
        .bind(eigene)
        .execute(&mut *tx)
        .await?;
    }
    let weg = eigene.map_or(Weg::Alle, Weg::AlleAusser);
    sitzungsfolgen::push_loesen(&mut tx, row.id, weg).await?;
    crate::modules::email::passwort_geaendert_einreihen(&mut tx, &state, row.id, "in der App")
        .await?;
    tx.commit().await?;
    sitzungsfolgen::nach_dem_ende(&state, row.id, &ketten, weg).await;

    let Some(eigene) = eigene else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    let konto = load_user(&ort.pool, row.id).await?;
    let neue = issue_session(&ort, &konto, &kopf).await?;
    sitzungsfolgen::umhaengen(&state, row.id, eigene, neue.sitzung).await;
    let user_id = row.id;
    tokio::spawn(async move {
        tokio::time::sleep(UEBERGABE).await;
        if let Err(fehler) = crate::modules::sitzungen::widerrufen(&state, user_id, &[eigene]).await
        {
            tracing::warn!(%fehler, "alte Sitzung nach dem Passwortwechsel nicht beendet");
        }
    });
    let mut antwort = StatusCode::NO_CONTENT.into_response();
    let kekse = ausliefern(&ort.config, &kopf, user_id, neue);
    for keks in kekse.headers().get_all(header::SET_COOKIE) {
        antwort
            .headers_mut()
            .append(header::SET_COOKIE, keks.clone());
    }
    Ok(antwort)
}

async fn rotate_calendar_token(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<serde_json::Value>> {
    let token = random_token(24);
    sqlx::query("update users set calendar_token = $1 where id = $2")
        .bind(&token)
        .bind(user.id())
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "calendarToken": token })))
}
