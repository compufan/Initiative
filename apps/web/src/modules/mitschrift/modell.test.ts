import { describe, expect, it } from 'vitest';
import type { WhisperPaket } from '../../lib/spracheZuText/ablage.js';
import { livePaketFuer, modellWaehlen, Tempo } from './modell.js';

const paket = (id: string, fuer: string, groesse: number) =>
  ({ id, fuer, groesse }) as unknown as WhisperPaket;
const ALLE = [
  paket('tiny', 'schwach', 40),
  paket('base', 'schwach', 77),
  paket('small', 'prozessor', 250),
];
const waehlen = (
  da: string[],
  klasse: 'schwach' | 'prozessor' | 'grafik',
  langsam: string[] = [],
) => {
  const w = modellWaehlen(ALLE, new Set(da), klasse, new Set(langsam));
  return w && `${w.paket.id}${w.fehlt ? '?' : ''}`;
};

describe('modellWaehlen', () => {
  it('nimmt nur kleine Modelle, das vorhandene vor dem Laden', () => {
    expect(waehlen([], 'prozessor')).toBe('base?');
    expect(waehlen([], 'schwach')).toBe('tiny?');
    expect(waehlen(['small'], 'grafik')).toBe('base?');
    expect(waehlen(['tiny'], 'prozessor')).toBe('tiny');
    expect(waehlen(['tiny', 'base'], 'schwach')).toBe('base');
  });
  it('weicht aus, wenn eins zu langsam war', () => {
    expect(waehlen(['tiny', 'base'], 'prozessor', ['base'])).toBe('tiny');
    expect(waehlen(['base'], 'prozessor', ['base'])).toBe('tiny?');
    expect(waehlen(['tiny', 'base'], 'prozessor', ['base', 'tiny'])).toBe('tiny');
  });
  it('ohne Katalog gibt es nichts', () => {
    expect(modellWaehlen([], new Set(), 'prozessor', new Set())).toBeNull();
  });
});

describe('Tempo', () => {
  it('meldet erst nach einigen Messungen, dann ehrlich', () => {
    const t = new Tempo();
    for (let i = 0; i < 3; i++) t.messen(8000, 4);
    expect(t.zuLangsam(0)).toBe(false);
    t.messen(8000, 4);
    expect(t.faktor).toBeCloseTo(2);
    expect(t.zuLangsam(0)).toBe(true);
  });
  it('schnell genug bleibt still, ausser es staut sich', () => {
    const t = new Tempo();
    for (let i = 0; i < 9; i++) t.messen(1000, 4);
    expect(t.zuLangsam(0)).toBe(false);
    expect(t.zuLangsam(9000)).toBe(true);
  });
});

describe('Live-Paket je Sprache', () => {
  const paket = (id: string, sprachen: string[]) => ({ id, sprachen, groesse: 1, dateien: [] });
  const pakete = [paket('nord', ['nl', 'no-Bokmål', 'no-Nynorsk']), paket('fr-de', ['fr', 'de'])];
  it('findet das Paket und wie die Sprache dort heisst', () => {
    expect(livePaketFuer(pakete, 'de')).toMatchObject({ paket: { id: 'fr-de' }, code: 'de' });
    expect(livePaketFuer(pakete, 'no')).toMatchObject({ paket: { id: 'nord' }, code: 'no-Bokmål' });
    expect(livePaketFuer(pakete, 'n')).toBeNull();
    expect(livePaketFuer([], 'de')).toBeNull();
  });
});
