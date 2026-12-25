/** Was Stockfish sagt und was es für die Spielenden heisst – ohne Browser. */

export interface Linie {
  nr: number;
  /** Bauernhundertstel aus Sicht der Seite am Zug; Matt als grosse Zahl. */
  cp: number;
  /** Matt in so vielen Zügen (negativ: man wird matt gesetzt). */
  matt: number | null;
  zuege: string[];
}

export function zeileLesen(zeile: string): Linie | null {
  const m = /^info .*?\bscore (cp|mate) (-?\d+)( (?:lower|upper)bound)?/.exec(zeile);
  const pv = / pv (.+)$/.exec(zeile);
  if (!m || !pv || m[3]) return null;
  const wert = Number(m[2]);
  const matt = m[1] === 'mate' ? wert : null;
  return {
    nr: Number(/ multipv (\d+)/.exec(zeile)?.[1] ?? 1),
    cp: matt === null ? wert : matt > 0 ? 10_000 - matt : -10_000 - matt,
    matt,
    zuege: pv[1]!.split(' '),
  };
}

/** Gewinnaussicht in Prozent (0–100), wie man sie aus vielen Partien kennt. */
export function aussicht(cp: number): number {
  const c = Math.max(-1000, Math.min(1000, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}

export type Urteil = 'gut' | 'ungenau' | 'fehler' | 'patzer';

/** `verlust`: um wie viel die Gewinnaussicht durch den Zug gefallen ist. */
export function urteil(verlust: number): Urteil {
  return verlust >= 20 ? 'patzer' : verlust >= 10 ? 'fehler' : verlust >= 5 ? 'ungenau' : 'gut';
}

/** Genauigkeit einer Seite: 100, wenn nie etwas verschenkt wurde. */
export function genauigkeit(verluste: number[]): number | null {
  if (verluste.length === 0) return null;
  const je = verluste.map((v) =>
    Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * v) - 3.1669)),
  );
  return Math.round(je.reduce((a, b) => a + b, 0) / je.length);
}

/**
 * Verdient dieser Zug besondere Aufmerksamkeit? Ja, wenn nur EIN Zug gut ist
 * und der zweitbeste viel verschenkt – ausser es ist das naheliegende
 * Zurückschlagen. Der Zug selbst wird nie verraten.
 */
export function heikel(linien: Linie[], letzterZug: string | null): boolean {
  const [erste, zweite] = linien;
  if (!erste || !zweite) return false;
  const zurueck = letzterZug != null && erste.zuege[0]?.slice(2, 4) === letzterZug.slice(2, 4);
  return !zurueck && aussicht(erste.cp) - aussicht(zweite.cp) >= 15;
}
