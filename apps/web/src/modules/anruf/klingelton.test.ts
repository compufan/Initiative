import { describe, expect, it } from 'vitest';
import { MELODIEN } from '../../lib/klingelEinstellung.js';
import { periodeMs, tonfolge, verstaerkung } from './klingelton.js';

describe('Klingeltöne', () => {
  it.each(MELODIEN)('%s: hörbar, mit Pause, nicht länger als vier Sekunden', (melodie) => {
    const folge = tonfolge('eingehend', melodie);
    expect(folge.some((t) => t.hz > 300)).toBe(true);
    expect(folge.at(-1)).toMatchObject({ hz: 0 });
    expect(folge.at(-1)!.ms).toBeGreaterThanOrEqual(1000);
    expect(periodeMs(folge)).toBeLessThanOrEqual(4500);
    // Die Hüllkurve braucht 30 ms Platz.
    for (const t of folge) expect(t.ms).toBeGreaterThanOrEqual(30);
  });

  it('klingen verschieden', () => {
    const alle = MELODIEN.map((m) => JSON.stringify(tonfolge('eingehend', m)));
    expect(new Set(alle).size).toBe(MELODIEN.length);
  });

  it('Lautstärke: null ist still, hundert übersteuert nicht', () => {
    expect(verstaerkung(0, false)).toBe(0);
    expect(verstaerkung(100, false)).toBeCloseTo(0.6);
    expect(verstaerkung(100, true)).toBe(1);
    expect(verstaerkung(500, true)).toBe(1);
    expect(verstaerkung(50, false)).toBeLessThan(verstaerkung(80, false));
  });
});
