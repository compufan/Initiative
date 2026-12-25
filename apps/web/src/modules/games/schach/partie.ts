/** Eine Partie aus ihren Zügen (UCI) – alles, was chess.js weiss, an einer Stelle. */
import { Chess, type Move, type Square } from 'chess.js';
import { sprache } from '../../../lib/sprache.js';

export type { Square } from 'chess.js';

export const uci = (m: Pick<Move, 'from' | 'to' | 'promotion'>) =>
  m.from + m.to + (m.promotion ?? '');

function spielen(brett: Chess, zug: string): Move | null {
  try {
    return brett.move({ from: zug.slice(0, 2), to: zug.slice(2, 4), promotion: zug[4] });
  } catch {
    return null;
  }
}

/** Alle Stellungen von der ersten bis zur jetzigen und die Züge dazwischen. */
export function verlauf(zuege: string[]): { fens: string[]; san: string[] } {
  const brett = new Chess();
  const fens = [brett.fen()];
  const san: string[] = [];
  for (const zug of zuege) {
    const m = spielen(brett, zug);
    if (!m) break;
    san.push(m.san);
    fens.push(brett.fen());
  }
  return { fens, san };
}

export const stellung = (fen: string) => new Chess(fen);

export function erlaubt(fen: string): Move[] {
  return new Chess(fen).moves({ verbose: true });
}

/** Wie dieser Zug in der Stellung heisst („Sf3“). */
export function zugName(fen: string, zug: string): string {
  const m = spielen(new Chess(fen), zug);
  return m ? anzeige(m.san) : zug;
}

const DEUTSCH: Record<string, string> = { N: 'S', B: 'L', R: 'T', Q: 'D', K: 'K' };

/** Figurenbuchstaben in der Sprache der App: Springer statt Knight. */
export function anzeige(san: string, inSprache = sprache()): string {
  return inSprache === 'de' ? san.replace(/[NBRQ]/g, (b) => DEUTSCH[b]!) : san;
}

/** Warum die Partie in dieser Stellung zu Ende ist – für Partien ohne Server. */
export function ende(
  zuege: string[],
): { grund: 'matt' | 'patt' | 'stellung' | 'fuenfzig' | 'material'; matt: boolean } | null {
  const brett = new Chess();
  for (const zug of zuege) spielen(brett, zug);
  if (brett.isCheckmate()) return { grund: 'matt', matt: true };
  if (brett.isStalemate()) return { grund: 'patt', matt: false };
  if (brett.isInsufficientMaterial()) return { grund: 'material', matt: false };
  if (brett.isThreefoldRepetition()) return { grund: 'stellung', matt: false };
  if (brett.isDrawByFiftyMoves()) return { grund: 'fuenfzig', matt: false };
  return null;
}

export const feldName = (reihe: number, spalte: number) =>
  `${'abcdefgh'[spalte]}${8 - reihe}` as Square;
