import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { DokSync, type Leitung } from './sync.js';
import { ART, entpacken, mitSeq, packen, seqLesen } from './protokoll.js';

/**
 * Ein Nachbau des Servers (`modules/dokumente.rs`) im Speicher: Er versteht
 * Yjs nicht, nummeriert Änderungen, reicht sie weiter, quittiert, fasst auf
 * Bitte zusammen. So prüfen die Tests genau das, worauf sich der Client
 * verlassen muss.
 */
class FakeServer {
  stand: Uint8Array | null = null;
  standSeq = 0;
  aenderungen: { seq: number; daten: Uint8Array }[] = [];
  letzteSeq = 0;
  verbindungen = new Map<number, { sync: DokSync; schreiben: boolean }>();
  private naechste = 1;
  /** Pakete, die gerade „unterwegs“ sind – für Tests mit Verzögerung. */
  angehalten = false;
  warteschlange: (() => void)[] = [];

  verbinden(sync: DokSync, schreiben = true): { trennen: () => void } {
    const id = this.naechste++;
    const leitung: Leitung = {
      senden: (daten) => this.zustellen(() => this.vonClient(id, daten)),
    };
    sync.verbunden(leitung);
    this.verbindungen.set(id, { sync, schreiben });
    sync.empfangen(
      JSON.stringify({
        typ: 'start',
        darfSchreiben: schreiben,
        darfVerwalten: false,
        gesperrt: false,
        titel: 'Test',
        seq: this.letzteSeq,
      }),
    );
    const teile = [...(this.stand ? [this.stand] : []), ...this.aenderungen.map((a) => a.daten)];
    const laden = packen(teile);
    const paket = new Uint8Array(laden.length + 1);
    paket[0] = ART.laden;
    paket.set(laden, 1);
    sync.empfangen(paket);
    return {
      trennen: () => {
        this.verbindungen.delete(id);
        sync.getrennt();
      },
    };
  }

  private zustellen(f: () => void): void {
    if (this.angehalten) this.warteschlange.push(f);
    else f();
  }

  weiter(): void {
    this.angehalten = false;
    const alle = this.warteschlange;
    this.warteschlange = [];
    for (const f of alle) f();
  }

  private vonClient(id: number, daten: Uint8Array | string): void {
    const ich = this.verbindungen.get(id);
    if (!ich || typeof daten === 'string') return;
    const rest = daten.subarray(1);
    if (daten[0] === ART.aenderung) {
      if (!ich.schreiben) throw new Error('Leser schickt Änderung');
      const seq = ++this.letzteSeq;
      this.aenderungen.push({ seq, daten: rest.slice() });
      for (const [andere, v] of this.verbindungen) {
        if (andere !== id) v.sync.empfangen(mitSeq(ART.aenderung, seq, rest));
      }
      ich.sync.empfangen(mitSeq(ART.quittung, seq));
    } else if (daten[0] === ART.anwesenheit) {
      for (const [andere, v] of this.verbindungen) {
        if (andere !== id) v.sync.empfangen(daten);
      }
    } else if (daten[0] === ART.stand) {
      const bis = seqLesen(rest, 0);
      const textLaenge = new DataView(rest.buffer, rest.byteOffset + 8, 4).getUint32(0);
      const stand = rest.subarray(12 + textLaenge).slice();
      if (bis <= this.standSeq || bis > this.letzteSeq) return;
      this.stand = stand;
      this.standSeq = bis;
      this.aenderungen = this.aenderungen.filter((a) => a.seq > bis);
    }
  }
}

function neu(): { doc: Y.Doc; sync: DokSync; text: Y.Text } {
  const doc = new Y.Doc();
  const sync = new DokSync(doc, new Awareness(doc));
  return { doc, sync, text: doc.getText('t') };
}

