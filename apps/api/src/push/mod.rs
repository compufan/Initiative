//! Web Push delivery.
//!
//! Works on Android/Chrome/Firefox out of the box and on iOS 16.4+ once the PWA
//! has been added to the home screen.

pub mod ece;
pub mod inhalt;
pub mod protokoll;
pub mod vapid;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;

use sqlx::PgPool;
use uuid::Uuid;

use crate::config::{Config, VapidConfig};
use crate::db::PushSubscriptionRow;
use crate::dto::PushPayload;
use crate::sprache::Sprache;

/**
 * Der Titel einer Mitteilung, die von der App selbst kommt (Erinnerung,
 * Mitteilung ohne Vorschau, Kasse …). Mit Instanzen steht dort der Name der
 * Instanz (siehe [`PushService::nutzlast`]) – eine Mitteilung aus „Verein“
 * heisst dann auch so.
 */
pub const APP_TITEL: &str = "Initiative";

/// Was eine Instanz ihren Mitteilungen mitgibt.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PushMarke {
    pub name: String,
    /// Volle Adresse des Symbols (mit Stand); `None`: das der App.
    pub symbol: Option<String>,
    /// Das kleine Zeichen in der Statusleiste; `None`: das der App.
    pub abzeichen: Option<String>,
}

/// Wie viele Push-Anfragen gleichzeitig unterwegs sein dürfen.
const PUSH_PARALLEL: usize = 8;

type Fassung = (inhalt::Stufe, Sprache);
const VORGABE: Fassung = (inhalt::Stufe::Voll, Sprache::De);

/// Dieselbe Mitteilung, je Person gekürzt und übersetzt.
pub struct Fassungen {
    personen: std::collections::HashMap<Uuid, Fassung>,
    koerper: std::collections::HashMap<Fassung, Vec<u8>>,
}

/// `Topic` (RFC 8030): Liegt beim Push-Dienst noch eine ältere Mitteilung zu
/// diesem Chat, ersetzt die neue sie, statt dass das Gerät später beide
/// bekommt. Höchstens 32 Zeichen base64url – die Kennung ohne Striche passt.
/// Leise Nachrichten nicht: Sie sollen keine laute verdrängen. Bei Anrufen
/// ersetzt „vorbei“ so ein Klingeln, das noch gar nicht zugestellt ist.
fn thema(payload: &PushPayload) -> Option<String> {
    if let Some((anruf, _)) = anruf_kennung(payload) {
        return Some(anruf.simple().to_string());
    }
    (payload.kind == "message")
        .then_some(payload.conversation_id)?
        .map(|chat| chat.simple().to_string())
}

/// Der Anruf hinter einer Mitteilung (aus dem `tag`), und ob sie klingelt.
fn anruf_kennung(payload: &PushPayload) -> Option<(Uuid, bool)> {
    let kind = payload.kind.as_str();
    if !kind.starts_with("anruf") && !kind.starts_with("gruppenanruf") {
        return None;
    }
    let (_, id) = payload.tag.as_deref()?.split_once(':')?;
    let id = Uuid::parse_str(id).ok()?;
    Some((id, kind == "anruf" || kind == "gruppenanruf"))
}

/// Wie lange der Push-Dienst eine Mitteilung aufhebt, wenn das Gerät gerade
/// nicht erreichbar ist (Sekunden).
pub const TTL: u32 = 43_200;
/// Klingeln ist nur jetzt etwas wert: Alle zehn Sekunden kommt ohnehin die
/// nächste, und eine späte klingelte für ein Gespräch, das vorbei ist.
pub const TTL_KLINGELN: u32 = 15;

pub fn ttl(payload: &PushPayload) -> u32 {
    match anruf_kennung(payload) {
        Some((_, true)) => TTL_KLINGELN,
        // Eine Probe, die Stunden später klingelt, erschreckt nur.
        _ if payload.kind == "klingel-probe" => TTL_KLINGELN,
        _ => TTL,
    }
}

impl Fassungen {
    /// „Inhalt: Nichts“ zählt auf dem Gerät mit – dort muss jede ankommen.
    fn sammelt(&self, person: Uuid) -> bool {
        self.personen
            .get(&person)
            .is_some_and(|(stufe, _)| *stufe == inhalt::Stufe::Nichts)
    }

    pub fn fuer(&self, person: Uuid) -> &[u8] {
        let welche = self.personen.get(&person).unwrap_or(&VORGABE);
        self.koerper
            .get(welche)
            .or_else(|| self.koerper.get(&VORGABE))
            .map(Vec::as_slice)
            .unwrap_or_default()
    }
}

/// Was ein Mitschnitt festhält: an wen welche Mitteilung gegangen wäre.
/// Wie lange eine Mitteilung zu einer neuen Nachricht wartet.
///
/// Wer den Chat offen hat, liest die Nachricht Sekundenbruchteile nach dem
/// Eintreffen und meldet es (`POST …/read`). Ohne die Frist ging der Push
/// gleichzeitig mit der Nachricht ab und kam als Mitteilung für etwas, das
/// längst gelesen war. Unmittelbar vor dem Versand wird deshalb noch einmal
/// geprüft (`notify::noch_ungelesen`).
pub const VERZOEGERUNG_MS: u64 = 2_500;

pub type Mitschnitt = Arc<Mutex<Vec<(Uuid, PushPayload)>>>;

