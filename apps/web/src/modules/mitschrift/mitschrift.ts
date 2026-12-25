/**
 * Untertitel und Protokoll im Anruf – die Steuerung auf dem Gerät.
 *
 * Drei Regeln, die hier durchgesetzt werden:
 *   1. Jedes Gerät schreibt nur das EIGENE Mikrofon mit, und nur, wenn die
 *      Person es eingeschaltet oder dem Protokoll zugestimmt hat. Was von den
 *      anderen kommt, wird nie mitgeschrieben – es gibt keinen Weg dahin.
 *   2. Der Text geht über die Leitung des Anrufs selbst (`nachricht.ts`), nie
 *      über unseren Server. Ton verlässt das Gerät nur fürs Protokoll, nur an
 *      unseren Server und nur, wenn ALLE genau dem zugestimmt haben
 *      (`serverErlaubt`); er schreibt den Satz genauer und behält nichts. Ins Protokoll geht nur, was das Gerät der
 *      sprechenden Person ausdrücklich dafür freigibt – und nur, solange alle
 *      zugestimmt haben (`protokoll.ts`). Beide Seiten prüfen das.
 *   3. Der Entwurf liegt nur im Arbeitsspeicher dessen, der das Protokoll
 *      führt. In den Chat kommt er erst auf ausdrücklichen Knopfdruck.
 *
 * Ob gerade ein Anruf läuft, lesen wir aus den beiden Anruf-Modulen; die
 * wissen nichts von Untertiteln.
 */
import { create } from 'zustand';
import { LIMITS, uuidv7 } from '@initiative/shared';
import {
  katalogLaden,
  paketLaden,
  spracheZuTextMoeglich,
  sprachePlanen,
  useSpracheZuText,
} from '../../lib/spracheZuText.js';
import { geraeteKlasse, sttFaehigkeit, umwandeln } from '../../lib/spracheZuText/geraet.js';
import { sprachWahl, tr } from '../../lib/sprache.js';
import { useChat } from '../../state/chat.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { memberName } from '../messenger/helpers.js';
import * as zuZweit from '../anruf/anruf.js';
import * as gruppe from '../gruppenanruf/gruppenanruf.js';
import { LiveSchreiber } from './live.js';
import { auf16k, lauschen, type Lauscher } from './mikrofon.js';
import {
  istLive,
  livePaketFuer,
  modellWaehlen,
  SCHLANGE_HOECHSTENS,
  Tempo,
  type AnrufPaket,
} from './modell.js';
import type { LivePaket } from '../../lib/spracheZuText/ablage.js';
import { kuerzen, lesen, schreiben, type Nachricht } from './nachricht.js';
import {
  alsNachrichten,
  anwesend,
  aufnehmen,
  beenden,
  beginnen,
  verbessern,
  zeilenLoeschen,
  zeitAngleichen,
  zustimmen,
  type Person,
  type Protokoll,
} from './protokoll.js';
import { Segmentierer, type Abschnitt } from './segmente.js';
import { serverSatz, serverSprachen } from './server.js';
import { standImSpeicher, standLaden } from '../../lib/e2e/chats.js';
import { alsText, zusammenfassen, zusammenfassenHoechstens } from './zusammenfassen.js';
import { uebersetzen, uebersetzungenVergessen } from './uebersetzung.js';

/** Der Anruf, soweit er hier zählt. */
export interface Lage {
  schluessel: string;
  gruppe: boolean;
  conversationId: string | null;
  /** Dazugeholt, ohne im Chat zu sein. */
  gast: boolean;
  /** Die anderen im Anruf. */
  personen: Person[];
  stumm: boolean;
  /** Lässt sich gerade etwas schicken? */
  bereit: boolean;
}

export interface Untertitel {
  id: string;
  von: string;
  name: string;
  eigen: boolean;
  text: string;
  sprache: string;
  /** Wann er hier ankam – danach verschwindet er wieder. */
  da: number;
  /** Wird noch gesprochen; der fertige Satz ersetzt es. */
  vorlaeufig?: boolean;
}

export type Modell =
  | { art: 'offen' }
  | { art: 'geht-nicht'; grund: string }
  | { art: 'fehlt'; paket: AnrufPaket; fehler: string | null }
  | { art: 'laedt'; paket: AnrufPaket }
  | { art: 'startet'; paket: AnrufPaket }
  | { art: 'bereit'; paket: AnrufPaket };

/** Das Protokoll, wie es alle sehen (geführt wird es nur bei einem). */
export interface ProtokollSicht {
  id: string;
  starter: string;
  starterName: string;
  status: 'wartet' | 'laeuft' | 'beendet';
  lief: boolean;
  einverstanden: string[];
  /** Darf der Server mithören – wer hat zugestimmt? `null`: nicht gefragt. */
  server: string[] | null;
  /** Kann der Text danach vom Server zusammengefasst werden? */
  kurz: boolean;
  meineAntwort: 'offen' | 'ja' | 'nein';
}

export interface MitschriftStand {
  lage: Lage | null;
  /** Wer sich gemeldet hat, und ob dort Untertitel laufen. */
  kennt: Record<string, { an: boolean }>;
  /** Ich will Untertitel für meine Stimme. */
  an: boolean;
  modell: Modell;
  /** Das Gerät kommt nicht nach (und „Trotzdem weiter“ ist nicht getippt). */
  zuLangsam: number | null;
  /** Rechenzeit je Sekunde Sprache. */
  tempo: number | null;
  fehler: string | null;
  /** Welche Sprache ich spreche (Whisper-Code oder `auto`). */
  sprache: string;
  zeilen: Untertitel[];
  zeigen: boolean;
  /** Jemand bittet mich um Untertitel. */
  bitte: Person | null;
  /** Ich will in diesem Anruf keine – wer fragt, bekommt das gesagt. */
  lehneAb: boolean;
  gebeten: Record<string, 'offen' | 'nein'>;
  protokoll: ProtokollSicht | null;
  /** Diese Sprachen schreibt der Server in diesem Anruf mit (leer: gar nicht). */
  serverSprachen: string[];
  /** So viele Zeichen fasst der Server zusammen (0: gar nicht). */
  kurzHoechstens: number;
  /** Nur bei dem, der es führt: der Entwurf selbst. */
  fuehrung: Protokoll | null;
  /** Wird der Entwurf gerade zusammengefasst? */
  kurzLaeuft: boolean;
  blattOffen: boolean;
  /** Das Fenster mit der Frage oder dem Entwurf ist beiseitegelegt. */
  beiseite: boolean;
}

const SPRACHE_KEY = 'initiative.untertitel-sprache';
/** So viele Untertitel bleiben überhaupt im Speicher. */
const ZEILEN = 30;
/** Alle paar Sekunden: Wer noch nichts gesagt hat, wird noch einmal gegrüsst. */
const TAKT_MS = 3_000;
const GRUESSE = 10;

