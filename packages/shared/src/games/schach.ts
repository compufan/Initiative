import type { GameDefinition } from './types.js';
import { tr } from '../sprache.js';

/**
 * Schach – die Sicht des Clients auf den Stand.
 *
 * Ob ein Zug erlaubt ist, prüft hier niemand: Das Brett bietet nur erlaubte
 * Züge an (chess.js, erst mit dem Brett geladen), und der Server entscheidet
 * (`apps/api/src/games/schach.rs`). Diese Kopie hängt den Zug nur an, damit er
 * sofort zu sehen ist; `fen` und das Ende kommen vom Server.
 */
export type SchachGrund = 'matt' | 'patt' | 'stellung' | 'fuenfzig' | 'material' | 'vereinbart';

export interface SchachState {
  fen: string;
  /** UCI-Schreibweise: „e2e4“, „e7e8q“, Rochade als Königszug „e1g1“. */
  zuege: string[];
  /** Der Sitz mit den weissen Steinen. */
  weiss: number;
  turn: number;
  winner: number | null;
  draw: boolean;
  grund: SchachGrund | null;
  /** Der Sitz, dessen Remisangebot auf dem Tisch liegt. */
  remis: number | null;
  /** Hinweis VOR heiklen Zügen – gilt nur, wenn beide zustimmen. */
  wachsam: [boolean, boolean];
  /** Hinweis NACH eigenen Fehlern – jeder für sich. */
  hinweise: [boolean, boolean];
}

export type SchachMove =
  { zug: string } | { remis: boolean } | { wachsam: boolean } | { hinweise: boolean };

export const SCHACH_ANFANG = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const schach: GameDefinition<SchachState, SchachMove> = {
  key: 'schach',
  name: tr('Schach'),
  description: tr('Das königliche Spiel – mit Hinweisen auf Wunsch und Analyse danach.'),
  emoji: '♟️',
  minPlayers: 2,
  maxPlayers: 2,
  wiederholbar: true,

  createInitialState: () => ({
    fen: SCHACH_ANFANG,
    zuege: [],
    weiss: 0,
    turn: 0,
    winner: null,
    draw: false,
    grund: null,
    remis: null,
    wachsam: [false, false],
    hinweise: [false, false],
  }),

  parseMove(raw) {
    if (typeof raw !== 'object' || raw === null) return null;
    const m = raw as Record<string, unknown>;
    if (typeof m.zug === 'string') {
      return /^[a-h][1-8][a-h][1-8][nbrq]?$/.test(m.zug) ? { zug: m.zug } : null;
    }
    for (const was of ['remis', 'wachsam', 'hinweise'] as const) {
      if (typeof m[was] === 'boolean') return { [was]: m[was] } as SchachMove;
    }
    return null;
  },

  applyMove(state, move, { seat }) {
    if (state.winner !== null || state.draw)
      return { ok: false, error: tr('Das Spiel ist beendet.') };
    if ('zug' in move) {
      if (seat !== state.turn) return { ok: false, error: tr('Du bist nicht am Zug.') };
      return {
        ok: true,
        state: {
          ...state,
          zuege: [...state.zuege, move.zug],
          turn: 1 - seat,
          remis: state.remis === seat ? seat : null,
        },
      };
    }
    if ('remis' in move) {
      if (move.remis && state.remis === 1 - seat) {
        return { ok: true, state: { ...state, draw: true, grund: 'vereinbart', remis: null } };
      }
      return { ok: true, state: { ...state, remis: move.remis ? seat : null } };
    }
    const was = 'wachsam' in move ? 'wachsam' : 'hinweise';
    const an = 'wachsam' in move ? move.wachsam : move.hinweise;
    const neu = [...state[was]] as [boolean, boolean];
    neu[seat] = an;
    return { ok: true, state: { ...state, [was]: neu } };
  },

  currentSeat: (state) => (state.winner === null && !state.draw ? state.turn : null),
  getOutcome: (state) => ({
    finished: state.winner !== null || state.draw,
    draw: state.draw,
    winnerSeats: state.winner === null ? [] : [state.winner],
  }),
  describe: (state) =>
    state.winner !== null
      ? tr('Schachmatt')
      : state.draw
        ? tr('Remis')
        : tr('Zug {nr}', { nr: Math.floor(state.zuege.length / 2) + 1 }),
};
