import { describe, expect, it } from 'vitest';
import { fuerSeite, zusammenstellen } from './auswertung.js';
import { endwert, verlustVon } from './hilfe.js';
import { anzeige, ende, erlaubt, uci, verlauf, zugName } from './partie.js';

const MATT = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];

describe('Schach im Client', () => {
  it('spielt Züge nach und benennt sie', () => {
    const { fens, san } = verlauf(MATT);
    expect(fens).toHaveLength(5);
    expect(san).toEqual(['f3', 'e5', 'g4', 'Qh4#']);
    expect(anzeige('Qh4#', 'de')).toBe('Dh4#');
    expect(anzeige('Nxb8=Q', 'de')).toBe('Sxb8=D');
    expect(anzeige('Nf3', 'en')).toBe('Nf3');
    expect(zugName(fens[0]!, 'g1f3')).toBe('Sf3');
    expect(erlaubt(fens[0]!)).toHaveLength(20);
    // Rochade als Königszug, so versteht sie auch der Server.
    const vorRochade = verlauf(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5']).fens.at(-1)!;
    expect(erlaubt(vorRochade).map(uci)).toContain('e1g1');
  });

  it('erkennt das Ende', () => {
    expect(ende(MATT)).toEqual({ grund: 'matt', matt: true });
    expect(ende(MATT.slice(0, 3))).toBeNull();
    const hin = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
    expect(ende([...hin, ...hin])?.grund).toBe('stellung');
    expect(endwert(verlauf(MATT).fens.at(-1)!)).toBe(-10_000);
  });

  it('rechnet Fehler der richtigen Seite zu', () => {
    expect(verlustVon(0, 0)).toBe(0);
    expect(verlustVon(0, 10_000)).toBeGreaterThan(45);
    const a = zusammenstellen(MATT, [
      { cp: 30, bester: 'e2e4' },
      { cp: 60, bester: 'e7e5' },
      { cp: -60, bester: 'b1c3' },
      { cp: 9_999, bester: 'd8h4' },
      { cp: -10_000, bester: null },
    ]);
    expect(a.kurve[0]).toBeGreaterThan(50);
    expect(a.kurve.at(-1)).toBeLessThan(3);
    const weiss = fuerSeite(a, 'w');
    const schwarz = fuerSeite(a, 'b');
    expect(weiss.lehrreich.map((z) => z.nr)).toEqual([2]);
    expect(schwarz.genauigkeit).toBe(100);
    expect(weiss.genauigkeit!).toBeLessThan(80);
  });
});