const ANRUF_RUHE = {
  kennt: {} as MitschriftStand['kennt'],
  an: false,
  zuLangsam: null,
  tempo: null,
  fehler: null,
  zeilen: [] as Untertitel[],
  zeigen: true,
  bitte: null,
  lehneAb: false,
  gebeten: {} as MitschriftStand['gebeten'],
  protokoll: null,
  serverSprachen: [] as string[],
  kurzHoechstens: 0,
  blattOffen: false,
};

function spracheGemerkt(): string {
  try {
    const eigene = localStorage.getItem(SPRACHE_KEY);
    if (eigene) return eigene;
  } catch {
    /* privates Fenster */
  }
  return useSpracheZuText.getState().einstellung.sprache;
}

export const useMitschrift = create<MitschriftStand>(() => ({
  ...ANRUF_RUHE,
  lage: null,
  modell: { art: 'offen' },
  sprache: spracheGemerkt(),
  fuehrung: null,
  kurzLaeuft: false,
  beiseite: false,
}));

const set = useMitschrift.setState;
const get = useMitschrift.getState;
const ichId = () => useSession.getState().user?.id ?? '';
const ich = (): Person => ({
  userId: ichId(),
  name: useSession.getState().user?.displayName ?? tr('Ich'),
});

/* ---------- Die Leitung ------------------------------------------------------ */

function lageBestimmen(): Lage | null {
  const g = gruppe.useGruppenanruf.getState();
  if ((g.phase === 'verbunden' || g.phase === 'sucht') && !g.hintergrund && g.anrufId) {
    return {
      schluessel: `gruppe:${g.anrufId}`,
      gruppe: true,
      conversationId: g.conversationId,
      gast: g.gast,
      personen: g.kacheln
        .filter((k) => !k.lokal && !k.bildschirm)
        .map((k) => ({ userId: k.userId, name: k.name })),
      stumm: g.stumm,
      bereit: g.phase === 'verbunden',
    };
  }
  const a = zuZweit.useAnruf.getState();
  if (a.phase === 'verbunden' && a.anrufId && a.gegenueber) {
    const chat = useChat.getState().conversations.find((c) => c.id === a.conversationId);
    const mitglied = chat?.members.find((m) => m.userId === a.gegenueber);
    return {
      schluessel: `zuzweit:${a.anrufId}`,
      gruppe: false,
      conversationId: a.conversationId,
      gast: false,
      personen: [{ userId: a.gegenueber, name: mitglied ? memberName(mitglied) : tr('Unbekannt') }],
      stumm: a.stumm,
      bereit: a.datenBereit,
    };
  }
  return null;
}

const gleicheLage = (a: Lage | null, b: Lage | null) => JSON.stringify(a) === JSON.stringify(b);

function senden(n: Nachricht, an?: string): void {
  const { lage } = get();
  if (!lage) return;
  const text = schreiben(n, ichId());
  if (lage.gruppe) void gruppe.datenSenden(text, an);
  else zuZweit.datenSenden(text);
}

let takt: number | null = null;
const gruesse = new Map<string, number>();

function gruessen(): void {
  const { lage, kennt } = get();
  if (!lage?.bereit) return;
  for (const p of lage.personen) {
    const zahl = gruesse.get(p.userId) ?? 0;
    if (kennt[p.userId] || zahl >= GRUESSE) continue;
    gruesse.set(p.userId, zahl + 1);
    senden({ t: 'hallo', antwort: false }, p.userId);
  }
}

function lageAbgleichen(): void {
  const alt = get().lage;
  const neu = lageBestimmen();
  if (gleicheLage(alt, neu)) return;
  if (!neu) {
    anrufVorbei();
    return;
  }
  const umgezogen = alt !== null && alt.schluessel !== neu.schluessel;
  if (!alt) set({ ...ANRUF_RUHE, lage: neu });
  else {
    const da = new Set(neu.personen.map((p) => p.userId));
    // Umgezogen (aus zwei werden drei): Was ich eingeschaltet habe, bleibt an;
    // begrüsst wird auf der neuen Leitung von vorn.
    const kennt = umgezogen
      ? {}
      : Object.fromEntries(Object.entries(get().kennt).filter(([wer]) => da.has(wer)));
    set({ lage: neu, kennt });
    for (const wer of [...gruesse.keys()]) if (umgezogen || !da.has(wer)) gruesse.delete(wer);
    if (umgezogen && get().serverSprachen.length > 0) {
      // Der neue Anruf kann verschlüsselt sein: erst fragen, dann schicken.
      set({ serverSprachen: [] });
      void serverPruefen();
    }
  }
  if (takt === null) {
    takt = window.setInterval(() => {
      gruessen();
      // Wer noch zustimmen muss, hat die Frage vielleicht nicht bekommen.
      if (get().fuehrung?.status === 'wartet') protokollMelden();
    }, TAKT_MS);
  }
  gruessen();
  protokollLage(neu);
  mithoerenAbgleichen();
}

function anrufVorbei(): void {
  if (takt !== null) window.clearInterval(takt);
  takt = null;
  gruesse.clear();
  zugestimmt.clear();
  absagen.clear();
  schlange = [];
  luecke = false;
  serverSchlange = [];
  serverRuht = 0;
  const { fuehrung } = get();
  set({ ...ANRUF_RUHE, lage: null });
  uebersetzungenVergessen();
  mithoerenAbgleichen();
  liveSchliessen();
  if (fuehrung && fuehrung.status !== 'beendet') fuehrungBeenden(null);
}

function standSchicken(an: string): void {
  const { an: untertitel, modell, fuehrung } = get();
  if (untertitel && modell.art === 'bereit') senden({ t: 'untertitel', an: true }, an);
  if (fuehrung) protokollMelden(an);
}

function empfangen(von: string, roh: unknown): void {
  const { lage } = get();
  const person = lage?.personen.find((p) => p.userId === von);
  if (!person) return;
  const n = lesen(roh, von);
  if (!n) return;
  if (!get().kennt[von]) set((s) => ({ kennt: { ...s.kennt, [von]: { an: false } } }));
  switch (n.t) {
    case 'hallo':
      if (!n.antwort) senden({ t: 'hallo', antwort: true }, von);
      standSchicken(von);
      return;
    case 'untertitel':
      set((s) => {
        const gebeten = { ...s.gebeten };
        delete gebeten[von];
        return { kennt: { ...s.kennt, [von]: { an: n.an } }, gebeten };
      });
      return;
    case 'text':
      if (n.anzeigen) zeigeZeile(person, n, false);
      insProtokoll(person, n);
      return;
    case 'teil':
      zeigeTeil(person, n, false);
      return;
    case 'besser':
      besserEintragen(person.userId, n);
      return;
    case 'bitte':
      if (get().an) standSchicken(von);
      else if (get().lehneAb) senden({ t: 'bitte-nein' }, von);
      else if (!get().bitte) set({ bitte: person });
      return;
    case 'bitte-nein':
      if (get().gebeten[von] !== 'offen') return;
      set((s) => ({ gebeten: { ...s.gebeten, [von]: 'nein' } }));
      toast(tr('{name} möchte keine Untertitel einschalten.', { name: person.name }), 'info');
      return;
    default:
      protokollEmpfangen(person, n);
  }
}

