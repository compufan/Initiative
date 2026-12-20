import { describe, expect, it } from 'vitest';
import { tippFuer } from './tippZiel.js';

/** Ein Element-Ersatz: genug DOM für `closest`, `hasAttribute`, `getAttribute`. */
function element(attribute: Record<string, string>, eltern: FakeEl | null = null): FakeEl {
  const el: FakeEl = {
    eltern,
    hasAttribute: (name) => name in attribute,
    getAttribute: (name) => attribute[name] ?? null,
    closest(selektor) {
      const namen = selektor.split(',').map((teil) => teil.trim().slice(1, -1));
      let jetzt: FakeEl | null = el;
      while (jetzt) {
        const kandidat: FakeEl = jetzt;
        if (namen.some((name) => kandidat.hasAttribute(name))) return kandidat as never;
        jetzt = jetzt.eltern;
      }
      return null;
    },
  };
  return el;
}

interface FakeEl {
  eltern: FakeEl | null;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  closest(selektor: string): never | null;
}

describe('tippFuer', () => {
  it('zeigt data-tipp für Finger und Maus', () => {
    const knopf = element({ 'data-tipp': 'Löschen' });
    expect(tippFuer(knopf, 'finger')?.text).toBe('Löschen');
    expect(tippFuer(knopf, 'maus')?.text).toBe('Löschen');
  });

  it('zeigt data-tipp-zeigen nur der Maus', () => {
    const senden = element({ 'data-tipp-zeigen': 'Senden · lange drücken: Menü' });
    expect(tippFuer(senden, 'maus')?.text).toBe('Senden · lange drücken: Menü');
    expect(tippFuer(senden, 'finger')).toBeNull();
  });

  it('findet das Ziel auch von einem inneren Element aus', () => {
    const knopf = element({ 'data-tipp-zeigen': 'Mikrofon' });
    const symbol = element({}, knopf);
    expect(tippFuer(symbol, 'maus')?.element).toBe(knopf);
  });

  it('lässt beim Finger auf einem Zeigen-Element auch den äusseren Tipp weg', () => {
    // Sonst ginge mitten in der Aufnahme die Blase des Behälters auf.
    const behaelter = element({ 'data-tipp': 'Leiste' });
    const mikro = element({ 'data-tipp-zeigen': 'Halten: aufnehmen' }, behaelter);
    expect(tippFuer(mikro, 'finger')).toBeNull();
    expect(tippFuer(mikro, 'maus')?.text).toBe('Halten: aufnehmen');
  });

  it('ohne Ziel oder mit leerem Text: nichts', () => {
    expect(tippFuer(null, 'maus')).toBeNull();
    expect(tippFuer(element({}), 'maus')).toBeNull();
    expect(tippFuer(element({ 'data-tipp': '' }), 'finger')).toBeNull();
  });
});
