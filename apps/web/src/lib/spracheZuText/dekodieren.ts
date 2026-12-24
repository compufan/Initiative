import { tr } from '../sprache.js';

/**
 * Der Dekoder-Ablauf von Whisper, ohne das Modell selbst.
 *
 * Das Modell steckt hinter {@link Dekoder} (im Worker: ONNX mit
 * Zwischenspeicher, in den Tests: ein Doppelgänger). Hier steht, WAS
 * gefragt wird – nach dem Vorbild von OpenAIs `whisper/decoding.py`:
 *
 * - Sprache erkennen (ein Schritt nur mit `<|startoftranscript|>`).
 * - Token für Token, mit den Unterdrückungen aus `generation_config.json`,
 *   und MIT Zeitmarken (`<|0.00|>` … `<|30.00|>`). Die braucht es für lange
 *   Nachrichten: Ein 30-s-Fenster endet selten an einer Satzgrenze. Mit den
 *   Zeitmarken weiss der Lauf, wo der letzte vollständige Abschnitt endet,
 *   und setzt das nächste Fenster genau dort an (`lauf.ts`) – kein Wort fällt
 *   an der Grenze heraus, keins kommt doppelt.
 * - Eine Bremse gegen die bekannten Wiederholungsschleifen („Danke. Danke.
 *   Danke. …“) und, wenn ein Fenster unsicher oder schleifig gerät, ein
 *   zweiter Versuch mit etwas Zufall (Temperatur) – wie bei Whisper selbst.
 *
 * Whisper Large v3 (und Turbo) kennt eine Sprache mehr (Kantonesisch). Dadurch
 * rücken alle Sondertokens hinter den Sprachen um eins nach hinten; deshalb
 * gehen die Nummern hier immer über {@link Tokens}.
 */

/** Die 99 Sprachen in Whispers Reihenfolge; Token = 50259 + Stelle. */
export const WHISPER_SPRACHEN = [
  'en', 'zh', 'de', 'es', 'ru', 'ko', 'fr', 'ja', 'pt', 'tr', 'pl', 'ca', 'nl', 'ar', 'sv',
  'it', 'id', 'hi', 'fi', 'vi', 'he', 'uk', 'el', 'ms', 'cs', 'ro', 'da', 'hu', 'ta', 'no',
  'th', 'ur', 'hr', 'bg', 'lt', 'la', 'mi', 'ml', 'cy', 'sk', 'te', 'fa', 'lv', 'bn', 'sr',
  'az', 'sl', 'kn', 'et', 'mk', 'br', 'eu', 'is', 'hy', 'ne', 'mn', 'bs', 'kk', 'sq', 'sw',
  'gl', 'mr', 'pa', 'si', 'km', 'sn', 'yo', 'so', 'af', 'oc', 'ka', 'be', 'tg', 'sd', 'gu',
  'am', 'yi', 'lo', 'uz', 'fo', 'ht', 'ps', 'tk', 'nn', 'mt', 'sa', 'lb', 'my', 'bo', 'tl',
  'mg', 'as', 'tt', 'haw', 'ln', 'ha', 'ba', 'jw', 'su',
] as const; // prettier-ignore

export const EOT = 50257;
export const SOT = 50258;
export const ERSTE_SPRACHE = 50259;
/** Höchstens 448 Positionen, davon 3–4 für den Anfang. */
export const MAX_NEUE_TOKENS = 224;
/** Eine Zeitmarke ist 0,02 s; 1500 Schritte = 30 s. */
export const ZEIT_SCHRITT = 0.02;
const ZEITMARKEN = 1501;
/** `max_initial_timestamp`: der erste Abschnitt beginnt spätestens nach 1 s. */
const MAX_ERSTE_ZEIT = 50;

/** Die Sondertokens eines Modells – sie hängen an der Zahl der Sprachen. */
export interface Tokens {
  sprachen: readonly string[];
  eot: number;
  sot: number;
  ersteSprache: number;
  uebersetzen: number;
  transkribieren: number;
  /** `<|startofprev|>`: davor steht ein Vortext (Prompt). */
  vortext: number;
  keineSprache: number;
  ohneZeitmarken: number;
  /** `<|0.00|>`; alles darüber sind Zeitmarken. */
  ersteZeit: number;
  /** Zahl aller Tokens (Länge einer Logit-Zeile). */
  vokabel: number;
}