/* ---------- Untertitel ------------------------------------------------------- */

type TextNachricht = Extract<Nachricht, { t: 'text' }>;

function zeigeZeile(person: Person, n: TextNachricht, eigen: boolean): void {
  if (get().zeilen.some((z) => z.id === n.id && !z.vorlaeufig)) return;
  const zeile: Untertitel = {
    id: n.id,
    von: person.userId,
    name: person.name,
    eigen,
    text: n.text,
    sprache: n.sprache,
    da: Date.now(),
  };
  set((s) => ({ zeilen: [...s.zeilen.filter((z) => z.id !== n.id), zeile].slice(-ZEILEN) }));
  if (!eigen) uebersetzen(zeile);
}

/** Was jemand gerade sagt: höchstens eine solche Zeile je Person. */
function zeigeTeil(person: Person, n: Extract<Nachricht, { t: 'teil' }>, eigen: boolean): void {
  const { zeilen } = get();
  if (zeilen.some((z) => z.id === n.id && !z.vorlaeufig)) return;
  const rest = zeilen.filter((z) => !(z.vorlaeufig && z.von === person.userId));
  const text = n.text.trim();
  if (!text && rest.length === zeilen.length) return;
  const zeile: Untertitel = {
    id: n.id,
    von: person.userId,
    name: person.name,
    eigen,
    text,
    sprache: n.sprache,
    da: Date.now(),
    vorlaeufig: true,
  };
  set({ zeilen: text ? [...rest, zeile].slice(-ZEILEN) : rest });
}

export function untertitelEinschalten(): void {
  set({ an: true, bitte: null, lehneAb: false, fehler: null });
  void bereitstellenOderZeigen();
}

/** Fehlt noch etwas (Modell laden), geht das Blatt auf, in dem es steht. */
async function bereitstellenOderZeigen(): Promise<void> {
  await modellBereitstellen();
  const { modell, lage } = get();
  if (lage && (modell.art === 'fehlt' || modell.art === 'geht-nicht')) set({ blattOffen: true });
}

export function untertitelAusschalten(): void {
  const war = get().an;
  set({ an: false, zuLangsam: null });
  if (war) senden({ t: 'untertitel', an: false });
  mithoerenAbgleichen();
}

export function bitteBeantworten(ja: boolean): void {
  const { bitte } = get();
  if (!bitte) return;
  if (ja) {
    untertitelEinschalten();
    return;
  }
  // Für diesen Anruf gilt das gegenüber allen – niemand fragt ein zweites Mal.
  set({ bitte: null, lehneAb: true });
  senden({ t: 'bitte-nein' }, bitte.userId);
}

/** Wer noch gefragt werden kann. */
export function bittbare(s: MitschriftStand): Person[] {
  return (s.lage?.personen ?? []).filter(
    (p) => s.kennt[p.userId] && !s.kennt[p.userId].an && !s.gebeten[p.userId],
  );
}

export function umUntertitelBitten(): void {
  const wen = bittbare(get());
  set((s) => ({
    gebeten: {
      ...s.gebeten,
      ...Object.fromEntries(wen.map((p) => [p.userId, 'offen' as const])),
    },
  }));
  for (const p of wen) senden({ t: 'bitte' }, p.userId);
}

export function spracheWaehlen(sprache: string): void {
  try {
    localStorage.setItem(SPRACHE_KEY, sprache);
  } catch {
    /* gilt dann bis zum Schliessen */
  }
  set({ sprache });
  // Andere Sprache, vielleicht ein anderes Modell.
  const { modell } = get();
  if (modell.art !== 'bereit' && modell.art !== 'fehlt') return;
  set({ modell: { art: 'offen' } });
  mithoerenAbgleichen();
  if (get().lage && gebraucht()) void modellBereitstellen();
}

/** Die Sprache, in der ich spreche; ohne Wahl die der App bzw. des Geräts. */
export function meineSprache(gewaehlt = get().sprache): string {
  if (gewaehlt !== 'auto') return gewaehlt;
  const app = sprachWahl();
  return app !== 'auto' ? app : (navigator.language || 'de').split('-')[0].toLowerCase();
}

/* ---------- Das Sprachmodell ------------------------------------------------- */

/** Was sich hier als zu langsam oder unbrauchbar erwiesen hat (bis zum Neuladen). */
const zuLangsam = new Set<string>();
let tempo = new Tempo();

/** Zum Rechnen freigegeben: `an` oder einem Protokoll zugestimmt. */
const gebraucht = () => get().an || get().protokoll?.meineAntwort === 'ja';

/** Das passende Modell bestimmen und starten – oder sagen, was fehlt. */
export async function modellBereitstellen(): Promise<void> {
  const { modell } = get();
  if (modell.art === 'laedt' || modell.art === 'startet') return;
  await katalogLaden();
  const stt = useSpracheZuText.getState();
  if (!spracheZuTextMoeglich(stt)) {
    set({
      modell: {
        art: 'geht-nicht',
        grund:
          sttFaehigkeit().grund ??
          tr(
            'Dieser Server liefert keine Spracherkennung für Geräte aus, oder er ist gerade nicht erreichbar.',
          ),
      },
    });
    return;
  }
  const live =
    typeof DecompressionStream === 'undefined'
      ? null
      : livePaketFuer(stt.katalog?.live ?? [], meineSprache());
  if (live && !zuLangsam.has(live.paket.id)) {
    if (stt.installiert.has(live.paket.id)) await modellStarten(live.paket);
    else set({ modell: { art: 'fehlt', paket: live.paket, fehler: null } });
    return;
  }
  const wahl = modellWaehlen(
    stt.katalog?.pakete ?? [],
    stt.installiert,
    geraeteKlasse(),
    zuLangsam,
  );
  if (!wahl) return;
  if (wahl.fehlt) {
    set({ modell: { art: 'fehlt', paket: wahl.paket, fehler: null } });
    return;
  }
  await modellStarten(wahl.paket);
}

/** TinyASR – solange der Anruf läuft und es gebraucht wird. */
let live: { paket: string; schreiber: LiveSchreiber<Zweck> } | null = null;

function liveSchliessen(): void {
  if (!live) return;
  live.schreiber.schliessen();
  live = null;
  // Beim nächsten Anruf startet es neu; bis dahin belegt es keinen Speicher.
  const { modell } = get();
  if (modell.art !== 'laedt' && modell.art !== 'fehlt') set({ modell: { art: 'offen' } });
}

