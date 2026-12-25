//! Stufe 4: Personen auf Fotos und in Videos (Migration 0122).
//!
//! # Wessen Gesicht gespeichert wird
//!
//! Nur das von Leuten, die zugestimmt haben (`gesicht_personen`, Art `konto`)
//! – und, wenn der Admin es erlaubt, private Gruppen (Art `privat`), die nur
//! sieht, wer sie angelegt hat. Der Dienst beschreibt zwar jedes Gesicht im
//! Bild, aber die Beschreibungen bleiben im Arbeitsspeicher dieser Funktion:
//! Verglichen wird mit den Vorlagen, gespeichert nur „Anna, dort im Bild“,
//! alles andere verfällt. Übrig bleibt allein die ZAHL der Gesichter.
//!
//! Die Kehrseite: Stimmt jemand neu zu, müssen die Fotos noch einmal gelesen
//! werden – die mit Gesichtern, nachts wie alles Nachgeholte
//! ([`neu_vergleichen`]). Ohne Vorlagen läuft die Stufe gar nicht.
//!
//! Auch ein Fund trägt keinen Vektor: Er könnte falsch sein und zeigte dann
//! ein fremdes Gesicht. Erst mit „Das bin ich“ wird es zur Vorlage; die
//! berechnet [`vorlagen_nachholen`] aus der Datei.
//!
//! # Gleichzeitigkeit
//!
//! Löschen, Verschlüsseln, Tresor und Ausnehmen räumen per Auslöser in
//! derselben Transaktion auf und halten dabei ein geteiltes Schloss; wer hier
//! schreibt, braucht es allein ([`schreiben_beginnen`]) und prüft danach, ob
//! die Datei noch darf.

use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::bild::Zugang;
use super::{
    ampel, antwort, datei_holen, lease, noch_erlaubt, rumpf, vektoren, Datei, DienstFehler,
    Ergebnis, HTTP, MAX_BYTES, STUFE_GESICHT,
};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Die Fassung des Einwilligungstextes (`GesichterCard.tsx`) – ändert sich
/// dort der Sinn, hier hochzählen.
pub const FASSUNG: &str = "2026-12";
/// Dasselbe für „Andere dürfen mich zuordnen“ (`GesichtEinwilligung.tsx`).
pub const FASSUNG_DURCH_ANDERE: &str = "2026-12";
/// So viele Vorlagen je Person; mehr macht es langsamer, kaum besser.
pub const MAX_VORLAGEN: i64 = 10;
/// Stellen je Anfrage (wie `JE_ABSCHNITT` im Dienst).
const JE_ABSCHNITT: usize = 20;
/// Ab dieser Überdeckung ist es derselbe Kasten (Ablehnungen, Vorlagen).
const GLEICH: f32 = 0.3;

/// Ab hier gilt ein Gesicht als dieselbe Person – je Modell, gemessen (siehe
/// docs/DEPLOYMENT.md, „Personen“).
pub fn schwelle(modell: &str) -> f32 {
    match modell {
        // Nicht selbst gemessen (Lizenz); die übliche, strenge Vorgabe.
        "buffalo_l" => 0.5,
        _ => SCHWELLE_SFACE,
    }
}
/// Mit fünf Vorlagen: 0,7 von 1000 fremden Gesichtern falsch, 14 % verpasst;
/// die übliche Vorgabe 0,363 verwechselte zwanzigmal so oft.
const SCHWELLE_SFACE: f32 = 0.45;

pub type Kasten = [f32; 4];

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct Gesicht {
    /// x, y, Breite, Höhe als Anteil am Bild.
    pub kasten: Kasten,
    #[serde(default, skip_serializing)]
    pub vektor: Vec<f32>,
    /// Kleiner Ausschnitt zum Auswählen (JPEG, base64).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bild: Option<String>,
}

#[derive(Deserialize)]
struct FotoAntwort {
    gesichter: Vec<Gesicht>,
}

#[derive(Deserialize)]
struct VideoAntwort {
    bilder: Vec<VideoBild>,
}

#[derive(Deserialize)]
struct VideoBild {
    ms: i64,
    gesichter: Vec<Gesicht>,
}

fn anders(fehler: impl Into<AppError>) -> DienstFehler {
    DienstFehler::Anders(fehler.into().to_string())
}

