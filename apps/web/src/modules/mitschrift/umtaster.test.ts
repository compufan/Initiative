import { describe, expect, it } from 'vitest';
import { Umtaster } from './umtaster.js';

function lauf(rate: number, hz: number, haeppchen: number): Float32Array {
  const ein = Float32Array.from({ length: rate }, (_, i) =>
    Math.sin((2 * Math.PI * hz * i) / rate),
  );
  const u = new Umtaster(rate);
  const teile: number[] = [];
  for (let i = 0; i < ein.length; i += haeppchen) {
    teile.push(...u.einspeisen(ein.slice(i, i + haeppchen)));
  }
  return Float32Array.from(teile);
}
const staerke = (t: Float32Array) =>
  Math.sqrt(t.slice(200, -200).reduce((s, x) => s + x * x, 0) / (t.length - 400));

describe('Umtaster', () => {
  it.each([48_000, 44_100, 16_000])('%i Hz: Länge und Lautstärke stimmen', (rate) => {
    const t = lauf(rate, 440, 4096);
    expect(Math.abs(t.length - 16_000)).toBeLessThan(40);
    expect(staerke(t)).toBeCloseTo(Math.SQRT1_2, 2);
  });
  it('gleich, egal wie der Ton zerteilt ist', () => {
    const a = lauf(44_100, 440, 4096);
    const b = lauf(44_100, 440, 777);
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      if (Math.abs(a[i] - b[i]) > 2e-3) throw new Error(`bei ${i}: ${a[i] - b[i]}`);
    }
  });
  it('lässt nichts über 8 kHz hineinfalten', () => {
    expect(staerke(lauf(48_000, 12_000, 4096))).toBeLessThan(0.02);
  });
});