pub struct PushService {
    config: std::sync::Arc<Config>,
    http: reqwest::Client,
    /// Nur für Tests: Ist er gesetzt, wird nicht gesendet, sondern
    /// mitgeschrieben.
    ///
    /// Im Entwicklungsbetrieb fehlen die VAPID-Schlüssel, `enabled()` ist also
    /// falsch, und niemand sähe, WER eine Mitteilung bekäme. Die Naht erlaubt,
    /// die Zielbestimmung (eine Mitteilung je Person, Stummschaltung) am
    /// Ausgang zu prüfen statt am Bildschirm eines Geräts.
    mitschnitt: OnceLock<Mitschnitt>,
    /// Wie lange eine Nachrichten-Mitteilung wartet, bevor sie abgeht
    /// (Millisekunden). Siehe [`VERZOEGERUNG_MS`].
    verzoegerung_ms: AtomicU64,
    /// Das Paar, mit dem gerade signiert wird: aus der Umgebung, sonst aus
    /// der Datenbank (siehe [`PushService::bereit`]). Leer, bis eines da ist.
    schluessel: Arc<RwLock<Option<Arc<VapidConfig>>>>,
    /// Damit gleichzeitige Anfragen nicht jede für sich ein Paar anlegen.
    laden: Arc<tokio::sync::Mutex<()>>,
    /// Die Instanz, deren Mitteilungen dieser Dienst schickt – steht als
    /// `instanz` in jeder Nutzlast, damit der Dienst-Arbeiter beim Tippen die
    /// richtige Instanz öffnet. Leer bei der ersten ohne Schalter (Nutzlast
    /// wie bisher); mit Schalter trägt auch sie ihre Kennung (`haupt`).
    instanz: OnceLock<String>,
    /// Name und Symbol der Instanz für die Nutzlast (siehe [`PushMarke`]) –
    /// nachgeführt, sobald sich Name oder Logo ändern.
    marke: RwLock<Option<PushMarke>>,
    /// Wo das Schlüsselpaar liegt. Alle Instanzen teilen EIN Paar: Ein
    /// Browser hat je Herkunft genau ein Push-Abo mit genau einem
    /// Schlüssel – zwei Paare hiessen, dass jede Instanz das Abo der
    /// anderen ungültig macht. Gesetzt bei weiteren Instanzen (der Vorrat
    /// der ersten); `None`: der Vorrat, der beim Senden übergeben wird.
    schluessel_vorrat: Option<PgPool>,
}

/// Was ein Versand ergab.
#[derive(Debug, Default)]
pub struct Versand {
    pub angenommen: usize,
    /// (Person, Abo), bei denen sich ein neuer Versuch lohnt.
    pub gescheitert: Vec<(Uuid, Uuid)>,
}

struct Fehlschlag {
    grund: String,
    /// Netz weg, überlastet: später noch einmal. Alles andere bliebe gleich.
    voruebergehend: bool,
}

impl Fehlschlag {
    fn endgueltig(grund: String) -> Self {
        Self {
            grund,
            voruebergehend: false,
        }
    }
}

impl PushService {
    pub fn new(config: std::sync::Arc<Config>) -> Self {
        let aus_umgebung = config.vapid.clone().filter(|vapid| {
            match vapid::paar_pruefen(&vapid.public_key, &vapid.private_key) {
                Ok(()) => true,
                Err(grund) => {
                    // Lieber ein eigenes, funktionierendes Paar aus der
                    // Datenbank als ein kaputtes, mit dem jeder Versand an
                    // einer 403 scheitert.
                    tracing::error!("{grund} – das Paar aus der Umgebung wird nicht benutzt");
                    false
                }
            }
        });
        if config.vapid_unvollstaendig {
            tracing::error!(
                "Nur einer von VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY ist gesetzt – \
                 beide setzen oder beide weglassen (dann erzeugt der Server ein Paar)"
            );
        }
        Self {
            schluessel: Arc::new(RwLock::new(aus_umgebung.map(Arc::new))),
            laden: Arc::new(tokio::sync::Mutex::new(())),
            instanz: OnceLock::new(),
            marke: RwLock::new(None),
            schluessel_vorrat: None,
            config,
            // Kein `unwrap_or_default`: Ein Standard-Client hätte weder die
            // Namensauflösung mit Filter noch das Umleitungsverbot – und beides
            // ist hier der Schutz, nicht Beiwerk.
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .dns_resolver(NurOeffentlich)
                .build()
                .expect("HTTP-Client für Push lässt sich bauen"),
            mitschnitt: OnceLock::new(),
            verzoegerung_ms: AtomicU64::new(VERZOEGERUNG_MS),
        }
    }

    /**
     * Der Dienst einer weiteren Instanz: dasselbe Schlüsselpaar (aus dem
     * Vorrat der ersten), derselbe HTTP-Client, aber eigene Nutzlast-Marke
     * und ein eigener Mitschnitt für Tests.
     */
    pub fn fuer_instanz(&self, slug: &str, erste: PgPool) -> Self {
        Self {
            config: self.config.clone(),
            http: self.http.clone(),
            mitschnitt: OnceLock::new(),
            verzoegerung_ms: AtomicU64::new(self.verzoegerung_ms.load(Ordering::Relaxed)),
            schluessel: self.schluessel.clone(),
            laden: self.laden.clone(),
            instanz: OnceLock::from(slug.to_string()),
            marke: RwLock::new(None),
            schluessel_vorrat: Some(erste),
        }
    }

    /// Die erste Instanz mit Schalter: Kennung in jede Nutzlast.
    pub fn instanz_setzen(&self, slug: &str) {
        let _ = self.instanz.set(slug.to_string());
    }

    /// Name und Symbol der Instanz nachführen.
    pub fn marke_setzen(&self, marke: PushMarke) {
        if let Ok(mut alt) = self.marke.write() {
            *alt = Some(marke);
        }
    }

