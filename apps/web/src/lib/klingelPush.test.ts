import { describe, expect, it } from 'vitest';
import type { PushPayload } from '@initiative/shared';
import { KLINGEL_VORGABE, MUSTER, klingelnPruefen } from './klingelEinstellung.js';
import { anrufAusPush, klingelArt, klingelVibration } from './klingelPush.js';

const push = (teil: Partial<PushPayload> & Record<string, unknown>) =>
  ({ title: '', body: '', url: '/', kind: 'anruf', ...teil }) as PushPayload;

describe('Anruf-Mitteilungen', () => {
  it('erkennt den Anruf am Tag und nimmt nur den passenden Nachweis', () => {
    const klingeln = { person: 'p', anruf: 'a-1', nachweis: 'n' };
    expect(anrufAusPush(push({ tag: 'anruf:a-1', klingeln }))).toEqual({
      anrufId: 'a-1',
      klingelt: true,
      nachweis: klingeln,
    });
    expect(anrufAusPush(push({ tag: 'gruppenanruf:b', kind: 'gruppenanruf', klingeln }))).toEqual({
      anrufId: 'b',
      klingelt: true,
      nachweis: null,
    });
    expect(anrufAusPush(push({ tag: 'anruf:a-1', kind: 'anruf-ende' }))?.klingelt).toBe(false);
    expect(anrufAusPush(push({ tag: 'conversation:x', kind: 'message' }))).toBeNull();
    expect(anrufAusPush(push({ tag: undefined }))).toBeNull();
  });

  const lage = {
    kind: 'gruppenanruf',
    vorbei: false,
    appOffen: false,
    steht: false,
    mussZeigen: false,
    einstellung: KLINGEL_VORGABE,
  };

  it('klingelt nur, wenn der Anruf noch läuft und die App zu ist', () => {
    expect(klingelArt(lage)).toBe('klingeln');
    expect(klingelArt({ ...lage, steht: true })).toBe('klingeln');
    expect(klingelArt({ ...lage, vorbei: true })).toBe('nichts');
    // Safari verlangt zu jedem Push eine Mitteilung – dann eine stille.
    expect(klingelArt({ ...lage, vorbei: true, mussZeigen: true })).toBe('still');
    expect(klingelArt({ ...lage, appOffen: true })).toBe('still');
  });

  it('meldet Gruppenanrufe nur einmal, wenn sie nicht klingeln sollen', () => {
    const einstellung = { ...KLINGEL_VORGABE, gruppen: false };
    expect(klingelArt({ ...lage, einstellung })).toBe('melden');
    expect(klingelArt({ ...lage, einstellung, steht: true })).toBe('nichts');
    // Wer gemeint ist (Anruf zu zweit, dazugeholt), bei dem klingelt es.
    expect(klingelArt({ ...lage, einstellung, kind: 'anruf' })).toBe('klingeln');
  });

  it('nimmt das gewählte Vibrationsmuster, „aus“ ausdrücklich', () => {
    expect(klingelVibration({ ...KLINGEL_VORGABE, vibration: 'herzschlag' })).toEqual(
      MUSTER.herzschlag,
    );
    expect(klingelVibration({ ...KLINGEL_VORGABE, vibration: 'aus' })).toEqual([0]);
  });
});

describe('Klingel-Einstellung', () => {
  it('macht aus Kaputtem die Vorgabe', () => {
    for (const roh of [null, undefined, 'x', 7, {}, { melodie: 'boese', lautstaerke: 'laut' }]) {
      expect(klingelnPruefen(roh)).toEqual(KLINGEL_VORGABE);
    }
    expect(
      klingelnPruefen({
        melodie: 'eigen',
        lautstaerke: 250,
        vibration: 'aus',
        gruppen: false,
        eigenerName: 'ton.mp3',
      }),
    ).toEqual({
      melodie: 'eigen',
      lautstaerke: 100,
      vibration: 'aus',
      gruppen: false,
      eigenerName: 'ton.mp3',
    });
  });
});
