/**
 * Der Dekoder-Ablauf von Whisper, ohne das Modell selbst.
 *
 * Das Modell steckt hinter {@link Dekoder} (im Worker: ONNX mit
 * Zwischenspeicher, in den Tests: ein Doppelgänger). Hier steht, WAS
 * gefragt wird: Sprache erkennen, dann gierig Token für Token, mit den
 * Unterdrückungen aus `generation_config.json` und einer Bremse gegen die
 * bekannten Wiederholungsschleifen kleiner Whisper-Modelle.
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
export const TRANSKRIBIEREN = 50359;
export const KEINE_SPRACHE = 50362;
export const OHNE_ZEITMARKEN = 50363;
/** Höchstens 448 Positionen, davon 4 für den Anfang. */
export const MAX_NEUE_TOKENS = 224;

/** `suppress_tokens` aus `generation_config.json` (tiny und base gleich). */
const UNTERDRUECKT = [
  1, 2, 7, 8, 9, 10, 14, 25, 26, 27, 28, 29, 31, 58, 59, 60, 61, 62, 63, 90, 91, 92, 93, 359, 503,
  522, 542, 873, 893, 902, 918, 922, 931, 1350, 1853, 1982, 2460, 2627, 3246, 3253, 3268, 3536,
  3846, 3961, 4183, 4667, 6585, 6647, 7273, 9061, 9383, 10428, 10929, 11938, 12033, 12331, 12562,
  13793, 14157, 14635, 15265, 15618, 16553, 16604, 18362, 18956, 20075, 21675, 22520, 26130, 26161,
  26435, 28279, 29464, 31650, 32302, 32470, 36865, 42863, 47425, 49870, 50254,
];
/** `begin_suppress_tokens`: kein Leerzeichen und kein Ende als erstes Token. */
const NICHT_ZUERST = [220, EOT];

export function sprachToken(code: string): number | null {
  const stelle = (WHISPER_SPRACHEN as readonly string[]).indexOf(code);
  return stelle < 0 ? null : ERSTE_SPRACHE + stelle;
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

function logSummeExp(logits: Float32Array, ids?: readonly number[]): number {
  let max = -Infinity;
  const liste = ids ?? null;
  const n = liste ? liste.length : logits.length;
  for (let i = 0; i < n; i++) max = Math.max(max, logits[liste ? liste[i] : i]);
  let summe = 0;
  for (let i = 0; i < n; i++) summe += Math.exp(logits[liste ? liste[i] : i] - max);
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
): { sprache: string; sicher: number } {
  const kandidaten = (erlaubt.length > 0 ? erlaubt : WHISPER_SPRACHEN)
    .map((code) => ({ code, id: sprachToken(code) }))
    .filter((k): k is { code: string; id: number } => k.id !== null);
  if (kandidaten.length === 0) return { sprache: 'de', sicher: 0 };
  const norm = logSummeExp(
    logits,
    kandidaten.map((k) => k.id),
  );
  let best = kandidaten[0];
  for (const k of kandidaten) if (logits[k.id] > logits[best.id]) best = k;
  return { sprache: best.code, sicher: Math.exp(logits[best.id] - norm) };
}

/**
 * Das nächste Token, gierig. Sondertokens ausser dem Ende sind gesperrt
 * (ohne Zeitmarken), am Anfang zusätzlich Leerzeichen und Ende.
 */
export function naechstesToken(
  logits: Float32Array,
  erstes: boolean,
): { id: number; logProb: number } {
  const gesperrt = new Set(UNTERDRUECKT);
  if (erstes) for (const id of NICHT_ZUERST) gesperrt.add(id);
  let best = -1;
  let bestWert = -Infinity;
  const grenze = Math.min(logits.length, SOT); // ab SOT alles Sonder
  for (let id = 0; id < grenze; id++) {
    if (gesperrt.has(id)) continue;
    if (logits[id] > bestWert) {
      bestWert = logits[id];
      best = id;
    }
  }
  if (best < 0) return { id: EOT, logProb: 0 };
  // Normiert wie bei Whisper über die erlaubten Tokens.
  const erlaubt: number[] = [];
  for (let id = 0; id < grenze; id++) if (!gesperrt.has(id)) erlaubt.push(id);
  return { id: best, logProb: bestWert - logSummeExp(logits, erlaubt) };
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
  ids: number[];
  /** Wahrscheinlichkeit für „hier spricht niemand“. */
  stille: number;
  mittlereLogProb: number;
}

/** Ein 30-s-Stück transkribieren (Encoder ist schon gelaufen). */
export async function stueckDekodieren(
  dekoder: Dekoder,
  sprache: string,
  optionen: { abgebrochen?: () => boolean; maxTokens?: number } = {},
): Promise<StueckErgebnis> {
  const max = optionen.maxTokens ?? MAX_NEUE_TOKENS;
  const lang = sprachToken(sprache) ?? sprachToken('de')!;
  dekoder.neu();
  const zeilen = await dekoder.schritt([SOT, lang, TRANSKRIBIEREN, OHNE_ZEITMARKEN]);
  const stille = wahrscheinlichkeit(zeilen[0], KEINE_SPRACHE);
  let logits = zeilen[zeilen.length - 1];
  const ids: number[] = [];
  let summe = 0;
  for (let i = 0; i < max; i++) {
    if (optionen.abgebrochen?.()) throw new Abgebrochen();
    const { id, logProb } = naechstesToken(logits, i === 0);
    if (id === EOT) break;
    ids.push(id);
    summe += logProb;
    const kappen = wiederholungKappen(ids);
    if (kappen !== null) {
      ids.length = kappen;
      break;
    }
    if (i + 1 < max) logits = (await dekoder.schritt([id]))[0];
  }
  return { ids, stille, mittlereLogProb: ids.length ? summe / ids.length : 0 };
}

/** Wie Whisper: viel „Stille“ UND unsicherer Text → das Stück ist leer. */
export function istStille(ergebnis: StueckErgebnis): boolean {
  return ergebnis.stille > 0.6 && ergebnis.mittlereLogProb < -1;
}

/** Sprache erkennen: ein Schritt mit nur `<|startoftranscript|>`. */
export async function spracheErkennen(
  dekoder: Dekoder,
  erlaubt: readonly string[] = [],
): Promise<{ sprache: string; sicher: number }> {
  dekoder.neu();
  const [zeile] = await dekoder.schritt([SOT]);
  return spracheWaehlen(zeile, erlaubt);
}

export class Abgebrochen extends Error {
  constructor() {
    super('Abgebrochen');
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
