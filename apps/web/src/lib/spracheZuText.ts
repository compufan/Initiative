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
import {
  ablageAdresse,
  speicher,
  type SttKatalog,
  type WhisperPaket,
} from './spracheZuText/ablage.js';
import { whisperCode } from './spracheZuText/dekodieren.js';
import { sttFaehigkeit, umwandeln, type Stand } from './spracheZuText/geraet.js';

export type { WhisperPaket } from './spracheZuText/ablage.js';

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
  laden: Record<string, { geladen: number; gesamt: number }>;
  texte: Record<string, Transkript>;
  laeuft: Record<string, Stand>;
  fehler: Record<string, string>;
  /** Nachrichten, unter denen gerade die Wahl (Modell laden, Sprache) offen ist. */
  wahl: Record<string, true>;
  einstellung: Einstellung;
}

const EINSTELLUNG_KEY = 'initiative.sprache-zu-text';
const TEXTE_KEY = 'initiative.transkripte';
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
  laden: {},
  texte: texteLesen(),
  laeuft: {},
  fehler: {},
  wahl: {},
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

/** Beim Abmelden: Die Texte sind Inhalte des vorigen Kontos. */
export function transkripteVergessen(): void {
  for (const abbruch of abbrueche.values()) abbruch.abort();
  abbrueche.clear();
  try {
    localStorage.removeItem(TEXTE_KEY);
  } catch {
    /* nichts zu tun */
  }
  useSpracheZuText.setState({ texte: {}, laeuft: {}, fehler: {}, wahl: {} });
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
    await installiertPruefen();
  })();
  return katalogLaeuft;
}

export async function installiertPruefen(): Promise<void> {
  const katalog = useSpracheZuText.getState().katalog;
  const ablage = await speicher();
  const fertig = new Set<string>();
  if (katalog && ablage) {
    const vorhanden = new Set((await ablage.keys()).map((a) => a.url));
    for (const paket of katalog.pakete) {
      if (paket.dateien.every((d) => vorhanden.has(ablageAdresse(d.sha256)))) fertig.add(paket.id);
    }
  }
  useSpracheZuText.setState({ installiert: fertig });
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

/** Was geladen würde, wenn noch keins da ist: die Wahl, sonst das kleinste. */
export function vorgeschlagenesPaket(
  state: Pick<SttState, 'katalog' | 'einstellung'>,
): WhisperPaket | null {
  const pakete = state.katalog?.pakete ?? [];
  return (
    pakete.find((p) => p.id === state.einstellung.paket) ??
    [...pakete].sort((a, b) => a.groesse - b.groesse)[0] ??
    null
  );
}

async function sha256Hex(daten: ArrayBuffer): Promise<string | null> {
  try {
    const summe = await crypto.subtle.digest('SHA-256', daten);
    return [...new Uint8Array(summe)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null; // ohne sicheren Kontext prüft nur der Server
  }
}

const ladeAbbrueche = new Map<string, AbortController>();

/** Lädt die fehlenden Dateien eines Modells, prüft jede gegen ihre sha256. */
export async function paketLaden(id: string): Promise<void> {
  const paket = useSpracheZuText.getState().katalog?.pakete.find((p) => p.id === id);
  if (!paket) throw new Error('Dieses Sprachmodell gibt es nicht.');
  if (ladeAbbrueche.has(id)) return;
  const ablage = await speicher();
  if (!ablage) throw new Error('Dieser Browser kann keine Sprachmodelle speichern.');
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
    let geladen = 0;
    stand(0, gesamt);
    for (const datei of offen) {
      const token = await validAccessToken();
      const antwort = await fetch(`${API_BASE}/api/v1/sprache-zu-text/datei/${datei.sha256}`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal: abbruch.signal,
      });
      if (!antwort.ok || !antwort.body) {
        let meldung = 'Das Sprachmodell ließ sich nicht laden.';
        try {
          const rumpf = (await antwort.json()) as { error?: { message?: string } };
          meldung = rumpf.error?.message ?? meldung;
        } catch {
          /* keine Meldung im Rumpf */
        }
        throw new Error(meldung);
      }
      const leser = antwort.body.getReader();
      const teile: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await leser.read();
        if (done) break;
        teile.push(value);
        geladen += value.byteLength;
        stand(geladen, gesamt);
      }
      const daten = await new Blob(teile as BlobPart[]).arrayBuffer();
      const summe = await sha256Hex(daten);
      if (daten.byteLength !== datei.groesse || (summe !== null && summe !== datei.sha256)) {
        throw new Error('Das Sprachmodell kam beschädigt an. Bitte noch einmal versuchen.');
      }
      await ablage.put(
        ablageAdresse(datei.sha256),
        new Response(daten, { headers: { 'content-length': String(daten.byteLength) } }),
      );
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
  const paket = katalog?.pakete.find((p) => p.id === id);
  const ablage = await speicher();
  if (!paket || !ablage) return;
  const gebraucht = new Set(
    (katalog?.pakete ?? [])
      .filter((p) => p.id !== id && installiert.has(p.id))
      .flatMap((p) => p.dateien.map((d) => d.sha256)),
  );
  for (const d of paket.dateien) {
    if (!gebraucht.has(d.sha256)) await ablage.delete(ablageAdresse(d.sha256));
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

export function wahlZeigen(messageId: string, zeigen: boolean): void {
  useSpracheZuText.setState((s) => {
    const wahl = { ...s.wahl };
    if (zeigen) wahl[messageId] = true;
    else delete wahl[messageId];
    return { wahl };
  });
}

/**
 * Wandelt eine Sprachnachricht um. `daten` holt den Dateiinhalt (die
 * Blase weiss, wie). Ohne Modell auf dem Gerät: Fehler – die Blase fragt
 * vorher, ob geladen werden soll.
 */
export async function nachrichtUmwandeln(
  messageId: string,
  daten: () => Promise<ArrayBuffer>,
  sprache = useSpracheZuText.getState().einstellung.sprache,
): Promise<void> {
  if (abbrueche.has(messageId)) return;
  const paket = aktivesPaket(useSpracheZuText.getState());
  if (!paket) throw new Error('Auf diesem Gerät ist noch kein Sprachmodell.');
  const abbruch = new AbortController();
  abbrueche.set(messageId, abbruch);
  setzeFehler(messageId, null);
  wahlZeigen(messageId, false);
  setzeLauf(messageId, { anteil: 0, text: '', sprache: null, phase: 'entpacken' });
  try {
    const inhalt = await daten();
    const code = sprache === 'auto' ? 'auto' : (whisperCode(sprache) ?? 'de');
    const ergebnis = await umwandeln(inhalt, paket, {
      sprache: code,
      signal: abbruch.signal,
      fortschritt: (stand) => setzeLauf(messageId, stand),
    });
    const texte = texteKuerzen({
      ...useSpracheZuText.getState().texte,
      [messageId]: { ...ergebnis, paket: paket.id, zeit: Date.now() },
    });
    texteSchreiben(texte);
    useSpracheZuText.setState({ texte });
  } catch (fehler) {
    if (!(fehler instanceof DOMException && fehler.name === 'AbortError')) {
      setzeFehler(
        messageId,
        fehler instanceof Error ? fehler.message : 'Die Umwandlung hat nicht geklappt.',
      );
    }
  } finally {
    abbrueche.delete(messageId);
    setzeLauf(messageId, null);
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
