/**
 * Vorlesen: Was gerade gelesen wird, und die Steuerung dazu.
 *
 * Gesprochen wird Satz für Satz auf dem Gerät; der nächste Satz rechnet schon,
 * während der jetzige klingt. Alles läuft über EIN Audio-Element: Safari
 * erlaubt nach einer Berührung nur diesem das Weiterspielen.
 */
import { create } from 'zustand';
import { claimPlayback, releasePlayback } from '../../modules/media/helpers.js';
import { toast } from '../../state/ui.js';
import { appName } from '../instanz.js';
import { sprache as appSprache, tr } from '../sprache.js';
import { katalogLaden, useSpracheZuText } from '../spracheZuText.js';
import type { Stimme } from '../spracheZuText/ablage.js';
import { sprachName } from '../uebersetzen.js';
import { spracheErkennen } from '../uebersetzen/spracherkennung.js';
import { wav } from './kennungen.js';
import { saetze } from './text.js';
import type { Antwort, Auftrag } from './vorlesen.worker.js';

export interface Teil {
  text: string;
  /** Steht der Text auf der Seite, wird er beim Lesen hervorgehoben. */
  bereich?: Range;
}

interface Satz {
  text: string;
  sprache: string;
  teil: number;
  /** Danach etwas länger still: Es beginnt ein neuer Absatz. */
  absatz: boolean;
}

export interface Einstellung {
  /** Welche Stimme je Sprache – sonst die erste, die auf dem Gerät ist. */
  stimmen: Record<string, string>;
  tempo: number;
  /** 🔊 oben auf jeder Seite; `null`: sobald einmal vorgelesen wurde. */
  knopf: boolean | null;
}

interface Stand {
  titel: string | null;
  satz: string;
  spielt: boolean;
  /** Der nächste Satz ist noch nicht fertig gerechnet. */
  rechnet: boolean;
  /** Für diese Sprachen fehlt eine Stimme; das Blatt dazu ist offen. */
  fehlt: { sprachen: string[]; teile: Teil[]; titel: string } | null;
  einstellung: Einstellung;
}

const KEY = 'initiative.vorlesen';
const VORGABE: Einstellung = { stimmen: {}, tempo: 1, knopf: null };
export const TEMPI = [1, 1.25, 1.5, 1.75, 0.75];
/** So lange bleibt die Stimme danach noch im Arbeitsspeicher. */
const BEHALTEN_MS = 60_000;
/** So viele Sätze werden im Voraus gerechnet. */
const VORAUS = 2;

function lesen(): Einstellung {
  try {
    const roh = localStorage.getItem(KEY);
    return roh ? { ...VORGABE, ...(JSON.parse(roh) as Partial<Einstellung>) } : VORGABE;
  } catch {
    return VORGABE;
  }
}

export const useVorlesen = create<Stand>(() => ({
  titel: null,
  satz: '',
  spielt: false,
  rechnet: false,
  fehlt: null,
  einstellung: lesen(),
}));

export function vorleseEinstellung(teil: Partial<Einstellung>): void {
  const einstellung = { ...useVorlesen.getState().einstellung, ...teil };
  try {
    localStorage.setItem(KEY, JSON.stringify(einstellung));
  } catch {
    /* gilt dann bis zum Schliessen */
  }
  useVorlesen.setState({ einstellung });
  if (ton) ton.playbackRate = einstellung.tempo;
}

/* ---------- Welche Stimme ---------- */

const stimmenListe = () => useSpracheZuText.getState().katalog?.stimmen ?? [];

export function stimmeFuer(sprache: string): Stimme | null {
  const { installiert } = useSpracheZuText.getState();
  const da = stimmenListe().filter((s) => s.sprache === sprache && installiert.has(s.id));
  const gewaehlt = useVorlesen.getState().einstellung.stimmen[sprache];
  return da.find((s) => s.id === gewaehlt) ?? da[0] ?? null;
}

/** Eine Stimme des Geräts – nur eine, die ohne fremden Server spricht. */
function geraeteStimme(sprache: string): SpeechSynthesisVoice | null {
  if (typeof speechSynthesis === 'undefined') return null;
  return (
    speechSynthesis
      .getVoices()
      .find((v) => v.localService && v.lang.toLowerCase().split(/[-_]/)[0] === sprache) ?? null
  );
}

