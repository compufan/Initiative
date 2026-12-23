import { describe, expect, it } from 'vitest';
import { aufbereiten, alsGesehenMerken, einordnen, neueCommits } from './aenderungen.js';

function speicher() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, w: string) => void m.set(k, w),
  };
}

describe('Änderungsprotokoll', () => {
  it('lässt Interna weg und säubert Entwicklerangaben', () => {
    expect(einordnen('Browser-Test Wischen: Zeichenrate prüfen')).toBeNull();
    expect(einordnen('Doku: setze einrichten')).toBeNull();
    expect(einordnen('Sprache zu Text: Clippy im Weiterlade-Test')).toBeNull();
    expect(
      einordnen('Ausleihe: Inventar und Ausleihen je Chat (API, Migration 0103, Erinnerung)'),
    ).toEqual({
      bereich: 'Ausleihe',
      text: 'Inventar und Ausleihen je Chat',
    });
    expect(einordnen('Instanzen: Server – getrennte Ablage je Schema')).toEqual({
      bereich: 'Instanzen',
      text: 'Getrennte Ablage je Schema',
    });
    expect(einordnen('Review orga: Dienstplan – Termintitel nur für Eingeladene')).toEqual({
      bereich: 'Fehler behoben',
      text: 'Dienstplan – Termintitel nur für Eingeladene',
    });
  });

  it('fasst je Tag und Bereich zusammen, neueste zuerst, Fehlerbehebungen ans Ende', () => {
    const tage = aufbereiten([
      { c: 'a1', d: '2026-12-22T10:00:00Z', s: 'Ausleihe: Bot-Auslöser' },
      { c: 'a3', d: '2026-12-23T12:00:00Z', s: 'Review e2e: kein Klartext' },
      { c: 'a2', d: '2026-12-23T11:00:00Z', s: 'Ausleihe: Oberfläche' },
      { c: 'a4', d: '2026-12-23T13:00:00Z', s: 'Ausleihe: Oberfläche' },
      { c: 'a5', d: '2026-12-23T14:00:00Z', s: 'Tests: stabiler' },
    ]);
    expect(tage.map((t) => t.datum)).toEqual(['2026-12-23', '2026-12-22']);
    expect(tage[0]!.bereiche.map((b) => b.name)).toEqual(['Ausleihe', 'Fehler behoben']);
    expect(tage[0]!.bereiche[0]!.punkte).toHaveLength(1);
    expect(tage[0]!.commits).toEqual(['a4', 'a3', 'a2']);
  });

  it('markiert nur, was seit dem letzten Blick dazukam', () => {
    const s = speicher();
    const alt = aufbereiten([{ c: 'a1', d: '2026-12-22T10:00:00Z', s: 'Ausleihe: A' }]);
    expect(neueCommits(alt, s).size).toBe(0);
    alsGesehenMerken(alt, s);
    const neu = aufbereiten([
      { c: 'a2', d: '2026-12-23T10:00:00Z', s: 'Ausleihe: B' },
      { c: 'a1', d: '2026-12-22T10:00:00Z', s: 'Ausleihe: A' },
    ]);
    expect([...neueCommits(neu, s)]).toEqual(['a2']);
  });
});
