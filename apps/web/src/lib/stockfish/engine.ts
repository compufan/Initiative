/**
 * Stockfish im eigenen Worker (GPL-3.0, siehe `QUELLE.md`). Gerechnet wird auf
 * dem Gerät; geladen wird erst, wenn jemand etwas davon braucht (1,9 MB).
 */
import jsUrl from './stockfish-19-lite-single.js?url';
// Muss mit ausgeliefert werden; geholt wird es vom Worker selbst, siehe unten.
import './stockfish-19-lite-single.wasm?url';
import { zeileLesen, type Linie } from './uci.js';

export interface Auftrag {
  fen: string;
  /** Halbzüge; `ms` begrenzt zusätzlich die Zeit. */
  tiefe?: number;
  ms?: number;
  knoten?: number;
  linien?: number;
  optionen?: Record<string, string | number>;
}

export interface Ergebnis {
  /** Beste zuerst, aus Sicht der Seite am Zug. */
  linien: Linie[];
  zug: string | null;
}

export class Maschine {
  private worker: Worker;
  private kette: Promise<unknown> = Promise.resolve();
  private hoert: ((zeile: string) => void) | null = null;
  private kaputt: Error | null = null;
  private abbrechen: ((fehler: Error) => void) | null = null;

  constructor() {
    /*
     * Das Programm sucht sein Modell neben sich selbst: gleicher Name, Endung
     * `.wasm`. Die Adresse lässt sich zwar als `#…` mitgeben, aber wenn der
     * Service Worker das Skript ausliefert, kommt der Teil nach `#` nie an.
     * Deshalb tragen beide Dateien im Bau denselben Namen ohne Prüfsumme
     * (`assetFileNames` in `vite.config.ts`).
     */
    this.worker = new Worker(jsUrl);
    this.worker.onmessage = (e: MessageEvent) => {
      if (typeof e.data === 'string') this.hoert?.(e.data);
    };
    this.worker.onerror = () => this.scheitern(new Error('Stockfish'));
    this.kette = this.bis('uci', (z) => z === 'uciok');
    this.kette.catch(() => undefined);
  }

  private scheitern(fehler: Error): void {
    this.kaputt = fehler;
    this.abbrechen?.(fehler);
  }

  private bis(befehl: string, fertig: (zeile: string) => boolean, ms = 30_000): Promise<void> {
    return new Promise((ja, nein) => {
      if (this.kaputt) return nein(this.kaputt);
      const uhr = setTimeout(() => this.scheitern(new Error('Stockfish: Zeit')), ms);
      const ende = () => {
        clearTimeout(uhr);
        this.hoert = null;
        this.abbrechen = null;
      };
      this.abbrechen = (fehler) => {
        ende();
        nein(fehler);
      };
      this.hoert = (zeile) => {
        if (!fertig(zeile)) return;
        ende();
        ja();
      };
      this.worker.postMessage(befehl);
    });
  }

  /** Aufträge laufen nacheinander. */
  rechnen(auftrag: Auftrag): Promise<Ergebnis> {
    const lauf = this.kette.then(async () => {
      const linien: Linie[] = [];
      let zug: string | null = null;
      const optionen = {
        'Skill Level': 20,
        UCI_LimitStrength: 'false',
        ...auftrag.optionen,
        MultiPV: auftrag.linien ?? 1,
      };
      for (const [name, wert] of Object.entries(optionen)) {
        this.worker.postMessage(`setoption name ${name} value ${wert}`);
      }
      this.worker.postMessage(`position fen ${auftrag.fen}`);
      const grenzen = [
        auftrag.tiefe && `depth ${auftrag.tiefe}`,
        auftrag.ms && `movetime ${auftrag.ms}`,
        auftrag.knoten && `nodes ${auftrag.knoten}`,
      ].filter(Boolean);
      await this.bis(`go ${grenzen.length ? grenzen.join(' ') : 'depth 12'}`, (zeile) => {
        const linie = zeileLesen(zeile);
        if (linie) linien[linie.nr - 1] = linie;
        const m = /^bestmove (\S+)/.exec(zeile);
        if (m) zug = m[1] === '(none)' ? null : m[1]!;
        return m != null;
      });
      return { linien: linien.filter(Boolean), zug };
    });
    this.kette = lauf.catch(() => undefined);
    return lauf;
  }

  beenden(): void {
    this.scheitern(new Error('beendet'));
    this.worker.terminate();
  }
}
