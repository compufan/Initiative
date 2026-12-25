/**
 * Sprachnachrichten als Text – ganz auf dem Gerät.
 *
 * Ein freies Whisper-Modell (OpenAI, MIT) rechnet in einem Web Worker
 * (`spracheZuText/`). Das Modell ist ein ladbares Paket wie die Sprachpakete
 * beim Übersetzen: Es kommt einmal vom eigenen Server (der es selbst einmal
 * bei Hugging Face holt), liegt dann im Cache Storage und geht nur, wenn die
 * Person es in den Einstellungen entfernt. Die Sprachnachricht und der Text
 * verlassen das Gerät nicht; der Text wird nur hier gemerkt (pro Nachricht,
 * beim Abmelden gelöscht).
 *
 * Kennt der Server die Funktion nicht (ältere API, `SPRACHE_ZU_TEXT=aus`),
 * ist der Katalog leer und die App zeigt nichts davon.
 */

import { create } from 'zustand';
import { API_BASE, request, validAccessToken } from './api.js';
import { formatBytes } from '@initiative/shared';
import {
  ablageAdresse,
  dateiEntfernen,
  speicher,
  TEIL_BYTES,
  teilAdresse,
  type ModellDatei,
  type SttKatalog,
  type WhisperPaket,
} from './spracheZuText/ablage.js';
import { Sha256 } from './spracheZuText/sha256.js';
import { whisperCode } from './spracheZuText/dekodieren.js';
import {
  geraeteKlasse,
  grafikPruefen,
  sttFaehigkeit,
  umwandeln,
  type Stand,
} from './spracheZuText/geraet.js';
import { empfehlungAus, modellVorwahl, type GeraeteKlasse } from './spracheZuText/wahl.js';
import { tr } from './sprache.js';

const BESCHAEDIGT = tr('Das Sprachmodell kam beschädigt an. Bitte noch einmal versuchen.');

export type { LivePaket, WhisperPaket } from './spracheZuText/ablage.js';
export { modellVorwahl } from './spracheZuText/wahl.js';

export interface Transkript {
  text: string;
  sprache: string;
  paket: string;
  zeit: number;
}

export interface Einstellung {
  /** Gewähltes Modell (Paket-ID) oder `null` = das erste vorhandene. */
  paket: string | null;
  /** Whisper-Code oder `auto`. Vorgabe Deutsch. */
  sprache: string;
  /** Sprachnachrichten von anderen gleich umwandeln, sobald sie zu sehen sind. */
  auto: boolean;
}

interface SttState {
  katalog: SttKatalog | null;
  installiert: Set<string>;
  /** Modelle, deren Herunterladen begonnen, aber nicht fertig ist. */
  angefangen: Set<string>;
  laden: Record<string, { geladen: number; gesamt: number }>;
  texte: Record<string, Transkript>;
  laeuft: Record<string, Stand>;
  fehler: Record<string, string>;
  /**
   * Was gerade für eine Nachricht läuft und mit welchem Modell: erst
   * `laden` (das Modell kommt noch), dann `umwandeln`. Steht bis zum Ende,
   * damit Blase und Wahlblatt dasselbe zeigen – auch wenn das Blatt zu ist.
   */
  auftrag: Record<string, Auftrag>;
  einstellung: Einstellung;
}

export interface Auftrag {
  paket: string;
  phase: 'laden' | 'umwandeln';
  /** Gab es schon einen Text? Dann bleibt er stehen, bis der neue da ist. */
  erneut: boolean;
}

const EINSTELLUNG_KEY = 'initiative.sprache-zu-text';
const TEXTE_KEY = 'initiative.transkripte';
/** Welche Sprache jemand spricht (Absender-ID → Whisper-Code). */
const ABSENDER_KEY = 'initiative.stt-absender';
/** So viele Absender bleiben gemerkt. */
const MAX_ABSENDER = 500;
/**
 * Ab dieser Sicherheit gilt die erkannte Sprache statt der Vorgabe – und wird
 * für den Absender gemerkt. Hoch angesetzt: Bei kurzen Nachrichten rät
 * Whisper öfter daneben, und ein „Ja.“ ist in vielen Sprachen gleich.
 */
