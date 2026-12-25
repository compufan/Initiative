import { create } from 'zustand';
import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';
import workletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url&no-inline';
import wasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url&no-inline';
import simdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url&no-inline';

/**
 * Störgeräusche aus dem eigenen Mikrofon rechnen (RNNoise), auf diesem Gerät.
 *
 * Gesendet wird die gefilterte Spur. Geht etwas nicht – alter Browser, kein
 * Netz fürs Nachladen –, geht das rohe Mikrofon hinaus: Ein Anruf mit Rauschen
 * ist besser als einer ohne Ton.
 */

const SCHLUESSEL = 'initiative.rauschfilter';
/** Rechnet nur mit 48 kHz. */
const RATE = 48_000;
/** Länger wartet niemand auf den Filter; dann eben ohne. */
const FRIST_MS = 3_000;

function lesen(): boolean {
  try {
    return localStorage.getItem(SCHLUESSEL) !== 'aus';
  } catch {
    return true;
  }
}

/** Gilt für dieses Gerät. */
export const useRauschfilter = create<{ an: boolean }>(() => ({ an: lesen() }));

export function rauschfilterAn(): boolean {
  return useRauschfilter.getState().an;
}

export function rauschfilterMerken(an: boolean): void {
  useRauschfilter.setState({ an });
  try {
    localStorage.setItem(SCHLUESSEL, an ? 'an' : 'aus');
  } catch {
    /* gilt dann bis zum Neuladen */
  }
}

/**
 * Was der Browser selbst tun soll. Seine eigene Rauschunterdrückung ist aus,
 * solange unser Filter läuft – zwei hintereinander lassen Stimmen blechern
 * klingen.
 */
export function tonWunsch(filter: boolean): MediaTrackConstraints {
  return { echoCancellation: true, noiseSuppression: !filter, autoGainControl: true };
}

/** Den Rauschfilter des Browsers an oder aus – auch mitten im Gespräch. */
export async function browserFilterSetzen(roh: MediaStreamTrack, an: boolean): Promise<void> {
  try {
    await roh.applyConstraints(tonWunsch(!an));
  } catch {
    /* Kann der Browser das nicht umstellen, bleibt es, wie es ist. */
  }
}

type Werkzeug = typeof import('@sapphi-red/web-noise-suppressor');
let programm: Promise<[Werkzeug, ArrayBuffer]> | null = null;

/** Vorab laden, während der Browser noch nach dem Mikrofon fragt. */
export function rauschfilterVorladen(): Promise<[Werkzeug, ArrayBuffer]> {
  programm ??= (async (): Promise<[Werkzeug, ArrayBuffer]> => {
    const werkzeug = await import('@sapphi-red/web-noise-suppressor');
    const wasm = await werkzeug.loadRnnoise({ url: wasmUrl, simdUrl });
    if (!WebAssembly.validate(wasm)) throw new Error('RNNoise');
    return [werkzeug, wasm];
  })().catch((fehler: unknown) => {
    programm = null;
    throw fehler;
  });
  return programm;
}

interface Filter {
  spur: MediaStreamTrack;
  /** Baut den Filter ab; das Mikrofon bleibt an. */
  beenden: () => void;
}

async function bauen(roh: MediaStreamTrack): Promise<Filter> {
  const kontext = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  let knoten: InstanceType<Werkzeug['RnnoiseWorkletNode']> | null = null;
  let quelle: MediaStreamAudioSourceNode | null = null;
  let ziel: MediaStreamAudioDestinationNode | null = null;
  let vorbei = false;
  const beenden = () => {
    if (vorbei) return;
    vorbei = true;
    kontext.onstatechange = null;
    quelle?.disconnect();
    knoten?.disconnect();
    knoten?.destroy();
    // Nicht `s.stop()`: Das ist an der gesendeten Spur überschrieben und
    // schaltete auch das Mikrofon ab.
    ziel?.stream.getTracks().forEach((s) => MediaStreamTrack.prototype.stop.call(s));
    void kontext.close().catch(() => {});
  };
  const aufbau = (async () => {
    const [werkzeug, wasm] = await rauschfilterVorladen();
    await kontext.audioWorklet.addModule(workletUrl);
    if (vorbei) throw new Error('RNNoise');
    knoten = new werkzeug.RnnoiseWorkletNode(kontext, { maxChannels: 1, wasmBinary: wasm });
    quelle = kontext.createMediaStreamSource(new MediaStream([roh]));
    ziel = kontext.createMediaStreamDestination();
    ziel.channelCount = 1;
    quelle.connect(knoten).connect(ziel);
    if (kontext.state !== 'running') await kontext.resume();
    // Nach einer Unterbrechung (iOS: Telefonat, Siri) von selbst weiter.
    kontext.onstatechange = () => {
      if (kontext.state !== 'running' && kontext.state !== 'closed')
        void kontext.resume().catch(() => {});
    };
    return ziel.stream.getAudioTracks()[0]!;
  })();
  aufbau.catch(() => {});
  let uhr: ReturnType<typeof setTimeout> | undefined;
  try {
    const spur = await Promise.race([
      aufbau,
      new Promise<never>((_, nein) => {
        uhr = setTimeout(() => nein(new Error('RNNoise: Zeit')), FRIST_MS);
      }),
    ]);
    return { spur, beenden };
  } catch (fehler) {
    beenden();
    throw fehler;
  } finally {
    clearTimeout(uhr);
  }
}

/** Gefilterte Spur → ihr Mikrofon und der Filter dahinter. */
const herkunft = new WeakMap<MediaStreamTrack, { roh: MediaStreamTrack; filter: Filter }>();

/** Das Mikrofon hinter einer Spur; ist sie nicht gefiltert, sie selbst. */
export function roheSpur(spur: MediaStreamTrack): MediaStreamTrack {
  return herkunft.get(spur)?.roh ?? spur;
}

export function istGefiltert(spur: MediaStreamTrack): boolean {
  return herkunft.has(spur);
}

/**
 * Die Spur zum Senden. `stop()` darauf beendet auch das Mikrofon – wer sie
 * hält, muss vom Filter nichts wissen.
 */
export async function gefiltert(roh: MediaStreamTrack): Promise<MediaStreamTrack> {
  let filter: Filter;
  try {
    filter = await bauen(roh);
  } catch {
    await browserFilterSetzen(roh, true);
    return roh;
  }
  const { spur } = filter;
  herkunft.set(spur, { roh, filter });
  spur.stop = () => {
    filter.beenden();
    roh.stop();
  };
  return spur;
}

/** Den Filter abnehmen: Das Mikrofon läuft weiter, gesendet wird es roh. */
export function filterAbnehmen(spur: MediaStreamTrack): void {
  herkunft.get(spur)?.filter.beenden();
}

/** Derselbe Filter für den Gruppenanruf (LiveKit ruft ihn je Mikrofonspur). */
export function rauschProzessor(): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let filter: Filter | null = null;
  const ab = () => {
    filter?.beenden();
    filter = null;
    prozessor.processedTrack = undefined;
  };
  const an = async ({ track }: AudioProcessorOptions) => {
    ab();
    filter = await bauen(track);
    prozessor.processedTrack = filter.spur;
  };
  const prozessor: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: 'initiative-rauschfilter',
    init: an,
    // Neues Mikrofon mitten im Anruf: Klappt es nicht, geht das rohe hinaus.
    restart: async (optionen) => {
      await an(optionen).catch(() => browserFilterSetzen(optionen.track, true));
    },
    destroy: async () => ab(),
  };
  return prozessor;
}
