import { describe, expect, it } from 'vitest';
import { auszug, suchtUeberhaupt, zeitraumGrenzen, JEDERZEIT } from './nachrichtenSuche.js';

describe('zeitraumGrenzen', () => {
  const jetzt = new Date('2026-12-22T12:00:00Z');
  it('Jederzeit: keine Grenzen', () => {
    expect(zeitraumGrenzen(JEDERZEIT, jetzt)).toEqual({});
  });
  it('Letzte 7 Tage', () => {
    expect(zeitraumGrenzen({ art: 'woche', von: '', bis: '' }, jetzt)).toEqual({
      von: '2026-12-15T12:00:00.000Z',
    });
  });
  it('eigener Zeitraum schliesst den Endtag ein', () => {
    const { von, bis } = zeitraumGrenzen({ art: 'eigen', von: '2026-01-01', bis: '2026-01-31' });
    expect(new Date(von!).getDate()).toBe(1);
    expect(new Date(bis!).getMonth()).toBe(1);
    expect(new Date(bis!).getDate()).toBe(1);
  });
});

describe('auszug', () => {
  it('zeigt den Treffer auch tief in langen Texten', () => {
    const text = `${'Vorrede '.repeat(30)}und dann Ausgehen am Abend ${'Nachrede '.repeat(30)}`;
    const teil = auszug(text, 'geh');
    expect(teil).toContain('Ausgehen');
    expect(teil.startsWith('…')).toBe(true);
  });
  it('kurze Texte bleiben ganz', () => {
    expect(auszug('Wir gehen', 'geh')).toBe('Wir gehen');
  });
});

describe('suchtUeberhaupt', () => {
  const basis = { begriff: '', art: null, sortierung: 'neu' as const, zeitraum: JEDERZEIT };
  it('ein Zeichen allein sucht nicht', () => {
    expect(suchtUeberhaupt({ ...basis, begriff: 'g' })).toBe(false);
  });
  it('zwei Zeichen oder ein Filter schon', () => {
    expect(suchtUeberhaupt({ ...basis, begriff: 'ge' })).toBe(true);
    expect(suchtUeberhaupt({ ...basis, art: 'links' })).toBe(true);
  });
});