const SICHER_GENUG = 0.9;
/** So viele Texte bleiben gemerkt; die ältesten gehen zuerst. */
const MAX_TEXTE = 300;

const VORGABE: Einstellung = { paket: null, sprache: 'de', auto: false };

function einstellungLesen(): Einstellung {
  try {
    const roh = localStorage.getItem(EINSTELLUNG_KEY);
    return roh ? { ...VORGABE, ...(JSON.parse(roh) as Partial<Einstellung>) } : VORGABE;
  } catch {
    return VORGABE;
  }
}

function texteLesen(): Record<string, Transkript> {
  try {
    const roh = localStorage.getItem(TEXTE_KEY);
    return roh ? (JSON.parse(roh) as Record<string, Transkript>) : {};
  } catch {
    return {};
  }
}

/** Die neuesten {@link MAX_TEXTE} behalten. */
export function texteKuerzen(
  texte: Record<string, Transkript>,
  max = MAX_TEXTE,
): Record<string, Transkript> {
  const eintraege = Object.entries(texte);
  if (eintraege.length <= max) return texte;
  eintraege.sort((a, b) => b[1].zeit - a[1].zeit);
  return Object.fromEntries(eintraege.slice(0, max));
}

function texteSchreiben(texte: Record<string, Transkript>): void {
  try {
    localStorage.setItem(TEXTE_KEY, JSON.stringify(texte));
  } catch {
    /* voll oder privates Fenster – dann gilt es bis zum Neuladen */
  }
}

export const useSpracheZuText = create<SttState>(() => ({
  katalog: null,
  installiert: new Set<string>(),
  angefangen: new Set<string>(),
  laden: {},
  texte: texteLesen(),
  laeuft: {},
  fehler: {},
  auftrag: {},
  einstellung: einstellungLesen(),
}));

export function einstellungSetzen(teil: Partial<Einstellung>): void {
  const einstellung = { ...useSpracheZuText.getState().einstellung, ...teil };
  try {
    localStorage.setItem(EINSTELLUNG_KEY, JSON.stringify(einstellung));
  } catch {
    /* gilt dann nur bis zum Schliessen */
  }
  useSpracheZuText.setState({ einstellung });
}

