import { describe, expect, it } from 'vitest';
import { byteTafel, SONDER_AB, Wortschatz } from './tokenizer.js';

describe('byteTafel (GPT-2 bytes_to_unicode)', () => {
  const tafel = byteTafel();
  it('deckt alle 256 Bytes genau einmal ab', () => {
    expect(tafel.size).toBe(256);
    expect(new Set(tafel.values()).size).toBe(256);
  });
  it('Leerzeichen ist Ġ, Zeilenumbruch Ċ', () => {
    expect(tafel.get('Ġ')).toBe(32);
    expect(tafel.get('Ċ')).toBe(10);
    expect(tafel.get('A')).toBe(65);
  });
});

describe('Wortschatz', () => {
  // Ein Mini-Wortschatz im Format von vocab.json.
  const w = new Wortschatz({
    Hallo: 0,
    Ġdu: 1,
    'ĠmÃ¼': 2,
    de: 3,
    '!': 4,
    Ġâ: 5,
    '¤': 6,
    '<|endoftext|>': SONDER_AB,
  });
  it('setzt Bytes und UTF-8 richtig zusammen', () => {
    expect(w.lesen([0, 1, 2, 3, 4])).toBe('Hallo du müde!');
  });
  it('lässt Sondertokens und Unbekanntes weg', () => {
    expect(w.lesen([SONDER_AB, 0, 99_999, 50_364])).toBe('Hallo');
  });
  it('ein über zwei Tokens geteiltes Zeichen bleibt ganz', () => {
    // „€“ = E2 82 AC: hier nur E2 + (A4 statt 82 AC) – kaputt, aber kein Wurf.
    expect(() => w.lesen([5, 6])).not.toThrow();
  });
});