    /**
     * Die Nutzlast, wie sie hinausgeht: mit Instanz (der Tipp öffnet sie),
     * ihrem Symbol als Bild und Abzeichen, und – wo die Mitteilung von der
     * App selbst kommt ([`APP_TITEL`]) – ihrem Namen als Titel.
     */
    pub fn nutzlast(&self, payload: &PushPayload) -> serde_json::Value {
        let mut wert = serde_json::to_value(payload).unwrap_or_default();
        let Some(feld) = wert.as_object_mut() else {
            return wert;
        };
        if let Some(slug) = self.instanz.get() {
            feld.insert("instanz".into(), serde_json::Value::String(slug.clone()));
        }
        if let Some(marke) = self.marke.read().ok().and_then(|m| m.clone()) {
            if payload.title == APP_TITEL {
                feld.insert("title".into(), serde_json::Value::String(marke.name));
            }
            if let Some(symbol) = marke.symbol {
                feld.insert("icon".into(), serde_json::Value::String(symbol));
            }
            if let Some(abzeichen) = marke.abzeichen {
                feld.insert("badge".into(), serde_json::Value::String(abzeichen));
            }
        }
        wert
    }

    /// Der Nachweis, mit dem ein Gerät vor dem Zeigen fragen darf, ob diese
    /// Nachricht für diese Person noch ungelesen ist (`POST /push/ungelesen`).
    /// Der Service Worker hat kein Zugriffstoken; der Nachweis gilt nur für
    /// genau diese Frage und reist verschlüsselt in der Mitteilung.
    pub fn nachweis(&self, person: Uuid, chat: Uuid, nachricht: Uuid) -> String {
        use base64::Engine as _;
        use hmac::Mac as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(
            self.nachweis_mac(person, chat, nachricht)
                .finalize()
                .into_bytes(),
        )
    }

    pub fn nachweis_gilt(&self, person: Uuid, chat: Uuid, nachricht: Uuid, wert: &str) -> bool {
        use base64::Engine as _;
        use hmac::Mac as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(wert)
            .is_ok_and(|roh| {
                // `verify_slice` vergleicht in gleichbleibender Zeit.
                self.nachweis_mac(person, chat, nachricht)
                    .verify_slice(&roh)
                    .is_ok()
            })
    }

    fn nachweis_mac(&self, person: Uuid, chat: Uuid, nachricht: Uuid) -> hmac::Hmac<sha2::Sha256> {
        use hmac::Mac;
        let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(self.config.jwt_secret.as_bytes())
            .expect("HMAC nimmt jede Länge");
        mac.update(b"push-ungelesen:");
        for teil in [person, chat, nachricht] {
            mac.update(teil.as_bytes());
        }
        mac
    }

    /// Der Nachweis in einer Klingel-Mitteilung: Damit fragt der Service
    /// Worker, ob es noch klingelt, und lehnt ab – für diese Person und diesen
    /// Anruf, sonst nichts.
    pub fn anruf_nachweis(&self, person: Uuid, anruf: Uuid) -> String {
        use base64::Engine as _;
        use hmac::Mac as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(
            self.anruf_nachweis_mac(person, anruf)
                .finalize()
                .into_bytes(),
        )
    }

    pub fn anruf_nachweis_gilt(&self, person: Uuid, anruf: Uuid, wert: &str) -> bool {
        use base64::Engine as _;
        use hmac::Mac as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(wert)
            .is_ok_and(|roh| {
                self.anruf_nachweis_mac(person, anruf)
                    .verify_slice(&roh)
                    .is_ok()
            })
    }

    fn anruf_nachweis_mac(&self, person: Uuid, anruf: Uuid) -> hmac::Hmac<sha2::Sha256> {
        use hmac::Mac;
        let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(self.config.jwt_secret.as_bytes())
            .expect("HMAC nimmt jede Länge");
        mac.update(b"push-anruf:");
        for teil in [person, anruf] {
            mac.update(teil.as_bytes());
        }
        mac
    }

    /// Der fertige Körper für eine Person: ihre Fassung, bei Nachrichten und
    /// Anrufen mit dem Nachweis zum Nachfragen.
    pub fn koerper_fuer(
        &self,
        fassungen: &Fassungen,
        payload: &PushPayload,
        person: Uuid,
        abo: Uuid,
    ) -> Vec<u8> {
        let roh = fassungen.fuer(person);
        if let Some((anruf, true)) = anruf_kennung(payload) {
            let Ok(mut wert) = serde_json::from_slice::<serde_json::Value>(roh) else {
                return roh.to_vec();
            };
            wert["klingeln"] = serde_json::json!({
                "person": person,
                "anruf": anruf,
                "nachweis": self.anruf_nachweis(person, anruf),
            });
            return serde_json::to_vec(&wert).unwrap_or_else(|_| roh.to_vec());
        }
        let (Some(chat), Some(nachricht)) = (payload.conversation_id, payload.message_id) else {
            return roh.to_vec();
        };
        if !payload.kind.starts_with("message") {
            return roh.to_vec();
        }
        let Ok(mut wert) = serde_json::from_slice::<serde_json::Value>(roh) else {
            return roh.to_vec();
        };
        wert["pruefen"] = serde_json::json!({
            "person": person,
            "nachweis": self.nachweis(person, chat, nachricht),
            // Welches Gerät antwortet (`push::protokoll`).
            "abo": abo,
        });
        serde_json::to_vec(&wert).unwrap_or_else(|_| roh.to_vec())
    }

    pub fn enabled(&self) -> bool {
        self.mitschnitt.get().is_some() || self.schluessel().is_some()
    }

    fn schluessel(&self) -> Option<Arc<VapidConfig>> {
        self.schluessel.read().ok().and_then(|slot| slot.clone())
    }

