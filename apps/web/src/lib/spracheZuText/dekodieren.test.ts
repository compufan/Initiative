import { describe, expect, it } from 'vitest';
import {
  Abgebrochen,
  abschnitteLesen,
  EOT,
  fensterDekodieren,
  istErfunden,
  istStille,
  packRate,
  tokenWaehlen,
  V2,
  V3,
  wiederholteAbschnitte,
  ZEIT_SCHRITT,
  zufallAus,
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

describe('Sondertokens je Modell', () => {
  it('Tiny bis Small (99 Sprachen) wie generation_config.json', () => {
    expect(V2.transkribieren).toBe(50359);
    expect(V2.keineSprache).toBe(50362);
    expect(V2.ohneZeitmarken).toBe(50363);
    expect(V2.vortext).toBe(50361);
    expect(V2.ersteZeit).toBe(50364);
    expect(V2.vokabel).toBe(51865);
  });
  it('Large v3 / Turbo (100 Sprachen): alles um eins verschoben', () => {
    expect(V3.transkribieren).toBe(50360);
    expect(V3.keineSprache).toBe(50363);
    expect(V3.ohneZeitmarken).toBe(50364);
    expect(V3.vortext).toBe(50362);
    expect(V3.ersteZeit).toBe(50365);
    expect(V3.vokabel).toBe(51866);
    expect(sprachToken('yue', V3)).toBe(50358);
    expect(sprachToken('yue', V2)).toBeNull();
    expect(sprachToken('de', V3)).toBe(50261);
  });
});

describe('Zeitmarken-Regeln (ApplyTimestampRules)', () => {
  const T = V2;
  const z = (s: number) => T.ersteZeit + Math.round(s / ZEIT_SCHRITT);
  const zeile = (werte: Record<number, number>) => {
    const r = new Float32Array(T.vokabel).fill(-10);
    for (const [id, w] of Object.entries(werte)) r[Number(id)] = w;
    return r;
  };
  const wahl = { zeitmarken: true };
  it('zuerst eine Zeitmarke, und zwar in der ersten Sekunde', () => {
    expect(tokenWaehlen(zeile({ 500: 9, [z(0)]: 1 }), [], T, wahl).id).toBe(z(0));
    expect(tokenWaehlen(zeile({ [z(5)]: 9, [z(0.4)]: 2 }), [], T, wahl).id).toBe(z(0.4));
  });
  it('nach der Anfangsmarke Text, nach Text und Marke wieder eine Marke oder das Ende', () => {
    expect(tokenWaehlen(zeile({ [z(1)]: 9, 500: 1 }), [z(0)], T, wahl).id).toBe(500);
    expect(tokenWaehlen(zeile({ 600: 9, [z(2)]: 1 }), [z(0), 500, z(1.5)], T, wahl).id).toBe(z(2));
    expect(tokenWaehlen(zeile({ 600: 9, [EOT]: 1 }), [z(0), 500, z(1.5)], T, wahl).id).toBe(EOT);
  });
  it('nach einem Paar Text; Zeitmarken werden nie kleiner', () => {
    const bisher = [z(0), 500, z(1.5), z(1.5)];
    expect(tokenWaehlen(zeile({ [z(3)]: 9, 700: 1 }), bisher, T, wahl).id).toBe(700);
    const weiter = [...bisher, 700];
    expect(tokenWaehlen(zeile({ [z(1)]: 9, [z(2)]: 5 }), weiter, T, wahl).id).toBe(z(2));
  });
  it('sind Zeitmarken zusammen wahrscheinlicher als jedes Wort, kommt eine Zeitmarke', () => {
    // Text 600 ist das beste einzelne Token, aber viele Zeitmarken zusammen liegen vorn.
    const werte: Record<number, number> = { 600: 3 };
    for (let s = 2; s < 4; s += ZEIT_SCHRITT) werte[z(s)] = 0;
    expect(tokenWaehlen(zeile(werte), [z(0), 500], T, wahl).id).toBeGreaterThanOrEqual(T.ersteZeit);
  });
  it('Temperatur: mit festem Zufall reproduzierbar, nie ein gesperrtes Token', () => {
    const r = zeile({ 600: 2, 601: 2, [SOT]: 50 });
    const a = tokenWaehlen(r, [z(0)], T, { ...wahl, temperatur: 1, zufall: zufallAus(1) }).id;
    const b = tokenWaehlen(r, [z(0)], T, { ...wahl, temperatur: 1, zufall: zufallAus(1) }).id;
    expect(a).toBe(b);
    expect(a).not.toBe(SOT);
  });
});

describe('abschnitteLesen (Fortsetzen langer Nachrichten)', () => {
  const T = V2;
  const z = (s: number) => T.ersteZeit + Math.round(s / ZEIT_SCHRITT);
  it('vollständiges Ende: alles fertig, ganz weiter', () => {
    const ids = [z(0), 500, 501, z(4), z(4), 600, z(9)];
    const { abschnitte, vorschub } = abschnitteLesen(ids, T, 1500);
    expect(abschnitte.map((a) => [a.start, a.ende])).toEqual([
      [0, 4],
      [4, 9],
    ]);
    expect(vorschub).toBe(1500);
  });
  it('angeschnittener letzter Abschnitt: fällt weg, weiter an dessen Anfang', () => {
    // Das Fenster endete mitten im zweiten Satz (kein Schluss-Zeitstempel).
    const ids = [z(0), 500, 501, z(27.5), z(27.5), 600, 601];
    const { abschnitte, vorschub } = abschnitteLesen(ids, T, 1500);
    expect(abschnitte).toHaveLength(1);
    expect(abschnitte[0].ids).toEqual([z(0), 500, 501, z(27.5)]);
    expect(vorschub * ZEIT_SCHRITT).toBeCloseTo(27.5);
  });
  it('ohne Paar: ein Abschnitt, ganz weiter', () => {
    const { abschnitte, vorschub } = abschnitteLesen([z(0), 500, 501], T, 700);
    expect(abschnitte).toHaveLength(1);
    expect(vorschub).toBe(700);
  });
  it('nur Zeitmarken: nichts', () => {
    expect(abschnitteLesen([z(0)], T, 700).abschnitte).toEqual([]);
  });
});

describe('fensterDekodieren', () => {
  it('Vortext vor dem Anfang; „niemand spricht“ an der Stelle von SOT', async () => {
    const eingaben: number[][] = [];
    const d: Dekoder = {
      neu() {},
      async schritt(neu) {
        eingaben.push([...neu]);
        const zeilen = neu.map(() => logits({}));
        // Stille-Wahrscheinlichkeit nur an der SOT-Stelle hoch
        zeilen[3] = logits({ [KEINE_SPRACHE]: 30 });
        zeilen[zeilen.length - 1] = logits({ [EOT]: 20 });
        return zeilen;
      },
    };
    const e = await fensterDekodieren(d, 'de', { vortext: [11, 12] });
    expect(eingaben[0]).toEqual([V2.vortext, 11, 12, SOT, sprachToken('de'), TRANSKRIBIEREN]);
    expect(e.stille).toBeGreaterThan(0.9);
  });
  it('erkennt die Schleife und kappt sie', async () => {
    const e = await fensterDekodieren(folge(Array(40).fill(777)), 'de', { zeitmarken: false });
    expect(e.schleife).toBe(true);
    expect(e.ids.length).toBeLessThan(10);
  });
});

describe('Erfundenes und Wiederholtes', () => {
  it('kennt die Untertitel-Floskeln', () => {
    expect(istErfunden(' Untertitel im Auftrag des ZDF, 2017')).toBe(true);
    expect(istErfunden('Vielen Dank fürs Zuschauen!')).toBe(true);
    expect(istErfunden(' Thanks for watching.')).toBe(true);
    expect(istErfunden(' Wir sehen uns um acht am Bahnhof.')).toBe(false);
    expect(istErfunden('...')).toBe(true);
  });
  it('dreimal derselbe Abschnitt → einmal; zweimal darf sein', () => {
    expect(wiederholteAbschnitte(['A.', ' a', 'A!', 'B'])).toEqual(['A.', 'B']);
    expect(wiederholteAbschnitte(['Ja.', 'Ja.', 'Gut.'])).toEqual(['Ja.', 'Ja.', 'Gut.']);
  });
  it('packRate: Wiederholung lässt sich auffällig gut packen', async () => {
    expect(await packRate('Danke. '.repeat(40))).toBeGreaterThan(2.4);
    expect(
      await packRate(
        'Hallo Anna, ich komme heute etwas später, weil der Zug in Köln stehen geblieben ist.',
      ),
    ).toBeLessThan(2.4);
  });
});
