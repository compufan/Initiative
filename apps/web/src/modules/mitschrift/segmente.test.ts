import { describe, expect, it } from 'vitest';
import { LAENGSTENS_S, Segmentierer, type Abschnitt } from './segmente.js';

const RATE = 16_000;

/** Ein Ton (oder leises Rauschen) von `s` Sekunden. */
function ton(s: number, pegel: number): Float32Array {
  const aus = new Float32Array(Math.round(s * RATE));
  for (let i = 0; i < aus.length; i++) aus[i] = pegel * Math.sin((2 * Math.PI * 300 * i) / RATE);
  return aus;
}

function durch(seg: Segmentierer, teile: Float32Array[]): Abschnitt[] {
  const alles = new Float32Array(teile.reduce((n, t) => n + t.length, 0));
  let pos = 0;
  for (const t of teile) {
    alles.set(t, pos);
    pos += t.length;
  }
  const fertig: Abschnitt[] = [];
  for (let ab = 0; ab < alles.length; ab += 4096) {
    const bis = Math.min(alles.length, ab + 4096);
    fertig.push(...seg.einspeisen(alles.slice(ab, bis), (bis / RATE) * 1000));
  }
  return fertig;
}

describe('Segmentierer', () => {
  it('teilt an Sprechpausen und weiss, wann der Satz begann', () => {
    const a = durch(new Segmentierer(RATE), [
      ton(2, 0.0005),
      ton(1.5, 0.2),
      ton(1, 0.0005),
      ton(2, 0.2),
      ton(1, 0.0005),
    ]);
    expect(a).toHaveLength(2);
    expect(a[0].beginn).toBeGreaterThan(1600);
    expect(a[0].beginn).toBeLessThan(2050);
    expect(a[0].dauerS).toBeGreaterThan(1.5);
    expect(a[0].dauerS).toBeLessThan(2.6);
    expect(a[1].beginn).toBeGreaterThan(4100);
  });

  it('gibt bei Stille, leisem Rauschen und einem Klick nichts heraus', () => {
    expect(durch(new Segmentierer(RATE), [ton(20, 0)])).toEqual([]);
    expect(durch(new Segmentierer(RATE), [ton(20, 0.001)])).toEqual([]);
    expect(durch(new Segmentierer(RATE), [ton(2, 0), ton(0.05, 0.5), ton(2, 0)])).toEqual([]);
  });

  it('schneidet ohne Pause spätestens nach der Höchstdauer, ohne etwas zu verlieren', () => {
    const seg = new Segmentierer(RATE);
    const a = durch(seg, [ton(1, 0), ton(20, 0.2), ton(1, 0)]);
    expect(a.length).toBeGreaterThanOrEqual(3);
    for (const s of a) expect(s.dauerS).toBeLessThanOrEqual(LAENGSTENS_S);
    const summe = a.reduce((n, s) => n + s.dauerS, 0);
    expect(summe).toBeGreaterThan(20);
    expect(summe).toBeLessThan(21.5);
  });

  it('gibt beim Abschliessen den angefangenen Satz heraus, nach dem Verwerfen nichts', () => {
    const seg = new Segmentierer(RATE);
    durch(seg, [ton(1, 0), ton(1, 0.2)]);
    expect(seg.abschliessen(2000)?.dauerS).toBeGreaterThan(0.9);
    expect(seg.abschliessen(2000)).toBeNull();
    durch(seg, [ton(1, 0.2)]);
    seg.verwerfen();
    expect(seg.abschliessen(3000)).toBeNull();
  });
});