function absenderLesen(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(ABSENDER_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

/** Die gemerkte Sprache eines Absenders, falls es eine gibt. */
export function absenderSprache(absender: string | null | undefined): string | null {
  return absender ? (absenderLesen()[absender] ?? null) : null;
}

export function absenderSpracheMerken(absender: string, sprache: string): void {
  if (sprache === 'auto') return;
  const alle = absenderLesen();
  delete alle[absender]; // ans Ende: zuletzt gebraucht
  alle[absender] = sprache;
  const schluessel = Object.keys(alle);
  for (const alt of schluessel.slice(0, Math.max(0, schluessel.length - MAX_ABSENDER))) {
    delete alle[alt];
  }
  try {
    localStorage.setItem(ABSENDER_KEY, JSON.stringify(alle));
  } catch {
    /* voll – dann eben nicht gemerkt */
  }
}

/** Beim Abmelden: Die Texte sind Inhalte des vorigen Kontos. */
export function transkripteVergessen(): void {
  for (const abbruch of abbrueche.values()) abbruch.abort();
  abbrueche.clear();
  try {
    localStorage.removeItem(TEXTE_KEY);
    localStorage.removeItem(ABSENDER_KEY);
  } catch {
    /* nichts zu tun */
  }
  useSpracheZuText.setState({ texte: {}, laeuft: {}, fehler: {}, auftrag: {} });
}

/* ---------- Katalog und Modelle ---------- */

let katalogLaeuft: Promise<void> | null = null;
let katalogFehlZeit = 0;
/** Nach einem Fehler so lange nicht wieder fragen – sonst fragt jede Blase. */
const KATALOG_PAUSE_MS = 5 * 60_000;

/**
 * Einmal je Sitzung. Fehler heisst: Funktion aus (ältere API ohne diesen
 * Weg, kein Netz) – nach einer Pause wird noch einmal gefragt.
 */
export function katalogLaden(): Promise<void> {
  if (katalogLaeuft) return katalogLaeuft;
  if (Date.now() - katalogFehlZeit < KATALOG_PAUSE_MS) return Promise.resolve();
  katalogLaeuft = (async () => {
    let katalog: SttKatalog;
    try {
      katalog = await request<SttKatalog>('GET', '/sprache-zu-text/katalog');
    } catch {
      katalogFehlZeit = Date.now();
      katalogLaeuft = null;
      return;
    }
    useSpracheZuText.setState({ katalog });
    await Promise.all([installiertPruefen(), grafikPruefen()]);
  })();
  return katalogLaeuft;
}

/** Alles, was sich laden lässt: für Sprachnachrichten, Untertitel und zum Vorlesen. */
function allePakete(
  katalog: SttKatalog | null,
): { id: string; dateien: Pick<ModellDatei, 'sha256' | 'groesse'>[] }[] {
  return [
    ...(katalog?.pakete ?? []),
    ...(katalog?.live ?? []),
    ...(katalog?.stimmen ?? []),
  ];
}

export async function installiertPruefen(): Promise<void> {
  const katalog = useSpracheZuText.getState().katalog;
  const ablage = await speicher();
  const fertig = new Set<string>();
  const angefangen = new Set<string>();
  if (katalog && ablage) {
    const vorhanden = new Set((await ablage.keys()).map((a) => a.url));
    const geteilt = new Map<string, number>();
    for (const d of allePakete(katalog).flatMap((p) => p.dateien)) {
      geteilt.set(d.sha256, (geteilt.get(d.sha256) ?? 0) + 1);
    }
    for (const paket of allePakete(katalog)) {
      if (paket.dateien.every((d) => vorhanden.has(ablageAdresse(d.sha256)))) fertig.add(paket.id);
      else if (
        // Halb heisst: eine Datei ist angefangen, oder eine nur diesem Modell
        // eigene ist schon fertig. Den Wortschatz teilen sich Tiny, Base und
        // Small – nach Tiny hiessen die anderen sonst „halb geladen“.
        paket.dateien.some((d) =>
          vorhanden.has(ablageAdresse(d.sha256))
            ? (geteilt.get(d.sha256) ?? 0) < 2
            : vorhanden.has(teilAdresse(d.sha256, 0)),
        )
      ) {
        angefangen.add(paket.id);
      }
    }
  }
  useSpracheZuText.setState({ installiert: fertig, angefangen });
}

/** Ob die Funktion hier sichtbar ist: Server liefert Modelle, Gerät kann rechnen. */
export function spracheZuTextMoeglich(state: Pick<SttState, 'katalog'>): boolean {
  return !!state.katalog?.an && state.katalog.pakete.length > 0 && sttFaehigkeit().bereit;
}

/** Das Modell, mit dem umgewandelt wird – `null`, wenn keins auf dem Gerät ist. */
export function aktivesPaket(
  state: Pick<SttState, 'katalog' | 'installiert' | 'einstellung'>,
): WhisperPaket | null {
  const pakete = state.katalog?.pakete ?? [];
  const gewaehlt = pakete.find(
    (p) => p.id === state.einstellung.paket && state.installiert.has(p.id),
  );
  return gewaehlt ?? pakete.find((p) => state.installiert.has(p.id)) ?? null;
}

/** Das Modell, das zu diesem Gerät passt – siehe {@link empfehlungAus}. */
export function empfohlenesPaket(
  state: Pick<SttState, 'katalog'>,
  klasse: GeraeteKlasse = geraeteKlasse(),
): WhisperPaket | null {
  return empfehlungAus(state.katalog?.pakete ?? [], klasse);
}

const ladeAbbrueche = new Map<string, AbortController>();
/** Ein Modell lädt nur einmal; wer währenddessen fragt, wartet mit. */
const ladeLaeufe = new Map<string, Promise<void>>();

function ladeFehler(meldung = tr('Das Sprachmodell ließ sich nicht laden.')): Error {
  return new Error(meldung);
}

/**
 * Eine Datei holen – in Teilen, mit Prüfsumme, und nach einem Abbruch ab der
 * Stelle, an der es aufgehört hat (`Range`). So geht bei Turbo (über 400 MB
 * je Datei) ein Funkloch in der S-Bahn nicht auf Kosten von allem bisher
 * Geladenen.
 */
export async function dateiHolen(
  ablage: Cache,
  datei: Pick<ModellDatei, 'sha256' | 'groesse'>,
  signal: AbortSignal,
  geladen: (bytes: number) => void,
): Promise<void> {
  let hash = new Sha256();
  let da = 0;
  let nr = 0;
  // Was schon da ist, zählt mit – und geht in die Prüfsumme ein.
  for (;;) {
    const teil = await ablage.match(teilAdresse(datei.sha256, nr));
    if (!teil) break;
    const bytes = new Uint8Array(await teil.arrayBuffer());
    hash.update(bytes);
    da += bytes.length;
    nr++;
  }
  const vonVorn = async () => {
    await dateiEntfernen(ablage, datei.sha256);
    hash = new Sha256();
    da = 0;
    nr = 0;
  };
  if (da > datei.groesse) await vonVorn();
  geladen(da);

  if (da < datei.groesse) {
    const token = await validAccessToken();
    const kopf: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
    if (da > 0) kopf.range = `bytes=${da}-`;
    let antwort: Response;
    try {
      antwort = await fetch(`${API_BASE}/api/v1/sprache-zu-text/datei/${datei.sha256}`, {
        headers: kopf,
        signal,
      });
    } catch (fehler) {
      if (signal.aborted) throw fehler;
      throw ladeFehler(
        tr('Keine Verbindung zum Server. Es geht später an derselben Stelle weiter.'),
      );
    }
    if (da > 0 && antwort.status === 200) {
      await vonVorn(); // Server ohne Weiterladen: alles noch einmal
      geladen(0);
    } else if (antwort.status === 416) {
      await vonVorn();
      throw ladeFehler(tr('Das Sprachmodell war nur halb da. Bitte noch einmal laden.'));
    } else if (!antwort.ok || !antwort.body) {
      let meldung: string | undefined;
      try {
        const rumpf = (await antwort.json()) as { error?: { message?: string } };
        meldung = rumpf.error?.message;
      } catch {
        /* keine Meldung im Rumpf */
      }
      throw ladeFehler(meldung);
    }
    const leser = antwort.body!.getReader();
    let offen: Uint8Array[] = [];
    let offenLaenge = 0;
    const ablegen = async () => {
      if (offenLaenge === 0) return;
      await ablage.put(
        teilAdresse(datei.sha256, nr),
        new Response(new Blob(offen as BlobPart[]), {
          headers: { 'content-length': String(offenLaenge) },
        }),
      );
      nr++;
      offen = [];
      offenLaenge = 0;
    };
    try {
      for (;;) {
        const { done, value } = await leser.read();
        if (done) break;
        if (da + value.byteLength > datei.groesse) {
          await vonVorn();
          throw ladeFehler(BESCHAEDIGT);
        }
        hash.update(value);
        offen.push(value);
        offenLaenge += value.byteLength;
        da += value.byteLength;
        geladen(da);
        if (offenLaenge >= TEIL_BYTES) await ablegen();
      }
    } catch (fehler) {
      // Was ganz angekommen ist, bleibt – beim nächsten Mal geht es dort weiter.
      // Teile werden nur ganz abgelegt, also passt die Prüfsumme dann wieder.
      if (signal.aborted || (fehler instanceof Error && fehler.message === BESCHAEDIGT)) {
        throw fehler;
      }
      throw ladeFehler(
        tr('Die Verbindung ist abgerissen. Es geht später an derselben Stelle weiter.'),
      );
    }
    await ablegen();
    if (da < datei.groesse) {
      // Sauber, aber zu früh zu Ende (Proxy, Funkloch): wie ein Abriss.
      throw ladeFehler(
        tr('Die Verbindung ist abgerissen. Es geht später an derselben Stelle weiter.'),
      );
    }
  }
  if (da !== datei.groesse || hash.hex() !== datei.sha256) {
    await vonVorn();
    throw ladeFehler(BESCHAEDIGT);
  }
  // Erst jetzt gilt die Datei als da.
  await ablage.put(
    ablageAdresse(datei.sha256),
    new Response('', {
      headers: { 'x-teile': String(nr), 'x-groesse': String(datei.groesse) },
    }),
  );
}

/** Freier Platz im Browser – `null`, wenn er es nicht sagt. */
export async function freierPlatz(): Promise<number | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e?.quota !== undefined && e.usage !== undefined ? e.quota - e.usage : null;
  } catch {
    return null;
  }
}