    /**
     * Sorgt dafür, dass ein Schlüsselpaar da ist, und sagt, ob Push an ist.
     *
     * WARUM: Ohne `VAPID_*` in der Umgebung war Push bisher aus, und jedes
     * Gerät hörte „Dieser Server verschickt gerade keine Benachrichtigungen“ –
     * obwohl der Browser längst erlaubt hatte. Ein Paar von Hand zu erzeugen
     * und zu hinterlegen ist ein Schritt, den man beim Einrichten leicht
     * übersieht. Jetzt nimmt der Server das Paar aus der Datenbank oder legt
     * es dort an. Die Umgebung hat Vorrang, wenn sie eines vorgibt.
     *
     * Scheitert die Datenbank (sie ist beim Start noch nicht da), bleibt Push
     * aus und der nächste Aufruf versucht es wieder.
     */
    pub async fn bereit(&self, pool: &PgPool) -> bool {
        if self.enabled() {
            return true;
        }
        let _sperre = self.laden.lock().await;
        if self.enabled() {
            return true;
        }
        let pool = self.erste_instanz(pool);
        match schluessel_aus_datenbank(pool).await {
            Ok((public_key, private_key)) => {
                if let Err(grund) = vapid::paar_pruefen(&public_key, &private_key) {
                    tracing::error!("VAPID-Paar in der Datenbank ist kaputt: {grund}");
                    return false;
                }
                if let Ok(mut slot) = self.schluessel.write() {
                    *slot = Some(Arc::new(VapidConfig {
                        public_key,
                        private_key,
                        subject: self.config.vapid_subject.clone(),
                    }));
                }
                tracing::info!("Push: VAPID-Paar aus der Datenbank geladen");
                true
            }
            Err(error) => {
                tracing::warn!(%error, "VAPID-Paar konnte nicht geladen werden");
                false
            }
        }
    }

    /// Wie [`Self::bereit`], im Hintergrund und so lange, bis es klappt.
    ///
    /// Beim Start, nach den Migrationen: Die vielen Stellen, die vor dem
    /// Versand `enabled()` fragen, sollen nicht auf den ersten Aufruf von
    /// `/push/public-key` warten müssen. Ist die Datenbank gerade weg, wird
    /// alle dreissig Sekunden wieder versucht.
    pub fn vorbereiten(self: &Arc<Self>, pool: PgPool) {
        let dienst = self.clone();
        tokio::spawn(async move {
            while !dienst.bereit(&pool).await {
                tokio::time::sleep(Duration::from_secs(30)).await;
            }
        });
    }

    /// Schaltet den Mitschnitt ein (nur für Tests) und liefert die Liste,
    /// in die geschrieben wird. Ab jetzt sendet dieser Dienst nichts mehr.
    pub fn mitschneiden(&self) -> Mitschnitt {
        // Tests lesen den Mitschnitt gleich nach der Anfrage; die Frist vor
        // Nachrichten-Mitteilungen (`VERZOEGERUNG_MS`) gilt dort nicht, es sei
        // denn, ein Test setzt sie mit `verzoegerung_setzen` ausdrücklich.
        self.verzoegerung_setzen(Duration::ZERO);
        self.mitschnitt
            .get_or_init(|| Arc::new(Mutex::new(Vec::new())))
            .clone()
    }

    /// Wartezeit vor Nachrichten-Mitteilungen. Für Tests kürzer (oder null).
    pub fn verzoegerung(&self) -> Duration {
        Duration::from_millis(self.verzoegerung_ms.load(Ordering::Relaxed))
    }

    pub fn verzoegerung_setzen(&self, dauer: Duration) {
        self.verzoegerung_ms
            .store(dauer.as_millis() as u64, Ordering::Relaxed);
    }

    pub fn public_key(&self) -> Option<String> {
        self.schluessel().map(|vapid| vapid.public_key.clone())
    }

    /// Sendet mehrere Mitteilungen, ohne die Anfrage warten zu lassen.
    ///
    /// Jede Person kann eine eigene Nutzlast haben (der Chat, in dem sie
    /// angesprochen wird, unterscheidet sich). Bei einem Mitschnitt wird sofort
    /// geschrieben: Es gibt nichts zu warten, und ein Test soll danach lesen
    /// können, ohne zu raten, wann der Hintergrund fertig ist.
    pub fn im_hintergrund(self: &Arc<Self>, pool: PgPool, ziele: Vec<(Vec<Uuid>, PushPayload)>) {
        if let Some(mitschnitt) = self.mitschnitt.get() {
            if let Ok(mut liste) = mitschnitt.lock() {
                for (personen, payload) in &ziele {
                    liste.extend(personen.iter().map(|id| (*id, payload.clone())));
                }
            }
            return;
        }
        let dienst = self.clone();
        tokio::spawn(async move {
            let mut offen: Vec<(Vec<Uuid>, PushPayload, Option<Vec<Uuid>>)> = ziele
                .into_iter()
                .map(|(personen, payload)| (personen, payload, None))
                .collect();
            // Antwortet ein Push-Dienst einmal nicht, noch zweimal bei den
            // Geräten, bei denen es scheiterte. Klingeln nicht: Das kommt
            // ohnehin alle paar Sekunden neu.
            for pause in [Some(20), Some(120), None] {
                let mut rest = Vec::new();
                for (personen, payload, nur) in offen {
                    let gescheitert = dienst
                        .senden_an(&pool, &personen, &payload, nur.as_deref())
                        .await
                        .gescheitert;
                    if !gescheitert.is_empty() && anruf_kennung(&payload).is_none() {
                        let geraete = gescheitert.into_iter().map(|(_, g)| g).collect();
                        rest.push((personen, payload, Some(geraete)));
                    }
                }
                let (Some(pause), false) = (pause, rest.is_empty()) else {
                    break;
                };
                offen = rest;
                tokio::time::sleep(Duration::from_secs(pause)).await;
            }
        });
    }