async function liveStarten(paket: LivePaket): Promise<void> {
  if (live?.paket !== paket.id) {
    live?.schreiber.schliessen();
    const schreiber = new LiveSchreiber<Zweck>(
      paket,
      {
        teil: teilMelden,
        satz: (s) => {
          if (s.luecke) luecke = true;
          ausgeben(s.zweck, s.beginn, s.text, s.zweck.sprache, s.id, s.ton);
        },
        tempo: (faktor, rueckstand) => {
          set({ tempo: faktor });
          if (rueckstand) set({ zuLangsam: Math.max(1, faktor) });
        },
        fehler: (meldung) => {
          if (live?.schreiber !== schreiber || get().modell.art !== 'bereit') return;
          live = null;
          schreiber.schliessen();
          aufgeben(new Error(meldung));
        },
      },
      uuidv7,
    );
    live = { paket: paket.id, schreiber };
  }
  await live.schreiber.bereit;
}

async function modellStarten(paket: AnrufPaket): Promise<void> {
  const { modell } = get();
  if (modell.art !== 'bereit' || modell.paket.id !== paket.id) {
    set({ modell: { art: 'startet', paket } });
    try {
      if (istLive(paket)) {
        await liveStarten(paket);
        // Inzwischen aufgelegt: `liveSchliessen` hat schon aufgeräumt.
        if (live?.paket !== paket.id) return;
      } else {
        // Stille: lädt nur das Modell, damit der erste Satz nicht darauf wartet.
        await umwandeln(new Float32Array(1600), paket, { sprache: 'de' });
      }
    } catch (fehler) {
      if (istLive(paket)) {
        // Läuft hier nicht (alter Browser, zu wenig Speicher): dann Whisper.
        live?.schreiber.schliessen();
        live = null;
        zuLangsam.add(paket.id);
        set({ modell: { art: 'offen' } });
        await modellBereitstellen();
        return;
      }
      set({
        modell: {
          art: 'geht-nicht',
          grund:
            fehler instanceof Error ? fehler.message : tr('Die Umwandlung hat nicht geklappt.'),
        },
      });
      return;
    }
    tempo = new Tempo();
    set({ modell: { art: 'bereit', paket }, zuLangsam: null, tempo: null });
  }
  if (get().an) senden({ t: 'untertitel', an: true });
  zustimmungMelden();
  mithoerenAbgleichen();
}

/** „Herunterladen“ – danach geht es von selbst weiter, falls noch gewünscht. */
export async function modellHolen(): Promise<void> {
  const { modell } = get();
  if (modell.art !== 'fehlt') return;
  const { paket } = modell;
  set({ modell: { art: 'laedt', paket } });
  try {
    await paketLaden(paket.id);
  } catch (fehler) {
    set({
      modell: {
        art: 'fehlt',
        paket,
        fehler:
          fehler instanceof DOMException && fehler.name === 'AbortError'
            ? null
            : fehler instanceof Error
              ? fehler.message
              : tr('Das Sprachmodell ließ sich nicht laden.'),
      },
    });
    return;
  }
  set({ modell: { art: 'offen' } });
  if (get().lage && gebraucht()) await modellBereitstellen();
}

/** Gibt es ein schnelleres Modell als das jetzige? */
export function kleineresMoeglich(): boolean {
  const { modell } = get();
  if (modell.art !== 'bereit' || istLive(modell.paket)) return false;
  return (useSpracheZuText.getState().katalog?.pakete ?? []).some(
    (p) => p.fuer === 'schwach' && p.groesse < modell.paket.groesse && !zuLangsam.has(p.id),
  );
}

export async function kleineresModell(): Promise<void> {
  const { modell } = get();
  if (modell.art !== 'bereit') return;
  zuLangsam.add(modell.paket.id);
  schlange = [];
  set({ zuLangsam: null, modell: { art: 'offen' } });
  mithoerenAbgleichen();
  await modellBereitstellen();
}

export function trotzdemWeiter(): void {
  tempo = new Tempo();
  set({ zuLangsam: null });
}

/* ---------- Mithören und umwandeln ------------------------------------------- */

/** Wofür gesprochen wird – festgelegt, WÄHREND gesprochen wird. */
interface Zweck {
  /** In welches Protokoll es darf. */
  protokoll: string | null;
  untertitel: boolean;
  /** Darf der Server den Satz hören? */
  server: boolean;
  /** Welche Sprache (für den Text dazu). */
  sprache: string;
}

interface Auftrag extends Abschnitt, Zweck {
  rate: number;
}

let lauscher: Lauscher | null = null;
let lauscherSpur: MediaStreamTrack | null = null;
let oeffnet = false;
let segmente: Segmentierer | null = null;
let schlange: Auftrag[] = [];
let rechnet = false;
let luecke = false;
/** Wofür gerade gesprochen wird. Ändert es sich, beginnt ein neuer Abschnitt. */
let zweck: Zweck = { protokoll: null, untertitel: false, server: false, sprache: 'de' };

/**
 * Das Protokoll, in das ich JETZT hineinsprechen darf. Verlässt sich nicht
 * auf den, der es führt: Ist jemand im Anruf, der nicht zugestimmt hat, geht
 * von hier nichts hinaus, auch wenn die Meldung darüber noch unterwegs ist.
 */
function erlaubtesProtokoll(): string | null {
  const { protokoll: p, lage } = get();
  if (!p || !lage || p.status !== 'laeuft' || p.meineAntwort !== 'ja') return null;
  const ja = new Set(p.einverstanden);
  const alle = [ichId(), ...lage.personen.map((x) => x.userId)];
  return alle.includes(p.starter) && alle.every((wer) => ja.has(wer)) ? p.id : null;
}

/** Haben alle, die gerade da sind, auch dem Server zugestimmt? */
export function mitServer(s: Pick<MitschriftStand, 'protokoll' | 'lage'>): boolean {
  const { protokoll: p, lage } = s;
  if (!p?.server || !lage) return false;
  const ja = new Set(p.server);
  return [ichId(), ...lage.personen.map((x) => x.userId)].every((wer) => ja.has(wer));
}

/** Darf unser Server JETZT einen Satz von mir hören? Nur, wenn alle es wollen. */
function serverErlaubt(): boolean {
  if (!erlaubtesProtokoll() || !mitServer(get())) return false;
  return !(get().lage?.gruppe && gruppe.useGruppenanruf.getState().verschluesselt);
}

function abschnittBeginnen(): void {
  const { modell, lage } = get();
  if (!lauscher || modell.art !== 'bereit') return;
  if (!istLive(modell.paket)) {
    segmente = new Segmentierer(lauscher.rate);
    return;
  }
  const { code } = livePaketFuer([modell.paket], zweck.sprache) ?? { code: null };
  if (!code || !live) return;
  const chat = useChat.getState().conversations.find((c) => c.id === lage?.conversationId);
  live.schreiber.beginnen({
    sprache: code,
    // Wer im Anruf ist, wird vermutlich auch beim Namen genannt.
    namen: [chat?.title, ich().name, ...(lage?.personen ?? []).map((p) => p.name)]
      .filter(Boolean)
      .join(', ')
      .slice(0, 400),
    sparsam: geraeteKlasse() !== 'grafik',
    rate: lauscher.rate,
    behalten: zweck.server,
    zweck,
  });
}