/**
 * Lädt die fehlenden Dateien eines Modells, prüft jede gegen ihre sha256.
 * Läuft es schon (aus den Einstellungen oder für eine andere Nachricht),
 * wartet der zweite Aufruf auf denselben Lauf.
 */
export function paketLaden(id: string): Promise<void> {
  const laeuft = ladeLaeufe.get(id);
  if (laeuft) return laeuft;
  const lauf = paketHolen(id).finally(() => ladeLaeufe.delete(id));
  ladeLaeufe.set(id, lauf);
  return lauf;
}

async function paketHolen(id: string): Promise<void> {
  const paket = allePakete(useSpracheZuText.getState().katalog).find((p) => p.id === id);
  if (!paket) throw new Error(tr('Dieses Sprachmodell gibt es nicht.'));
  const ablage = await speicher();
  if (!ablage) throw new Error(tr('Dieser Browser kann keine Sprachmodelle speichern.'));
  const abbruch = new AbortController();
  ladeAbbrueche.set(id, abbruch);
  const stand = (geladen: number, gesamt: number) =>
    useSpracheZuText.setState((s) => ({ laden: { ...s.laden, [id]: { geladen, gesamt } } }));
  try {
    const offen = [];
    for (const d of paket.dateien) {
      if (!(await ablage.match(ablageAdresse(d.sha256)))) offen.push(d);
    }
    const gesamt = offen.reduce((summe, d) => summe + d.groesse, 0);
    stand(0, gesamt);
    const frei = await freierPlatz();
    if (frei !== null && frei < gesamt * 1.05) {
      throw new Error(
        tr('Auf diesem Gerät ist zu wenig Platz frei: {formatBytes} nötig, {formatBytes2} frei.', {
          formatBytes: formatBytes(gesamt),
          formatBytes2: formatBytes(Math.max(0, frei)),
        }),
      );
    }
    // Grosse Modelle soll der Browser nicht von sich aus wegräumen.
    if (gesamt > 100 * 1024 * 1024) void navigator.storage?.persist?.().catch(() => false);
    let fertig = 0;
    for (const datei of offen) {
      await dateiHolen(ablage, datei, abbruch.signal, (n) => stand(fertig + n, gesamt));
      fertig += datei.groesse;
    }
  } finally {
    ladeAbbrueche.delete(id);
    useSpracheZuText.setState((s) => {
      const laden = { ...s.laden };
      delete laden[id];
      return { laden };
    });
    await installiertPruefen();
  }
}

