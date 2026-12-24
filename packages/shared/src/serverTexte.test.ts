import { afterEach, describe, expect, it } from 'vitest';
import { serverText } from './serverTexte.js';
import { spracheSetzen } from './sprache.js';

const EN = {
  Anruf: 'Call',
  'langsamer Modus: {dauer}': 'slow mode: {dauer}',
  'alle dürfen schreiben': 'everyone can write',
  'Diese Woche': 'This week',
  '☑️ Aufgabe: {titel}': '☑️ Task: {titel}',
};

describe('serverText', () => {
  afterEach(() => spracheSetzen('de', {}));

  it('lässt auf Deutsch alles, wie es ist', () => {
    expect(serverText('Anruf, 3:12')).toBe('Anruf, 3:12');
  });

  it('übersetzt Systemzeilen und Karten, nicht die Namen darin', () => {
    spracheSetzen('en', EN);
    expect(serverText('Anruf, 3:12')).toBe('Call, 3:12');
    expect(serverText('alle dürfen schreiben, langsamer Modus: 5 min')).toBe(
      'everyone can write, slow mode: 5 min',
    );
    expect(serverText('🔁 Putzdienst – Diese Woche: Anna, Anruf')).toBe(
      '🔁 Putzdienst – This week: Anna, Anruf',
    );
    expect(serverText('☑️ Aufgabe: Heute')).toBe('☑️ Task: Heute');
    expect(serverText('Neuer Name')).toBe('Neuer Name');
  });
});
