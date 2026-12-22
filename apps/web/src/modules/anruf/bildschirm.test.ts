import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ansicht, teilenMoeglich } from './bildschirm.js';

const CHROME_DESKTOP =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD_ALS_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';

describe('teilenMoeglich', () => {
  it('am Computer mit getDisplayMedia: ja', () => {
    expect(teilenMoeglich({ getDisplayMedia: true, userAgent: CHROME_DESKTOP })).toEqual({
      moeglich: true,
    });
  });

  it('iPhone, iPad (als Mac getarnt) und Android: nein, mit Grund', () => {
    for (const [userAgent, beruehrpunkte] of [
      [IPHONE, 5],
      [IPAD_ALS_MAC, 5],
      [ANDROID, 5],
    ] as const) {
      const r = teilenMoeglich({ getDisplayMedia: true, userAgent, beruehrpunkte });
      expect(r.moeglich).toBe(false);
      if (!r.moeglich) expect(r.grund).toMatch(/Handy und Tablet/);
    }
  });

  it('userAgentData.mobile zählt, auch wenn der UA-Text unauffällig ist', () => {
    const r = teilenMoeglich({ getDisplayMedia: true, userAgent: CHROME_DESKTOP, mobil: true });
    expect(r.moeglich).toBe(false);
  });

  it('der Mac (ohne Berührung) ist kein iPad', () => {
    const r = teilenMoeglich({ getDisplayMedia: true, userAgent: IPAD_ALS_MAC, beruehrpunkte: 0 });
    expect(r.moeglich).toBe(true);
  });

  it('Desktop ohne getDisplayMedia: nein, „Dieser Browser“', () => {
    const r = teilenMoeglich({ getDisplayMedia: false, userAgent: CHROME_DESKTOP });
    expect(r).toEqual({ moeglich: false, grund: expect.stringMatching(/Dieser Browser/) });
  });
});

describe('ansicht', () => {
  const basis = { video: false, teile: false, fernTeilt: false, imGespraech: true };

  it('Sprachanruf ohne Teilen: kein Video', () => {
    expect(ansicht(basis)).toEqual({ zeigeVideo: false, gross: null, klein: null });
  });

  it('Sprachanruf, drüben teilt: Bildschirm groß, nichts klein', () => {
    expect(ansicht({ ...basis, fernTeilt: true })).toEqual({
      zeigeVideo: true,
      gross: 'bildschirm',
      klein: null,
    });
  });

  it('Videoanruf, drüben teilt: Bildschirm groß, eigene Kamera klein', () => {
    expect(ansicht({ ...basis, video: true, fernTeilt: true })).toEqual({
      zeigeVideo: true,
      gross: 'bildschirm',
      klein: 'kamera',
    });
  });

  it('ich teile: Vorschau klein, drüben (Kamera) groß', () => {
    expect(ansicht({ ...basis, video: true, teile: true })).toEqual({
      zeigeVideo: true,
      gross: 'kamera',
      klein: 'bildschirm',
    });
    expect(ansicht({ ...basis, teile: true })).toEqual({
      zeigeVideo: true,
      gross: null,
      klein: 'bildschirm',
    });
  });

  it('nicht im Gespräch: nie Video', () => {
    expect(ansicht({ ...basis, video: true, fernTeilt: true, imGespraech: false }).zeigeVideo).toBe(
      false,
    );
  });
});

/* ---------- Nebenwirkungen in anruf.ts ----------------------------------- */

const gesendet: { type: string; payload: Record<string, unknown> }[] = [];
const empfaenger = new Map<string, (p: unknown) => void>();

vi.mock('../../lib/realtime.js', () => ({
  realtime: {
    send: (ereignis: { type: string; payload: Record<string, unknown> }) => {
      gesendet.push(ereignis);
      return true;
    },
    on: (typ: string, f: (p: unknown) => void) => {
      empfaenger.set(typ, f);
      return () => empfaenger.delete(typ);
    },
  },
}));
vi.mock('../../lib/api.js', () => ({
  request: () => Promise.resolve({ iceServers: [] }),
}));
vi.mock('./klingelton.js', () => ({ klingeltonAn: () => {}, klingeltonAus: () => {} }));

function spur(kind: 'audio' | 'video') {
  const hoerer: Record<string, () => void> = {};
  return {
    kind,
    id: `${kind}-${Math.random()}`,
    enabled: true,
    contentHint: '',
    stop: vi.fn(),
    addEventListener: (typ: string, f: () => void) => {
      hoerer[typ] = f;
    },
    ausloesen: (typ: string) => hoerer[typ]?.(),
  };
}
function strom(spuren: ReturnType<typeof spur>[]) {
  return {
    getTracks: () => spuren,
    getAudioTracks: () => spuren.filter((s) => s.kind === 'audio'),
    getVideoTracks: () => spuren.filter((s) => s.kind === 'video'),
  };
}

