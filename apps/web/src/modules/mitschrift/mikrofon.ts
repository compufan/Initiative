/**
 * Das eigene Mikrofon mithören – nur, solange die Person es will.
 *
 * Bekommt die Spur, die ohnehin im Anruf gesendet wird; es gibt keine zweite
 * Aufnahme und keine neue Rückfrage. Der Ton bleibt im Arbeitsspeicher dieses
 * Geräts und wird nach dem Umwandeln verworfen.
 */
import workletUrl from './mikrofon.worklet.js?url&no-inline';
import { ABTASTRATE, umtasten } from '../../lib/spracheZuText/audio.js';

export interface Lauscher {
  rate: number;
  beenden: () => void;
}

export async function lauschen(
  spur: MediaStreamTrack,
  stueck: (ton: Float32Array) => void,
): Promise<Lauscher> {
  const kontext = new AudioContext();
  try {
    // Nach einer Unterbrechung (iOS: Telefonat, Siri) von selbst weiter.
    kontext.onstatechange = () => {
      if (kontext.state !== 'running' && kontext.state !== 'closed')
        void kontext.resume().catch(() => {});
    };
    void kontext.resume().catch(() => {});
    await kontext.audioWorklet.addModule(workletUrl);
    const quelle = kontext.createMediaStreamSource(new MediaStream([spur]));
    const knoten = new AudioWorkletNode(kontext, 'initiative-mikrofon', { numberOfOutputs: 1 });
    knoten.port.onmessage = (e: MessageEvent<Float32Array>) => stueck(e.data);
    quelle.connect(knoten);
    // Der Knoten gibt nichts aus; ohne Ziel liesse ihn mancher Browser stehen.
    knoten.connect(kontext.destination);
    return {
      rate: kontext.sampleRate,
      beenden: () => {
        knoten.port.onmessage = null;
        kontext.onstatechange = null;
        quelle.disconnect();
        knoten.disconnect();
        void kontext.close().catch(() => {});
      },
    };
  } catch (fehler) {
    kontext.onstatechange = null;
    void kontext.close().catch(() => {});
    throw fehler;
  }
}

/** Auf 16 kHz – das macht der Browser nebenbei; alte Safari rechnen selbst. */
export async function auf16k(ton: Float32Array, rate: number): Promise<Float32Array<ArrayBuffer>> {
  if (rate === ABTASTRATE) return ton.slice();
  try {
    const laenge = Math.max(1, Math.round((ton.length * ABTASTRATE) / rate));
    const offline = new OfflineAudioContext(1, laenge, ABTASTRATE);
    const puffer = offline.createBuffer(1, ton.length, rate);
    puffer.copyToChannel(ton.slice(), 0);
    const quelle = offline.createBufferSource();
    quelle.buffer = puffer;
    quelle.connect(offline.destination);
    quelle.start();
    return (await offline.startRendering()).getChannelData(0).slice();
  } catch {
    return umtasten(ton, rate, ABTASTRATE).slice();
  }
}
