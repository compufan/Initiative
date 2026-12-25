/**
 * TinyASR (GPL-3.0-or-later, siehe `QUELLE.md`) – die dünne Hülle um das WASM.
 *
 * Ohne Browser und ohne Netz, damit der Test dasselbe rechnet wie der Worker.
 * Die Schnittstelle ist die C-Schnittstelle der Bibliothek (`tinyasr.h`):
 * Speicher holen, füllen, aufrufen, freigeben. Zurück kommt JSON.
 */

export interface Wort {
  text: string;
  /** Sekunden seit Beginn der Sitzung. */
  start: number;
  end: number;
}

export type Ereignis =
  /** Endgültig – wird angehängt. */
  | { type: 'commit' | 'replace'; words: Wort[] }
  /** Noch nicht sicher – ersetzt die vorige Vorschau. */
  | { type: 'partial'; open: Wort[]; tail: Wort[] }
  /** Pause: `p` über 0,5 heisst, der Satz ist zu Ende. */
  | { type: 'eou'; at: number; p: number };

interface Ausfuhr {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_clock(): number;
  tinyasr_load(a: number, al: number, v: number, vl: number, e: number, el: number): number;
  tinyasr_session_new(
    m: number,
    sprache: number,
    uhr: number,
    beam: number,
    sparsam: number,
    e: number,
    el: number,
  ): number;
  tinyasr_session_set_context(s: number, t: number, d: number, c: number, wert: number): void;
  tinyasr_session_push(s: number, pcm: number, n: number): number;
  tinyasr_session_finish(s: number): number;
  tinyasr_session_free(s: number): void;
}

const FEHLER_PLATZ = 512;

export class TinyAsr {
  private constructor(
    private readonly x: Ausfuhr,
    private readonly modelle: number,
  ) {}

  /** `modell` und `vad`: schon entpackt (nicht `.gz`). */
  static async laden(
    programm: BufferSource,
    modell: Uint8Array,
    vad: Uint8Array,
  ): Promise<TinyAsr> {
    const { instance } = await WebAssembly.instantiate(programm, {
      env: { now: () => performance.now() / 1000 },
    });
    const x = instance.exports as unknown as Ausfuhr;
    const [a, al] = legen(x, modell);
    const [v, vl] = legen(x, vad);
    const e = x.tinyasr_alloc(FEHLER_PLATZ);
    const modelle = x.tinyasr_load(a, al, v, vl, e, FEHLER_PLATZ);
    const grund = modelle ? '' : text(x, e);
    x.tinyasr_dealloc(a, al);
    x.tinyasr_dealloc(v, vl);
    x.tinyasr_dealloc(e, FEHLER_PLATZ);
    if (!modelle) throw new Error(grund);
    return new TinyAsr(x, modelle);
  }

  /**
   * `namen`: Wörter, die wahrscheinlich fallen (wer im Anruf ist). `sparsam`
   * rechnet seltener an der Vorschau – für schwache Geräte.
   */
  sitzung(sprache: string, namen: string, sparsam: boolean): Sitzung {
    const { x } = this;
    const [s, sl] = legen(x, zeichen(sprache));
    const e = x.tinyasr_alloc(FEHLER_PLATZ);
    // beam 1: Mehr bringt live kaum etwas und kostet ein Vielfaches.
    const zeiger = x.tinyasr_session_new(
      this.modelle,
      s,
      x.tinyasr_clock(),
      1,
      sparsam ? 1 : 0,
      e,
      FEHLER_PLATZ,
    );
    const grund = zeiger ? '' : text(x, e);
    x.tinyasr_dealloc(s, sl);
    x.tinyasr_dealloc(e, FEHLER_PLATZ);
    if (!zeiger) throw new Error(grund);
    if (namen) {
      const [n, nl] = legen(x, zeichen(namen));
      x.tinyasr_session_set_context(zeiger, n, 0, 0, 0);
      x.tinyasr_dealloc(n, nl);
    }
    return new Sitzung(x, zeiger);
  }
}

export class Sitzung {
  constructor(
    private readonly x: Ausfuhr,
    private zeiger: number,
  ) {}

  /** Mono, 16 kHz, −1 … 1. */
  ton(pcm: Float32Array): Ereignis[] {
    if (!this.zeiger || pcm.length === 0) return [];
    const { x } = this;
    const bytes = pcm.length * 4;
    const p = x.tinyasr_alloc(bytes);
    new Float32Array(x.memory.buffer, p, pcm.length).set(pcm);
    const antwort = lesen(x, x.tinyasr_session_push(this.zeiger, p, pcm.length));
    x.tinyasr_dealloc(p, bytes);
    return antwort;
  }

  /** Den Rest ausgeben und die Sitzung freigeben. */
  ende(): Ereignis[] {
    if (!this.zeiger) return [];
    const antwort = lesen(this.x, this.x.tinyasr_session_finish(this.zeiger));
    this.x.tinyasr_session_free(this.zeiger);
    this.zeiger = 0;
    return antwort;
  }
}

const zeichen = (t: string) => new TextEncoder().encode(`${t.replaceAll('\0', '')}\0`);

function legen(x: Ausfuhr, bytes: Uint8Array): [number, number] {
  const p = x.tinyasr_alloc(bytes.length);
  new Uint8Array(x.memory.buffer).set(bytes, p);
  return [p, bytes.length];
}

function text(x: Ausfuhr, p: number): string {
  if (!p) return '';
  // Frisch holen: Wächst der Speicher, ist die alte Ansicht ungültig.
  const m = new Uint8Array(x.memory.buffer);
  const ende = m.indexOf(0, p);
  return new TextDecoder().decode(m.slice(p, ende));
}

function lesen(x: Ausfuhr, p: number): Ereignis[] {
  const roh = text(x, p);
  return roh ? (JSON.parse(roh) as Ereignis[]) : [];
}