    /// Sends to every device of the given users. Dead subscriptions (404/410)
    /// are removed so the table does not grow stale.
    pub async fn send_to_users(
        &self,
        pool: &PgPool,
        user_ids: &[Uuid],
        payload: &PushPayload,
    ) -> usize {
        self.senden_an(pool, user_ids, payload, None)
            .await
            .angenommen
    }

    /// Wie [`Self::send_to_users`], auf Wunsch nur an bestimmte Abos – und mit
    /// der Auskunft, bei welchen sich ein neuer Versuch lohnt.
    pub async fn senden_an(
        &self,
        pool: &PgPool,
        user_ids: &[Uuid],
        payload: &PushPayload,
        nur: Option<&[Uuid]>,
    ) -> Versand {
        if let Some(mitschnitt) = self.mitschnitt.get() {
            if let Ok(mut liste) = mitschnitt.lock() {
                liste.extend(user_ids.iter().map(|id| (*id, payload.clone())));
            }
            return Versand {
                angenommen: user_ids.len(),
                gescheitert: Vec::new(),
            };
        }
        if !self.bereit(pool).await {
            return Versand::default();
        }
        let Some(vapid) = self.schluessel() else {
            return Versand::default();
        };
        let vapid = vapid.as_ref();
        if user_ids.is_empty() {
            return Versand::default();
        }

        let subscriptions = match ziele(pool, user_ids, payload, nur).await {
            Ok(rows) => rows,
            Err(error) => {
                tracing::warn!(%error, "loading push subscriptions failed");
                return Versand::default();
            }
        };
        if subscriptions.is_empty() {
            return Versand::default();
        }

        let fassungen = match self.fassungen(pool, payload, user_ids).await {
            Ok(fassungen) => fassungen,
            Err(error) => {
                tracing::warn!(%error, "push payload not serialisable");
                return Versand::default();
            }
        };

        let mut delivered = 0usize;
        let mut dead: Vec<Uuid> = Vec::new();
        let mut gescheitert: Vec<(Uuid, Uuid)> = Vec::new();

        // Begrenzt parallel statt nacheinander: Jeder Versand ist eine eigene
        // HTTP-Anfrage mit bis zu fünfzehn Sekunden Frist. Nacheinander
        // brauchte eine Gruppe mit hundert Geräten im schlechtesten Fall
        // 25 Minuten, und ein einziger hängender Dienst hielt alle dahinter
        // auf. Die Grenze schont den Rechner (Verschlüsseln, Signieren) und
        // die Push-Dienste.
        use futures_util::stream::{self, StreamExt};
        let fassungen = &fassungen;
        let mut ergebnisse = stream::iter(subscriptions)
            .map(|subscription| async move {
                let person = subscription.user_id;
                let body = self.koerper_fuer(fassungen, payload, person, subscription.id);
                let thema = thema(payload).filter(|_| !fassungen.sammelt(person));
                let ausgang = self
                    .send_one(vapid, &subscription, &body, thema, ttl(payload))
                    .await;
                (subscription.id, person, ausgang)
            })
            .buffer_unordered(PUSH_PARALLEL);
        // Klingeln kommt alle paar Sekunden neu und sagt hier nichts.
        let bezug = anruf_kennung(payload)
            .is_none()
            .then(|| payload.message_id.unwrap_or_else(Uuid::new_v4));
        while let Some((id, person, ausgang)) = ergebnisse.next().await {
            if let Some(bezug) = bezug {
                let grund = match &ausgang {
                    Ok(true) => None,
                    Ok(false) => Some("abgemeldet"),
                    Err(fehlschlag) => Some(fehlschlag.grund.as_str()),
                };
                protokoll::versand(pool, bezug, id, payload, grund).await;
            }
            match ausgang {
                Ok(true) => delivered += 1,
                Ok(false) => dead.push(id),
                // `warn` statt `debug`: Eine 403 (falscher Schlüssel, Apple
                // lehnt `sub` ab) oder ein gesperrter Name war bisher
                // unsichtbar – und genau das sind die Fälle, in denen auf
                // einem Gerät „nichts ankommt“.
                Err(Fehlschlag {
                    grund,
                    voruebergehend,
                }) => {
                    tracing::warn!(error = %grund, voruebergehend, "push delivery failed");
                    if voruebergehend {
                        gescheitert.push((person, id));
                    }
                }
            }
        }

        if !dead.is_empty() {
            let _ = sqlx::query("delete from push_subscriptions where id = any($1)")
                .bind(&dead)
                .execute(pool)
                .await;
        }
        Versand {
            angenommen: delivered,
            gescheitert,
        }
    }

    /// Wo der Schlüssel liegt, den alle Instanzen teilen.
    pub fn erste_instanz<'a>(&'a self, pool: &'a PgPool) -> &'a PgPool {
        self.schluessel_vorrat.as_ref().unwrap_or(pool)
    }