export function tokens(anzahlSprachen = 99): Tokens {
  const sprachen = anzahlSprachen >= 100 ? [...WHISPER_SPRACHEN, 'yue'] : [...WHISPER_SPRACHEN];
  const nach = ERSTE_SPRACHE + sprachen.length;
  return {
    sprachen,
    eot: EOT,
    sot: SOT,
    ersteSprache: ERSTE_SPRACHE,
    uebersetzen: nach,
    transkribieren: nach + 1,
    vortext: nach + 3,
    keineSprache: nach + 4,
    ohneZeitmarken: nach + 5,
    ersteZeit: nach + 6,
    vokabel: nach + 6 + ZEITMARKEN,
  };
}

/** Tiny, Base, Small (99 Sprachen). */
export const V2 = tokens(99);
/** Large v3 und Turbo (100 Sprachen). */
export const V3 = tokens(100);

// Die alten Namen – für Tiny/Base/Small gelten sie weiter.
export const TRANSKRIBIEREN = V2.transkribieren;
export const KEINE_SPRACHE = V2.keineSprache;
export const OHNE_ZEITMARKEN = V2.ohneZeitmarken;

/**
 * `suppress_tokens` aus `generation_config.json` – nur der Textteil; bei
 * Tiny bis Turbo gleich. Die Sondertokens dahinter sperrt
 * {@link tokenWaehlen} ohnehin alle.
 */
const UNTERDRUECKT = [
  1, 2, 7, 8, 9, 10, 14, 25, 26, 27, 28, 29, 31, 58, 59, 60, 61, 62, 63, 90, 91, 92, 93, 359, 503,
  522, 542, 873, 893, 902, 918, 922, 931, 1350, 1853, 1982, 2460, 2627, 3246, 3253, 3268, 3536,
  3846, 3961, 4183, 4667, 6585, 6647, 7273, 9061, 9383, 10428, 10929, 11938, 12033, 12331, 12562,
  13793, 14157, 14635, 15265, 15618, 16553, 16604, 18362, 18956, 20075, 21675, 22520, 26130, 26161,
  26435, 28279, 29464, 31650, 32302, 32470, 36865, 42863, 47425, 49870, 50254,
];
/** `begin_suppress_tokens`: kein Leerzeichen und kein Ende als erstes Token. */
const NICHT_ZUERST = [220, EOT];

export function sprachToken(code: string, tok: Tokens = V2): number | null {
  const stelle = tok.sprachen.indexOf(code);
  return stelle < 0 ? null : tok.ersteSprache + stelle;
}

/** Der Wunsch der Person zu Whispers Code: `de-AT` → `de`, `nb` → `no`. */
export function whisperCode(wunsch: string): string | null {
  const haupt = wunsch.split('-')[0].toLowerCase();
  const gleich = haupt === 'nb' ? 'no' : haupt === 'jv' ? 'jw' : haupt;
  return sprachToken(gleich) === null ? null : gleich;
}

/** Ein Decoderlauf: Logits je Eingabeposition (`Float32Array` je Zeile). */
export interface Dekoder {
  /** Neuer Anfang: Zwischenspeicher leeren. */
  neu(): void;
  /** Hängt `ids` an und liefert die Logits für jede dieser Positionen. */
  schritt(ids: readonly number[]): Promise<Float32Array[]>;
}

function logSummeExp(logits: Float32Array, von = 0, bis = logits.length): number {
  let max = -Infinity;
  for (let i = von; i < bis; i++) if (logits[i] > max) max = logits[i];
  if (max === -Infinity) return -Infinity;
  let summe = 0;
  for (let i = von; i < bis; i++) summe += Math.exp(logits[i] - max);
  return max + Math.log(summe);
}

function logSummeExpVon(logits: Float32Array, ids: readonly number[]): number {
  let max = -Infinity;
  for (const id of ids) max = Math.max(max, logits[id]);
  let summe = 0;
  for (const id of ids) summe += Math.exp(logits[id] - max);
  return max + Math.log(summe);
}

/** Wahrscheinlichkeit eines Tokens nach Softmax über alle. */
export function wahrscheinlichkeit(logits: Float32Array, id: number): number {
  return Math.exp(logits[id] - logSummeExp(logits));
}

/**
 * Welche Sprache? Aus den Logits nach `<|startoftranscript|>`, nur unter
 * den erlaubten Sprachen (leer: alle).
 */
