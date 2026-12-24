import { API_BASE, echtzeitZugang } from '../../lib/api.js';
import { ENDGUELTIG, wartezeit } from './protokoll.js';
import type { DokSync } from './sync.js';
import { aktiveInstanz } from '../../lib/instanz.js';
import { tr } from '../../lib/sprache.js';

export type LeitungsZustand = 'verbinde' | 'online' | 'offline' | 'ende';

/**
 * Die WebSocket-Leitung eines Dokuments: verbindet, verbindet neu (mit
 * wachsender Pause), und gibt bei endgültigen Gründen (kein Zugang, gelöscht,
 * zu gross) auf.
 */
export class DokVerbindung {
  private socket: WebSocket | null = null;
  private versuch = 0;
  private uhr: number | null = null;
  private aus = false;
  /** `oeffnen` wartet gerade auf das Ticket – noch kein Socket, aber unterwegs. */
  private unterwegs = false;
  zustand: LeitungsZustand = 'verbinde';

  constructor(
    private readonly id: string,
    private readonly sync: DokSync,
    private readonly melden: (zustand: LeitungsZustand, grund?: string) => void,
  ) {
    window.addEventListener('online', this.sofort);
    window.addEventListener('offline', this.weg);
  }

  /** Der Browser meldet „kein Netz“: nicht auf eine tote Leitung warten. */
  private readonly weg = (): void => {
    this.socket?.close(1000);
  };

  private setze(zustand: LeitungsZustand, grund?: string): void {
    this.zustand = zustand;
    this.melden(zustand, grund);
  }

  private readonly sofort = (): void => {
    if (this.aus || this.socket || this.unterwegs) return;
    if (this.uhr != null) window.clearTimeout(this.uhr);
    this.uhr = null;
    void this.oeffnen();
  };

  start(): void {
    void this.oeffnen();
  }

  private async oeffnen(): Promise<void> {
    if (this.aus) return;
    // Nie zwei Leitungen: „online“ kann feuern, während hier noch auf das
    // Ticket gewartet wird; die zweite liefe sonst unbemerkt nebenher.
    if (this.unterwegs || this.socket) return;
    this.unterwegs = true;
    this.setze(this.versuch === 0 ? 'verbinde' : 'offline');
    let ticket: string | null;
    try {
      ticket = await echtzeitZugang();
    } catch {
      // Kein Ticket, aber auch kein „abgemeldet“: später noch einmal.
      this.unterwegs = false;
      if (!this.aus) this.spaeter();
      return;
    }
    this.unterwegs = false;
    if (this.aus) return;
    if (!ticket) {
      this.setze('ende', tr('Bitte melde dich erneut an.'));
      return;
    }
    const url = new URL(`/ws/dok/${this.id}`, API_BASE || window.location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('ticket', ticket);
    const instanz = aktiveInstanz();
    if (instanz) url.searchParams.set('instanz', instanz);
    let socket: WebSocket;
    try {
      socket = new WebSocket(url.toString());
    } catch {
      this.spaeter();
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => {
      this.sync.verbunden({
        senden: (daten) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(daten);
        },
      });
    };
    socket.onmessage = (ereignis: MessageEvent<ArrayBuffer | string>) => {
      this.sync.empfangen(ereignis.data);
      if (typeof ereignis.data !== 'string' && this.zustand !== 'online' && this.sync.istBereit) {
        this.versuch = 0;
        this.setze('online');
      }
    };
    socket.onclose = (ereignis) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.sync.getrennt();
      if (this.aus) return;
      const endgueltig = ENDGUELTIG[ereignis.code];
      if (endgueltig) {
        this.setze('ende', endgueltig);
        return;
      }
      // 4000: Rechte geändert – gleich neu. Sonst mit Pause.
      if (ereignis.code === 4000) {
        this.versuch = 0;
        void this.oeffnen();
        return;
      }
      this.spaeter();
    };
  }

  private spaeter(): void {
    this.setze('offline');
    const pause = wartezeit(this.versuch);
    this.versuch += 1;
    this.uhr = window.setTimeout(() => {
      this.uhr = null;
      void this.oeffnen();
    }, pause);
  }

  beenden(): void {
    this.aus = true;
    window.removeEventListener('online', this.sofort);
    window.removeEventListener('offline', this.weg);
    if (this.uhr != null) window.clearTimeout(this.uhr);
    this.sync.beenden();
    this.socket?.close(1000);
    this.socket = null;
  }
}
