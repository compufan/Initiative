import { describe, expect, it } from 'vitest';
import {
  bezeichnung,
  faelligkeit,
  monatsanfangPlus,
  nummer,
  tageImMonat,
  vorschlag,
  zeitraum,
  type Regel,
} from './kasse.js';

const regel = (
  teil: Partial<Regel>,
): Pick<Regel, 'periode' | 'beginn' | 'ende' | 'faelligTag'> => ({
  periode: 'monat',
  beginn: '2027-01-01',
  ende: null,
  faelligTag: 1,
  ...teil,
});

describe('Zeiträume der Kasse (wie services/kasse.rs)', () => {
  it('kennt Schaltjahre und Monatsenden', () => {
    expect(tageImMonat(2024, 2)).toBe(29);
    expect(tageImMonat(2027, 2)).toBe(28);
    expect(tageImMonat(2100, 2)).toBe(28);
    expect(tageImMonat(2000, 2)).toBe(29);
    expect(faelligkeit('2027-02-01', 31)).toBe('2027-02-28');
    expect(faelligkeit('2028-02-01', 30)).toBe('2028-02-29');
    expect(monatsanfangPlus('2027-11-20', 3)).toBe('2028-02-01');
    expect(monatsanfangPlus('2027-01-31', 25)).toBe('2029-02-01');
  });

  it('rechnet Monats-, Quartals- und Jahreszeiträume ab dem Beginn', () => {
    const m = regel({ beginn: '2027-01-15', faelligTag: 31 });
    expect([0, 1, 2, 3].map((k) => zeitraum(m, k)?.faellig)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
    const q = regel({ periode: 'quartal', faelligTag: 15 });
    expect(zeitraum(q, 1)).toEqual({
      beginn: '2027-04-01',
      ende: '2027-06-30',
      faellig: '2027-04-15',
    });
    expect(nummer(q, '2027-06-30')).toBe(1);
    expect(nummer(q, '2027-07-01')).toBe(2);
    const j = regel({ periode: 'jahr', beginn: '2027-04-10' });
    const z = zeitraum(j, 0)!;
    expect(z.ende).toBe('2028-03-31');
    expect(bezeichnung(j, z)).toBe('Apr 2027–Mär 2028');
    expect(zeitraum(regel({ ende: '2027-03-15' }), 3)).toBeNull();
  });

  it('schlägt für drei Monate Zeitraum und Betrag vor', () => {
    const v = vorschlag(regel({}), '2027-01-01', 3, 1000);
    expect(v).toEqual({
      von: '2027-01-01',
      bis: '2027-03-01',
      betragCents: 3000,
      text: 'Jan 2027 bis Mär 2027',
    });
    // Am Ende der Regel ist Schluss.
    expect(vorschlag(regel({ ende: '2027-02-10' }), '2027-01-01', 3, 1000)?.betragCents).toBe(2000);
  });
});
