import { describe, expect, it } from 'vitest';
import {
  alsNachrichten,
  anwesend,
  aufnehmen,
  beenden,
  beginnen,
  verbessern,
  zeilenLoeschen,
  zeitAngleichen,
  zustimmen,
  type Protokoll,
} from './protokoll.js';

const anna = { userId: 'a', name: 'Anna' };
const bodo = { userId: 'b', name: 'Bodo' };
const cleo = { userId: 'c', name: 'Cleo' };
const zeile = (id: string, wer: typeof anna, zeit = 100, text = `Satz ${id}`) => ({
  id,
  von: wer.userId,
  name: wer.name,
  text,
  zeit,
});
const neu = () => anwesend(beginnen('p', anna, false, 'chat', 0), [bodo, cleo], 1);
const laufend = () => {
  const p = zustimmen(neu(), bodo, false, [bodo, cleo], 2);
  return zustimmen(p, cleo, false, [bodo, cleo], 3);
};
const texte = (p: Protokoll) => p.zeilen.map((z) => z.id);

describe('Protokoll', () => {
  it('der Server zählt nur mit dem ausdrücklichen Ja jedes Einzelnen', () => {
    const alle = [bodo, cleo];
    let p = anwesend(beginnen('p', anna, false, 'chat', 0, { server: true }), alle, 1);
    p = zustimmen(p, bodo, false, alle, 2, { server: true });
    p = zustimmen(p, cleo, false, alle, 3);
    expect([p.status, Object.keys(p.mitServer ?? {})]).toEqual(['laeuft', ['a', 'b']]);
    p = zustimmen(p, cleo, false, alle, 4, { server: true });
    expect(Object.keys(p.mitServer ?? {})).toEqual(['a', 'b', 'c']);
    // Überlegt es sich jemand anders oder geht, gilt das alte Ja nicht weiter.
    p = zustimmen(p, bodo, false, alle, 5, { server: false });
    expect(Object.keys(p.mitServer ?? {})).toEqual(['a', 'c']);
    expect(Object.keys(anwesend(p, [bodo], 6).mitServer ?? {})).toEqual(['a']);
    // Ohne Frage danach bringt auch ein Ja nichts.
    expect(zustimmen(neu(), bodo, false, alle, 2, { server: true }).mitServer).toBeNull();
  });

  it('zusammengefasst wird nur, wenn alle darauf hingewiesen wurden', () => {
    const p = anwesend(beginnen('p', anna, false, 'chat', 0, { kurz: true }), [bodo, cleo], 1);
    const mit = zustimmen(p, bodo, false, [bodo, cleo], 2, { kurz: true });
    expect(mit.kurz).toBe(true);
    // Cleos App ist älter und hat es ihr nicht gesagt.
    expect(zustimmen(mit, cleo, false, [bodo, cleo], 3).kurz).toBe(false);
    const text = alsNachrichten({ ...mit, zusammenfassung: 'Kurz: Grillen.' }, 4000)[0];
    expect(text).toMatch(
      /automatisch erstellt, kann Fehler enthalten\):\nKurz: Grillen\.\nWortlaut:/,
    );
  });

  it('der Server verbessert nur die eigene, unveränderte Zeile', () => {
    let p = anwesend(beginnen('p', anna, false, 'chat', 0, { server: true }), [bodo], 1);
    p = zustimmen(p, bodo, false, [bodo], 2, { server: true });
    p = aufnehmen(p, zeile('1', bodo), 'p');
    expect(verbessern(p, 'a', '1', 'fremd')).toBe(p);
    expect(verbessern(p, 'b', 'weg', 'x')).toBe(p);
    const besser = verbessern(beenden(p, null, 9), 'b', '1', 'Genauer.');
    expect([besser.zeilen[0].text, besser.serverHalf]).toEqual(['Genauer.', true]);
    expect(alsNachrichten(besser, 4000)[0]).toContain('Hilfe unseres Servers');
    const hand = { ...p, zeilen: [{ ...p.zeilen[0], text: 'Von Hand', geaendert: true }] };
    expect(verbessern(hand, 'b', '1', 'Genauer.')).toBe(hand);
  });

  it('nimmt nichts auf, bevor alle zugestimmt haben', () => {
    let p = aufnehmen(neu(), zeile('1', anna), 'p');
    p = zustimmen(p, bodo, false, [bodo, cleo], 2);
    p = aufnehmen(p, zeile('2', bodo), 'p');
    expect([p.status, texte(p)]).toEqual(['wartet', []]);
    p = aufnehmen(zustimmen(p, cleo, false, [bodo, cleo], 3), zeile('3', cleo), 'p');
    expect([p.status, p.beginn, texte(p)]).toEqual(['laeuft', 3, ['3']]);
  });

  it('allein läuft es nie, und zustimmen kann nur, wer da ist', () => {
    const p = anwesend(beginnen('p', anna, false, 'chat', 0), [], 1);
    expect(p.status).toBe('wartet');
    expect(zustimmen(p, bodo, false, [], 2)).toBe(p);
  });

  it('nimmt nur Zeilen, die für dieses Protokoll freigegeben sind, jede einmal', () => {
    let p = laufend();
    p = aufnehmen(p, zeile('1', bodo), null);
    p = aufnehmen(p, zeile('2', bodo), 'anderes');
    p = aufnehmen(p, zeile('3', bodo), 'p');
    p = aufnehmen(p, zeile('3', bodo), 'p');
    expect(texte(p)).toEqual(['3']);
  });

  it('ruht, wenn jemand dazukommt, und geht weiter, wenn der zustimmt oder geht', () => {
    const dora = { userId: 'd', name: 'Dora' };
    const p = aufnehmen(laufend(), zeile('1', bodo), 'p');
    const ruht = anwesend(p, [bodo, cleo, dora], 9);
    expect([ruht.status, ruht.lief]).toEqual(['wartet', true]);
    expect(texte(aufnehmen(ruht, zeile('2', bodo), 'p'))).toEqual(['1']);
    expect(zustimmen(ruht, dora, false, [bodo, cleo, dora], 10).status).toBe('laeuft');
    expect(anwesend(ruht, [bodo, cleo], 10).status).toBe('laeuft');
  });

  it('wer geht und wiederkommt, wird neu gefragt', () => {
    const p = anwesend(anwesend(laufend(), [cleo], 5), [bodo, cleo], 6);
    expect(p.status).toBe('wartet');
    expect(Object.values(p.beteiligte).map((b) => b.name)).toEqual(['Anna', 'Bodo', 'Cleo']);
  });

  it('nach dem Ende geht nichts mehr hinein, löschen geht noch', () => {
    let p = aufnehmen(laufend(), zeile('1', bodo), 'p');
    p = beenden(aufnehmen(p, zeile('2', cleo), 'p'), null, 20);
    p = aufnehmen(p, zeile('3', cleo), 'p');
    expect(zustimmen(p, bodo, false, [bodo], 21)).toBe(p);
    expect(anwesend(p, [bodo], 21)).toBe(p);
    expect(texte(zeilenLoeschen(p, 'b'))).toEqual(['2']);
  });

  it('ordnet nach der Zeit des Sprechens und traut keiner falschen Uhr', () => {
    let p = aufnehmen(laufend(), zeile('spät', bodo, 200), 'p');
    p = aufnehmen(p, zeile('früh', cleo, 150), 'p');
    expect(texte(p)).toEqual(['früh', 'spät']);
    expect(zeitAngleichen(90_000, 100_000)).toBe(90_000);
    expect(zeitAngleichen(10_000, 100_000)).toBe(100_000);
    expect(zeitAngleichen(200_000, 100_000)).toBe(100_000);
  });

  it('der fertige Text nennt Zeit, Beteiligte und die Zustimmung', () => {
    let p = zustimmen(laufend(), cleo, true, [bodo, cleo], 4);
    p = aufnehmen(p, zeile('1', bodo, 100, 'Guten Tag.'), 'p');
    p = aufnehmen(p, zeile('2', bodo, 101, 'Wie geht es?'), 'p');
    const [t, ...rest] = alsNachrichten(beenden(p, null, 60_000), 8000);
    expect(rest).toEqual([]);
    expect(t).toContain('Dabei: Anna, Bodo, Cleo');
    expect(t).toContain('Alle Genannten haben dem Mitschreiben zugestimmt.');
    expect(t).toContain('nicht mitschreibt: Cleo');
    expect(t).toMatch(/\[\d\d:\d\d\] Bodo: Guten Tag\. Wie geht es\?/);
  });

  it('teilt lange Protokolle, ohne ein Wort zu verlieren', () => {
    let p = laufend();
    for (let i = 0; i < 300; i++)
      p = aufnehmen(p, zeile(`z${i}`, i % 2 ? bodo : cleo, i, `Wort${i} ${'a'.repeat(90)}`), 'p');
    const teile = alsNachrichten(beenden(p, null, 1), 8000);
    expect(teile.length).toBeGreaterThan(3);
    for (const t of teile) expect(t.length).toBeLessThanOrEqual(8000);
    expect(teile[1]).toMatch(/^Teil 2 von /);
    for (let i = 0; i < 300; i++) expect(teile.join('\n')).toContain(`Wort${i} `);
  });
});
