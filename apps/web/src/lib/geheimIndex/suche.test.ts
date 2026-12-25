import { describe, expect, it, vi } from 'vitest';

vi.mock('../../state/session.js', () => ({
  useSession: { getState: () => ({ user: null }), subscribe: () => () => undefined },
}));

const { stauchen } = await import('./inhalt.js');
const { punkteFuer, stellenFuer } = await import('./suche.js');
const { geheimMischen } = await import('../../modules/files/dateiSuche.js');
const { markiert, trefferWoerter } = await import('../../modules/files/fundstellen.js');
type Treffer = import('../../modules/files/dateiSuche.js').DateiTreffer;

const v = (...x: number[]) => stauchen(x);

describe('Punkte auf dem Gerät', () => {
  const pdf = [
    {
      stufe: 'text' as const,
      inhalt: {
        modell: 'M',
        passagen: [
          { von: 1, bis: 1, text: 'Das Protokoll der Sitzung', vektor: v(1, 0) },
          { von: 2, bis: 2, text: 'Die Kaffeekasse hat einen Fehlbetrag', vektor: v(0, 1) },
        ],
      },
    },
  ];
  it('findet Wortteile und zitiert die Stelle', () => {
    const p = punkteFuer(pdf, 'ffeekass', {});
    expect(p?.zitat).toContain('Kaffeekasse');
    expect(p?.punkte).toBeGreaterThanOrEqual(30);
    expect(p?.punkte).toBeLessThanOrEqual(60);
    expect(punkteFuer(pdf, 'Kaffeekasse Mietvertrag', {})).toBeNull();
  });
  it('vergleicht Vektoren nur mit demselben Modell', () => {
    expect(punkteFuer(pdf, 'geld', { text: { modell: 'M', werte: [0, 1] } })?.zitat).toContain(
      'Kaffeekasse',
    );
    expect(punkteFuer(pdf, 'geld', { text: { modell: 'anderes', werte: [0, 1] } })).toBeNull();
  });
  it('springt bei Ton und Video an die Stelle', () => {
    const ton = [
      {
        stufe: 'ton' as const,
        inhalt: { passagen: [{ von: 30_000, text: 'der Gartenschlauch' }] },
      },
    ];
    expect(punkteFuer(ton, 'Gartenschlauch', {})?.stelleMs).toBe(30_000);
    const video = [
      {
        stufe: 'bild' as const,
        inhalt: { modell: 'B', passagen: [{ von: 5000, vektor: v(0.1, 0.99) }] },
      },
    ];
    expect(punkteFuer(video, 'hut', { bild: { modell: 'B', werte: [1, 0] } })?.stelleMs).toBe(5000);
  });
});

describe('Fundstellen auf dem Gerät', () => {
  const frage = { bild: { modell: 'B', werte: [1, 0] } };
  const foto = (ganz: number, teile: number[]) => [
    {
      stufe: 'bild' as const,
      inhalt: {
        modell: 'B',
        passagen: [{ vektor: v(ganz, 1) }, ...teile.map((t, teil) => ({ teil, vektor: v(t, 1) }))],
      },
    },
  ];
  it('findet Kleines über den Ausschnitt und zeigt ihn', () => {
    const klein = foto(0.01, [0, 0, 0, 0, 0, 0.12, 0, 0, 0]);
    expect(punkteFuer(klein, 'hut', frage)?.punkte).toBeGreaterThanOrEqual(10);
    expect(stellenFuer(klein, 'hut', frage).kasten).toEqual([0.5, 0.25, 0.5, 0.5]);
    expect(punkteFuer(foto(0.01, [0, 0.05]), 'hut', frage)).toBeNull();
    const strand = stellenFuer(foto(0.1, [0.1, 0.1]), 'strand', frage);
    expect([strand.ganz, strand.kasten]).toEqual([true, null]);
  });
  it('rechnet mit der Länge der Frage', () => {
    const f = { bild: { modell: 'B', werte: [0.5, 0] } };
    expect(punkteFuer(foto(0.06, []), 'hut', f)).toBeNull();
  });
  it('nennt Seiten mit dem markierten Wort', () => {
    const text = [
      {
        stufe: 'text' as const,
        inhalt: { passagen: [{ von: 3, bis: 4, text: 'In der Kaffeekasse fehlt Geld' }] },
      },
    ];
    const [s] = stellenFuer(text, 'Kaffeekasse', {}).stellen;
    expect([s!.art, s!.von, s!.bis]).toEqual(['seite', 3, 4]);
    expect(trefferWoerter(s!.zitat)).toEqual(['kaffeekasse']);
    expect(markiert(s!.zitat!).map((t) => t.treffer)).toEqual([false, true, false]);
  });
});

describe('Treffer mischen', () => {
  const t = (wurzelId: string, punkte: number, mehr = {}) =>
    ({ wurzelId, punkte, datum: '2026-01-01T00:00:00Z', ...mehr }) as Treffer;
  it('zeigt jede Datei einmal, mit den höheren Punkten und dem Zitat', () => {
    const raus = geheimMischen([t('a', 5), t('b', 2)], [t('b', 6, { zitat: 'z' }), t('c', 1)]);
    expect(raus.map((x) => [x.wurzelId, x.punkte, x.zitat])).toEqual([
      ['b', 6, 'z'],
      ['a', 5, undefined],
      ['c', 1, undefined],
    ]);
  });
});