/* ---------- Einstellungen und Vorlagen ---------- */

pub async fn modell(pool: &PgPool) -> AppResult<String> {
    Ok(
        sqlx::query_scalar("select modell from gesicht_einstellungen")
            .fetch_optional(pool)
            .await?
            .unwrap_or_else(|| "sface".into()),
    )
}

/// Gibt es jemanden, mit dem sich vergleichen lässt?
pub async fn noetig(pool: &PgPool) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from gesicht_vorlagen v join gesicht_einstellungen e
                          on e.modell = v.modell where v.vektor is not null)",
    )
    .fetch_one(pool)
    .await?)
}

#[derive(Debug, Clone)]
struct Vorlage {
    person: Uuid,
    /// Private Gruppen: wessen (`None`: ein Konto, das zugestimmt hat).
    privat_von: Option<Uuid>,
    vektor: Vec<f32>,
}

async fn vorlagen(pool: &PgPool, modell: &str) -> AppResult<Vec<Vorlage>> {
    let zeilen: Vec<(Uuid, Option<Uuid>, Vec<u8>)> = sqlx::query_as(
        "select p.id, case when p.art = 'privat' then p.user_id end, v.vektor
           from gesicht_vorlagen v join gesicht_personen p on p.id = v.person_id
          where v.modell = $1 and v.vektor is not null",
    )
    .bind(modell)
    .fetch_all(pool)
    .await?;
    Ok(zeilen
        .into_iter()
        .map(|(person, privat_von, roh)| Vorlage {
            person,
            privat_von,
            vektor: vektoren::aus_bytes(&roh),
        })
        .collect())
}

/// Allein schreiben. `false`: Gerade räumt jemand auf – später noch einmal.
/// Stellt sich bewusst nicht an: Dahinter stauten sich sonst alle Löschungen.
/// Als Erstes in der Transaktion rufen, bevor sie andere Zeilen sperrt.
pub async fn schreiben_beginnen(conn: &mut PgConnection) -> AppResult<bool> {
    for versuch in 0..10 {
        if versuch > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        let frei: bool = sqlx::query_scalar("select pg_try_advisory_xact_lock(gesicht_schloss())")
            .fetch_one(&mut *conn)
            .await?;
        if frei {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Darf der Server diese Familie noch ansehen? Erst nach
/// [`schreiben_beginnen`] fragen – sonst ist die Antwort schon alt.
pub async fn datei_erlaubt(conn: &mut PgConnection, wurzel: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "select exists (select 1 from attachments a
                         where (a.id = $1 or a.wurzel_id = $1) and a.status = 'ready'
                           and not (a.mime = 'application/octet-stream'
                                    and a.file_name = 'verschluesselt.bin')
                           and not a.im_tresor
                           and datei_inhalt_durchsuchbar($1, a.besitzer_id))
            and not exists (select 1 from e2e_dateien e where e.wurzel_id = $1)",
    )
    .bind(wurzel)
    .fetch_one(conn)
    .await?)
}