/** Die Sprache eines Textes; bei Kurzem und Unklarem die der App. */
export function textSprache(text: string): string {
  const erkannt = spracheErkennen(text);
  if (!erkannt) return appSprache();
  if (erkannt.sicher || stimmeFuer(erkannt.code)) return erkannt.code;
  return appSprache();
}

/* ---------- Rechnen ---------- */

let arbeiter: Worker | null = null;
let aufraeumen: number | undefined;
let auftragNr = 0;
const wartende = new Map<number, (a: Antwort) => void>();

function rechnen(stimme: Stimme, text: string): Promise<{ ton: Float32Array; rate: number }> {
  window.clearTimeout(aufraeumen);
  if (!arbeiter) {
    arbeiter = new Worker(new URL('./vorlesen.worker.ts', import.meta.url), { type: 'module' });
    arbeiter.onmessage = ({ data }: MessageEvent<Antwort>) => {
      wartende.get(data.nr)?.(data);
      wartende.delete(data.nr);
    };
    arbeiter.onerror = (e) => {
      for (const [nr, melden] of wartende) melden({ nr, fehler: e.message });
      arbeiterBeenden();
    };
  }
  const nr = ++auftragNr;
  return new Promise((ja, nein) => {
    wartende.set(nr, (a) => ('fehler' in a ? nein(new Error(a.fehler)) : ja(a)));
    arbeiter!.postMessage({ nr, stimme, text } satisfies Auftrag);
  });
}

function arbeiterBeenden(): void {
  arbeiter?.terminate();
  arbeiter = null;
  wartende.clear();
}

/* ---------- Abspielen ---------- */

let ton: HTMLAudioElement | null = null;
let plan: { saetze: Satz[]; teile: Teil[] } = { saetze: [], teile: [] };
let stelle = 0;
/** Jeder Sprung beginnt einen neuen Lauf; der alte hört von selbst auf. */
let lauf = 0;
let angehalten = false;
let fertige = new Map<number, Promise<string>>();

const STILLE = () =>
  URL.createObjectURL(new Blob([wav(new Float32Array(800), 8000)], { type: 'audio/wav' }));

function element(): HTMLAudioElement {
  if (ton) return ton;
  ton = new Audio();
  ton.addEventListener('pause', () => {
    // Auch von aussen: ein Anruf, eine Sprachnachricht, der Sperrbildschirm.
    if (ton && !ton.ended && useVorlesen.getState().titel && !laedtNeu) {
      angehalten = true;
      useVorlesen.setState({ spielt: false });
    }
  });
  ton.addEventListener('play', () => {
    if (!useVorlesen.getState().titel) return;
    angehalten = false;
    useVorlesen.setState({ spielt: true });
  });
  return ton;
}
let laedtNeu = false;

function vorrat(nr: number): Promise<string> | null {
  const satz = plan.saetze[nr];
  const stimme = satz && stimmeFuer(satz.sprache);
  if (!satz || !stimme) return null;
  let da = fertige.get(nr);
  if (!da) {
    da = rechnen(stimme, satz.text).then(({ ton: t, rate }) =>
      URL.createObjectURL(
        new Blob([wav(t, rate, satz.absatz ? 0.45 : 0.12)], { type: 'audio/wav' }),
      ),
    );
    da.catch(() => undefined);
    fertige.set(nr, da);
  }
  return da;
}

function wegwerfen(behalten: (nr: number) => boolean): void {
  for (const [nr, url] of fertige) {
    if (behalten(nr)) continue;
    fertige.delete(nr);
    void url.then(URL.revokeObjectURL, () => undefined);
  }
}

function hervorheben(teil: Teil | undefined): void {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  if (!teil?.bereich) {
    CSS.highlights.delete('vorlesen');
    return;
  }
  CSS.highlights.set('vorlesen', new Highlight(teil.bereich));
  teil.bereich.startContainer.parentElement?.scrollIntoView({
    block: 'nearest',
    behavior: 'smooth',
  });
}