describe('Dokument-Abgleich', () => {
  it('zwei Docs tippen gleichzeitig und sehen dasselbe', () => {
    const server = new FakeServer();
    const a = neu();
    const b = neu();
    server.verbinden(a.sync);
    server.verbinden(b.sync);
    // Gleichzeitig: Beide Pakete sind unterwegs, bevor eines ankommt.
    server.angehalten = true;
    a.text.insert(0, 'Hallo ');
    b.text.insert(0, 'Welt');
    server.weiter();
    expect(a.text.toString()).toBe(b.text.toString());
    expect(a.text.toString()).toContain('Hallo');
    expect(a.text.toString()).toContain('Welt');
    expect(server.letzteSeq).toBe(2);
    expect(a.sync.offen).toBe(0);
  });

  it('ein Neuer bekommt alles in der richtigen Reihenfolge', () => {
    const server = new FakeServer();
    const a = neu();
    server.verbinden(a.sync);
    a.text.insert(0, 'abc');
    a.text.delete(1, 1);
    a.text.insert(2, 'd');
    const c = neu();
    server.verbinden(c.sync);
    expect(c.text.toString()).toBe('acd');
  });

  it('offline bearbeitet: beim Wiederverbinden geht genau das Fehlende hinaus', () => {
    const server = new FakeServer();
    const a = neu();
    const b = neu();
    const va = server.verbinden(a.sync);
    server.verbinden(b.sync);
    a.text.insert(0, 'eins ');
    va.trennen();
    // Offline weiter – und B schreibt derweil auch.
    a.text.insert(a.text.length, 'zwei ');
    b.text.insert(0, 'B: ');
    expect(b.text.toString()).not.toContain('zwei');
    server.verbinden(a.sync);
    expect(a.text.toString()).toBe(b.text.toString());
    expect(b.text.toString()).toContain('zwei');
    expect(b.text.toString()).toContain('B: ');
    // Kein zweites Wiederverbinden schickt noch etwas.
    const vorher = server.letzteSeq;
    server.verbinden(a.sync);
    expect(server.letzteSeq).toBe(vorher);
  });

  it('Zusammenfassen: Stand + Rest ergibt dasselbe Dokument', () => {
    const server = new FakeServer();
    const a = neu();
    server.verbinden(a.sync);
    for (let i = 0; i < 20; i += 1) a.text.insert(a.text.length, `${i} `);
    expect(a.sync.kompaktieren()).toBe(true);
    expect(server.aenderungen.length).toBe(0);
    expect(server.standSeq).toBe(20);
    a.text.insert(0, '>');
    const c = neu();
    server.verbinden(c.sync);
    expect(c.text.toString()).toBe(a.text.toString());
  });

  it('kein Zusammenfassen mit unquittierten Änderungen', () => {
    const server = new FakeServer();
    const a = neu();
    server.verbinden(a.sync);
    a.text.insert(0, 'x');
    server.angehalten = true;
    a.text.insert(0, 'y');
    expect(a.sync.offen).toBe(1);
    expect(a.sync.kompaktieren()).toBe(false);
    server.weiter();
    expect(a.sync.kompaktieren()).toBe(true);
  });

  it('wer nur lesen darf, schickt nichts – und meldet eine Abweichung', () => {
    const server = new FakeServer();
    const a = neu();
    server.verbinden(a.sync);
    a.text.insert(0, 'vom Autor');
    const doc = new Y.Doc();
    doc.getText('t').insert(0, 'alte lokale Änderung ');
    let abweichung = false;
    const leser = new DokSync(doc, new Awareness(doc), { onAbweichung: () => (abweichung = true) });
    server.verbinden(leser, false);
    expect(abweichung).toBe(true);
    doc.getText('t').insert(0, 'z');
    expect(server.letzteSeq).toBe(1);
  });

  it('Anwesenheit wird weitergereicht', () => {
    const server = new FakeServer();
    const a = neu();
    const b = neu();
    a.sync.awareness.setLocalStateField('user', { name: 'Anna', color: '#123456' });
    server.verbinden(a.sync);
    server.verbinden(b.sync);
    a.sync.awareness.setLocalStateField('user', { name: 'Anna', color: '#123456' });
    const bei = b.sync.awareness.getStates().get(a.doc.clientID) as { user?: { name: string } };
    expect(bei?.user?.name).toBe('Anna');
  });

  it('packen und entpacken sind umkehrbar', () => {
    const teile = [new Uint8Array([1, 2]), new Uint8Array(), new Uint8Array(300).fill(7)];
    expect(entpacken(packen(teile)).map((t) => Array.from(t))).toEqual(
      teile.map((t) => Array.from(t)),
    );
  });
});
