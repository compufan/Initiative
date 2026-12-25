import { describe, expect, it } from 'vitest';
import { lesen, schreiben, type Nachricht } from './nachricht.js';

const text: Nachricht = {
  t: 'text',
  id: 'x1',
  text: 'Hallo',
  sprache: 'de',
  beginn: 5,
  protokoll: null,
  anzeigen: true,
};

describe('Nachrichten im Anruf', () => {
  it('kommt an, wie sie abging', () => {
    const alle: Nachricht[] = [
      text,
      { t: 'hallo', antwort: true },
      { t: 'bitte' },
      {
        t: 'protokoll',
        id: 'p',
        status: 'wartet',
        einverstanden: ['a'],
        server: null,
        kurz: false,
      },
      {
        t: 'protokoll',
        id: 'p',
        status: 'laeuft',
        einverstanden: ['a'],
        server: ['a'],
        kurz: true,
      },
      { t: 'teil', id: 'x1', text: '', sprache: 'de' },
      { t: 'besser', id: 'x1', text: 'Hallo du', protokoll: 'p' },
      { t: 'protokoll-ja', id: 'p', ohneText: false, server: true, kurz: true },
      { t: 'protokoll-zurueck', id: 'p', loeschen: true },
    ];
    for (const n of alle) expect(lesen(schreiben(n, 'anna'), 'anna')).toEqual(n);
  });

  it('gilt nur von dem, der darin steht', () => {
    expect(lesen(schreiben({ t: 'protokoll-nein', id: 'p' }, 'anna'), 'bodo')).toBe(null);
  });

  it('das Ja einer älteren Fassung gilt nie für den Server', () => {
    const alt = (teil: object) => lesen(JSON.stringify({ v: 1, von: 'a', id: 'p', ...teil }), 'a');
    expect(alt({ t: 'protokoll-ja', ohneText: false })).toMatchObject({ server: false });
    expect(alt({ t: 'protokoll-ja', ohneText: false, server: 'ja' })).toMatchObject({
      server: false,
    });
    expect(alt({ t: 'protokoll', status: 'laeuft', einverstanden: ['a'] })).toMatchObject({
      server: null,
    });
  });

  it('nimmt nichts an, was nicht genau passt', () => {
    const mit = (teil: object) => lesen(JSON.stringify({ ...text, v: 1, von: 'a', ...teil }), 'a');
    expect(mit({})).toEqual(text);
    for (const falsch of [
      { v: 2 },
      { text: '  ' },
      { text: 'x'.repeat(2001) },
      { sprache: '<b>' },
      { beginn: 'jetzt' },
      { protokoll: 3 },
      { t: 'unbekannt' },
      { id: '' },
    ]) {
      expect(mit(falsch)).toBeNull();
    }
    for (const roh of ['', '{', 'null', '[]', new ArrayBuffer(4), 'x'.repeat(20_000)]) {
      expect(lesen(roh, 'a')).toBeNull();
    }
  });
});