function sprechenMitGeraet(satz: Satz, stimme: SpeechSynthesisVoice): Promise<void> {
  return new Promise((ja, nein) => {
    const u = new SpeechSynthesisUtterance(satz.text);
    u.voice = stimme;
    u.lang = stimme.lang;
    u.rate = useVorlesen.getState().einstellung.tempo;
    u.onend = () => ja();
    u.onerror = (e) =>
      e.error === 'canceled' || e.error === 'interrupted' ? ja() : nein(new Error(e.error));
    speechSynthesis.speak(u);
  });
}

async function spielen(ab: number): Promise<void> {
  const meiner = ++lauf;
  const el = element();
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  let teilJetzt = -1;
  try {
    for (stelle = ab; stelle < plan.saetze.length; stelle += 1) {
      const satz = plan.saetze[stelle]!;
      wegwerfen((nr) => nr >= stelle && nr <= stelle + VORAUS);
      useVorlesen.setState({ satz: satz.text });
      if (satz.teil !== teilJetzt) hervorheben(plan.teile[(teilJetzt = satz.teil)]);
      const url = vorrat(stelle);
      for (let v = 1; v <= VORAUS; v += 1) vorrat(stelle + v);
      if (!url) {
        const stimme = geraeteStimme(satz.sprache);
        if (!stimme) continue;
        useVorlesen.setState({ spielt: true, rechnet: false });
        await sprechenMitGeraet(satz, stimme);
        if (meiner !== lauf) return;
        continue;
      }
      useVorlesen.setState({ rechnet: true });
      const quelle = await url;
      if (meiner !== lauf) return;
      useVorlesen.setState({ rechnet: false });
      laedtNeu = true;
      el.src = quelle;
      el.playbackRate = useVorlesen.getState().einstellung.tempo;
      laedtNeu = false;
      const zuEnde = new Promise<void>((ja, nein) => {
        el.onended = () => ja();
        el.onerror = () => nein(new Error('Ton'));
      });
      if (!angehalten) {
        claimPlayback(el);
        await el.play().catch(() => {
          // Der Browser will erst eine Berührung: ▶ in der Leiste genügt.
          if (meiner !== lauf) return;
          angehalten = true;
          useVorlesen.setState({ spielt: false });
        });
      }
      await zuEnde;
      if (meiner !== lauf) return;
    }
    stoppen();
  } catch (fehler) {
    if (meiner !== lauf) return;
    stoppen();
    console.warn('Vorlesen:', fehler);
    toast(tr('Vorlesen hat nicht geklappt. Bitte noch einmal versuchen.'), 'error');
  }
}

function sperrbildschirm(titel: string): void {
  const s = navigator.mediaSession;
  if (!s || typeof MediaMetadata === 'undefined') return;
  s.metadata = new MediaMetadata({ title: titel, artist: appName() });
  const tun: [MediaSessionAction, () => void][] = [
    ['play', umschalten],
    ['pause', umschalten],
    ['stop', stoppen],
    ['previoustrack', () => springen(-1)],
    ['nexttrack', () => springen(1)],
  ];
  for (const [was, wie] of tun) {
    try {
      s.setActionHandler(was, wie);
    } catch {
      /* gibt es hier nicht */
    }
  }
}

/** Im Antippen aufrufen, wenn der Text erst noch geholt wird: Danach darf Safari sprechen. */
export function tonFreigeben(): void {
  const el = element();
  el.src = STILLE();
  void el.play().catch(() => undefined);
}