    /// „Inhalt in Mitteilungen“ je Konto (`inhalt.rs`): bis zu drei
    /// Fassungen derselben Mitteilung, jede Person bekommt ihre.
    /// Dazu in ihrer Sprache (`sprache::push_englisch`).
    pub async fn fassungen(
        &self,
        pool: &PgPool,
        payload: &PushPayload,
        user_ids: &[Uuid],
    ) -> serde_json::Result<Fassungen> {
        let stufen: std::collections::HashMap<Uuid, Fassung> =
            sqlx::query_as::<_, (Uuid, serde_json::Value, String)>(&format!(
                "select id, settings, {} from users where id = any($1)",
                crate::sprache::SPALTE
            ))
            .bind(user_ids)
            .fetch_all(pool)
            .await
            .unwrap_or_default()
            .into_iter()
            .map(|(id, settings, sprache)| {
                (id, (inhalt::stufe(&settings), Sprache::aus_code(&sprache)))
            })
            .collect();
        let mut fassungen: std::collections::HashMap<Fassung, Vec<u8>> =
            std::collections::HashMap::new();
        let noetig: std::collections::HashSet<Fassung> = stufen
            .values()
            .copied()
            .chain(std::iter::once(VORGABE))
            .collect();
        for (stufe, sprache) in noetig {
            let body = self.fassung(payload, stufe, sprache)?;
            fassungen.insert((stufe, sprache), body);
        }
        Ok(Fassungen {
            personen: stufen,
            koerper: fassungen,
        })
    }

    /// Was eine Person bekommt: nach „Inhalt in Mitteilungen“ gekürzt, in ihrer
    /// Sprache, mit der Instanz.
    fn fassung(
        &self,
        payload: &PushPayload,
        stufe: inhalt::Stufe,
        sprache: Sprache,
    ) -> serde_json::Result<Vec<u8>> {
        let mut fassung = inhalt::fuer_stufe(payload, stufe);
        if sprache == Sprache::En {
            fassung = crate::sprache::push_englisch(&fassung);
        }
        let mut nutzlast = match self.instanz.get() {
            None => serde_json::to_value(&fassung)?,
            Some(_) => serde_json::to_value(self.nutzlast(&fassung))?,
        };
        // Für die Sätze, die der Service Worker selbst schreibt.
        if sprache == Sprache::En {
            nutzlast["sprache"] = "en".into();
        }
        serde_json::to_vec(&nutzlast)
    }

    /// `Ok(false)` means the subscription is gone and should be deleted.
    ///
    /// Eine Adresse, die die Prüfung nicht (mehr) besteht, gilt als fort –
    /// so verschwinden auch Zeilen, die vor der Prüfung angelegt wurden.
    async fn send_one(
        &self,
        vapid: &crate::config::VapidConfig,
        subscription: &PushSubscriptionRow,
        payload: &[u8],
        thema: Option<String>,
        ttl: u32,
    ) -> Result<bool, Fehlschlag> {
        if endpunkt_pruefen(&subscription.endpoint).is_err() {
            return Ok(false);
        }
        let encrypted = ece::encrypt(&subscription.p256dh, &subscription.auth, payload)
            .map_err(|error| Fehlschlag::endgueltig(error.to_string()))?;
        let authorization = vapid::authorization_header(
            &subscription.endpoint,
            &vapid.subject,
            &vapid.public_key,
            &vapid.private_key,
        )
        .map_err(|error| Fehlschlag::endgueltig(error.to_string()))?;

        let mut anfrage = self.http.post(&subscription.endpoint);
        if let Some(thema) = thema {
            anfrage = anfrage.header("topic", thema);
        }
        let response = anfrage
            .header("authorization", authorization)
            .header("content-encoding", "aes128gcm")
            .header("content-type", "application/octet-stream")
            .header("ttl", ttl.to_string())
            .header("urgency", "high")
            .body(encrypted)
            .send()
            .await
            .map_err(|error| Fehlschlag {
                grund: error.to_string(),
                voruebergehend: true,
            })?;

        let status = response.status().as_u16();
        match status {
            200..=299 => Ok(true),
            404 | 410 => Ok(false),
            _ => {
                // Der Grund steht im Körper (Apple: `{"reason":"BadJwtToken"}`,
                // FCM: Klartext). Ohne ihn ist eine 403 nicht zu deuten.
                let grund: String = response
                    .text()
                    .await
                    .unwrap_or_default()
                    .chars()
                    .take(200)
                    .collect();
                let dienst = vapid::audience_of(&subscription.endpoint).unwrap_or_default();
                Err(Fehlschlag {
                    grund: format!("{dienst} antwortete mit {status}: {grund}"),
                    voruebergehend: status == 429 || status >= 500,
                })
            }
        }
    }
}

/**
 * Das gespeicherte Paar lesen – oder eines anlegen, wenn noch keines da ist.
 *
 * Erst anlegen mit `on conflict do nothing`, dann lesen: Starten zwei
 * Instanzen zugleich, gewinnt die erste Zeile, und beide lesen dieselbe.
 * Ein Paar je Instanz hiesse, dass jedes zweite Gerät seine Mitteilungen von
 * einem Absender bekäme, an den sein Abo nicht gebunden ist.
 */
pub async fn schluessel_aus_datenbank(pool: &PgPool) -> Result<(String, String), sqlx::Error> {
    let vorhanden: Option<(String, String)> =
        sqlx::query_as("select public_key, private_key from vapid_schluessel where id = 1")
            .fetch_optional(pool)
            .await?;
    if let Some(paar) = vorhanden {
        return Ok(paar);
    }
    let neu = vapid::generate_keys();
    sqlx::query(
        "insert into vapid_schluessel (id, public_key, private_key) values (1, $1, $2)
         on conflict (id) do nothing",
    )
    .bind(&neu.public_key)
    .bind(&neu.private_key)
    .execute(pool)
    .await?;
    let paar: (String, String) =
        sqlx::query_as("select public_key, private_key from vapid_schluessel where id = 1")
            .fetch_one(pool)
            .await?;
    if paar.0 == neu.public_key {
        tracing::info!("Push: neues VAPID-Paar erzeugt und in der Datenbank abgelegt");
    }
    Ok(paar)
}

