/**
 * Laufenden Ton auf 16 kHz bringen, Häppchen für Häppchen und ohne Naht.
 * Derselbe gefensterte Sinc wie `umtasten` – nur merkt er sich, wo er war.
 * Rein (`umtaster.test.ts`).
 */
import { ABTASTRATE } from '../../lib/spracheZuText/audio.js';

const KERN = 8;
/** So fein ist die Lage zwischen zwei Werten aufgelöst. */
const PHASEN = 128;

export class Umtaster {
  private readonly schritt: number;
  private readonly breite: number;
  private readonly tafel: Float32Array[];
  private rest: Float32Array;
  /** Wo im `rest` der nächste Ausgangswert liegt. */
  private pos: number;

  constructor(rate: number) {
    this.schritt = rate / ABTASTRATE;
    const grenze = Math.min(1, ABTASTRATE / rate);
    this.breite = Math.ceil(KERN / grenze);
    this.tafel = Array.from({ length: PHASEN + 1 }, (_, ph) => {
      const g = new Float32Array(2 * this.breite);
      let summe = 0;
      for (let k = 0; k < g.length; k++) {
        const ab = k - this.breite + 1 - ph / PHASEN;
        const x = ab * grenze;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        g[k] = sinc * (0.5 + 0.5 * Math.cos((Math.PI * ab) / (this.breite + 1)));
        summe += g[k];
      }
      return g.map((w) => w / summe);
    });
    this.rest = new Float32Array(this.breite);
    this.pos = this.breite;
  }

  einspeisen(ton: Float32Array): Float32Array {
    if (this.schritt === 1) return ton;
    const alles = new Float32Array(this.rest.length + ton.length);
    alles.set(this.rest);
    alles.set(ton, this.rest.length);
    const aus: number[] = [];
    let { pos } = this;
    for (; Math.floor(pos) + this.breite < alles.length; pos += this.schritt) {
      const mitte = Math.floor(pos);
      const g = this.tafel[Math.round((pos - mitte) * PHASEN)];
      const ab = mitte - this.breite + 1;
      let summe = 0;
      for (let k = 0; k < g.length; k++) summe += alles[ab + k] * g[k];
      aus.push(summe);
    }
    const weg = Math.max(0, Math.floor(pos) - this.breite + 1);
    this.rest = alles.slice(weg);
    this.pos = pos - weg;
    return Float32Array.from(aus);
  }
}
