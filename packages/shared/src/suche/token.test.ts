/**
 * Suchform und Token gegen die gemeinsamen Testdaten.
 *
 * Dieselbe Datei prüft `apps/api/src/suche_token.rs` (Rust-Zwilling) und
 * `apps/api/tests/suche_teilwort.rs` (SQL-Funktion `suchform`). Weichen die
 * drei voneinander ab, fände ein späterer blinder Index nicht, was der Server
 * heute findet.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import {
  bewerten,
  relevanzAusToken,
  suchAnfrage,
  suchform,
  suchToken,
  trefferStellen,
  type Suchbegriff,
} from './token.js';

interface Daten {
  faelle: { text: string; suchform: string; token: string[] }[];
  anfragen: {
    anfrage: string;
    begriffe: Suchbegriff[];
    treffer: {
      text: string;
      relevanz: number | null;
      relevanzToken: number | null;
      stellen: [number, number][];
    }[];
  }[];
}

const hier = dirname(fileURLToPath(import.meta.url));
const daten: Daten = JSON.parse(
  readFileSync(resolve(hier, '../testdaten/suche_token.json'), 'utf8'),
);
const texte = daten.faelle.map((fall) => fall.text);

describe('suchform und suchToken', () => {
  it('hat Testfälle', () => {
    expect(daten.faelle.length).toBeGreaterThan(20);
  });
  for (const fall of daten.faelle) {
    it(JSON.stringify(fall.text.slice(0, 40)), () => {
      expect(suchform(fall.text)).toBe(fall.suchform);
      expect(suchToken(fall.text)).toEqual(fall.token);
    });
  }
});

describe('suchAnfrage, Relevanz und Hervorheben', () => {
  for (const fall of daten.anfragen) {
    it(fall.anfrage, () => {
      const anfrage = suchAnfrage(fall.anfrage);
      expect(anfrage).toEqual(fall.begriffe);
      const erwartet = new Map(fall.treffer.map((t) => [t.text, t]));
      for (const text of texte) {
        const t = erwartet.get(text);
        expect(bewerten(text, anfrage)).toBe(t?.relevanz ?? null);
        expect(relevanzAusToken(suchToken(text), anfrage)).toBe(t?.relevanzToken ?? null);
        if (t) expect(trefferStellen(text, anfrage)).toEqual(t.stellen);
      }
    });
  }
});

describe('Erwartungen des Anwenders', () => {
  const begriffe = suchAnfrage('geh');
  it('„geh“ findet Wortanfänge und Wortinneres', () => {
    for (const text of ['geh', 'gehe', 'gehen', 'geheim', 'Ausgehen']) {
      expect(bewerten(text, begriffe), text).not.toBeNull();
    }
    expect(bewerten('gegangen', begriffe)).toBeNull();
  });
  it('ganzes Wort vor Wortanfang vor Wortinnerem', () => {
    expect(bewerten('geh', begriffe)).toBeGreaterThan(bewerten('gehen', begriffe)!);
    expect(bewerten('gehen', begriffe)).toBeGreaterThan(bewerten('Ausgehen', begriffe)!);
  });
  it('Umlaute in beide Richtungen', () => {
    expect(bewerten('Straße', suchAnfrage('strasse'))).toBe(3);
    expect(bewerten('Strasse', suchAnfrage('straße'))).toBe(3);
    expect(bewerten('Müller', suchAnfrage('mueller'))).toBe(3);
    expect(bewerten('Mueller', suchAnfrage('Müller'))).toBe(3);
  });
  it('markiert genau den Teil im Original', () => {
    const text = 'Ausgehen ist geheim';
    const stellen = trefferStellen(text, begriffe);
    expect(stellen.map(([a, b]) => text.slice(a, b))).toEqual(['geh', 'geh']);
    const strasse = 'In der Straße';
    expect(
      trefferStellen(strasse, suchAnfrage('strasse')).map(([a, b]) => strasse.slice(a, b)),
    ).toEqual(['Straße']);
  });
  it('zwei Zeichen nur als Wortanfang', () => {
    expect(bewerten('Ausgehen', suchAnfrage('ge'))).toBeNull();
    expect(bewerten('gehen', suchAnfrage('ge'))).toBe(2);
  });
});
