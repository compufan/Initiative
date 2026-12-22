import { describe, expect, it } from 'vitest';
import { abwesenheitText, laeuft, letzterTag, textVorschlag, zeitraum } from './abwesenheit.js';

describe('Abwesenheit: Anzeige', () => {
  it('bis ist ausschliesslich – gezeigt wird der letzte Tag', () => {
    expect(letzterTag(new Date(2027, 0, 4))).toBe('3.1.');
  });
  it('eigener Text, sonst „Abwesend bis …“', () => {
    const bis = new Date(2027, 0, 4).toISOString();
    expect(abwesenheitText({ bis, text: 'Im Urlaub bis 3.1.' })).toBe('Im Urlaub bis 3.1.');
    expect(abwesenheitText({ bis, text: null })).toBe('Abwesend bis 3.1.');
    expect(abwesenheitText({ bis, text: '  ' })).toBe('Abwesend bis 3.1.');
  });
  it('läuft nur bis „bis“', () => {
    const jetzt = new Date(2027, 0, 3, 12);
    expect(laeuft({ bis: new Date(2027, 0, 4).toISOString(), text: null }, jetzt)).toBe(true);
    expect(laeuft({ bis: new Date(2027, 0, 3).toISOString(), text: null }, jetzt)).toBe(false);
    expect(laeuft(undefined, jetzt)).toBe(false);
  });
});

describe('Abwesenheit: Zeitraum aus dem Formular', () => {
  const jetzt = new Date(2026, 11, 22, 10);
  it('heute = ab sofort (ohne von), bis = Mitternacht nach dem letzten Tag', () => {
    const r = zeitraum('2026-12-22', '2027-01-03', jetzt);
    expect(r).toEqual({ bis: new Date(2027, 0, 4).toISOString() });
  });
  it('später beginnend: mit von', () => {
    const r = zeitraum('2026-12-24', '2026-12-27', jetzt);
    expect(r).toEqual({
      von: new Date(2026, 11, 24).toISOString(),
      bis: new Date(2026, 11, 28).toISOString(),
    });
  });
  it('Fehler: Ende fehlt, vorbei oder vor dem Beginn', () => {
    expect(zeitraum('', '', jetzt)).toHaveProperty('fehler');
    expect(zeitraum('', '2026-12-20', jetzt)).toHaveProperty('fehler');
    expect(zeitraum('2026-12-30', '2026-12-24', jetzt)).toHaveProperty('fehler');
  });
  it('Textvorschlag', () => {
    expect(textVorschlag('2027-01-03')).toBe('Im Urlaub bis 3.1.');
  });
});
