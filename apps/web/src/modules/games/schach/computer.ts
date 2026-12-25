import { imSpeicher } from '../../../lib/instanz.js';
import { tr } from '../../../lib/sprache.js';
import type { Auftrag } from '../../../lib/stockfish/engine.js';
import type { Farbe } from './Figur.js';
import { ende } from './partie.js';

/*
 * Die Partie gegen den Computer liegt nur auf diesem Gerät. Eingestellt wird
 * sie hier (`SchachComputer`) oder schon unter „Spiel starten“ (`GameSetup`).
 */

/** `zufall`: so oft zieht der Computer einfach irgendetwas. */
export const STUFEN: { name: string; zufall: number; auftrag: Omit<Auftrag, 'fen'> }[] = [
  {
    name: tr('Einsteiger'),
    zufall: 0.35,
    auftrag: { tiefe: 1, optionen: { 'Skill Level': 0 } },
  },
  { name: tr('Leicht'), zufall: 0.1, auftrag: { tiefe: 3, optionen: { 'Skill Level': 0 } } },
  {
    name: tr('Mittel'),
    zufall: 0,
    auftrag: { ms: 300, optionen: { UCI_LimitStrength: 'true', UCI_Elo: 1400 } },
  },
  {
    name: tr('Stark'),
    zufall: 0,
    auftrag: { ms: 500, optionen: { UCI_LimitStrength: 'true', UCI_Elo: 2000 } },
  },
  { name: tr('Unschlagbar'), zufall: 0, auftrag: { ms: 1000 } },
];

export interface Stand {
  zuege: string[];
  farbe: Farbe;
  stufe: number;
  wachsam: boolean;
  hinweise: boolean;
  aufgegeben: boolean;
}

const SCHLUESSEL = 'initiative.schach.computer';

export function laden(ich: string): Stand | null {
  try {
    const s = JSON.parse(
      localStorage.getItem(imSpeicher(`${SCHLUESSEL}.${ich}`)) ?? 'null',
    ) as Stand;
    return s && Array.isArray(s.zuege) && STUFEN[s.stufe] ? s : null;
  } catch {
    return null;
  }
}

export function speichern(ich: string, stand: Stand | null): void {
  try {
    const schluessel = imSpeicher(`${SCHLUESSEL}.${ich}`);
    if (stand) localStorage.setItem(schluessel, JSON.stringify(stand));
    else localStorage.removeItem(schluessel);
  } catch {
    // Ohne Speicher gilt die Partie eben nur, solange die Seite offen ist.
  }
}

export type Vorgabe = Pick<Stand, 'farbe' | 'stufe' | 'wachsam' | 'hinweise'>;

export function neuePartie(vorgabe: Vorgabe): Stand {
  return { ...vorgabe, zuege: [], aufgegeben: false };
}

/** Läuft auf diesem Gerät noch eine Partie, die ein Neustart verwerfen würde? */
export function angefangen(stand: Stand | null): stand is Stand {
  return stand != null && stand.zuege.length > 0 && !stand.aufgegeben && !ende(stand.zuege);
}