/**
 * Die Abos für eine Mitteilung.
 *
 * Die Klingel-App (`modules/klingel.rs`) bekommt nur, was Anrufe betrifft.
 * Klingelt es, bleibt die Web-App auf demselben Gerät (derselben Sitzung)
 * still, sonst klingelte es doppelt: beim ersten Mal, weil die Klingel-App
 * dran ist, danach nur, wenn sie das Klingeln bestätigt hat (`klingel_da`).
 * Meldet sie sich nicht, übernimmt die Web-App zehn Sekunden später.
 */
pub async fn ziele(
    pool: &PgPool,
    user_ids: &[Uuid],
    payload: &PushPayload,
    nur: Option<&[Uuid]>,
) -> Result<Vec<PushSubscriptionRow>, sqlx::Error> {
    let anruf = anruf_kennung(payload);
    let klingelt = anruf.filter(|(_, klingelt)| *klingelt).map(|(id, _)| id);
    let zeilen: Vec<PushSubscriptionRow> = sqlx::query_as(
        "select s.id, s.user_id, s.endpoint, s.p256dh, s.auth from push_subscriptions s
          where s.user_id = any($1) and ($2::uuid[] is null or s.id = any($2))
            and (not s.klingel_app or $3 or $2 is not null)
            and (s.klingel_app or $4::uuid is null or not exists (
                  select 1 from push_subscriptions k
                   where k.klingel_app and k.user_id = s.user_id and k.sitzung_id = s.sitzung_id
                     and (k.klingel_da = $4 or k.klingel_versucht is distinct from $4)))",
    )
    .bind(user_ids)
    .bind(nur)
    .bind(anruf.is_some())
    .bind(klingelt)
    .fetch_all(pool)
    .await?;
    if klingelt.is_some() {
        sqlx::query(
            "update push_subscriptions set klingel_versucht = $2
              where user_id = any($1) and klingel_app and klingel_versucht is distinct from $2",
        )
        .bind(user_ids)
        .bind(klingelt)
        .execute(pool)
        .await?;
    }
    Ok(zeilen)
}

/* ---------- Wohin eine Mitteilung gehen darf ---------- */

/// Wie lang die Adresse eines Push-Dienstes höchstens ist. Echte Adressen
/// (FCM, Mozilla, Apple, Microsoft) liegen weit darunter.
pub const ENDPUNKT_MAX: usize = 2048;

/**
 * Darf an diese Adresse eine Mitteilung gehen?
 *
 * Die Adresse schreibt der Client, und der Server schickt danach von sich aus
 * POST-Anfragen dorthin – bei jeder Nachricht, und auf Knopfdruck über
 * `/push/test`, dessen Antwort (`delivered`) verrät, ob das Ziel mit 2xx
 * geantwortet hat. Ohne Prüfung war das ein Fenster ins interne Netz: die
 * Datenbank, der Metadatendienst des Anbieters, jede Verwaltungsoberfläche
 * hinter der Firewall liessen sich ansprechen und abtasten.
 *
 * Echte Push-Dienste sind öffentliche Namen über HTTPS auf dem Standardport.
 * Genau das wird verlangt. Dass der NAME nicht auf etwas Internes zeigt,
 * prüft danach [`NurOeffentlich`] bei jeder Verbindung – ein Name lässt sich
 * jederzeit umbiegen, eine Prüfung beim Anlegen allein reichte nicht.
 */
pub fn endpunkt_pruefen(endpoint: &str) -> Result<(), &'static str> {
    if endpoint.len() > ENDPUNKT_MAX {
        return Err("Push-Endpunkt ist zu lang");
    }
    let url = url::Url::parse(endpoint).map_err(|_| "Push-Endpunkt ist keine gültige URL")?;
    if url.scheme() != "https" {
        return Err("Push-Endpunkt muss HTTPS sein");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Push-Endpunkt darf keine Zugangsdaten enthalten");
    }
    if url.port().is_some_and(|port| port != 443) {
        return Err("Push-Endpunkt muss den Standardport benutzen");
    }
    // Eine IP-Adresse wird nie aufgelöst und liefe am Filter vorbei.
    let Some(url::Host::Domain(name)) = url.host() else {
        return Err("Push-Endpunkt braucht einen Namen, keine IP-Adresse");
    };
    let name = name.trim_end_matches('.').to_ascii_lowercase();
    let intern = !name.contains('.')
        || name == "localhost"
        || [".localhost", ".local", ".internal", ".lan", ".home.arpa"]
            .iter()
            .any(|endung| name.ends_with(endung));
    if intern {
        return Err("Push-Endpunkt muss ein öffentlicher Name sein");
    }
    Ok(())
}

/// Liegt diese Adresse im öffentlichen Netz?
pub fn ist_oeffentlich(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || a == 0
                || a >= 240
                // Carrier-grade NAT, IETF-Protokolle, Lasttests.
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 198 && (b == 18 || b == 19)))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return ist_oeffentlich(IpAddr::V4(v4));
            }
            /*
             * NAT64 (64:ff9b::/96): Die IPv4-Adresse steckt in den letzten
             * 32 Bit, und nur DIE entscheidet. Pauschal gesperrt, ging auf
             * einem Server, der nur IPv6 hat und IPv4-Ziele über DNS64
             * erreicht, gar keine Mitteilung mehr hinaus – auch nicht an
             * FCM oder Apple.
             */
            let teile = v6.segments();
            if teile[..6] == [0x0064, 0xff9b, 0, 0, 0, 0] {
                let [.., hoch, tief] = teile;
                let v4 = std::net::Ipv4Addr::from((u32::from(hoch) << 16) | u32::from(tief));
                return ist_oeffentlich(IpAddr::V4(v4));
            }
            let erstes = teile[0];
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // Eindeutig lokal (fc00::/7) und verbindungslokal (fe80::/10).
                || (erstes & 0xfe00) == 0xfc00
                || (erstes & 0xffc0) == 0xfe80
                // Dokumentation (2001:db8::/32).
                || (erstes == 0x2001 && v6.segments()[1] == 0x0db8))
        }
    }
}

