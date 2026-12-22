import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * Die Nebenwirkungen in `anruf.ts` an den Rändern: Wer auflegt, während noch
 * auf etwas gewartet wird, darf kein Angebot mehr schicken und kein Mikrofon
 * offen lassen.
 */

const gesendet: { type: string }[] = [];
let iceAntwort: () => Promise<unknown> = () => Promise.resolve({ iceServers: [] });
let anrufAntwort: () => Promise<unknown> = () => Promise.reject(new Error('nicht gefunden'));

vi.mock('../../lib/realtime.js', () => ({
  realtime: {
    send: (ereignis: { type: string }) => {
      gesendet.push(ereignis);
      return true;
    },
    on: () => () => {},
  },
}));
vi.mock('../../lib/api.js', () => ({
  request: (_methode: string, pfad: string) =>
    pfad === '/anrufe/ice' ? iceAntwort() : anrufAntwort(),
}));
vi.mock('./klingelton.js', () => ({ klingeltonAn: () => {}, klingeltonAus: () => {} }));

function spur() {
  return { stop: vi.fn(), enabled: true, kind: 'audio' };
}

let spuren: ReturnType<typeof spur>[] = [];
const verbindungen: { close: ReturnType<typeof vi.fn> }[] = [];

beforeEach(() => {
  gesendet.length = 0;
  spuren = [];
  verbindungen.length = 0;
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => {
        const s = spur();
        spuren.push(s);
        return { getTracks: () => [s], getAudioTracks: () => [s], getVideoTracks: () => [] };
      },
    },
  });
  vi.stubGlobal(
    'RTCPeerConnection',
    class {
      close = vi.fn();
      remoteDescription = null;
      constructor() {
        verbindungen.push(this);
      }
      addTrack() {}
      async createOffer() {
        return { type: 'offer', sdp: 'v=0' };
      }
      async setLocalDescription() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Anruf: auflegen, während noch gewartet wird', () => {
  it('schickt kein Angebot, wenn während der ICE-Abfrage aufgelegt wurde', async () => {
    const { anrufen, auflegen, useAnruf } = await import('./anruf.js');
    let freigeben!: () => void;
    iceAntwort = () =>
      new Promise((fertig) => {
        freigeben = () => fertig({ iceServers: [] });
      });
    const laeuft = anrufen('c1', 'bob', false);
    await vi.waitFor(() => expect(freigeben).toBeTypeOf('function'));
    auflegen();
    freigeben();
    await laeuft;
    expect(gesendet.map((e) => e.type)).not.toContain('anruf.angebot');
    expect(verbindungen).toHaveLength(0);
    expect(spuren[0]?.stop).toHaveBeenCalled();
    expect(useAnruf.getState().phase).toBe('vorbei');
  });

  it('stoppt das Mikrofon, wenn während der Freigabe aufgelegt wurde', async () => {
    const { anrufen, auflegen } = await import('./anruf.js');
    iceAntwort = () => Promise.resolve({ iceServers: [] });
    const laeuft = anrufen('c1', 'bob', false);
    auflegen();
    await laeuft;
    expect(spuren).toHaveLength(1);
    expect(spuren[0]!.stop).toHaveBeenCalled();
    expect(gesendet.map((e) => e.type)).not.toContain('anruf.angebot');
  });

  it('annehmen: scheitert die Abfrage, geht das Mikrofon wieder aus', async () => {
    const { annehmen, nachholen, useAnruf } = await import('./anruf.js');
    anrufAntwort = () =>
      Promise.resolve({ status: 'klingelt', anruferId: 'bob', conversationId: 'c1', video: false });
    await nachholen('a1');
    expect(useAnruf.getState().phase).toBe('klingelt_ein');
    anrufAntwort = () => Promise.reject(new Error('weg'));
    await annehmen();
    expect(spuren).toHaveLength(1);
    expect(spuren[0]!.stop).toHaveBeenCalled();
    expect(useAnruf.getState().phase).toBe('vorbei');
  });
});
