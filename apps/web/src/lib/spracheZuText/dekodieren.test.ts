import { describe, expect, it } from 'vitest';
import {
  Abgebrochen,
  EOT,
  istStille,
  KEINE_SPRACHE,
  naechstesToken,
  OHNE_ZEITMARKEN,
  SOT,
  spracheWaehlen,
  sprachToken,
  stueckDekodieren,
  textFuegen,
  TRANSKRIBIEREN,
  whisperCode,
  wiederholungKappen,
  type Dekoder,
} from './dekodieren.js';

const V = 51_865;
const logits = (werte: Record<number, number>, rest = -10) => {
  const z = new Float32Array(V).fill(rest);
  for (const [id, w] of Object.entries(werte)) z[Number(id)] = w;
  return z;
};

describe('Sprachen', () => {
  it('Token wie in generation_config.json', () => {
    expect(sprachToken('en')).toBe(50259);
    expect(sprachToken('de')).toBe(50261);
    expect(sprachToken('af')).toBe(50327);
    expect(sprachToken('su')).toBe(50357);
    expect(sprachToken('xx')).toBeNull();
  });
  it('Wünsche auf Whisper-Codes', () => {
    expect(whisperCode('de-AT')).toBe('de');
    expect(whisperCode('nb')).toBe('no');
    expect(whisperCode('jv')).toBe('jw');
    expect(whisperCode('tlh')).toBeNull();
  });
  it('wählt die wahrscheinlichste – auf Wunsch nur unter erlaubten', () => {
    const z = logits({ [sprachToken('en')!]: 5, [sprachToken('de')!]: 4, [sprachToken('nl')!]: 1 });
    expect(spracheWaehlen(z).sprache).toBe('en');
    const nurDeNl = spracheWaehlen(z, ['de', 'nl']);
    expect(nurDeNl.sprache).toBe('de');
    expect(nurDeNl.sicher).toBeGreaterThan(0.9);
  });
});

describe('naechstesToken', () => {
  it('nie ein Sondertoken ausser dem Ende', () => {
    const z = logits({ [SOT]: 50, [OHNE_ZEITMARKEN + 5]: 40, 1000: 1 });
    expect(naechstesToken(z, false).id).toBe(1000);
  });
  it('am Anfang weder Leerzeichen noch Ende', () => {
    const z = logits({ 220: 9, [EOT]: 8, 77: 1 });
    expect(naechstesToken(z, true).id).toBe(77);
    expect(naechstesToken(z, false).id).toBe(220);
  });
  it('unterdrückte Satzzeichen (suppress_tokens)', () => {
    expect(naechstesToken(logits({ 1: 9, 5: 2 }), false).id).toBe(5);
  });
  it('logProb ist ≤ 0', () => {
    expect(naechstesToken(logits({ 5: 2 }), false).logProb).toBeLessThanOrEqual(0);
  });
});

describe('wiederholungKappen', () => {
  it('kappt „Danke. Danke. …“ auf ein Vorkommen', () => {
    const muster = [10, 11, 12];
    const ids = [1, 2, ...muster, ...muster, ...muster, ...muster, ...muster];
    expect(wiederholungKappen(ids)).toBe(5);
  });
  it('lässt normalen Text', () => {
    expect(wiederholungKappen([1, 2, 3, 4, 5, 6, 7, 8, 9])).toBeNull();
    expect(wiederholungKappen([7, 7, 7])).toBeNull();
  });
});

/** Ein Dekoder, der eine feste Folge sagt. */
function folge(ids: number[], stille = 0): Dekoder & { eingaben: number[][] } {
  let pos = 0;
  const eingaben: number[][] = [];
  return {
    eingaben,
    neu() {
      pos = 0;
    },
    async schritt(neu) {
      eingaben.push([...neu]);
      const zeilen = neu.map(() => logits({ [KEINE_SPRACHE]: stille }));
      zeilen[zeilen.length - 1] = logits({ [ids[pos] ?? EOT]: 20 });
      pos++;
      return zeilen;
    },
  };
}

describe('stueckDekodieren', () => {
  it('beginnt mit SOT, Sprache, transkribieren, ohne Zeitmarken und hört beim Ende auf', async () => {
    const d = folge([100, 101, 102]);
    const e = await stueckDekodieren(d, 'de');
    expect(d.eingaben[0]).toEqual([SOT, sprachToken('de'), TRANSKRIBIEREN, OHNE_ZEITMARKEN]);
    expect(e.ids).toEqual([100, 101, 102]);
    expect(d.eingaben.slice(1)).toEqual([[100], [101], [102]]);
  });
  it('höchstens maxTokens', async () => {
    const e = await stueckDekodieren(folge(Array.from({ length: 50 }, (_, i) => 200 + i)), 'en', {
      maxTokens: 10,
    });
    expect(e.ids).toHaveLength(10);
  });
  it('bricht ab, wenn verlangt', async () => {
    await expect(
      stueckDekodieren(folge([1000, 1001]), 'de', { abgebrochen: () => true }),
    ).rejects.toBeInstanceOf(Abgebrochen);
  });
  it('Stille: hohe „niemand spricht“-Wahrscheinlichkeit und unsicherer Text', () => {
    expect(istStille({ ids: [1], stille: 0.9, mittlereLogProb: -2 })).toBe(true);
    expect(istStille({ ids: [1], stille: 0.9, mittlereLogProb: -0.2 })).toBe(false);
    expect(istStille({ ids: [1], stille: 0.1, mittlereLogProb: -3 })).toBe(false);
  });
});

describe('textFuegen', () => {
  it('glättet Leerraum', () => {
    expect(textFuegen([' Hallo  du', '', ' wie geht’s? '])).toBe('Hallo du wie geht’s?');
  });
});
