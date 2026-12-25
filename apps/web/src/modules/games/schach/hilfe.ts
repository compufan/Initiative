/** Was Stockfish während der Partie für MICH rechnet. */
import { useEffect, useRef, useState } from 'react';
import { Maschine, type Ergebnis } from '../../../lib/stockfish/engine.js';
import { aussicht, heikel, urteil, type Urteil } from '../../../lib/stockfish/uci.js';
import type { Farbe } from './Figur.js';
import { stellung, verlauf, zugName } from './partie.js';

export interface Besser {
  /** Der wievielte Halbzug (0 = erster). */
  nr: number;
  gespielt: string;
  besser: string;
  /** Der bessere Zug in UCI, für den Pfeil. */
  zug: string;
  fen: string;
  urteil: Urteil;
}

/** Eine Maschine für die Lebenszeit der Ansicht, erst bei Bedarf gestartet. */
export function useMaschine(): () => Maschine {
  const ref = useRef<Maschine | null>(null);
  useEffect(
    () => () => {
      ref.current?.beenden();
      ref.current = null;
    },
    [],
  );
  return () => (ref.current ??= new Maschine());
}

/** Bewertung aus Sicht der Seite am Zug; zu Ende gespielte Stellungen ohne Maschine. */
export function endwert(fen: string): number | null {
  const brett = stellung(fen);
  if (brett.isCheckmate()) return -10_000;
  return brett.isStalemate() || brett.isInsufficientMaterial() ? 0 : null;
}

/** Wie viel Gewinnaussicht ein Zug gekostet hat (nie negativ). */
export const verlustVon = (vorher: number, nachher: number) =>
  Math.max(0, aussicht(vorher) - (100 - aussicht(nachher)));

export function useHilfe({
  zuege,
  farbe,
  wachsam,
  hinweise,
  laeuft,
  maschine,
}: {
  zuege: string[];
  farbe: Farbe | null;
  wachsam: boolean;
  hinweise: boolean;
  laeuft: boolean;
  maschine: () => Maschine;
}): { achtung: boolean; besser: Besser | null; fehler: boolean } {
  const [achtungBei, setAchtungBei] = useState<number | null>(null);
  const [besser, setBesser] = useState<Besser | null>(null);
  const [fehler, setFehler] = useState(false);
  const merk = useRef(new Map<string, Promise<Ergebnis>>());
  const partie = zuege.join(' ');
  // Mit der Maschine gehen auch ihre angefangenen Rechnungen.
  useEffect(() => () => merk.current.clear(), []);

  useEffect(() => {
    if (!farbe || !(wachsam || hinweise)) return undefined;
    let weg = false;
    const { fens } = verlauf(zuege);
    const rechnen = (fen: string) => {
      let e = merk.current.get(fen);
      if (!e) {
        e = maschine().rechnen({ fen, tiefe: 14, ms: 1500, linien: 2 });
        merk.current.set(fen, e);
        e.catch(() => merk.current.delete(fen));
      }
      return e;
    };
    const ich = farbe === 'w' ? 0 : 1;
    const dran = zuege.length % 2 === ich;
    const letzter = dran ? zuege.length - 2 : zuege.length - 1;

    void (async () => {
      if (hinweise && letzter >= 0) {
        const vorher = await rechnen(fens[letzter]!);
        const beste = vorher.linien[0];
        const danach = fens[letzter + 1]!;
        const wert = endwert(danach) ?? (await rechnen(danach)).linien[0]?.cp;
        if (weg || !beste?.zuege[0] || wert == null) return;
        const u = urteil(verlustVon(beste.cp, wert));
        const zug = beste.zuege[0];
        setBesser(
          (u === 'fehler' || u === 'patzer') && zug !== zuege[letzter]
            ? {
                nr: letzter,
                gespielt: zugName(fens[letzter]!, zuege[letzter]!),
                besser: zugName(fens[letzter]!, zug),
                zug,
                fen: fens[letzter]!,
                urteil: u,
              }
            : null,
        );
      }
      if (dran && laeuft) {
        // Auch ohne „wachsam“: Diese Stellung braucht der Hinweis nach dem Zug.
        const jetzt = await rechnen(fens[zuege.length]!);
        if (!weg && wachsam && heikel(jetzt.linien, zuege[zuege.length - 1] ?? null)) {
          setAchtungBei(zuege.length);
        }
      }
      if (!weg) setFehler(false);
    })().catch(() => {
      if (!weg) setFehler(true);
    });
    return () => {
      weg = true;
    };
  }, [partie, farbe, wachsam, hinweise, laeuft]);

  return {
    achtung: wachsam && laeuft && achtungBei === zuege.length,
    // Bis zum nächsten eigenen Zug stehen lassen, dann ist er überholt.
    besser: hinweise && besser && zuege.length - besser.nr <= 2 ? besser : null,
    fehler,
  };
}
