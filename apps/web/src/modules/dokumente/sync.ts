import * as Y from 'yjs';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness';
import { ART, entpacken, mitArt, seqLesen, standPaket } from './protokoll.js';

/**
 * Der Abgleich eines Y.Doc mit dem Server – ohne WebSocket, ohne Oberfläche.
 *
 * Der Server versteht Yjs nicht. Darum rechnet der Client beim Verbinden
 * selbst aus, was dem Server fehlt: Er baut aus „Stand + Änderungen“ des
 * Servers ein zweites Doc und schickt den Unterschied zum eigenen (der offline
 * bearbeitet worden sein kann). So gehen Änderungen ohne Netz nicht verloren,
 * und doppelt Geschicktes schadet nicht – Yjs-Änderungen sind idempotent.
 */

export interface Leitung {
  senden(daten: Uint8Array | string): void;
}

export interface StartInfo {
  darfSchreiben: boolean;
  darfVerwalten: boolean;
  gesperrt: boolean;
  titel: string;
  seq: number;
}

export interface SyncOptionen {
  onStart?: (info: StartInfo) => void;
  onBereit?: () => void;
  onTitel?: (titel: string) => void;
  /**
   * Nur lesen, aber das lokale Doc hat etwas, das der Server nicht hat (alte
   * Offline-Änderung): Die Oberfläche soll den lokalen Stand verwerfen.
   */
  onAbweichung?: () => void;
  /** Textauszug für die Suche (aus dem Editor). */
  textAuszug?: () => string;
}

/** Herkunft von Änderungen, die vom Server kamen – die gehen nicht zurück. */
export const VOM_SERVER = Symbol('vom-server');

export class DokSync {
  readonly doc: Y.Doc;
  readonly awareness: Awareness;
  private leitung: Leitung | null = null;
  private bereit = false;
  darfSchreiben = false;
  /** Höchste Nummer, die dieses Doc sicher enthält. */
  letzteSeq = 0;
  /** Gesendete, noch nicht quittierte Änderungen. */
  offen = 0;
  private abmelden: (() => void)[] = [];

  constructor(
    doc: Y.Doc,
    awareness: Awareness,
    private readonly optionen: SyncOptionen = {},
  ) {
    this.doc = doc;
    this.awareness = awareness;
    const beiAenderung = (update: Uint8Array, herkunft: unknown) => {
      if (herkunft === VOM_SERVER) return;
      if (!this.bereit || !this.darfSchreiben || !this.leitung) return;
      this.offen += 1;
      this.leitung.senden(mitArt(ART.aenderung, update));
    };
    doc.on('update', beiAenderung);
    this.abmelden.push(() => doc.off('update', beiAenderung));

    const beiAnwesenheit = (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      herkunft: unknown,
    ) => {
      if (herkunft === VOM_SERVER || !this.bereit || !this.leitung) return;
      const geaendert = added.concat(updated, removed);
      this.leitung.senden(mitArt(ART.anwesenheit, encodeAwarenessUpdate(awareness, geaendert)));
    };
    awareness.on('update', beiAnwesenheit);
    this.abmelden.push(() => awareness.off('update', beiAnwesenheit));
  }

  get istBereit(): boolean {
    return this.bereit;
  }

  /** Eine neue Leitung steht; der Server schickt gleich `start` und `laden`. */
  verbunden(leitung: Leitung): void {
    this.leitung = leitung;
    this.bereit = false;
    this.offen = 0;
  }

  /** Leitung weg: Ab jetzt wird nur lokal gesammelt. */
  getrennt(): void {
    this.leitung = null;
    this.bereit = false;
    this.offen = 0;
    // Andere Cursor verschwinden – sie kommen beim nächsten Laden wieder.
    const andere = Array.from(this.awareness.getStates().keys()).filter(
      (id) => id !== this.doc.clientID,
    );
    if (andere.length) removeAwarenessStates(this.awareness, andere, VOM_SERVER);
  }