/** Was bis hierher gesprochen wurde, gehört noch zum alten Zweck. */
function abschnittBeenden(): void {
  const rest = segmente?.abschliessen(Date.now());
  if (rest && lauscher) einreihen(rest, lauscher.rate);
  segmente = null;
  live?.schreiber.beenden();
}

function mithoerenAbgleichen(): void {
  const { lage, an, modell, serverSprachen: kann } = get();
  const sprache = meineSprache();
  const neu: Zweck = {
    protokoll: erlaubtesProtokoll(),
    untertitel: an,
    server: kann.includes(sprache) && serverErlaubt(),
    sprache,
  };
  const darf =
    !!lage && !lage.stumm && modell.art === 'bereit' && (neu.untertitel || !!neu.protokoll);
  const anders = (Object.keys(neu) as (keyof Zweck)[]).some((k) => neu[k] !== zweck[k]);
  if (!darf || anders) {
    abschnittBeenden();
    zweck = neu;
  }
  const spur = !darf
    ? null
    : lage.gruppe
      ? gruppe.mikrofonSpur()
      : (zuZweit.useAnruf.getState().lokal?.getAudioTracks()[0] ?? null);
  if (spur === lauscherSpur) {
    if (spur && anders) abschnittBeginnen();
    return;
  }
  abschnittBeenden();
  lauscher?.beenden();
  lauscher = null;
  lauscherSpur = spur;
  if (spur) void mikrofonOeffnen();
}

async function mikrofonOeffnen(): Promise<void> {
  if (oeffnet) return; // der laufende Versuch sieht am Ende selbst nach
  oeffnet = true;
  try {
    while (lauscherSpur && !lauscher) {
      const spur = lauscherSpur;
      const neu = await lauschen(spur, (ton) => {
        // Zwischen Abschalten und dem letzten Häppchen: nichts mehr annehmen.
        if (lauscherSpur !== spur || !lauscher) return;
        if (!segmente) live?.schreiber.einspeisen(ton, Date.now());
        else for (const a of segmente.einspeisen(ton, Date.now())) einreihen(a, lauscher.rate);
      });
      if (lauscherSpur !== spur) {
        neu.beenden();
        continue;
      }
      lauscher = neu;
      abschnittBeginnen();
    }
  } catch {
    lauscherSpur = null;
    set({
      an: false,
      fehler: tr('Dieser Browser lässt das Mikrofon hier nicht mitlesen – Untertitel gehen nicht.'),
    });
    senden({ t: 'untertitel', an: false });
  } finally {
    oeffnet = false;
  }
}

function einreihen(a: Abschnitt, rate: number): void {
  if (!zweck.protokoll && !zweck.untertitel) return;
  schlange.push({ ...a, rate, ...zweck });
  // Lieber eine ehrliche Lücke als immer weiter hinterher.
  if (schlange.length > SCHLANGE_HOECHSTENS) {
    schlange.shift();
    luecke = true;
    langsamMelden();
  }
  void abarbeiten();
}

function langsamMelden(): void {
  const { modell } = get();
  if (modell.art !== 'bereit') return;
  set({ zuLangsam: tempo.faktor ?? 1 });
}

async function abarbeiten(): Promise<void> {
  if (rechnet) return;
  rechnet = true;
  try {
    for (let a = schlange.shift(); a; a = schlange.shift()) {
      const { modell, sprache } = get();
      if (modell.art !== 'bereit' || istLive(modell.paket)) {
        schlange = [];
        return;
      }
      const ton = await auf16k(a.ton, a.rate);
      const fuerServer = a.server ? ton.slice() : null;
      const beginn = performance.now();
      // Die eingestellte Sprache gilt fest: Bei kurzen Sätzen rät das Modell.
      const plan = sprachePlanen({ sprache }, sprache, null);
      const ergebnis = await umwandeln(ton, modell.paket, { ...plan, einVersuch: true });
      tempo.messen(performance.now() - beginn, a.dauerS);
      set({ tempo: tempo.faktor });
      const wartet = schlange[0] ? Date.now() - schlange[0].beginn - schlange[0].dauerS * 1000 : 0;
      if (tempo.zuLangsam(wartet)) langsamMelden();
      ausgeben(a, a.beginn, ergebnis.text, ergebnis.sprache, uuidv7(), fuerServer);
    }
  } catch (fehler) {
    aufgeben(fehler);
  } finally {
    rechnet = false;
  }
}

/** Abgestürzt oder kein Speicher: ganz aufhören, statt es ewig zu versuchen. */
function aufgeben(fehler: unknown): void {
  schlange = [];
  set({
    an: false,
    modell: {
      art: 'geht-nicht',
      grund: fehler instanceof Error ? fehler.message : tr('Die Umwandlung hat nicht geklappt.'),
    },
  });
  senden({ t: 'untertitel', an: false });
  zustimmungMelden();
  mithoerenAbgleichen();
}

/** So oft geht höchstens eine Vorschau hinaus. */
const TEIL_MS = 400;
let teilGesendet = 0;
let teilWartet: { id: string; uhr: number } | null = null;

const sprachKuerzel = (s: string) => (/^[a-z]{2,3}$/.test(s) ? s : 'de');

/** Was ich gerade sage – nur für Untertitel, nie fürs Protokoll. */
function teilMelden(id: string, text: string, a: Zweck): void {
  if (teilWartet) window.clearTimeout(teilWartet.uhr);
  teilWartet = null;
  if (!a.untertitel || !get().an || !get().lage) return;
  const n = { t: 'teil' as const, id, text: kuerzen(text), sprache: sprachKuerzel(a.sprache) };
  zeigeTeil(ich(), n, true);
  const hinaus = () => {
    teilWartet = null;
    if (!get().an) return;
    teilGesendet = Date.now();
    senden(n);
  };
  const warten = n.text ? teilGesendet + TEIL_MS - Date.now() : 0;
  if (warten <= 0) hinaus();
  else teilWartet = { id, uhr: window.setTimeout(hinaus, warten) };
}

