import { describe, expect, it } from 'vitest';
import type { Antwort, Auftrag } from '../../lib/tinyasr/tinyasr.worker.js';
import { LiveSchreiber, type Satz } from './live.js';

/** Ein Worker, der erst antwortet, wenn der Test es sagt. */
function aufbau(behalten = true) {
  const post: Auftrag[] = [];
  const w = { postMessage: (a: Auftrag) => post.push(a), terminate: () => {}, onmessage: null };
  const saetze: Satz<string>[] = [];
  const teile: string[] = [];
  let rueckstand = 0;
  let id = 0;
  const live = new LiveSchreiber<string>(
    { id: 'x', sprachen: ['de'], groesse: 1, dateien: [] },
    {
      teil: (i, t, z) => teile.push(`${i}:${t}:${z}`),
      satz: (s) => saetze.push(s),
      tempo: (_, r) => (rueckstand += r ? 1 : 0),
      fehler: () => {},
    },
    () => `s${++id}`,
    () => w as unknown as Worker,
  );
  const antwort = (a: Partial<Extract<Antwort, { art: 'stand' }>>) =>
    (w.onmessage as unknown as (e: { data: Antwort }) => void)({
      data: { art: 'stand', sitzung: 1, ms: 1, samples: 0, ereignisse: [], ende: false, ...a },
    });
  const wahl = { sprache: 'de', namen: '', sparsam: false, rate: 16_000, behalten, zweck: 'alt' };
  live.beginnen(wahl);
  /** Eine Sekunde, deren Werte ihre Nummer tragen. */
  const sekunde = (n: number) =>
    live.einspeisen(new Float32Array(16_000).fill(n), 1_000_000 + n * 1000);
  return { live, post, saetze, teile, antwort, wahl, sekunde, rueckstand: () => rueckstand };
}
const wort = (text: string, start: number, end: number) => ({ text, start, end });

describe('LiveSchreiber', () => {
  it('Vorschau und fertiger Satz tragen dieselbe Kennung, der nächste eine neue', () => {
    const t = aufbau();
    for (let n = 1; n <= 5; n++) t.sekunde(n);
    t.antwort({ ereignisse: [{ type: 'partial', open: [wort('Hal', 1, 2)], tail: [] }] });
    t.antwort({
      ereignisse: [{ type: 'commit', words: [wort('Hallo', 1, 1.5), wort('du.', 1.5, 2)] }],
    });
    t.antwort({ ereignisse: [{ type: 'partial', open: [wort('Und', 3, 4)], tail: [] }] });
    expect(t.teile).toEqual(['s1:Hal:alt', 's2:Und:alt']);
    expect(t.saetze[0]).toMatchObject({ id: 's1', text: 'Hallo du.', beginn: 1_001_000 });
    // 0,6 s bis 2,4 s – mit Rand davor und danach.
    expect(t.saetze[0].ton).toHaveLength(1.8 * 16_000);
  });

  it('der Ton des zweiten Satzes stimmt, obwohl der erste schon vergessen ist', () => {
    const t = aufbau();
    for (let n = 1; n <= 6; n++) t.sekunde(n);
    t.antwort({ ereignisse: [{ type: 'commit', words: [wort('a', 0, 2)] }] });
    t.antwort({ ereignisse: [{ type: 'commit', words: [wort('b', 4, 5)] }] });
    const { ton } = t.saetze[1];
    expect(ton).toHaveLength(1.8 * 16_000);
    expect(ton?.[ton.length >> 1]).toBe(5);
  });

  it('ohne Bedarf bleibt kein Ton', () => {
    const t = aufbau(false);
    t.sekunde(1);
    t.antwort({ ereignisse: [{ type: 'commit', words: [wort('a', 0, 1)] }] });
    expect(t.saetze[0].ton).toBeNull();
  });

  it('nach einem Wechsel gehört der Rest noch zum alten Zweck', () => {
    const t = aufbau();
    t.sekunde(1);
    t.live.beginnen({ ...t.wahl, zweck: 'neu' });
    t.antwort({ ereignisse: [{ type: 'commit', words: [wort('Rest', 0, 1)] }], ende: true });
    expect(t.saetze.map((s) => s.zweck)).toEqual(['alt']);
    // Danach weiss niemand mehr etwas von dem alten Abschnitt.
    t.antwort({ ereignisse: [{ type: 'commit', words: [wort('spät', 0, 1)] }] });
    expect(t.saetze).toHaveLength(1);
  });

  it('kommt es nicht nach, lässt es aus und sagt es – statt endlos hinterherzuhinken', () => {
    const t = aufbau();
    for (let n = 1; n <= 12; n++) t.sekunde(n);
    const toene = () => t.post.filter((a) => a.art === 'ton').length;
    expect(toene()).toBe(9);
    expect(t.rueckstand()).toBe(1);
    t.antwort({ samples: 9 * 16_000, ende: true });
    t.sekunde(13);
    expect(toene()).toBe(10);
    t.antwort({ sitzung: 2, ereignisse: [{ type: 'commit', words: [wort('wieder', 0, 1)] }] });
    expect(t.saetze[0]).toMatchObject({ luecke: true, text: 'wieder' });
  });
});