export function paketLadenAbbrechen(id: string): void {
  ladeAbbrueche.get(id)?.abort();
}

/** Entfernt ein Modell – aber keine Datei, die ein anderes vorhandenes noch braucht. */
export async function paketEntfernen(id: string): Promise<void> {
  const { katalog, installiert } = useSpracheZuText.getState();
  const paket = allePakete(katalog).find((p) => p.id === id);
  const ablage = await speicher();
  if (!paket || !ablage) return;
  const gebraucht = new Set(
    allePakete(katalog)
      .filter((p) => p.id !== id && installiert.has(p.id))
      .flatMap((p) => p.dateien.map((d) => d.sha256)),
  );
  for (const d of paket.dateien) {
    if (!gebraucht.has(d.sha256)) await dateiEntfernen(ablage, d.sha256);
  }
  await installiertPruefen();
}

/* ---------- Umwandeln ---------- */

const abbrueche = new Map<string, AbortController>();

function setzeLauf(messageId: string, stand: Stand | null): void {
  useSpracheZuText.setState((s) => {
    const laeuft = { ...s.laeuft };
    if (stand) laeuft[messageId] = stand;
    else delete laeuft[messageId];
    return { laeuft };
  });
}

function setzeFehler(messageId: string, meldung: string | null): void {
  useSpracheZuText.setState((s) => {
    const fehler = { ...s.fehler };
    if (meldung) fehler[messageId] = meldung;
    else delete fehler[messageId];
    return { fehler };
  });
}

