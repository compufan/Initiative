import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DokSync } from './sync.js';

let ticketLoesen: ((ticket: string) => void)[] = [];
vi.mock('../../lib/api.js', () => ({
  API_BASE: 'https://app.example',
  echtzeitZugang: () => new Promise<string>((resolve) => ticketLoesen.push(resolve)),
}));

const { DokVerbindung } = await import('./verbindung.js');

class FakeSocket {
  static alle: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  binaryType = '';
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.alle.push(this);
  }
  send(): void {}
  close(): void {}
}

describe('DokVerbindung', () => {
  const hoerer = new Map<string, () => void>();
  beforeEach(() => {
    ticketLoesen = [];
    FakeSocket.alle = [];
    hoerer.clear();
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('window', {
      location: { origin: 'https://app.example' },
      addEventListener: (art: string, f: () => void) => hoerer.set(art, f),
      removeEventListener: (art: string) => hoerer.delete(art),
      setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
      clearTimeout: (uhr: number) => clearTimeout(uhr),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('öffnet keine zweite Leitung, wenn „online“ während des Ticketabrufs kommt', async () => {
    const sync = { verbunden() {}, empfangen() {}, getrennt() {}, beenden() {} };
    const verbindung = new DokVerbindung('d1', sync as unknown as DokSync, () => {});
    verbindung.start();
    // Das Netz kommt zurück, während das erste Ticket noch unterwegs ist.
    hoerer.get('online')?.();
    expect(ticketLoesen).toHaveLength(1);
    ticketLoesen[0]('t1');
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeSocket.alle).toHaveLength(1);
    verbindung.beenden();
  });
});