function ausgeben(
  a: Zweck,
  beginn: number,
  roh: string,
  sprache: string,
  id: string,
  ton: Float32Array | null,
): void {
  // Der fertige Satz überholt seine Vorschau.
  if (teilWartet?.id === id) {
    window.clearTimeout(teilWartet.uhr);
    teilWartet = null;
  }
  let text = kuerzen(roh);
  if (!text) return;
  if (luecke) text = `[…] ${text}`;
  // Beides noch einmal prüfen: Inzwischen kann ausgeschaltet, zurückgezogen
  // oder jemand dazugekommen sein.
  const anzeigen = a.untertitel && get().an;
  const protokoll = a.protokoll && a.protokoll === erlaubtesProtokoll() ? a.protokoll : null;
  if (!anzeigen && !protokoll) return;
  luecke = false;
  const n: TextNachricht = {
    t: 'text',
    id,
    text,
    sprache: sprachKuerzel(sprache),
    beginn: Math.round(beginn),
    protokoll,
    anzeigen,
  };
  if (anzeigen) zeigeZeile(ich(), n, true);
  const starter = get().protokoll?.starter;
  if (starter === ichId()) insProtokoll(ich(), n);
  // Ohne Untertitel geht der Satz nur an den, der das Protokoll führt.
  if (anzeigen) senden(n);
  else if (starter && starter !== ichId()) senden(n, starter);
  if (protokoll && a.server && ton) serverEinreihen({ id, protokoll, ton });
}

/* ---------- Genauer mit dem eigenen Server ------------------------------------ */

interface ServerAuftrag {
  id: string;
  protokoll: string;
  ton: Float32Array;
}

/** Mehr hebt das Gerät nicht auf; der eigene Text steht ja schon da. */
const SERVER_HOECHSTENS = 6;
const SERVER_PAUSE_MS = 60_000;
let serverSchlange: ServerAuftrag[] = [];
let serverLaeuft = false;
let serverRuht = 0;

/**
 * Der Satz steht schon im Protokoll; der Server versteht ihn genauer. Kommt
 * nichts zurück, bleibt es beim Text vom Gerät – es fehlt nie etwas.
 */
function serverEinreihen(a: ServerAuftrag): void {
  if (Date.now() < serverRuht) return;
  serverSchlange = [...serverSchlange, a].slice(-SERVER_HOECHSTENS);
  void serverAbarbeiten();
}

async function serverAbarbeiten(): Promise<void> {
  if (serverLaeuft) return;
  serverLaeuft = true;
  try {
    for (let a = serverSchlange.shift(); a; a = serverSchlange.shift()) {
      const { lage } = get();
      // Unmittelbar vor dem Senden noch einmal: Wollen es immer noch alle?
      if (!lage || !serverErlaubt() || erlaubtesProtokoll() !== a.protokoll) continue;
      const text = kuerzen(await serverSatz(lage.schluessel.split(':')[1], a.ton));
      if (!text) continue;
      const n = { t: 'besser' as const, id: a.id, text, protokoll: a.protokoll };
      const { protokoll: p, fuehrung } = get();
      if (fuehrung) besserEintragen(ichId(), n);
      else if (p?.id === a.protokoll && p.meineAntwort === 'ja') senden(n, p.starter);
    }
  } catch {
    // Überlastet oder nicht erreichbar: eine Weile in Ruhe lassen.
    serverSchlange = [];
    serverRuht = Date.now() + SERVER_PAUSE_MS;
  } finally {
    serverLaeuft = false;
  }
}

function besserEintragen(von: string, n: Extract<Nachricht, { t: 'besser' }>): void {
  const { fuehrung } = get();
  if (fuehrung?.id === n.protokoll) set({ fuehrung: verbessern(fuehrung, von, n.id, n.text) });
}

/** Kann der Server in diesem Anruf genauer mitschreiben? */
export async function serverPruefen(): Promise<void> {
  const { lage } = get();
  if (!lage) return;
  const [sprachen, kurzHoechstens] = await Promise.all([
    serverSprachen(lage.schluessel.split(':')[1]),
    zusammenfassenHoechstens(),
    lage.conversationId ? standLaden(lage.conversationId).catch(() => null) : null,
  ]);
  if (get().lage?.schluessel !== lage.schluessel) return;
  set({ serverSprachen: sprachen, kurzHoechstens });
  mithoerenAbgleichen();
}

/** Nie, wo der Text verschlüsselt ist: Der Server soll ihn dort nicht sehen. */
export function kurzMoeglich(s: Pick<MitschriftStand, 'lage' | 'kurzHoechstens'>): boolean {
  if (!s.lage || s.kurzHoechstens === 0) return false;
  if (s.lage.gruppe && gruppe.useGruppenanruf.getState().verschluesselt) return false;
  // Unbekannt zählt als verschlüsselt; `serverPruefen` lädt den Stand vorher.
  return !!s.lage.conversationId && standImSpeicher(s.lage.conversationId)?.an === false;
}

/* ---------- Protokoll: führen ------------------------------------------------ */

function sichtSetzen(p: Protokoll): void {
  set({
    fuehrung: p,
    protokoll: get().lage
      ? {
          id: p.id,
          starter: p.starter,
          starterName: ich().name,
          status: p.status,
          lief: p.lief,
          einverstanden: Object.keys(p.zustimmungen),
          server: p.mitServer && Object.keys(p.mitServer),
          kurz: p.kurz,
          meineAntwort: 'ja',
        }
      : null,
  });
  mithoerenAbgleichen();
}

function protokollMelden(an?: string): void {
  const { fuehrung: p } = get();
  if (!p) return;
  senden(
    {
      t: 'protokoll',
      id: p.id,
      status: p.status,
      einverstanden: Object.keys(p.zustimmungen),
      server: p.mitServer && Object.keys(p.mitServer),
      kurz: p.kurz,
    },
    an,
  );
}

/** Neuen Stand übernehmen und, wenn sich etwas geändert hat, allen sagen. */
function fuehren(neu: Protokoll): void {
  const alt = get().fuehrung;
  if (alt === neu) return;
  sichtSetzen(neu);
  if (
    alt?.status !== neu.status ||
    Object.keys(alt?.zustimmungen ?? {}).join() !== Object.keys(neu.zustimmungen).join() ||
    Object.keys(alt?.mitServer ?? {}).join() !== Object.keys(neu.mitServer ?? {}).join()
  ) {
    protokollMelden();
  }
}

/** `mitServer`: Ich möchte (und stimme zu), dass unser Server genauer mitschreibt. */
export function protokollStarten(mitServer = false): void {
  const { lage, fuehrung, protokoll } = get();
  if (!lage?.conversationId || lage.gast || fuehrung) return;
  if (protokoll && protokoll.status !== 'beendet') return;
  set({ beiseite: false });
  fuehren(
    beginnen(uuidv7(), ich(), get().modell.art !== 'bereit', lage.conversationId, Date.now(), {
      server: mitServer,
      kurz: kurzMoeglich(get()),
    }),
  );
  void modellBereitstellen();
}

function fuehrungBeenden(grund: string | null): void {
  const { fuehrung } = get();
  if (!fuehrung || fuehrung.status === 'beendet') return;
  fuehren(beenden(fuehrung, grund, Date.now()));
  if (fuehrung.zeilen.length > 0) set({ beiseite: false, blattOffen: false });
  else {
    protokollVerwerfen();
    toast(grund ?? tr('Protokoll beendet – es wurde nichts mitgeschrieben.'), 'info');
  }
}