function setzeAuftrag(messageId: string, auftrag: Auftrag | null): void {
  useSpracheZuText.setState((s) => {
    const alle = { ...s.auftrag };
    if (auftrag) alle[messageId] = auftrag;
    else delete alle[messageId];
    return { auftrag: alle };
  });
}

export interface UmwandelnWunsch {
  /**
   * Im Blatt gewählt: dieses Modell – fehlt es noch, wird es erst geladen.
   * Ohne: das aktive ({@link aktivesPaket}), so wie beim Automatischen.
   */
  paket?: string;
  /** Für diese Nachricht gewählt („Andere Sprache“) – gilt dann fest. */
  sprache?: string;
  /** Wer sie geschickt hat: Dessen Sprache wird gemerkt. */
  absender?: string | null;
}

/**
 * Welche Sprache angesagt wird, und ob Whisper davon abweichen darf.
 *
 * - Für diese Nachricht gewählt: fest.
 * - Sonst die gemerkte Sprache des Absenders, sonst die Vorgabe aus den
 *   Einstellungen – beides mit Horchen: Ist sich Whisper sehr sicher, dass
 *   es eine andere Sprache ist, gilt jene ({@link SICHER_GENUG}).
 * - Vorgabe „Automatisch“ ohne gemerkte Sprache: erkennen.
 */
export function sprachePlanen(
  wunsch: UmwandelnWunsch,
  vorgabe: string,
  gemerkt: string | null,
): { sprache: string; wechselnAb?: number } {
  const code = (c: string) => (c === 'auto' ? 'auto' : (whisperCode(c) ?? 'de'));
  if (wunsch.sprache) return { sprache: code(wunsch.sprache) };
  const sprache = code(gemerkt ?? vorgabe);
  return sprache === 'auto' ? { sprache } : { sprache, wechselnAb: SICHER_GENUG };
}

/**
 * Wandelt eine Sprachnachricht um. `daten` holt den Dateiinhalt (die
 * Blase weiss, wie). Mit `wunsch.paket` genau dieses Modell – fehlt es auf
 * dem Gerät, wird es vorher geladen (die Person hat dafür im Blatt
 * „Modell laden und umwandeln“ getippt). Ohne Wahl und ohne Modell auf dem
 * Gerät: Fehler.
 *
 * Ein schon vorhandener Text bleibt stehen, bis der neue fertig ist; geht
 * der neue schief, bleibt der alte.
 */
