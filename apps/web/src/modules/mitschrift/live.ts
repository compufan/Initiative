/**
 * Laufend mitschreiben mit TinyASR – die Seite des Workers.
 *
 * Ein Abschnitt (`beginnen` … `beenden`) gehört zu genau einem Zweck. Endet er,
 * kommt der angefangene Satz noch heraus, mit dem alten Zweck. Gehört wird nur,
 * was `einspeisen` bekommt; der Ton liegt höchstens bis zum Ende des Satzes im
 * Arbeitsspeicher, und nur, wenn er noch gebraucht wird (`behalten`).
 */
import type { LivePaket } from '../../lib/spracheZuText/ablage.js';
import type { Antwort, Auftrag } from '../../lib/tinyasr/tinyasr.worker.js';
import type { Ereignis, Wort } from '../../lib/tinyasr/kern.js';
import { Umtaster } from './umtaster.js';

const RATE = 16_000;
/** So viel geht auf einmal an den Worker (0,16 s). */
const HAPPEN = 2_560;
/** Hinkt es weiter hinterher, wird ausgelassen – lieber eine ehrliche Lücke. */
const RUECKSTAND_S = 8;
const WIEDER_S = 1;
/** Vor und nach dem Satz: leise Anlaute und Auslaute. */
const RAND_S = 0.4;
/** Länger wird kein Satz aufgehoben. */
const TON_HOECHSTENS_S = 40;

export interface Satz<Z> {
  id: string;
  text: string;
  /** Wann er begann (Uhr dieses Geräts, ms). */
  beginn: number;
  /** 16 kHz, mono – nur mit `behalten`. */
  ton: Float32Array | null;
  /** Davor fehlt etwas, weil das Gerät nicht nachkam. */
  luecke: boolean;
  zweck: Z;
}

export interface Rueckrufe<Z> {
  /** Vorschau des laufenden Satzes; leer: doch nichts. */
  teil(id: string, text: string, zweck: Z): void;
  satz(satz: Satz<Z>): void;
  /** Rechenzeit je Sekunde Ton, laufend gemittelt. */
  tempo(faktor: number, rueckstand: boolean): void;
  fehler(meldung: string): void;
  /** Der Abschnitt ist zu Ende, sein Rest ist gemeldet. */
  ende?(zweck: Z): void;
}

export interface LiveWahl<Z> {
  sprache: string;
  namen: string;
  sparsam: boolean;
  rate: number;
  behalten: boolean;
  zweck: Z;
}

interface Abschnitt<Z> {
  nr: number;
  wahl: LiveWahl<Z>;
  id: string;
  /** Uhrzeit des ersten Werts. */
  beginn: number;
  ton: Float32Array;
  /** Wie viel vor `ton` schon verworfen ist (Werte). */
  verworfen: number;
  luecke: boolean;
  gezeigt: string;
}

const worte = (w: readonly Wort[]) =>
  w
    .map((x) => x.text)
    .join(' ')
    .trim();

export class LiveSchreiber<Z> {
  readonly bereit: Promise<void>;
  private readonly arbeiter: Worker;
  private readonly abschnitte = new Map<number, Abschnitt<Z>>();
  private jetzt: Abschnitt<Z> | null = null;
  private umtaster: Umtaster | null = null;
  private vorrat: number[] = [];
  private nr = 0;
  /** Werte, die der Worker noch nicht zurückgemeldet hat. */
  private offen = 0;
  private laesstAus = false;
  private rechnen = 0;
  private sprechen = 0;
  private zu = false;

  constructor(
    paket: LivePaket,
    private readonly ruf: Rueckrufe<Z>,
    private readonly neueId: () => string,
    fabrik: () => Worker = () =>
      new Worker(new URL('../../lib/tinyasr/tinyasr.worker.ts', import.meta.url), {
        type: 'module',
      }),
  ) {
    this.arbeiter = fabrik();
    this.bereit = new Promise((ja, nein) => {
      this.arbeiter.onmessage = ({ data }: MessageEvent<Antwort>) => {
        if (data.art === 'bereit') ja();
        else if (data.art === 'stand') this.stand(data);
        else {
          nein(new Error(data.meldung));
          if (!this.zu) ruf.fehler(data.meldung);
        }
      };
      this.arbeiter.onerror = (e) => {
        nein(new Error(e.message));
        if (!this.zu) ruf.fehler(e.message);
      };
    });
    this.bereit.catch(() => undefined);
    this.schicken({ art: 'laden', dateien: paket.dateien });
  }

  private schicken(a: Auftrag, mit: Transferable[] = []): void {
    if (!this.zu) this.arbeiter.postMessage(a, mit);
  }

  beginnen(wahl: LiveWahl<Z>): void {
    this.beenden();
    this.umtaster = new Umtaster(wahl.rate);
    this.anfangen(wahl, false);
  }

  private anfangen(wahl: LiveWahl<Z>, luecke: boolean): void {
    const a: Abschnitt<Z> = {
      nr: ++this.nr,
      wahl,
      id: this.neueId(),
      beginn: 0,
      ton: new Float32Array(0),
      verworfen: 0,
      luecke,
      gezeigt: '',
    };
    this.jetzt = a;
    this.abschnitte.set(a.nr, a);
    const { sprache, namen, sparsam } = wahl;
    this.schicken({ art: 'neu', sitzung: a.nr, sprache, namen, sparsam });
  }