/** Beenden: der Entwurf geht auf. */
export function protokollBeenden(): void {
  // Der letzte Satz läuft vielleicht noch: Was bis jetzt nicht da ist, fehlt.
  fuehrungBeenden(null);
}

/** Der Entwurf verschwindet, ohne dass er je irgendwo ankam. */
export function protokollVerwerfen(): void {
  const { fuehrung } = get();
  if (!fuehrung) return;
  zusammenfassenAbbrechen();
  senden({
    t: 'protokoll',
    id: fuehrung.id,
    status: 'erledigt',
    einverstanden: [],
    server: null,
    kurz: false,
  });
  set({ fuehrung: null, protokoll: null });
  mithoerenAbgleichen();
}

export function zeileAendern(id: string, text: string): void {
  set((s) =>
    s.fuehrung
      ? {
          fuehrung: {
            ...s.fuehrung,
            zeilen: s.fuehrung.zeilen.map((z) =>
              z.id === id ? { ...z, text, geaendert: true } : z,
            ),
          },
        }
      : {},
  );
}

export function zeileLoeschen(id: string): void {
  set((s) =>
    s.fuehrung
      ? { fuehrung: { ...s.fuehrung, zeilen: s.fuehrung.zeilen.filter((z) => z.id !== id) } }
      : {},
  );
}

/* ---------- Zusammenfassen (Versuch) ------------------------------------------ */

let kurzLauf: AbortController | null = null;

export function zusammenfassungAendern(text: string | null): void {
  set((s) => (s.fuehrung ? { fuehrung: { ...s.fuehrung, zusammenfassung: text } } : {}));
}

/** Rechnet minutenlang auf dem Server; der Entwurf bleibt derweil bedienbar. */
export async function entwurfZusammenfassen(): Promise<void> {
  const { fuehrung: p } = get();
  if (!p?.kurz || p.status !== 'beendet' || kurzLauf) return;
  const lauf = new AbortController();
  kurzLauf = lauf;
  set({ kurzLaeuft: true });
  try {
    const hoechstens = await zusammenfassenHoechstens();
    if (hoechstens > 0 && alsText(p).length > hoechstens)
      throw new Error(tr('Dieses Protokoll ist zu lang zum Zusammenfassen.'));
    const text = await zusammenfassen(p, lauf.signal);
    if (get().fuehrung?.id === p.id) zusammenfassungAendern(text);
  } catch (fehler) {
    if (!lauf.signal.aborted)
      toast(
        fehler instanceof Error ? fehler.message : tr('Das Zusammenfassen hat nicht geklappt.'),
        'error',
      );
  } finally {
    if (kurzLauf === lauf) zusammenfassenAbbrechen();
  }
}

export function zusammenfassenAbbrechen(): void {
  kurzLauf?.abort();
  kurzLauf = null;
  set({ kurzLaeuft: false });
}

/** „In den Chat stellen“: über den gewöhnlichen Weg jeder Nachricht. */
export async function protokollInDenChat(): Promise<void> {
  const { fuehrung } = get();
  if (!fuehrung || fuehrung.status !== 'beendet') return;
  zusammenfassenAbbrechen();
  const teile = alsNachrichten(fuehrung, LIMITS.messageBodyMax);
  // Ab hier gilt es als gestellt – ein zweiter Tipp darf nicht doppeln.
  set({ fuehrung: null });
  let gestellt = 0;
  try {
    for (const body of teile) {
      await useChat.getState().sendMessage(fuehrung.conversationId, { body, eigenstaendig: true });
      gestellt += 1;
    }
  } catch (fehler) {
    if (gestellt === 0) set({ fuehrung });
    toast(
      fehler instanceof Error ? fehler.message : tr('Das Protokoll ließ sich nicht senden.'),
      'error',
    );
    return;
  }
  senden({
    t: 'protokoll',
    id: fuehrung.id,
    status: 'erledigt',
    einverstanden: [],
    server: null,
    kurz: false,
  });
  set({ protokoll: null });
  toast(tr('Das Protokoll steht im Chat.'), 'success');
}

function insProtokoll(person: Person, n: TextNachricht): void {
  const { fuehrung } = get();
  if (!fuehrung) return;
  const neu = aufnehmen(
    fuehrung,
    {
      id: n.id,
      von: person.userId,
      name: person.name,
      text: n.text,
      zeit: zeitAngleichen(n.beginn, Date.now()),
    },
    n.protokoll,
  );
  if (neu !== fuehrung) set({ fuehrung: neu });
}

/* ---------- Protokoll: dabei sein -------------------------------------------- */

/** Wozu ich in DIESEM Anruf schon Ja gesagt habe – nach einem Netzabriss gilt es weiter. */
const zugestimmt = new Map<string, { server: boolean }>();
/**
 * Mein Nein bzw. mein Rückzug je Protokoll. Meldet sich eines davon trotzdem
 * noch einmal, ging die Absage verloren – dann geht sie noch einmal hinaus.
 */
const absagen = new Map<string, Nachricht>();

function absageSchicken(p: ProtokollSicht, n: Nachricht): void {
  zugestimmt.delete(p.id);
  absagen.set(p.id, n);
  senden(n, p.starter);
}

function protokollLage(lage: Lage): void {
  const { fuehrung, protokoll } = get();
  if (fuehrung && fuehrung.status !== 'beendet') {
    const neu = anwesend(fuehrung, lage.personen, Date.now());
    if (fuehrung.status === 'laeuft' && neu.status === 'wartet' && lage.personen.length > 0) {
      toast(tr('Das Protokoll ruht, bis alle im Anruf zugestimmt haben.'), 'info');
    }
    fuehren(neu);
  } else if (protokoll && protokoll.starter !== ichId()) {
    // Wer es führt, ist weg – dann führt es niemand mehr.
    if (!lage.personen.some((p) => p.userId === protokoll.starter)) set({ protokoll: null });
  }
}

/** Mein Ja (noch einmal) schicken – samt der Angabe, ob mein Gerät mitschreibt. */
function zustimmungMelden(): void {
  const { protokoll: p, modell, fuehrung } = get();
  if (!p || p.meineAntwort !== 'ja' || p.status === 'beendet') return;
  const ohneText = modell.art !== 'bereit';
  if (fuehrung) {
    if (fuehrung.status === 'beendet') return;
    const { userId, name } = ich();
    set({
      fuehrung: {
        ...fuehrung,
        beteiligte: { ...fuehrung.beteiligte, [userId]: { name, ohneText } },
      },
    });
  } else {
    const server = zugestimmt.get(p.id)?.server ?? false;
    senden({ t: 'protokoll-ja', id: p.id, ohneText, server, kurz: p.kurz }, p.starter);
  }
}

