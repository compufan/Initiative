import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TonAufnahme } from './tonAufnahme.js';

/*
 * Ein Rekorder, der beim Stoppen scheitert – so, wie es ein Telefon tut,
 * dem mitten in der Aufnahme das Mikrofon weggenommen wird.
 */
class ScheiternderRekorder {
  static isTypeSupported = () => false;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.onerror?.(new Event('error'));
  }
}

describe('TonAufnahme', () => {
  let gestoppt: number;

  beforeEach(() => {
    gestoppt = 0;
    const spur = { stop: () => (gestoppt += 1) };
    vi.stubGlobal('window', { MediaRecorder: ScheiternderRekorder });
    vi.stubGlobal('MediaRecorder', ScheiternderRekorder);
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [spur] }) },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gibt das Mikrofon auch frei, wenn das Beenden scheitert', async () => {
    const aufnahme = await TonAufnahme.starten();
    await expect(aufnahme.beenden()).rejects.toThrow('Die Aufnahme ist fehlgeschlagen');
    expect(gestoppt).toBe(1);
  });
});