/// Jemand ist neu dabei: alle Dateien mit Gesichtern noch einmal vergleichen.
/// Laufende Aufträge trifft es auch – sie kennen die neue Vorlage nicht.
async fn neu_vergleichen(conn: &mut PgConnection) -> AppResult<()> {
    sqlx::query(
        "update inhalt_auftraege
            set lease_bis = case when zustand = 'offen' then lease_bis end,
                zustand = 'offen', versuche = 0, fehler = null, naechster_at = null,
                erledigt_at = null
          where stufe = 'gesicht' and zustand in ('offen', 'fertig')
            and gesichter is distinct from 0",
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// Eine fertige Vorlage (Vektor da) ablegen; die erste stösst das Vergleichen an.
pub async fn vorlage_ablegen(
    conn: &mut PgConnection,
    person: Uuid,
    modell: &str,
    vektor: &[f32],
) -> AppResult<()> {
    sqlx::query(
        "insert into gesicht_vorlagen (id, person_id, modell, vektor) values ($1, $2, $3, $4)",
    )
    .bind(Uuid::now_v7())
    .bind(person)
    .bind(modell)
    .bind(vektoren::als_bytes(vektor))
    .execute(&mut *conn)
    .await?;
    erste_vorlage(conn, person, modell).await
}

async fn erste_vorlage(conn: &mut PgConnection, person: Uuid, modell: &str) -> AppResult<()> {
    let n: i64 = sqlx::query_scalar(
        "select count(*) from gesicht_vorlagen
          where person_id = $1 and modell = $2 and vektor is not null",
    )
    .bind(person)
    .bind(modell)
    .fetch_one(&mut *conn)
    .await?;
    if n == 1 {
        neu_vergleichen(conn).await?;
    }
    Ok(())
}

/// Vormerken: Dieses Gesicht in dieser Datei ist die Person.
pub async fn vorlage_vormerken(
    conn: &mut PgConnection,
    person: Uuid,
    wurzel: Uuid,
    kasten: &Kasten,
) -> AppResult<()> {
    sqlx::query(
        "insert into gesicht_vorlagen (id, person_id, wurzel_id, kasten, modell)
         select $1, $2, $3, $4, e.modell from gesicht_einstellungen e
          where (select count(*) from gesicht_vorlagen v where v.person_id = $2) < $5
            and not exists (select 1 from gesicht_vorlagen v
                             where v.person_id = $2 and v.wurzel_id = $3)",
    )
    .bind(Uuid::now_v7())
    .bind(person)
    .bind(wurzel)
    .bind(&kasten[..])
    .bind(MAX_VORLAGEN)
    .execute(conn)
    .await?;
    Ok(())
}

/// Vorgemerkte Vorlagen berechnen. Gibt zurück, wie viele fertig wurden.
pub async fn vorlagen_nachholen(state: &AppState) -> AppResult<usize> {
    if state.config.inhalt_url.is_empty() {
        return Ok(0);
    }
    let offen: Vec<(Uuid, Uuid, Uuid, Vec<f32>, String)> = sqlx::query_as(
        "select v.id, v.person_id, v.wurzel_id, v.kasten, v.modell
           from gesicht_vorlagen v join gesicht_einstellungen e on e.modell = v.modell
          where v.vektor is null order by v.erstellt_at limit 20",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut fertig = 0;
    for (id, person, wurzel, kasten, modell) in offen {
        let vektor = match vorlage_berechnen(state, wurzel, &kasten, &modell).await {
            Ok(v) => v,
            // Dienst fort oder Modell noch nicht geladen: später weiter.
            Err(DienstFehler::Weg) => break,
            Err(fehler) => {
                tracing::warn!(%wurzel, ?fehler, "Gesichtsvorlage nicht berechnet");
                sqlx::query("update gesicht_vorlagen set versuche = versuche + 1 where id = $1")
                    .bind(id)
                    .execute(&state.pool)
                    .await?;
                sqlx::query(
                    "delete from gesicht_vorlagen
                      where id = $1 and vektor is null and versuche >= 3",
                )
                .bind(id)
                .execute(&state.pool)
                .await?;
                continue;
            }
        };
        let mut tx = state.pool.begin().await?;
        if !schreiben_beginnen(&mut tx).await? {
            continue;
        }
        let Some(vektor) = vektor else {
            sqlx::query("delete from gesicht_vorlagen where id = $1 and vektor is null")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            continue;
        };
        // Weg, wenn inzwischen widerrufen oder die Datei gelöscht ist; das
        // Modell kann gewechselt haben.
        let gesetzt = sqlx::query(
            "update gesicht_vorlagen set vektor = $2
              where id = $1 and vektor is null and modell = $3",
        )
        .bind(id)
        .bind(vektoren::als_bytes(&vektor))
        .bind(&modell)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if gesetzt == 1 {
            erste_vorlage(&mut tx, person, &modell).await?;
            fertig += 1;
        }
        tx.commit().await?;
    }
    Ok(fertig)
}

/// `None`: An der Stelle ist kein Gesicht mehr zu finden, oder die Datei darf
/// nicht (mehr) gelesen werden.
async fn vorlage_berechnen(
    state: &AppState,
    wurzel: Uuid,
    kasten: &[f32],
    modell: &str,
) -> Result<Option<Vec<f32>>, DienstFehler> {
    let Some(datei) = datei_holen(&state.pool, wurzel).await.map_err(anders)? else {
        return Ok(None);
    };
    if datei.geheim || !datei.darf || !ist_foto(&datei) {
        return Ok(None);
    }
    let kasten = als_kasten(kasten);
    let mut beste: Option<(f32, Vec<f32>)> = None;
    for g in foto_gesichter(state, &datei, modell, false).await? {
        let u = ueberdeckung(&g.kasten, &kasten);
        if u >= GLEICH && beste.as_ref().is_none_or(|(b, _)| u > *b) {
            beste = Some((u, g.vektor));
        }
    }
    Ok(beste.map(|(_, v)| v))
}

pub fn als_kasten(werte: &[f32]) -> Kasten {
    let mut k = [0.0; 4];
    for (ziel, wert) in k.iter_mut().zip(werte) {
        *ziel = *wert;
    }
    k
}

/// Nach „Das bin ich“ gleich rechnen statt auf die nächste Runde zu warten.
pub fn vorlagen_gleich(state: &AppState) {
    let state = state.clone();
    tokio::spawn(async move {
        if let Err(fehler) = vorlagen_nachholen(&state).await {
            tracing::warn!(%fehler, "Gesichtsvorlagen nicht berechnet");
        }
    });
}

/* ---------- Der Dienst ---------- */

pub(super) fn ist_foto(datei: &Datei) -> bool {
    let mime = datei.mime.split(';').next().unwrap_or("").trim();
    (datei.kind == "image" || mime.starts_with("image/"))
        && mime != "image/svg+xml"
        && datei.size <= MAX_BYTES
}

async fn foto_gesichter(
    state: &AppState,
    datei: &Datei,
    modell: &str,
    bilder: bool,
) -> Result<Vec<Gesicht>, DienstFehler> {
    let rumpf = rumpf(state, datei, datei.ablage != "lokal").await?;
    foto_fragen(state, rumpf, datei.size, modell, bilder).await
}

async fn foto_fragen(
    state: &AppState,
    rumpf: reqwest::Body,
    groesse: i64,
    modell: &str,
    bilder: bool,
) -> Result<Vec<Gesicht>, DienstFehler> {
    let _platz = ampel(state.config.inhalt_parallel).acquire().await;
    fragen(state, rumpf, groesse, modell, bilder, false).await
}

/// Für jemanden, der gerade wartet: ohne sich hinter den Aufträgen im
/// Hintergrund anzustellen (eine lange Aufnahme rechnet Minuten).
async fn gleich_fragen(
    state: &AppState,
    rumpf: reqwest::Body,
    groesse: i64,
    modell: &str,
    bilder: bool,
) -> Result<Vec<Gesicht>, DienstFehler> {
    fragen(state, rumpf, groesse, modell, bilder, true).await
}

async fn fragen(
    state: &AppState,
    rumpf: reqwest::Body,
    groesse: i64,
    modell: &str,
    bilder: bool,
    gleich: bool,
) -> Result<Vec<Gesicht>, DienstFehler> {
    let mut anfrage = HTTP
        .post(format!(
            "{}/gesichter?modell={modell}{}{}",
            state.config.inhalt_url,
            if bilder { "&bilder=1" } else { "" },
            if gleich { "&gleich=1" } else { "" }
        ))
        .body(rumpf);
    if groesse > 0 {
        anfrage = anfrage.header(reqwest::header::CONTENT_LENGTH, groesse);
    }
    let a: FotoAntwort = antwort(anfrage).await?;
    Ok(a.gesichter)
}

/// Verständlich für die Person, die gerade wartet.
fn fuer_menschen(fehler: DienstFehler) -> AppError {
    match fehler {
        DienstFehler::Weg => AppError::nicht_verfuegbar(
            "Die Gesichtserkennung ist gerade nicht erreichbar. Versuch es in ein paar Minuten noch einmal.",
        ),
        DienstFehler::NichtLesbar | DienstFehler::Datei(_) => {
            AppError::bad_request("Dieses Bild lässt sich nicht lesen.")
        }
        DienstFehler::Anders(text) => {
            tracing::warn!(fehler = %text, "Gesichter nicht gefunden");
            AppError::upstream("Die Gesichtserkennung hat nicht geklappt.")
        }
    }
}

/// Ausschnitte der Gesichter in einer Datei, zum Auswählen. Nichts davon
/// wird gespeichert.
pub async fn auswahl_datei(state: &AppState, wurzel: Uuid) -> AppResult<Vec<Gesicht>> {
    let datei = datei_holen(&state.pool, wurzel).await?;
    let Some(datei) = datei.filter(|d| !d.geheim && d.darf && ist_foto(d)) else {
        return Err(AppError::bad_request(
            "In dieser Datei sucht der Server keine Gesichter (verschlüsselt, ausgenommen oder kein Foto).",
        ));
    };
    let modell = modell(&state.pool).await?;
    let (datei, modell) = (&datei, modell.as_str());
    mit_geduld(|| async move {
        let rumpf = rumpf(state, datei, datei.ablage != "lokal").await?;
        gleich_fragen(state, rumpf, datei.size, modell, true).await
    })
    .await
    .map_err(fuer_menschen)
}

/// Hier wartet ein Mensch: Muss der Dienst erst sein Modell laden oder
/// Speicher frei machen (503), kurz weiter versuchen statt gleich absagen.
async fn mit_geduld<T, F, Z>(tun: F) -> Result<T, DienstFehler>
where
    F: Fn() -> Z,
    Z: std::future::Future<Output = Result<T, DienstFehler>>,
{
    let ende = std::time::Instant::now() + GEDULD;
    loop {
        match tun().await {
            Err(DienstFehler::Weg) if std::time::Instant::now() < ende => {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
            sonst => return sonst,
        }
    }
}

const GEDULD: std::time::Duration = std::time::Duration::from_secs(25);

/// Dasselbe für ein Foto, das nur gezeigt und nicht aufgehoben wird.
/// `bilder`: Ausschnitte, sonst Vektoren.
pub async fn auswahl_foto(
    state: &AppState,
    foto: bytes::Bytes,
    modell: &str,
    bilder: bool,
) -> AppResult<Vec<Gesicht>> {
    let groesse = foto.len() as i64;
    let foto = &foto;
    mit_geduld(|| gleich_fragen(state, foto.clone().into(), groesse, modell, bilder))
        .await
        .map_err(fuer_menschen)
}

/* ---------- Vergleichen ---------- */

/// Anteil der gemeinsamen an der gesamten Fläche (0..1).
pub fn ueberdeckung(a: &Kasten, b: &Kasten) -> f32 {
    let breite = (a[0] + a[2]).min(b[0] + b[2]) - a[0].max(b[0]);
    let hoehe = (a[1] + a[3]).min(b[1] + b[3]) - a[1].max(b[1]);
    if breite <= 0.0 || hoehe <= 0.0 {
        return 0.0;
    }
    let gemeinsam = breite * hoehe;
    gemeinsam / (a[2] * a[3] + b[2] * b[3] - gemeinsam).max(1e-9)
}

fn kosinus(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return -1.0;
    }
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Was jemand abgelehnt hat: in Fotos dieses Gesicht, in Videos (wo es in
/// vielen Bildern vorkommt) die ganze Datei.
struct Abgelehnt {
    person: Uuid,
    video: bool,
    kasten: Kasten,
}

#[derive(Debug, Clone, PartialEq)]
struct Fund {
    person: Uuid,
    privat_von: Option<Uuid>,
    kasten: Kasten,
    aehnlichkeit: f32,
    stelle: Option<i32>,
}

/// Jedes Gesicht gehört höchstens der ähnlichsten Person (Konten unter sich,
/// private Gruppen je Besitzer unter sich), jede Person kommt höchstens
/// einmal vor. Ergänzt `funde` um bessere.
fn zuordnen(
    gesichter: &[Gesicht],
    stelle: Option<i32>,
    vorlagen: &[Vorlage],
    abgelehnt: &[Abgelehnt],
    schwelle: f32,
    funde: &mut Vec<Fund>,
) {
    for g in gesichter {
        let mut beste: Vec<Fund> = Vec::new();
        for v in vorlagen {
            let aehnlichkeit = kosinus(&g.vektor, &v.vektor);
            if aehnlichkeit < schwelle
                || abgelehnt.iter().any(|a| {
                    a.person == v.person
                        && (a.video || ueberdeckung(&a.kasten, &g.kasten) >= GLEICH)
                })
            {
                continue;
            }
            let neu = Fund {
                person: v.person,
                privat_von: v.privat_von,
                kasten: g.kasten,
                aehnlichkeit,
                stelle,
            };
            match beste.iter_mut().find(|b| b.privat_von == v.privat_von) {
                Some(b) if aehnlichkeit > b.aehnlichkeit => *b = neu,
                Some(_) => {}
                None => beste.push(neu),
            }
        }
        for neu in beste {
            match funde.iter_mut().find(|f| f.person == neu.person) {
                Some(f) if neu.aehnlichkeit > f.aehnlichkeit => *f = neu,
                Some(_) => {}
                None => funde.push(neu),
            }
        }
    }
}

/* ---------- Eine Familie erfassen ---------- */

pub(super) async fn erfassen(
    state: &AppState,
    wurzel: Uuid,
    datei: &Datei,
    kalt: bool,
) -> Result<Ergebnis, DienstFehler> {
    let pool = &state.pool;
    let start = std::time::Instant::now();
    let mime = datei.mime.split(';').next().unwrap_or("").trim();
    let video = datei.kind == "video" || mime.starts_with("video/");
    if !video && !ist_foto(datei) {
        return Ok(Ergebnis::Zustand("nicht_lesbar"));
    }
    let modell = modell(pool).await.map_err(anders)?;
    let vorlagen = vorlagen(pool, &modell).await.map_err(anders)?;
    if vorlagen.is_empty() {
        return Ok(Ergebnis::Spaeter);
    }
    let abgelehnt: Vec<Abgelehnt> = sqlx::query_as::<_, (Uuid, bool, Vec<f32>)>(
        "select person_id, stelle_ms is not null, kasten from gesicht_funde
          where wurzel_id = $1 and zustand = 'abgelehnt'",
    )
    .bind(wurzel)
    .fetch_all(pool)
    .await
    .map_err(anders)?
    .into_iter()
    .map(|(person, video, k)| Abgelehnt {
        person,
        video,
        kasten: als_kasten(&k),
    })
    .collect();

    let schwelle = schwelle(&modell);
    let mut funde: Vec<Fund> = Vec::new();
    // Höchstens gleichzeitig zu sehen (ein Video zeigt dieselben immer wieder).
    let mut anzahl = 0;
    if video {
        // Die Stellen hat Stufe 2 schon ausgesucht.
        let (bild_offen, stellen): (bool, Vec<i32>) = sqlx::query_as(
            "select exists (select 1 from inhalt_auftraege
                             where wurzel_id = $1 and stufe = 'bild' and zustand = 'offen'),
                    coalesce((select array_agg(s.von order by s.von) from inhalt_stuecke s
                               where s.wurzel_id = $1 and s.stufe = 'bild'
                                 and s.von is not null), '{}')",
        )
        .bind(wurzel)
        .fetch_one(pool)
        .await
        .map_err(anders)?;
        if bild_offen {
            return Ok(Ergebnis::Spaeter);
        }
        if !stellen.is_empty() {
            let zugang = Zugang::oeffnen(state, datei, kalt).await?;
            for teil in stellen.chunks(JE_ABSCHNITT) {
                lease(pool, wurzel, STUFE_GESICHT).await;
                let liste: Vec<String> = teil.iter().map(|ms| ms.to_string()).collect();
                let a: VideoAntwort = {
                    let _platz = ampel(state.config.inhalt_parallel).acquire().await;
                    antwort(HTTP.post(format!(
                        "{}/video/gesichter?port={}&pfad={}&mime={}&modell={modell}&stellen={}",
                        state.config.inhalt_url,
                        zugang.port,
                        zugang.pfad,
                        urlencoding::encode(mime),
                        liste.join(",")
                    )))
                    .await?
                };
                for b in &a.bilder {
                    anzahl = anzahl.max(b.gesichter.len());
                    let ms = b.ms.clamp(0, i64::from(i32::MAX)) as i32;
                    zuordnen(
                        &b.gesichter,
                        Some(ms),
                        &vorlagen,
                        &abgelehnt,
                        schwelle,
                        &mut funde,
                    );
                }
            }
        }
    } else {
        let gesichter = foto_gesichter(state, datei, &modell, false).await?;
        anzahl = gesichter.len();
        zuordnen(
            &gesichter, None, &vorlagen, &abgelehnt, schwelle, &mut funde,
        );
    }

    let mut tx = pool.begin().await.map_err(anders)?;
    if !schreiben_beginnen(&mut tx).await.map_err(anders)? {
        return Ok(Ergebnis::Spaeter);
    }
    if !noch_erlaubt(&mut tx, wurzel, STUFE_GESICHT)
        .await
        .map_err(anders)?
        || !datei_erlaubt(&mut tx, wurzel).await.map_err(anders)?
    {
        return Ok(Ergebnis::Ueberholt);
    }
    // Modell gewechselt oder jemand neu dabei, während gerechnet wurde: noch
    // einmal. Der Auftrag ist gesperrt – wer später dazukommt, öffnet ihn wieder.
    let bekannt: Vec<Uuid> = vorlagen.iter().map(|v| v.person).collect();
    let ueberholt: bool = sqlx::query_scalar(
        "select (select modell from gesicht_einstellungen) <> $1
             or exists (select 1 from gesicht_vorlagen
                         where modell = $1 and vektor is not null and not person_id = any($2))",
    )
    .bind(&modell)
    .bind(&bekannt)
    .fetch_one(&mut *tx)
    .await
    .map_err(anders)?;
    if ueberholt {
        return Ok(Ergebnis::Weiter);
    }
    // Wer gerade widerruft, ist nicht mehr dabei (`skip locked`), und private
    // Gruppen gibt es nur in Dateien, die ihre Besitzerin öffnen darf.
    let personen: Vec<Uuid> = sqlx::query_scalar(
        "select p.id from gesicht_personen p
          where p.id = any($1)
            and (p.art = 'konto'
                 or exists (select 1 from attachments a
                             where (a.id = $2 or a.wurzel_id = $2) and a.status = 'ready'
                               and darf_anhang_sehen(a.id, p.user_id)))
            for key share skip locked",
    )
    .bind(funde.iter().map(|f| f.person).collect::<Vec<_>>())
    .bind(wurzel)
    .fetch_all(&mut *tx)
    .await
    .map_err(anders)?;
    // Was jemand von Hand zugeordnet hat, wartet weiter auf die Person selbst.
    sqlx::query(
        "delete from gesicht_funde
          where wurzel_id = $1 and zustand = 'vorschlag' and von_id is null",
    )
    .bind(wurzel)
    .execute(&mut *tx)
    .await
    .map_err(anders)?;
    for f in funde.iter().filter(|f| personen.contains(&f.person)) {
        // Bestätigtes bleibt, wie es ist.
        sqlx::query(
            "insert into gesicht_funde
               (id, person_id, wurzel_id, stelle_ms, kasten, aehnlichkeit, modell)
             values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (person_id, wurzel_id) where zustand <> 'abgelehnt' do nothing",
        )
        .bind(Uuid::now_v7())
        .bind(f.person)
        .bind(wurzel)
        .bind(f.stelle)
        .bind(&f.kasten[..])
        .bind(f.aehnlichkeit)
        .bind(&modell)
        .execute(&mut *tx)
        .await
        .map_err(anders)?;
    }
    sqlx::query(
        "update inhalt_auftraege
            set zustand = 'fertig', gesichter = $2, modell = $3, fehler = null, versuche = 0,
                naechster_at = null, lease_bis = null, erledigt_at = now(),
                fortschritt_at = now(), dauer_ms = $4
          where wurzel_id = $1 and stufe = 'gesicht'",
    )
    .bind(wurzel)
    .bind(anzahl as i32)
    .bind(modell_name(&modell))
    .bind(start.elapsed().as_millis().min(i32::MAX as u128) as i32)
    .execute(&mut *tx)
    .await
    .map_err(anders)?;
    tx.commit().await.map_err(anders)?;
    if kalt {
        tokio::time::sleep(std::time::Duration::from_secs(
            state.config.inhalt_kalt_pause_s,
        ))
        .await;
    }
    // Alles eingetragen – auch der Auftrag, in derselben Transaktion.
    Ok(Ergebnis::Ueberholt)
}

pub fn modell_name(modell: &str) -> &'static str {
    match modell {
        "buffalo_l" => "InsightFace buffalo_l",
        _ => "YuNet + SFace",
    }
}

/* ---------- Umstellen und Aufräumen ---------- */

/// Niemand mehr, mit dem zu vergleichen wäre: Offenes muss nicht warten.
pub async fn leere_auftraege(conn: &mut PgConnection) -> AppResult<()> {
    sqlx::query(
        "delete from inhalt_auftraege
          where stufe = 'gesicht' and zustand = 'offen'
            and not exists (select 1 from gesicht_vorlagen)",
    )
    .execute(conn)
    .await?;
    Ok(())
}

/// Anderes Modell für diese Instanz. Vektoren verschiedener Modelle passen nie
/// zueinander: Alte verschwinden; was aus einer Datei stammt, wird aus ihr neu
/// berechnet, bestätigte Fotos helfen aus. Wer sein Gesicht nur gezeigt hat,
/// muss es noch einmal zeigen.
pub async fn modell_wechseln(conn: &mut PgConnection, neu: &str) -> AppResult<()> {
    sqlx::query("update gesicht_einstellungen set modell = $1, geaendert_at = now()")
        .bind(neu)
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from gesicht_vorlagen where wurzel_id is null or kasten is null")
        .execute(&mut *conn)
        .await?;
    sqlx::query("update gesicht_vorlagen set modell = $1, vektor = null, versuche = 0")
        .bind(neu)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "insert into gesicht_vorlagen (id, person_id, wurzel_id, kasten, modell)
         select gen_random_uuid(), x.person_id, x.wurzel_id, x.kasten, $1
           from (select f.*, row_number() over (partition by f.person_id
                                                order by f.entschieden_at desc) as nr
                   from gesicht_funde f
                  where f.zustand = 'bestaetigt' and f.stelle_ms is null
                    and not exists (select 1 from gesicht_vorlagen v
                                     where v.person_id = f.person_id)) x
          where x.nr <= 5",
    )
    .bind(neu)
    .execute(&mut *conn)
    .await?;
    sqlx::query("delete from gesicht_funde where zustand = 'vorschlag' and von_id is null")
        .execute(&mut *conn)
        .await?;
    sqlx::query("delete from inhalt_auftraege where stufe = 'gesicht'")
        .execute(&mut *conn)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gesicht(x: f32, vektor: [f32; 3]) -> Gesicht {
        Gesicht {
            kasten: [x, 0.1, 0.1, 0.1],
            vektor: vektor.to_vec(),
            bild: None,
        }
    }

    fn vorlage(person: u128, privat_von: Option<Uuid>, vektor: [f32; 3]) -> Vorlage {
        Vorlage {
            person: Uuid::from_u128(person),
            privat_von,
            vektor: vektor.to_vec(),
        }
    }

    #[test]
    fn jedes_gesicht_hoechstens_eine_person_und_jede_person_einmal() {
        let g = [
            gesicht(0.1, [1.0, 0.0, 0.0]),
            gesicht(0.5, [0.9, 0.1, 0.0]),
            gesicht(0.8, [0.0, 0.0, 1.0]),
        ];
        let ich = Uuid::from_u128(9);
        let v = [
            vorlage(1, None, [1.0, 0.0, 0.0]),
            vorlage(2, None, [0.8, 0.2, 0.0]),
            vorlage(3, Some(ich), [1.0, 0.0, 0.0]),
        ];
        let mut funde = Vec::new();
        zuordnen(&g, None, &v, &[], 0.45, &mut funde);
        // Person 2 ist beiden Gesichtern weniger ähnlich als Person 1.
        let wer: Vec<u128> = funde.iter().map(|f| f.person.as_u128()).collect();
        assert_eq!(wer, [1, 3]);
        assert_eq!(funde[0].kasten[0], 0.1);
    }

    #[test]
    fn abgelehntes_kommt_nicht_wieder() {
        let g = [gesicht(0.1, [1.0, 0.0, 0.0]), gesicht(0.5, [0.8, 0.2, 0.0])];
        let v = [vorlage(1, None, [1.0, 0.0, 0.0])];
        let nein = |video, x| Abgelehnt {
            person: Uuid::from_u128(1),
            video,
            kasten: [x, 0.11, 0.1, 0.1],
        };
        let mut funde = Vec::new();
        zuordnen(&g, None, &v, &[nein(false, 0.11)], 0.45, &mut funde);
        assert_eq!(funde.len(), 1);
        assert_eq!(funde[0].kasten[0], 0.5);
        // In Videos gilt es für die ganze Datei.
        funde.clear();
        zuordnen(&g, Some(0), &v, &[nein(true, 0.9)], 0.45, &mut funde);
        assert!(funde.is_empty());
    }

    #[test]
    fn verschiedene_laengen_sind_nie_aehnlich() {
        assert_eq!(kosinus(&[1.0], &[1.0, 0.0]), -1.0);
    }
}