/** `mitServer`: Mein Ja gilt auch dafür, dass unser Server meine Sätze hört. */
export function protokollAntworten(ja: boolean, mitServer = false): void {
  const { protokoll: p } = get();
  if (!p || p.status === 'beendet') return;
  if (ja) {
    zugestimmt.set(p.id, { server: mitServer });
    if (mitServer) void serverPruefen();
    set({ protokoll: { ...p, meineAntwort: 'ja' } });
    zustimmungMelden();
    void bereitstellenOderZeigen();
  } else {
    set({ protokoll: null });
    absageSchicken(p, { t: 'protokoll-nein', id: p.id });
  }
  mithoerenAbgleichen();
}

/** Zustimmung zurückziehen: Es ist für alle vorbei. Auch nach dem Ende möglich. */
export function protokollZurueckziehen(loeschen: boolean): void {
  const { protokoll: p, fuehrung } = get();
  if (!p || fuehrung) return;
  set({
    // Bis zur Bestätigung (`protokoll-geloescht`) bleibt es sichtbar.
    protokoll: {
      ...p,
      status: 'beendet',
      einverstanden: [],
      meineAntwort: loeschen ? 'nein' : 'ja',
    },
  });
  absageSchicken(p, { t: 'protokoll-zurueck', id: p.id, loeschen });
  mithoerenAbgleichen();
}

function protokollEmpfangen(person: Person, n: Nachricht): void {
  if (n.t === 'protokoll') return protokollStandEmpfangen(person, n);
  if (n.t === 'protokoll-geloescht') {
    if (get().protokoll?.id !== n.id || get().protokoll?.starter !== person.userId) return;
    set({ protokoll: null });
    toast(tr('Deine Zeilen sind aus dem Entwurf gelöscht.'), 'success');
    return;
  }
  if (n.t !== 'protokoll-ja' && n.t !== 'protokoll-nein' && n.t !== 'protokoll-zurueck') return;
  const { fuehrung, lage } = get();
  if (!fuehrung || fuehrung.id !== n.id || !lage) return;
  if (n.t === 'protokoll-ja') {
    fuehren(
      zustimmen(fuehrung, person, n.ohneText, lage.personen, Date.now(), {
        server: n.server,
        kurz: n.kurz,
      }),
    );
    return;
  }
  if (n.t === 'protokoll-zurueck' && n.loeschen) {
    // Erst löschen, dann beenden: Der Entwurf geht ohne diese Zeilen auf.
    set({ fuehrung: zeilenLoeschen(fuehrung, person.userId) });
    senden({ t: 'protokoll-geloescht', id: fuehrung.id }, person.userId);
    if (fuehrung.status === 'beendet') {
      toast(tr('{name} hat die eigenen Zeilen löschen lassen.', { name: person.name }), 'info');
    }
  }
  fuehrungBeenden(
    n.t === 'protokoll-nein'
      ? tr('Kein Protokoll: Nicht alle im Anruf sind einverstanden.')
      : n.loeschen
        ? tr('{name} hat die Zustimmung zurückgezogen; die eigenen Zeilen sind gelöscht.', {
            name: person.name,
          })
        : tr('{name} hat die Zustimmung zurückgezogen.', { name: person.name }),
  );
}

function protokollStandEmpfangen(person: Person, n: Extract<Nachricht, { t: 'protokoll' }>): void {
  const { protokoll: alt, fuehrung } = get();
  if (fuehrung && fuehrung.status !== 'beendet') {
    // Zwei haben gleichzeitig begonnen: Das ältere gilt.
    if (n.status !== 'wartet' || fuehrung.zeilen.length > 0 || n.id > fuehrung.id) return;
    senden({
      t: 'protokoll',
      id: fuehrung.id,
      status: 'erledigt',
      einverstanden: [],
      server: null,
      kurz: false,
    });
    set({ fuehrung: null, protokoll: null });
  } else if (alt && alt.starter !== person.userId && alt.status !== 'beendet') return;

  if (n.status === 'erledigt') {
    if (alt?.id === n.id) set({ protokoll: null });
    mithoerenAbgleichen();
    return;
  }
  const gleiches = alt?.id === n.id ? alt : null;
  if (n.status === 'beendet') {
    // Zu Ende: nur wer dabei war, kann noch Zeilen löschen lassen.
    if (!gleiches) return;
    set({
      protokoll:
        gleiches.meineAntwort === 'offen'
          ? null
          : { ...gleiches, status: 'beendet', einverstanden: [] },
    });
    if (gleiches.status !== 'beendet') {
      toast(tr('Das Protokoll ist beendet – es wird nichts mehr mitgeschrieben.'), 'info');
    }
    mithoerenAbgleichen();
    return;
  }
  const absage = absagen.get(n.id);
  if (absage) {
    senden(absage, person.userId);
    return;
  }
  const meineAntwort = zugestimmt.has(n.id) ? 'ja' : 'offen';
  if (!gleiches) set({ beiseite: false });
  set({
    protokoll: {
      id: n.id,
      starter: person.userId,
      starterName: person.name,
      status: n.status,
      lief: n.status === 'laeuft' || (gleiches?.lief ?? false),
      einverstanden: n.einverstanden,
      server: n.server,
      kurz: n.kurz,
      meineAntwort,
    },
  });
  // Schon zugestimmt, aber dort nicht (mehr) bekannt: noch einmal sagen.
  if (meineAntwort === 'ja' && !n.einverstanden.includes(ichId())) zustimmungMelden();
  mithoerenAbgleichen();
}

/* ---------- Oberfläche ------------------------------------------------------- */

export function blattZeigen(blattOffen: boolean): void {
  set({ blattOffen });
}
export function fensterBeiseite(beiseite: boolean): void {
  set({ beiseite });
}
export function untertitelZeigen(zeigen: boolean): void {
  set({ zeigen });
}

/** Einmal beim Start der App. */
export function verdrahten(): () => void {
  gruppe.setzeDatenEmpfaenger(empfangen);
  zuZweit.setzeDatenEmpfaenger((text) => {
    const { gegenueber } = zuZweit.useAnruf.getState();
    if (gegenueber && get().lage?.gruppe === false) empfangen(gegenueber, text);
  });
  const weg = [
    gruppe.useGruppenanruf.subscribe(lageAbgleichen),
    // Auch ohne neue Lage kann die Mikrofonspur eine andere sein.
    gruppe.useGruppenanruf.subscribe(() => get().lage && mithoerenAbgleichen()),
    zuZweit.useAnruf.subscribe(lageAbgleichen),
    // Ein Entwurf gehört dem Konto, das ihn begonnen hat.
    useSession.subscribe((jetzt, vorher) => {
      if (jetzt.user?.id !== vorher.user?.id) set({ fuehrung: null, protokoll: null });
    }),
  ];
  const warnen = (e: BeforeUnloadEvent) => {
    if (get().fuehrung?.zeilen.length) e.preventDefault();
  };
  window.addEventListener('beforeunload', warnen);
  return () => {
    weg.forEach((f) => f());
    window.removeEventListener('beforeunload', warnen);
    gruppe.setzeDatenEmpfaenger(null);
    zuZweit.setzeDatenEmpfaenger(null);
  };
}
