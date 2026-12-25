import { describe, expect, it } from 'vitest';
import { aussicht, genauigkeit, heikel, urteil, zeileLesen } from './uci.js';

const linie = (cp: number, zug: string) => ({ nr: 1, cp, matt: null, zuege: [zug] });

describe('Stockfish verstehen', () => {
  it('liest Bewertung und Zugfolge', () => {
    expect(
      zeileLesen(
        'info depth 9 seldepth 12 multipv 2 score cp -31 nodes 5 nps 1 time 3 pv e7e5 g1f3',
      ),
    ).toEqual({ nr: 2, cp: -31, matt: null, zuege: ['e7e5', 'g1f3'] });
    expect(zeileLesen('info depth 3 score mate -2 pv a2a3')).toMatchObject({ matt: -2, cp: -9998 });
    expect(zeileLesen('info depth 3 score cp 20 lowerbound nodes 1 pv a2a3')).toBeNull();
    expect(zeileLesen('info string NNUE evaluation')).toBeNull();
  });
  it('Aussicht: ausgeglichen 50, Matt fast sicher', () => {
    expect(aussicht(0)).toBe(50);
    expect(aussicht(9998)).toBeGreaterThan(97);
    expect(aussicht(150) + aussicht(-150)).toBeCloseTo(100);
  });
  it('Urteil und Genauigkeit', () => {
    expect([0, 6, 12, 40].map(urteil)).toEqual(['gut', 'ungenau', 'fehler', 'patzer']);
    expect(genauigkeit([0, 0])).toBe(100);
    expect(genauigkeit([50])!).toBeLessThan(15);
    expect(genauigkeit([])).toBeNull();
  });
  it('heikel nur, wenn ein einziger Zug hält', () => {
    expect(heikel([linie(20, 'e2e4'), linie(10, 'd2d4')], null)).toBe(false);
    expect(heikel([linie(20, 'e2e4'), linie(-400, 'd2d4')], null)).toBe(true);
    // Zurückschlagen auf demselben Feld liegt auf der Hand.
    expect(heikel([linie(20, 'e4d5'), linie(-400, 'd2d4')], 'e6d5')).toBe(false);
    expect(heikel([linie(20, 'e2e4')], null)).toBe(false);
  });
});
