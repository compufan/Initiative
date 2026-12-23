/**
 * Wortfehlerrate (WER) für die Auswertung der Modelle (`auswertung.test.ts`).
 *
 * Verglichen wird nach {@link normiert}: klein, ohne Satzzeichen – die
 * Prüftexte (LibriSpeech, MLS) haben keine, Whisper setzt welche. Zahlen
 * bleiben stehen: „1911“ gegen „neunzehnhundertelf“ zählt als Fehler, für
 * jedes Modell gleich.
 */

import { normiert } from './dekodieren.js';

export interface Fehler {
  /** Ersetzt + gelöscht + eingefügt. */
  fehler: number;
  /** Wörter im Bezugstext. */
  woerter: number;
}

export function woerter(text: string): string[] {
  return normiert(text.replace(/[’']/g, '')).split(' ').filter(Boolean);
}

/** Levenshtein über Wörter. */
export function wortFehler(bezug: string, erkannt: string): Fehler {
  const a = woerter(bezug);
  const b = woerter(erkannt);
  let vorher = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const jetzt = [i];
    for (let j = 1; j <= b.length; j++) {
      jetzt[j] = Math.min(
        vorher[j] + 1,
        jetzt[j - 1] + 1,
        vorher[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    vorher = jetzt;
  }
  return { fehler: vorher[b.length], woerter: a.length };
}

export function wer(f: readonly Fehler[]): number {
  const w = f.reduce((s, x) => s + x.woerter, 0);
  return w ? f.reduce((s, x) => s + x.fehler, 0) / w : 0;
}