  empfangen(daten: ArrayBuffer | Uint8Array | string): void {
    if (typeof daten === 'string') {
      this.textEmpfangen(daten);
      return;
    }
    const bytes = daten instanceof Uint8Array ? daten : new Uint8Array(daten);
    if (bytes.length === 0) return;
    const rest = bytes.subarray(1);
    switch (bytes[0]) {
      case ART.laden:
        this.laden(entpacken(rest));
        break;
      case ART.aenderung: {
        const seq = seqLesen(rest, 0);
        Y.applyUpdate(this.doc, rest.subarray(8), VOM_SERVER);
        this.letzteSeq = Math.max(this.letzteSeq, seq);
        break;
      }
      case ART.quittung:
        this.offen = Math.max(0, this.offen - 1);
        this.letzteSeq = Math.max(this.letzteSeq, seqLesen(rest, 0));
        break;
      case ART.anwesenheit:
        applyAwarenessUpdate(this.awareness, rest, VOM_SERVER);
        break;
      default:
        break;
    }
  }

  private textEmpfangen(text: string): void {
    let wert: { typ?: string } & Partial<StartInfo>;
    try {
      wert = JSON.parse(text) as typeof wert;
    } catch {
      return;
    }
    if (wert.typ === 'start') {
      const info: StartInfo = {
        darfSchreiben: Boolean(wert.darfSchreiben),
        darfVerwalten: Boolean(wert.darfVerwalten),
        gesperrt: Boolean(wert.gesperrt),
        titel: wert.titel ?? '',
        seq: wert.seq ?? 0,
      };
      this.darfSchreiben = info.darfSchreiben;
      this.letzteSeq = info.seq;
      this.optionen.onStart?.(info);
    } else if (wert.typ === 'kompaktieren') {
      this.kompaktieren();
    } else if (wert.typ === 'titel' && typeof wert.titel === 'string') {
      this.optionen.onTitel?.(wert.titel);
    }
  }

  private laden(teile: Uint8Array[]): void {
    const server = new Y.Doc();
    for (const teil of teile) {
      Y.applyUpdate(server, teil);
      Y.applyUpdate(this.doc, teil, VOM_SERVER);
    }
    const hatMehr = !Y.equalSnapshots(Y.snapshot(server), Y.snapshot(this.doc));
    if (hatMehr) {
      if (this.darfSchreiben) {
        // Was offline (oder vor einem Abriss unquittiert) entstand.
        const fehlt = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(server));
        this.offen += 1;
        this.leitung?.senden(mitArt(ART.aenderung, fehlt));
      } else {
        this.optionen.onAbweichung?.();
      }
    }
    server.destroy();
    this.bereit = true;
    // Die eigene Anwesenheit den anderen zeigen.
    if (this.awareness.getLocalState()) {
      this.leitung?.senden(
        mitArt(ART.anwesenheit, encodeAwarenessUpdate(this.awareness, [this.doc.clientID])),
      );
    }
    this.optionen.onBereit?.();
  }

  /**
   * Bitte des Servers um einen zusammengefassten Stand. Nur ohne offene
   * Änderungen: Dann enthält das Doc genau alles bis `letzteSeq`.
   */
  kompaktieren(): boolean {
    if (!this.bereit || !this.darfSchreiben || !this.leitung || this.offen > 0) return false;
    if (this.letzteSeq <= 0) return false;
    const text = this.optionen.textAuszug?.() ?? '';
    this.leitung.senden(standPaket(this.letzteSeq, text, Y.encodeStateAsUpdate(this.doc)));
    return true;
  }

  /** Textauszug für die Suche schicken (der Server nimmt höchstens alle 5 s einen). */
  auszugSenden(text: string): void {
    if (!this.bereit || !this.darfSchreiben || !this.leitung) return;
    this.leitung.senden(JSON.stringify({ typ: 'auszug', text }));
  }

  beenden(): void {
    if (this.leitung && this.bereit) {
      removeAwarenessStates(this.awareness, [this.doc.clientID], 'beenden');
    }
    for (const ab of this.abmelden) ab();
    this.abmelden = [];
    this.leitung = null;
  }
}