export async function nachrichtUmwandeln(
  messageId: string,
  daten: () => Promise<ArrayBuffer>,
  wunsch: UmwandelnWunsch = {},
): Promise<void> {
  if (abbrueche.has(messageId)) return;
  const start = useSpracheZuText.getState();
  const paket = wunsch.paket
    ? (start.katalog?.pakete.find((p) => p.id === wunsch.paket) ?? null)
    : aktivesPaket(start);
  if (!paket) {
    throw new Error(
      wunsch.paket
        ? tr('Dieses Sprachmodell gibt es nicht.')
        : tr('Auf diesem Gerät ist noch kein Sprachmodell.'),
    );
  }
  const abbruch = new AbortController();
  abbrueche.set(messageId, abbruch);
  const erneut = !!start.texte[messageId];
  setzeFehler(messageId, null);
  try {
    if (!start.installiert.has(paket.id)) {
      setzeAuftrag(messageId, { paket: paket.id, phase: 'laden', erneut });
      const abbrechen = () => paketLadenAbbrechen(paket.id);
      abbruch.signal.addEventListener('abort', abbrechen, { once: true });
      try {
        await paketLaden(paket.id);
      } finally {
        abbruch.signal.removeEventListener('abort', abbrechen);
      }
      if (abbruch.signal.aborted) throw new DOMException('Abgebrochen', 'AbortError');
      if (!useSpracheZuText.getState().installiert.has(paket.id)) {
        throw new Error(tr('Das Sprachmodell ließ sich nicht laden.'));
      }
    }
    // Gemerkt wird erst, was wirklich auf dem Gerät ist – das schlägt das
    // Blatt beim nächsten Mal vor (und die Einstellungen zeigen es).
    if (wunsch.paket) einstellungSetzen({ paket: paket.id });
    setzeAuftrag(messageId, { paket: paket.id, phase: 'umwandeln', erneut });
    setzeLauf(messageId, { anteil: 0, text: '', sprache: null, phase: 'entpacken' });
    const inhalt = await daten();
    const plan = sprachePlanen(
      wunsch,
      useSpracheZuText.getState().einstellung.sprache,
      absenderSprache(wunsch.absender),
    );
    const ergebnis = await umwandeln(inhalt, paket, {
      ...plan,
      signal: abbruch.signal,
      fortschritt: (stand) => setzeLauf(messageId, stand),
    });
    if (wunsch.absender && (wunsch.sprache || ergebnis.sicher >= SICHER_GENUG)) {
      absenderSpracheMerken(wunsch.absender, ergebnis.sprache);
    }
    const texte = texteKuerzen({
      ...useSpracheZuText.getState().texte,
      [messageId]: {
        text: ergebnis.text,
        sprache: ergebnis.sprache,
        paket: paket.id,
        zeit: Date.now(),
      },
    });
    texteSchreiben(texte);
    useSpracheZuText.setState({ texte });
  } catch (fehler) {
    if (!(fehler instanceof DOMException && fehler.name === 'AbortError')) {
      setzeFehler(
        messageId,
        fehler instanceof Error ? fehler.message : tr('Die Umwandlung hat nicht geklappt.'),
      );
    }
  } finally {
    abbrueche.delete(messageId);
    setzeLauf(messageId, null);
    setzeAuftrag(messageId, null);
  }
}

export function umwandelnAbbrechen(messageId: string): void {
  abbrueche.get(messageId)?.abort();
}

/** Den gemerkten Text einer Nachricht verwerfen (z. B. für eine andere Sprache). */
export function transkriptVerwerfen(messageId: string): void {
  const texte = { ...useSpracheZuText.getState().texte };
  delete texte[messageId];
  texteSchreiben(texte);
  useSpracheZuText.setState({ texte });
}
