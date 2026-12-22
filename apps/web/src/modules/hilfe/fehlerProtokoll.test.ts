import { beforeEach, describe, expect, it } from 'vitest';
import {
  PLATZ,
  entschaerfen,
  letzteFehler,
  nurPfad,
  protokollLeeren,
  protokollieren,
} from './fehlerProtokoll.js';

describe('Fehlerprotokoll', () => {
  beforeEach(() => protokollLeeren());

  it('schwärzt Tokens, Adressen und Abfragen', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abcDEF123_-';
    const text = entschaerfen(
      `Fetch https://app.example/api/v1/media/1?t=geheim#x failed for tim@example.org with Bearer abc.def ${jwt} token=xyz`,
    );
    expect(text).not.toContain('geheim');
    expect(text).not.toContain('tim@example.org');
    expect(text).not.toContain(jwt);
    expect(text).not.toContain('abc.def');
    expect(text).not.toContain('xyz');
    expect(text).toContain('https://app.example/api/v1/media/1');
    expect(entschaerfen('x'.repeat(30) + ' ' + 'A'.repeat(64))).toContain('[lang]');
    expect(entschaerfen('a'.repeat(1000)).length).toBeLessThanOrEqual(300);
  });

  it('behält nur den Pfad einer Adresse', () => {
    expect(nurPfad('https://x.de/chats/42?token=1#a')).toBe('/chats/42');
    expect(nurPfad('/profil?x=1')).toBe('/profil');
    expect(nurPfad(undefined)).toBe('');
  });

  it('ist ein Ringpuffer und fasst Wiederholungen zusammen', () => {
    for (let i = 0; i < PLATZ + 20; i += 1) {
      protokollieren({ art: 'fehler', name: 'TypeError', text: `Fehler ${i}`, route: '/chats' });
    }
    const liste = letzteFehler();
    expect(liste).toHaveLength(PLATZ);
    expect(liste[0]?.text).toBe('Fehler 20');
    expect(liste[PLATZ - 1]?.text).toBe(`Fehler ${PLATZ + 19}`);

    protokollLeeren();
    protokollieren({ art: 'versprechen', name: 'Error', text: 'gleich', route: '/a' });
    protokollieren({ art: 'versprechen', name: 'Error', text: 'gleich', route: '/a' });
    expect(letzteFehler()).toHaveLength(1);
  });

  it('gibt eine Kopie heraus', () => {
    protokollieren({ art: 'fehler', name: 'Error', text: 'eins', route: '/a?b=1' });
    const kopie = letzteFehler();
    kopie[0]!.text = 'verändert';
    expect(letzteFehler()[0]?.text).toBe('eins');
    expect(letzteFehler()[0]?.route).toBe('/a');
  });
});