/**
 * Namensauflösung, die nur öffentliche Adressen herausgibt.
 *
 * Die Prüfung beim Anlegen sieht nur den Namen. Zeigt der später (oder von
 * Anfang an) auf `127.0.0.1` oder `10.0.0.5`, ginge die Anfrage trotzdem
 * dorthin. Hier fällt die Entscheidung bei jeder Verbindung, an der Stelle,
 * an der aus dem Namen eine Adresse wird.
 */
struct NurOeffentlich;

impl reqwest::dns::Resolve for NurOeffentlich {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let name = name.as_str().to_string();
        Box::pin(async move {
            let adressen: Vec<std::net::SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|adresse| ist_oeffentlich(adresse.ip()))
                .collect();
            if adressen.is_empty() {
                return Err("Push-Endpunkt zeigt auf keine öffentliche Adresse".into());
            }
            Ok(Box::new(adressen.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

#[cfg(test)]
mod endpunkt_tests {
    use super::*;

    /// Adressen in der Form, in der Browser sie tatsächlich liefern (Länge,
    /// Zeichen, Pfade und Abfrageteile wie im Feld beobachtet).
    #[test]
    fn echte_push_dienste_gehen_durch() {
        let fcm_token = format!("dQw4w9WgXcQ:APA91b{}", "H-_x".repeat(36));
        let fcm = format!("https://fcm.googleapis.com/fcm/send/{fcm_token}");
        let fcm_neu = format!("https://fcm.googleapis.com/wp/{fcm_token}");
        let mozilla = format!(
            "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABl{}",
            "Zk3_-a".repeat(40)
        );
        let apple = format!("https://web.push.apple.com/QGx1{}", "Yz-_9".repeat(30));
        for adresse in [
            "https://fcm.googleapis.com/fcm/send/abc:def",
            fcm.as_str(),
            fcm_neu.as_str(),
            "https://android.googleapis.com/gcm/send/abc:def",
            "https://jmt17.google.com/fcm/send/abc",
            "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
            "https://updates.push.services.mozilla.com/wpush/v1/gAAAA",
            mozilla.as_str(),
            "https://web.push.apple.com/QGx1",
            apple.as_str(),
            "https://web.push.apple.com:443/QGx1",
            "https://api.push.apple.com/3/device/abc",
            "https://wns2-par02p.notify.windows.com/w/?token=AwYAAA%2bb%3d",
            "https://db5p.notify.windows.com/w/?token=BQYAAA",
            "https://web.pushmessaging.samsungosp.com/wpush/v1/abc",
            "https://FCM.GoogleAPIs.com./fcm/send/abc",
        ] {
            assert!(adresse.len() <= ENDPUNKT_MAX, "{adresse}");
            assert_eq!(endpunkt_pruefen(adresse), Ok(()), "{adresse}");
        }
    }

    #[test]
    fn interne_ziele_werden_abgelehnt() {
        for adresse in [
            "http://fcm.googleapis.com/fcm/send/abc",
            "https://127.0.0.1/x",
            "https://[::1]/x",
            "https://169.254.169.254/latest/meta-data/",
            "https://localhost/x",
            "https://postgres/x",
            "https://api.internal/x",
            "https://fcm.googleapis.com:8443/x",
            "https://nutzer:geheim@fcm.googleapis.com/x",
            "file:///etc/passwd",
            "kein url",
        ] {
            assert!(endpunkt_pruefen(adresse).is_err(), "{adresse}");
        }
        assert!(endpunkt_pruefen(&format!("https://a.de/{}", "x".repeat(ENDPUNKT_MAX))).is_err());
    }

    #[test]
    fn nur_oeffentliche_adressen() {
        for privat in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:10.0.0.1",
        ] {
            assert!(!ist_oeffentlich(privat.parse().unwrap()), "{privat}");
        }
        assert!(
            !ist_oeffentlich("64:ff9b::a00:1".parse().unwrap()),
            "NAT64 → 10.0.0.1"
        );
        for oeffentlich in [
            // FCM, Apple (17.0.0.0/8), Mozilla (Fastly), Microsoft – v4 und v6.
            "142.250.185.74",
            "2a00:1450:4001:82b::200a",
            "17.188.172.33",
            "2620:149:a44::10",
            "151.101.193.91",
            "2a04:4e42::347",
            "20.42.65.85",
            // NAT64 auf eine öffentliche Adresse (DNS64 auf reinen v6-Servern).
            "64:ff9b::8efa:b94a",
        ] {
            assert!(
                ist_oeffentlich(oeffentlich.parse().unwrap()),
                "{oeffentlich}"
            );
        }
    }

    /// Die echten Namen über den echten Filter auflösen. Ohne Netz (oder in
    /// einer Umgebung, die nach aussen nichts auflöst) gibt es nichts zu
    /// prüfen – dann wird übersprungen statt rot.
    #[tokio::test]
    async fn echte_namen_loesen_oeffentlich_auf() {
        use reqwest::dns::Resolve;
        for name in [
            "fcm.googleapis.com",
            "updates.push.services.mozilla.com",
            "web.push.apple.com",
        ] {
            if tokio::net::lookup_host((name, 443)).await.is_err() {
                eprintln!("{name}: keine Namensauflösung hier – übersprungen");
                continue;
            }
            let adressen = NurOeffentlich
                .resolve(name.parse().unwrap())
                .await
                .unwrap_or_else(|fehler| panic!("{name}: {fehler}"));
            assert!(adressen.count() > 0, "{name}");
        }
    }
}