/** Liest vor. Aus einem Antippen heraus aufrufen – sonst bleibt Safari stumm. */
export async function vorlesen(
  teile: Teil[],
  titel: string,
  wahl: { ohneFehlende?: boolean } = {},
): Promise<void> {
  if (useVorlesen.getState().titel) stoppen();
  tonFreigeben();
  await katalogLaden().catch(() => undefined);

  const liste: Satz[] = [];
  const fehlend = new Set<string>();
  const unmoeglich = new Set<string>();
  const katalog = stimmenListe();
  const ersatz = [appSprache(), 'de', 'en', ...katalog.map((s) => s.sprache)].find((s) =>
    stimmeFuer(s),
  );
  // Ein englischer Halbsatz auf einer deutschen Seite soll keine zweite Stimme
  // verlangen: Was zu kurz kommt, spricht die Stimme der Hauptsprache mit.
  const sprachen = teile.map((teil) => textSprache(teil.text));
  const mass = new Map<string, number>();
  teile.forEach((teil, nr) =>
    mass.set(sprachen[nr]!, (mass.get(sprachen[nr]!) ?? 0) + teil.text.length),
  );
  const [haupt, menge] = [...mass].sort((a, b) => b[1] - a[1])[0] ?? [appSprache(), 0];
  teile.forEach((teil, nr) => {
    let sprache = sprachen[nr]!;
    if (!stimmeFuer(sprache) && mass.get(sprache)! < menge / 4) sprache = haupt;
    if (!stimmeFuer(sprache)) {
      if (katalog.some((s) => s.sprache === sprache)) {
        if (wahl.ohneFehlende && ersatz) sprache = ersatz;
        else fehlend.add(sprache);
      } else if (!geraeteStimme(sprache)) {
        unmoeglich.add(sprache);
        return;
      }
    }
    const s = saetze(teil.text, sprache);
    s.forEach((text, i) =>
      liste.push({ text, sprache, teil: nr, absatz: i === s.length - 1 && teile.length > 1 }),
    );
  });
  if (fehlend.size > 0) {
    useVorlesen.setState({ fehlt: { sprachen: [...fehlend], teile, titel } });
    return;
  }
  if (liste.length === 0) {
    toast(
      unmoeglich.size > 0
        ? tr('Für {sprache} gibt es noch keine freie Stimme.', {
            sprache: [...unmoeglich].map((s) => sprachName(s)).join(', '),
          })
        : tr('Hier steht nichts zum Vorlesen.'),
      'info',
    );
    return;
  }
  plan = { saetze: liste, teile };
  angehalten = false;
  if (useVorlesen.getState().einstellung.knopf === null) vorleseEinstellung({ knopf: true });
  useVorlesen.setState({ titel, spielt: true, satz: '' });
  sperrbildschirm(titel);
  void spielen(0);
}

export function umschalten(): void {
  const { titel, spielt } = useVorlesen.getState();
  if (!titel) return;
  const satz = plan.saetze[stelle];
  // Stimmen des Geräts lassen sich nicht überall anhalten: Satz von vorn.
  if (satz && !stimmeFuer(satz.sprache)) {
    if (spielt) {
      lauf += 1;
      speechSynthesis.cancel();
      useVorlesen.setState({ spielt: false });
    } else void spielen(stelle);
    return;
  }
  if (spielt) {
    angehalten = true;
    useVorlesen.setState({ spielt: false });
    ton?.pause();
    return;
  }
  angehalten = false;
  useVorlesen.setState({ spielt: true });
  if (!ton) return;
  claimPlayback(ton);
  // Rechnet der Satz noch, spielt ihn der Lauf ab, sobald er fertig ist.
  if (!useVorlesen.getState().rechnet) void ton.play().catch(() => undefined);
}

/** Einen Satz zurück oder vor. */
export function springen(schritt: number): void {
  if (!useVorlesen.getState().titel) return;
  const ziel = Math.max(0, stelle + schritt);
  if (ziel >= plan.saetze.length) {
    stoppen();
    return;
  }
  angehalten = false;
  useVorlesen.setState({ spielt: true });
  void spielen(ziel);
}

export function tempoWechseln(): void {
  const jetzt = TEMPI.indexOf(useVorlesen.getState().einstellung.tempo);
  vorleseEinstellung({ tempo: TEMPI[(jetzt + 1) % TEMPI.length]! });
}

export function stoppen(): void {
  lauf += 1;
  useVorlesen.setState({ titel: null, satz: '', spielt: false, rechnet: false });
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  if (ton) {
    ton.pause();
    ton.removeAttribute('src');
    releasePlayback(ton);
  }
  hervorheben(undefined);
  wegwerfen(() => false);
  // Was noch rechnet, braucht niemand mehr – die Stimme gleich aber vielleicht.
  if (wartende.size > 1) arbeiterBeenden();
  window.clearTimeout(aufraeumen);
  aufraeumen = window.setTimeout(arbeiterBeenden, BEHALTEN_MS);
  if (typeof navigator !== 'undefined' && navigator.mediaSession) {
    navigator.mediaSession.metadata = null;
  }
  plan = { saetze: [], teile: [] };
  fertige = new Map();
}

export const spracheAnzeigen = (code: string) => sprachName(code) || code;
