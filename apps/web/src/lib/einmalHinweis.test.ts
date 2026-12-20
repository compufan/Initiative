import { describe, expect, it } from 'vitest';
import { alsGesehenMerken, schonGesehen, type Ablage } from './einmalHinweis.js';

function ablage(): Ablage & { daten: Map<string, string> } {
  const daten = new Map<string, string>();
  return {
    daten,
    getItem: (k) => daten.get(k) ?? null,
    setItem: (k, v) => void daten.set(k, v),
  };
}

describe('einmalHinweis', () => {
  it('zeigt zuerst und merkt sich das Schliessen je Name', () => {
    const a = ablage();
    expect(schonGesehen('mikrofon-halten', a)).toBe(false);
    alsGesehenMerken('mikrofon-halten', a);
    expect(schonGesehen('mikrofon-halten', a)).toBe(true);
    expect(schonGesehen('pressen-halten', a)).toBe(false);
    expect([...a.daten.keys()]).toEqual(['initiative.hinweis.mikrofon-halten']);
  });

  it('übersteht gesperrten Speicher (privates Fenster)', () => {
    const kaputt: Ablage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
    };
    expect(schonGesehen('x', kaputt)).toBe(false);
    expect(() => alsGesehenMerken('x', kaputt)).not.toThrow();
    expect(schonGesehen('x', null)).toBe(false);
  });
});
