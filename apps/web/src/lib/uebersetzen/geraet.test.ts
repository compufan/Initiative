import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Die Seite des Workers: Dateien nur beim ersten Mal schicken, nachreichen,
 * wenn der Worker ein Modell verdrängt hat, und bei Speicherfehlern den
 * Geräte-Weg für die Sitzung abschalten. Der Worker ist ein Doppelgänger.
 */

const dateien = new Map<string, ArrayBuffer>();
vi.mock('./pakete.js', () => ({
  paarSchluessel: (p: { von: string; nach: string }) => `${p.von}>${p.nach}`,
  dateiLesen: async (d: { sha256: string }) => dateien.get(d.sha256)?.slice(0) ?? null,
}));

const { arbeiterFabrikSetzen, aufDemGeraetUebersetzen, geraetAbschalten, geraetFaehigkeit } =
  await import('./geraet.js');

interface Gesendet {
  id: number;
  text: string;
  paare: { schluessel: string; dateien?: unknown[] }[];
}

class Doppelgaenger {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  gesendet: Gesendet[] = [];
  geladen = new Set<string>();
  antwort: (n: Gesendet) => object = (n) => ({ art: 'fertig', text: `[${n.text}]`, entladen: [] });
  postMessage(nachricht: Gesendet) {
    this.gesendet.push(nachricht);
    queueMicrotask(() => {
      for (const p of nachricht.paare) if (p.dateien) this.geladen.add(p.schluessel);
      const fehlt = nachricht.paare.find((p) => !this.geladen.has(p.schluessel));
      const daten = fehlt
        ? { art: 'fehlt', schluessel: fehlt.schluessel }
        : this.antwort(nachricht);
      this.onmessage?.({ data: { id: nachricht.id, ...daten } } as MessageEvent);
    });
  }
  terminate() {}
}

const paar = (von: string, nach: string) => ({
  von,
  nach,
  fassung: '1',
  groesse: 3,
  dateien: [{ typ: 'model' as const, name: 'model.bin', groesse: 3, sha256: `${von}${nach}` }],
});

describe('aufDemGeraetUebersetzen', () => {
  let arbeiter: Doppelgaenger;
  beforeEach(() => {
    arbeiter = new Doppelgaenger();
    arbeiterFabrikSetzen(() => arbeiter as unknown as Worker);
    geraetAbschalten(null);
    dateien.set('gaen', new ArrayBuffer(3));
    dateien.set('ende', new ArrayBuffer(3));
  });
  afterEach(() => geraetAbschalten(null));

  it('schickt Modelle nur beim ersten Mal und übersetzt über zwei Paare', async () => {
    expect(await aufDemGeraetUebersetzen('Dia duit', [paar('ga', 'en'), paar('en', 'de')])).toBe(
      '[Dia duit]',
    );
    expect(arbeiter.gesendet[0].paare.every((p) => p.dateien)).toBe(true);
    await aufDemGeraetUebersetzen('Slán', [paar('ga', 'en'), paar('en', 'de')]);
    expect(arbeiter.gesendet[1].paare.some((p) => p.dateien)).toBe(false);
  });

  it('reicht Dateien nach, wenn der Worker ein Modell verdrängt hat', async () => {
    await aufDemGeraetUebersetzen('a', [paar('ga', 'en')]);
    arbeiter.geladen.clear();
    expect(await aufDemGeraetUebersetzen('b', [paar('ga', 'en')])).toBe('[b]');
    expect(arbeiter.gesendet.at(-1)?.paare[0].dateien).toBeDefined();
  });

  it('ein unvollständiges Paket ist ein klarer Fehler', async () => {
    dateien.delete('ende');
    await expect(aufDemGeraetUebersetzen('x', [paar('en', 'de')])).rejects.toThrow('unvollständig');
  });

  it('zu wenig Speicher schaltet den Geräte-Weg für die Sitzung ab', async () => {
    arbeiter.antwort = () => ({ art: 'fehler', meldung: 'Out of memory', speicher: true });
    await expect(aufDemGeraetUebersetzen('x', [paar('ga', 'en')])).rejects.toThrow('memory');
    expect(geraetFaehigkeit()).toMatchObject({ bereit: false });
  });
});