export function spracheWaehlen(
  logits: Float32Array,
  erlaubt: readonly string[] = [],
  tok: Tokens = V2,
): { sprache: string; sicher: number } {
  const kandidaten = (erlaubt.length > 0 ? erlaubt : tok.sprachen)
    .map((code) => ({ code, id: sprachToken(code, tok) }))
    .filter((k): k is { code: string; id: number } => k.id !== null);
  if (kandidaten.length === 0) return { sprache: 'de', sicher: 0 };
  const norm = logSummeExpVon(
    logits,
    kandidaten.map((k) => k.id),
  );
  let best = kandidaten[0];
  for (const k of kandidaten) if (logits[k.id] > logits[best.id]) best = k;
  return { sprache: best.code, sicher: Math.exp(logits[best.id] - norm) };
}

/** Ein kleiner, reproduzierbarer Zufall (mulberry32) für die Temperatur. */
export function zufallAus(samen: number): () => number {
  let a = samen >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Wahl {
  /** Zeitmarken zulassen (und ihre Regeln anwenden). */
  zeitmarken: boolean;
  /** 0 = gierig; sonst Ziehen aus softmax(logits / temperatur). */
  temperatur?: number;
  zufall?: () => number;
}

/**
 * Das nächste Token. Wendet an, was Whisper beim Dekodieren anwendet:
 * `SuppressTokens`, `SuppressBlank` und `ApplyTimestampRules` – also:
 * Sondertokens ausser Ende und Zeitmarken sind gesperrt; Zeitmarken kommen
 * paarweise (Anfang und Ende eines Abschnitts), werden nie kleiner, der erste
 * Abschnitt beginnt in der ersten Sekunde; und ist eine Zeitmarke insgesamt
 * wahrscheinlicher als jedes einzelne Wort, kommt eine Zeitmarke.
 *
 * `bisher` sind die schon erzeugten Tokens (ohne den Anfang).
 */
export function tokenWaehlen(
  roh: Float32Array,
  bisher: readonly number[],
  tok: Tokens,
  wahl: Wahl,
): { id: number; logProb: number } {
  const logits = roh.slice(0, Math.min(roh.length, tok.vokabel));
  const n = logits.length;
  const sperren = (von: number, bis: number) => {
    for (let i = Math.max(0, von); i < Math.min(n, bis); i++) logits[i] = -Infinity;
  };
  for (const id of UNTERDRUECKT) if (id < n) logits[id] = -Infinity;
  sperren(tok.eot + 1, tok.ersteZeit); // alle Sondertokens zwischen Ende und Zeitmarken
  if (bisher.length === 0) for (const id of NICHT_ZUERST) logits[id] = -Infinity;

  if (!wahl.zeitmarken) {
    sperren(tok.ersteZeit, n);
  } else {
    const istZeit = (id: number) => id >= tok.ersteZeit;
    const k = bisher.length;
    const letzteZeit = k >= 1 && istZeit(bisher[k - 1]);
    const vorletzteZeit = k < 2 || istZeit(bisher[k - 2]);
    if (letzteZeit) {
      if (vorletzteZeit)
        sperren(tok.ersteZeit, n); // nach einem Paar: Text
      else sperren(0, tok.eot); // nach Text und Zeitmarke: Zeitmarke oder Ende
    }
    let hoechsteZeit = -1;
    for (const id of bisher) if (istZeit(id)) hoechsteZeit = id;
    if (hoechsteZeit >= 0) {
      // Nie rückwärts; und ein Abschnitt dauert mindestens einen Schritt.
      const ab = letzteZeit && !vorletzteZeit ? hoechsteZeit : hoechsteZeit + 1;
      sperren(tok.ersteZeit, ab);
    }
    if (k === 0) {
      sperren(0, tok.ersteZeit);
      sperren(tok.ersteZeit + MAX_ERSTE_ZEIT + 1, n);
    }
    // Ist „irgendeine Zeitmarke“ wahrscheinlicher als das beste Wort → Zeitmarke.
    const gesamt = logSummeExp(logits);
    const zeit = logSummeExp(logits, tok.ersteZeit, n) - gesamt;
    let bestText = -Infinity;
    for (let i = 0; i < Math.min(n, tok.ersteZeit); i++) {
      if (logits[i] > bestText) bestText = logits[i];
    }
    if (zeit > bestText - gesamt) sperren(0, tok.ersteZeit);
  }

  const temperatur = wahl.temperatur ?? 0;
  const norm = logSummeExp(logits);
  if (norm === -Infinity) return { id: tok.eot, logProb: 0 };
  let id = -1;
  if (temperatur > 0) {
    // Ziehen aus softmax(logits / T)
    const skaliert = new Float32Array(n);
    for (let i = 0; i < n; i++) skaliert[i] = logits[i] / temperatur;
    const sNorm = logSummeExp(skaliert);
    let r = (wahl.zufall ?? Math.random)();
    for (let i = 0; i < n; i++) {
      if (skaliert[i] === -Infinity) continue;
      r -= Math.exp(skaliert[i] - sNorm);
      if (r <= 0) {
        id = i;
        break;
      }
    }
  }
  if (id < 0) {
    let bestWert = -Infinity;
    for (let i = 0; i < n; i++) {
      if (logits[i] > bestWert) {
        bestWert = logits[i];
        id = i;
      }
    }
  }
  return { id, logProb: logits[id] - norm };
}

/**
 * Die alte, gierige Wahl ohne Zeitmarken (für Tests und Aufrufer, die nur
 * Text wollen).
 */
export function naechstesToken(
  logits: Float32Array,
  erstes: boolean,
  tok: Tokens = V2,
): { id: number; logProb: number } {
  return tokenWaehlen(logits, erstes ? [] : [0], tok, { zeitmarken: false });
}

/**
 * Hängt am Ende dasselbe Muster zu oft hintereinander? Dann die Länge, auf
 * die gekürzt wird (ein Vorkommen bleibt), sonst `null`. Kleine Modelle
 * verfallen bei Stille oder Musik gern in „Danke. Danke. Danke. …“.
 */
export function wiederholungKappen(ids: readonly number[]): number | null {
  for (let muster = 1; muster <= 16; muster++) {
    const noetig = muster <= 2 ? 8 : muster <= 4 ? 5 : 4;
    if (ids.length < muster * noetig) continue;
    let gleich = true;
    for (let r = 1; r < noetig && gleich; r++) {
      for (let i = 0; i < muster; i++) {
        if (ids[ids.length - 1 - i] !== ids[ids.length - 1 - i - r * muster]) {
          gleich = false;
          break;
        }
      }
    }
    if (gleich) return ids.length - (noetig - 1) * muster;
  }
  return null;
}

export interface StueckErgebnis {
  /** Erzeugte Tokens ohne Anfang und Ende – mit Zeitmarken, falls verlangt. */
  ids: number[];
  /** Wahrscheinlichkeit für „hier spricht niemand“. */
  stille: number;
  mittlereLogProb: number;
  /** Ist der Lauf in eine Wiederholung gekippt (und wurde gekappt)? */
  schleife?: boolean;
}

export interface FensterOptionen {
  tok?: Tokens;
  /** Vorgabe: ja. */
  zeitmarken?: boolean;
  temperatur?: number;
  zufall?: () => number;
  abgebrochen?: () => boolean;
  maxTokens?: number;
  /**
   * Text-Tokens, die „vorher gesagt“ wurden (`<|startofprev|>` …). Whisper
   * übernimmt daraus Schreibweise und Zeichensetzung.
   */
  vortext?: readonly number[];
}

/** Ein 30-s-Fenster transkribieren (Encoder ist schon gelaufen). */
export async function fensterDekodieren(
  dekoder: Dekoder,
  sprache: string,
  optionen: FensterOptionen = {},
): Promise<StueckErgebnis> {
  const tok = optionen.tok ?? V2;
  const zeitmarken = optionen.zeitmarken ?? true;
  const max = Math.min(
    optionen.maxTokens ?? MAX_NEUE_TOKENS,
    448 - 4 - Math.min(223, optionen.vortext?.length ?? 0),
  );
  const lang = sprachToken(sprache, tok) ?? sprachToken('de', tok)!;
  dekoder.neu();
  // Höchstens die Hälfte der 448 Positionen für den Vortext, wie bei Whisper.
  const vor = (optionen.vortext ?? []).filter((id) => id < tok.eot).slice(-223);
  const anfang = vor.length ? [tok.vortext, ...vor] : [];
  const sotStelle = anfang.length;
  anfang.push(tok.sot, lang, tok.transkribieren);
  if (!zeitmarken) anfang.push(tok.ohneZeitmarken);
  const zeilen = await dekoder.schritt(anfang);
  const stille = wahrscheinlichkeit(zeilen[sotStelle], tok.keineSprache);
  let logits = zeilen[zeilen.length - 1];
  const ids: number[] = [];
  const text: number[] = [];
  let summe = 0;
  let schleife = false;
  const wahl: Wahl = { zeitmarken, temperatur: optionen.temperatur, zufall: optionen.zufall };
  for (let i = 0; i < max; i++) {
    if (optionen.abgebrochen?.()) throw new Abgebrochen();
    const { id, logProb } = tokenWaehlen(logits, ids, tok, wahl);
    if (id === tok.eot) break;
    ids.push(id);
    summe += logProb;
    if (id < tok.eot) {
      text.push(id);
      const kappen = wiederholungKappen(text);
      if (kappen !== null) {
        // Bis zu dem Token kürzen, mit dem die Wiederholung begann.
        let zaehler = 0;
        let schnitt = 0;
        for (; schnitt < ids.length && zaehler < kappen; schnitt++) {
          if (ids[schnitt] < tok.eot) zaehler++;
        }
        ids.length = schnitt;
        schleife = true;
        break;
      }
    }
    if (i + 1 < max) logits = (await dekoder.schritt([id]))[0];
  }
  return { ids, stille, mittlereLogProb: ids.length ? summe / ids.length : 0, schleife };
}

/** Wie früher: ein Fenster ohne Zeitmarken. */
export function stueckDekodieren(
  dekoder: Dekoder,
  sprache: string,
  optionen: Omit<FensterOptionen, 'zeitmarken'> = {},
): Promise<StueckErgebnis> {
  return fensterDekodieren(dekoder, sprache, { ...optionen, zeitmarken: false });
}

/** Wie Whisper: viel „Stille“ UND unsicherer Text → das Fenster ist leer. */
export function istStille(ergebnis: StueckErgebnis): boolean {
  return ergebnis.stille > 0.6 && ergebnis.mittlereLogProb < -1;
}

/** Sprache erkennen: ein Schritt mit nur `<|startoftranscript|>`. */
export async function spracheErkennen(
  dekoder: Dekoder,
  erlaubt: readonly string[] = [],
  tok: Tokens = V2,
): Promise<{ sprache: string; sicher: number }> {
  dekoder.neu();
  const [zeile] = await dekoder.schritt([tok.sot]);
  return spracheWaehlen(zeile, erlaubt, tok);
}

export interface Abschnitt {
  /** Sekunden ab Fensterbeginn. */
  start: number;
  ende: number;
  /** Die Tokens des Abschnitts (Zeitmarken inklusive). */
  ids: number[];
}

/**
 * Zerlegt ein Fenster in Abschnitte und sagt, wie weit der nächste Fensterbeginn
 * vorrückt (in Zeitschritten zu 0,02 s) – genau wie `transcribe.py`:
 *
 * - Endet das Fenster mit einem vollständigen Abschnitt („Text, Zeitmarke,
 *   Ende“), ist alles darin fertig: ganz weiter.
 * - Sonst ist der letzte Abschnitt angeschnitten (das Fenster endete mitten
 *   im Satz). Er fällt hier weg, und das nächste Fenster beginnt an der
 *   letzten vollständigen Zeitmarke – dort hört das Modell ihn noch einmal
 *   ganz.
 * - Ganz ohne Zeitmarkenpaar: alles ist ein Abschnitt, ganz weiter.
 *
 * `fensterSchritte` ist die Länge des Fensters mit Ton (≤ 1500).
 */
export function abschnitteLesen(
  ids: readonly number[],
  tok: Tokens,
  fensterSchritte: number,
): { abschnitte: Abschnitt[]; vorschub: number } {
  const istZeit = (id: number) => id >= tok.ersteZeit;
  const n = ids.length;
  const einzelnAmEnde = n >= 2 && !istZeit(ids[n - 2]) && istZeit(ids[n - 1]);
  const schnitte: number[] = [];
  for (let i = 1; i < n; i++) if (istZeit(ids[i - 1]) && istZeit(ids[i])) schnitte.push(i);
  const zeit = (id: number) => (id - tok.ersteZeit) * ZEIT_SCHRITT;
  if (schnitte.length > 0) {
    if (einzelnAmEnde) schnitte.push(n);
    const abschnitte: Abschnitt[] = [];
    let ab = 0;
    for (const bis of schnitte) {
      const teil = ids.slice(ab, bis);
      abschnitte.push({ start: zeit(teil[0]), ende: zeit(teil[teil.length - 1]), ids: teil });
      ab = bis;
    }
    if (einzelnAmEnde) return { abschnitte, vorschub: fensterSchritte };
    const letzte = ids[ab - 1] - tok.ersteZeit;
    // Ein Vorschub von null hiesse: dasselbe Fenster noch einmal – nie.
    return { abschnitte, vorschub: letzte > 0 ? letzte : fensterSchritte };
  }
  let ende = fensterSchritte * ZEIT_SCHRITT;
  const zeiten = ids.filter(istZeit);
  if (zeiten.length > 0 && zeiten[zeiten.length - 1] !== tok.ersteZeit) {
    ende = zeit(zeiten[zeiten.length - 1]);
  }
  const abschnitte = ids.some((id) => !istZeit(id)) ? [{ start: 0, ende, ids: [...ids] }] : [];
  return { abschnitte, vorschub: fensterSchritte };
}

/**
 * Wie stark lässt sich der Text packen? Whisper verwirft ein Fenster ab 2,4 –
 * so viel Wiederholung hat kein echter Satz. Ohne `CompressionStream` (sehr
 * alte Browser) gilt 1, also „unauffällig“.
 */
export async function packRate(text: string): Promise<number> {
  const roh = new TextEncoder().encode(text);
  if (roh.length < 24 || typeof CompressionStream === 'undefined') return 1;
  try {
    const strom = new Blob([roh]).stream().pipeThrough(new CompressionStream('gzip'));
    const gepackt = await new Response(strom).arrayBuffer();
    // gzip trägt 18 Byte Kopf und Ende – Pythons zlib.compress nur 6.
    return roh.length / Math.max(1, gepackt.byteLength - 12);
  } catch {
    return 1;
  }
}

/**
 * Bekannte Erfindungen: Sätze, die Whisper aus Untertiteln gelernt hat und bei
 * Stille, Rauschen oder Musik ausgibt. Sie werden nur entfernt, wenn an der
 * Stelle auch kaum Sprache zu hören war (siehe `lauf.ts`).
 */
const ERFUNDEN = [
  'untertitel im auftrag des zdf',
  'untertitel der amara org community',
  'untertitelung des zdf',
  'untertitel von stephanie geiges',
  'vielen dank fürs zuschauen',
  'vielen dank für ihre aufmerksamkeit',
  'danke fürs zuschauen',
  'bis zum nächsten mal',
  'copyright wdr',
  'swr',
  'thank you for watching',
  'thanks for watching',
  'please subscribe',
  'subtitles by the amara org community',
  'thank you',
  'danke',
  'tschüss',
  'bye',
  'you',
  'sous titrage société radio canada',
  'merci',
];

/** Kleinbuchstaben, ohne Satzzeichen und Zahlen, Leerraum geglättet. */
export function normiert(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\d]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function istErfunden(text: string): boolean {
  const n = normiert(text);
  if (!n) return true;
  return ERFUNDEN.some((e) => n === e || (e.length > 12 && n.startsWith(e)));
}

/**
 * Derselbe Abschnitt dreimal und öfter hintereinander → einmal. Das ist die
 * Schleife über Fenstergrenzen hinweg, die {@link wiederholungKappen} innerhalb
 * eines Fensters nicht sieht.
 */
export function wiederholteAbschnitte(texte: readonly string[]): string[] {
  const aus: string[] = [];
  for (let i = 0; i < texte.length;) {
    const n = normiert(texte[i]);
    let j = i + 1;
    while (n && j < texte.length && normiert(texte[j]) === n) j++;
    // Zweimal kann echt sein („Ja. Ja.“), ab dreimal ist es die Schleife.
    aus.push(...(j - i >= 3 ? [texte[i]] : texte.slice(i, j)));
    i = j;
  }
  return aus;
}

export class Abgebrochen extends Error {
  constructor() {
    super(tr('Abgebrochen'));
    this.name = 'Abgebrochen';
  }
}

/** Die Stücke zusammenfügen: Leerraum glätten. */
export function textFuegen(teile: readonly string[]): string {
  return teile
    .map((t) => t.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}