let pc: {
  verbindung: () => void;
  sender: { track: unknown; replaceTrack: ReturnType<typeof vi.fn> };
  transceivers: unknown[];
};
let bildschirmSpur: ReturnType<typeof spur>;

beforeEach(() => {
  gesendet.length = 0;
  empfaenger.clear();
  vi.stubGlobal(
    'window',
    Object.assign(globalThis, {
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  );
  bildschirmSpur = spur('video');
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => strom([spur('audio')]),
      getDisplayMedia: async () => strom([bildschirmSpur]),
    },
  });
  vi.stubGlobal(
    'RTCPeerConnection',
    class {
      close = vi.fn();
      remoteDescription = null;
      connectionState = 'new';
      onconnectionstatechange: (() => void) | null = null;
      sender = {
        track: null as unknown,
        replaceTrack: vi.fn(async (t: unknown) => {
          this.sender.track = t;
        }),
      };
      transceivers: unknown[] = [];
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const selbst = this;
        pc = {
          verbindung: () => {
            selbst.connectionState = 'connected';
            selbst.onconnectionstatechange?.();
          },
          sender: this.sender,
          transceivers: this.transceivers,
        };
      }
      addTrack() {}
      addTransceiver(kind: string, init: { direction: string }) {
        this.transceivers.push({ kind, ...init });
        return {};
      }
      getTransceivers() {
        return [
          {
            sender: this.sender,
            receiver: { track: { kind: 'video' } },
            direction: 'sendrecv',
          },
        ];
      }
      getSenders() {
        return [this.sender];
      }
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

async function verbundenerSprachanruf() {
  const modul = await import('./anruf.js');
  modul.verdrahten();
  await modul.anrufen('c1', 'bob', false);
  const anrufId = modul.useAnruf.getState().anrufId!;
  modul.useAnruf.setState({ phase: 'verbunden' });
  pc.verbindung();
  return { modul, anrufId };
}

describe('Bildschirm teilen im Anruf', () => {
  it('Sprachanruf bekommt eine leere Video-Leitung für später', async () => {
    await verbundenerSprachanruf();
    expect(pc.transceivers).toEqual([
      expect.objectContaining({ kind: 'video', direction: 'sendrecv' }),
    ]);
  });

  it('teilen setzt die Spur ein und sagt es drüben; Beenden nimmt sie wieder heraus', async () => {
    const { modul, anrufId } = await verbundenerSprachanruf();
    await modul.bildschirmTeilen();
    expect(pc.sender.replaceTrack).toHaveBeenLastCalledWith(bildschirmSpur);
    expect(modul.useAnruf.getState().bildschirm).not.toBeNull();
    expect(gesendet.at(-1)).toEqual({
      type: 'anruf.bildschirm',
      payload: { anrufId, an: true },
    });

    await modul.bildschirmBeenden();
    expect(pc.sender.replaceTrack).toHaveBeenLastCalledWith(null);
    expect(bildschirmSpur.stop).toHaveBeenCalled();
    expect(modul.useAnruf.getState().bildschirm).toBeNull();
    expect(gesendet.at(-1)).toEqual({
      type: 'anruf.bildschirm',
      payload: { anrufId, an: false },
    });
  });

  it('„Freigabe beenden“ im Browser beendet das Teilen', async () => {
    const { modul } = await verbundenerSprachanruf();
    await modul.bildschirmTeilen();
    bildschirmSpur.ausloesen('ended');
    await vi.waitFor(() => expect(modul.useAnruf.getState().bildschirm).toBeNull());
    expect(gesendet.at(-1)?.payload).toMatchObject({ an: false });
  });

  it('abgebrochene Auswahl lässt den Anruf weiterlaufen', async () => {
    const { modul } = await verbundenerSprachanruf();
    (
      navigator.mediaDevices as unknown as { getDisplayMedia: () => Promise<never> }
    ).getDisplayMedia = () => Promise.reject(new DOMException('nein', 'NotAllowedError'));
    await modul.bildschirmTeilen();
    expect(modul.useAnruf.getState().phase).toBe('verbunden');
    expect(modul.useAnruf.getState().bildschirm).toBeNull();
    expect(gesendet.map((e) => e.type)).not.toContain('anruf.bildschirm');
  });

  it('teilt drüben jemand, steht es im Zustand; Auflegen setzt es zurück', async () => {
    const { modul, anrufId } = await verbundenerSprachanruf();
    empfaenger.get('anruf.bildschirm')!({ anrufId, an: true });
    expect(modul.useAnruf.getState().fernTeilt).toBe(true);
    empfaenger.get('anruf.bildschirm')!({ anrufId: 'fremd', an: false });
    expect(modul.useAnruf.getState().fernTeilt).toBe(true);
    await modul.bildschirmTeilen();
    modul.auflegen();
    expect(modul.useAnruf.getState().fernTeilt).toBe(false);
    expect(bildschirmSpur.stop).toHaveBeenCalled();
  });
});