  /** `jetzt`: Uhrzeit am Ende von `ton`. */
  einspeisen(ton: Float32Array, jetzt: number): void {
    if (!this.jetzt || !this.umtaster) return;
    for (const x of this.umtaster.einspeisen(ton)) this.vorrat.push(x);
    if (this.vorrat.length < HAPPEN) return;
    const happen = Float32Array.from(this.vorrat);
    this.vorrat = [];
    if (this.laesstAus) {
      if (this.offen > WIEDER_S * RATE) return;
      this.laesstAus = false;
      this.anfangen(this.jetzt.wahl, true);
    } else if (this.offen > RUECKSTAND_S * RATE) {
      this.laesstAus = true;
      this.abschliessen(this.jetzt);
      this.ruf.tempo(this.faktor, true);
      return;
    }
    const a = this.jetzt;
    if (!a.beginn) a.beginn = jetzt - (happen.length / RATE) * 1000;
    if (a.wahl.behalten) this.aufheben(a, happen);
    this.offen += happen.length;
    this.schicken({ art: 'ton', sitzung: a.nr, ton: happen }, [happen.buffer]);
  }

  /** Den laufenden Abschnitt zu Ende bringen; sein Rest kommt noch. */
  beenden(): void {
    if (this.jetzt && !this.laesstAus) {
      if (this.vorrat.length > 0) {
        const rest = Float32Array.from(this.vorrat);
        if (this.jetzt.wahl.behalten) this.aufheben(this.jetzt, rest);
        this.offen += rest.length;
        this.schicken({ art: 'ton', sitzung: this.jetzt.nr, ton: rest }, [rest.buffer]);
      }
      this.abschliessen(this.jetzt);
    }
    this.jetzt = null;
    this.laesstAus = false;
    this.umtaster = null;
    this.vorrat = [];
  }

  private abschliessen(a: Abschnitt<Z>): void {
    this.schicken({ art: 'ende', sitzung: a.nr });
  }

  schliessen(): void {
    this.zu = true;
    this.jetzt = null;
    this.abschnitte.clear();
    this.arbeiter.terminate();
  }

  private get faktor(): number {
    return this.sprechen > 0 ? this.rechnen / this.sprechen : 0;
  }

  private aufheben(a: Abschnitt<Z>, happen: Float32Array): void {
    const zuViel = Math.max(0, a.ton.length + happen.length - TON_HOECHSTENS_S * RATE);
    const neu = new Float32Array(a.ton.length - zuViel + happen.length);
    neu.set(a.ton.subarray(zuViel));
    neu.set(happen, a.ton.length - zuViel);
    a.ton = neu;
    a.verworfen += zuViel;
  }

  /** Den Ton eines Satzes herausnehmen; alles davor wird vergessen. */
  private tonVon(a: Abschnitt<Z>, start: number, ende: number): Float32Array | null {
    if (!a.wahl.behalten) return null;
    const von = Math.max(0, Math.round((start - RAND_S) * RATE) - a.verworfen);
    const bis = Math.min(a.ton.length, Math.round((ende + RAND_S) * RATE) - a.verworfen);
    const stueck = bis > von ? a.ton.slice(von, bis) : null;
    // Der Rand danach kann schon zum nächsten Satz gehören.
    const weg = Math.max(0, Math.min(a.ton.length, Math.round(ende * RATE) - a.verworfen));
    a.ton = a.ton.slice(weg);
    a.verworfen += weg;
    return stueck;
  }

  private stand(s: Extract<Antwort, { art: 'stand' }>): void {
    this.offen = Math.max(0, this.offen - s.samples);
    if (s.samples > 0) {
      // Ältere Messungen verblassen (Halbwertszeit gut 10 s): Handys drosseln.
      this.rechnen = this.rechnen * 0.99 + s.ms / 1000;
      this.sprechen = this.sprechen * 0.99 + s.samples / RATE;
      if (this.sprechen > 5) this.ruf.tempo(this.faktor, false);
    }
    const a = this.abschnitte.get(s.sitzung);
    if (!a) return;
    for (const e of s.ereignisse) this.ereignis(a, e);
    if (s.ende) {
      if (a.gezeigt) this.ruf.teil(a.id, '', a.wahl.zweck);
      this.abschnitte.delete(s.sitzung);
      this.ruf.ende?.(a.wahl.zweck);
    }
  }

  private ereignis(a: Abschnitt<Z>, e: Ereignis): void {
    if (e.type === 'partial') {
      const text = worte([...e.open, ...e.tail]);
      if (text === a.gezeigt) return;
      a.gezeigt = text;
      this.ruf.teil(a.id, text, a.wahl.zweck);
    } else if (e.type === 'commit' && e.words.length > 0) {
      const { start } = e.words[0];
      const { end } = e.words[e.words.length - 1];
      this.ruf.satz({
        id: a.id,
        text: worte(e.words),
        beginn: a.beginn + start * 1000,
        ton: this.tonVon(a, start, end),
        luecke: a.luecke,
        zweck: a.wahl.zweck,
      });
      a.luecke = false;
      a.gezeigt = '';
      a.id = this.neueId();
    }
  }
}
