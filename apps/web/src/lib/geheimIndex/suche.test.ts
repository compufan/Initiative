import { describe, expect, it, vi } from 'vitest';

vi.mock('../../state/session.js', () => ({
  useSession: { getState: () => ({ user: null }), subscribe: () => () => undefined },
}));

const { stauchen } = await import('./inhalt.js');
const { punkteFuer } = await import('./suche.js');
const { geheimMischen } = await import('../../modules/files/dateiSuche.js');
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
    expect(p?.punkte).toBeGreaterThanOrEqual(3);
    expect(p?.punkte).toBeLessThanOrEqual(6);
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
