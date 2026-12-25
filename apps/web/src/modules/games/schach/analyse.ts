/** Die Partie im Nachhinein – je Seite Genauigkeit und die teuersten Züge. */
import type { Maschine } from '../../../lib/stockfish/engine.js';
import { aussicht, genauigkeit, urteil, type Urteil } from '../../../lib/stockfish/uci.js';
import type { Farbe } from './Figur.js';
import { endwert, verlustVon } from './hilfe.js';
import { verlauf } from './partie.js';

export interface ZugUrteil {
  nr: number;
  verlust: number;
  urteil: Urteil;
  /** Bester Zug in UCI. */
  bester: string | null;
}

export interface Auswertung {
  /** Gewinnaussicht von Weiss nach jedem Halbzug, 0–100. */
  kurve: number[];
  zuege: ZugUrteil[];
}

export async function auswerten(
  zuege: string[],
  maschine: Maschine,
  fortschritt: (fertig: number, von: number) => void,
): Promise<Auswertung> {
  const { fens } = verlauf(zuege);
  const werte: { cp: number; bester: string | null }[] = [];
  for (const [i, fen] of fens.entries()) {
    fortschritt(i, fens.length);
    const fest = endwert(fen);
    if (fest != null) werte.push({ cp: fest, bester: null });
    else {
      const e = await maschine.rechnen({ fen, tiefe: 14, ms: 700 });
      werte.push({ cp: e.linien[0]?.cp ?? 0, bester: e.zug });
    }
  }
  return zusammenstellen(zuege, werte);
}

export function zusammenstellen(
  zuege: string[],
  werte: { cp: number; bester: string | null }[],
): Auswertung {
  return {
    kurve: werte.map((w, i) => (i % 2 ? 100 - aussicht(w.cp) : aussicht(w.cp))),
    zuege: werte.slice(1).map((nachher, nr) => {
      const vorher = werte[nr]!;
      const verlust = vorher.bester === zuege[nr] ? 0 : verlustVon(vorher.cp, nachher.cp);
      return { nr, verlust, urteil: urteil(verlust), bester: vorher.bester };
    }),
  };
}

export function fuerSeite(a: Auswertung, farbe: Farbe) {
  const zuege = a.zuege.filter((z) => z.nr % 2 === (farbe === 'w' ? 0 : 1));
  const zahl = (u: Urteil) => zuege.filter((z) => z.urteil === u).length;
  return {
    genauigkeit: genauigkeit(zuege.map((z) => z.verlust)),
    ungenau: zahl('ungenau'),
    fehler: zahl('fehler'),
    patzer: zahl('patzer'),
    /** Was man daraus lernt: die Fehler, in der Reihenfolge der Partie. */
    lehrreich: zuege.filter((z) => z.urteil === 'fehler' || z.urteil === 'patzer'),
  };
}
