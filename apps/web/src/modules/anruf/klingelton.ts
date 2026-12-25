/**
 * Klingel- und Freizeichen – eigene kleine Tonfolgen per WebAudio, ohne
 * Tondatei (keine Lizenzfrage, kein Laden) – oder ein eigener Ton vom Gerät
 * (`lib/klingelEinstellung.ts`).
 *
 * Browser lassen Ton erst nach einer Berührung der Seite zu. Klingelt es,
 * bevor man die App angefasst hat (frisch aus einer Mitteilung geöffnet),
 * bleibt es still; dann vibriert das Gerät, wo es das kann, und die
 * Oberfläche blinkt. Ehrlich dokumentiert in `docs/FEATURES.md`.
 */

import { klingelAppGekoppelt } from '../../lib/klingelApp.js';
import {
  MUSTER,
  eigenenTonHolen,
  klingelnLesen,
  type KlingelEinstellung,
  type Melodie,
} from '../../lib/klingelEinstellung.js';

export interface Ton {
  /** Frequenz in Hz; 0 = Pause. */
  hz: number;
  ms: number;
}

/**
 * Die Melodien. Alle ohne Tondatei, alle mit einer Pause am Ende – ein
 * Klingeln ohne Pause hört man nach kurzem nicht mehr.
 */
const FOLGEN: Record<Melodie, Ton[]> = {
  // Zwei kurze Doppeltöne, dann Ruhe – deutlich, aber nicht schrill.
  glocken: [
    { hz: 784, ms: 180 },
    { hz: 988, ms: 180 },
    { hz: 0, ms: 120 },
    { hz: 784, ms: 180 },
    { hz: 988, ms: 180 },
    { hz: 0, ms: 1600 },
  ],
  // Das Telefon mit Glocke: schneller Wechsel zweier Töne, zweimal.
  klassisch: [...triller(12), { hz: 0, ms: 300 }, ...triller(12), { hz: 0, ms: 1500 }],
  marimba: [
    { hz: 659, ms: 130 },
    { hz: 784, ms: 130 },
    { hz: 1047, ms: 130 },
    { hz: 784, ms: 130 },
    { hz: 659, ms: 130 },
    { hz: 523, ms: 260 },
    { hz: 0, ms: 130 },
    { hz: 659, ms: 130 },
    { hz: 784, ms: 260 },
    { hz: 0, ms: 1200 },
  ],
  aufsteigend: [
    { hz: 523, ms: 160 },
    { hz: 659, ms: 160 },
    { hz: 784, ms: 160 },
    { hz: 1047, ms: 420 },
    { hz: 0, ms: 200 },
    { hz: 1047, ms: 160 },
    { hz: 1319, ms: 420 },
    { hz: 0, ms: 1300 },
  ],
  sanft: [
    { hz: 440, ms: 700 },
    { hz: 0, ms: 150 },
    { hz: 554, ms: 700 },
    { hz: 0, ms: 150 },
    { hz: 659, ms: 900 },
    { hz: 0, ms: 1500 },
  ],
};

function triller(paare: number): Ton[] {
  return Array.from({ length: paare }, () => [
    { hz: 880, ms: 40 },
    { hz: 1109, ms: 40 },
  ]).flat();
}

/**
 * Ausgehend (Freizeichen): 425 Hz, eine Sekunde an, vier aus – wie im
 * europäischen Telefonnetz, damit man sofort weiss, dass es drüben klingelt.
 */
export function tonfolge(art: 'eingehend' | 'ausgehend', melodie: Melodie = 'glocken'): Ton[] {
  if (art === 'ausgehend') {
    return [
      { hz: 425, ms: 1000 },
      { hz: 0, ms: 4000 },
    ];
  }
  return FOLGEN[melodie];
}

/**
 * Verstärkung zur eingestellten Lautstärke (0–100). Quadratisch, weil das Ohr
 * nicht linear hört; reine Töne übersteuern über etwa 0,6, eine Datei nicht.
 */
export function verstaerkung(lautstaerke: number, eigen: boolean): number {
  const anteil = Math.min(100, Math.max(0, lautstaerke)) / 100;
  return anteil * anteil * (eigen ? 1 : 0.6);
}

export function periodeMs(folge: Ton[]): number {
  return folge.reduce((summe, ton) => summe + ton.ms, 0);
}

type AudioCtor = typeof AudioContext;

let laufend: { stop: () => void } | null = null;

/**
 * Spielt die Folge in Schleife, bis `klingeltonAus()`. Eingehend gelten
 * Melodie, Lautstärke und Vibration aus den Einstellungen (`einstellung`:
 * andere, für „Probe hören“).
 */
export function klingeltonAn(
  art: 'eingehend' | 'ausgehend',
  einstellung?: KlingelEinstellung,
): void {
  klingeltonAus();
  // Auf diesem Telefon klingelt schon die Klingel-App; nur die Probe spielt.
  if (art === 'eingehend' && einstellung === undefined && klingelAppGekoppelt()) return;
  spielen(art, einstellung ?? klingelnLesen());
}

function spielen(art: 'eingehend' | 'ausgehend', einstellung: KlingelEinstellung): void {
  const Ctor: AudioCtor | undefined =
    typeof window === 'undefined'
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext);
  const eigen = art === 'eingehend' && einstellung.melodie === 'eigen';
  const folge = tonfolge(art, einstellung.melodie === 'eigen' ? 'glocken' : einstellung.melodie);
  let vibration: number | null = null;
  const muster = art === 'eingehend' ? MUSTER[einstellung.vibration] : [];
  if (muster.length > 0 && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    const vibrieren = () => navigator.vibrate?.(muster);
    vibrieren();
    vibration = window.setInterval(vibrieren, muster.reduce((s, ms) => s + ms, 0) + 1000);
  }
  const vibrationAus = () => {
    if (vibration === null) return;
    window.clearInterval(vibration);
    navigator.vibrate?.(0);
  };
  if (!Ctor) {
    laufend = { stop: vibrationAus };
    return;
  }
  let kontext: AudioContext;
  try {
    kontext = new Ctor();
  } catch {
    laufend = { stop: vibrationAus };
    return;
  }
  void kontext.resume().catch(() => {});
  const lautstaerke = kontext.createGain();
  lautstaerke.gain.value =
    art === 'eingehend' ? verstaerkung(einstellung.lautstaerke, eigen) : 0.08;
  lautstaerke.connect(kontext.destination);
  let gestoppt = false;
  let takt: number | null = null;
  laufend = {
    stop: () => {
      gestoppt = true;
      if (takt !== null) window.clearInterval(takt);
      vibrationAus();
      void kontext.close().catch(() => {});
    },
  };

  const melodieSpielen = () => {
    const periode = periodeMs(folge) / 1000;
    // Immer ein paar Perioden im Voraus planen; WebAudio taktet genau.
    let naechste = kontext.currentTime + 0.05;
    const planen = () => {
      if (gestoppt) return;
      while (naechste < kontext.currentTime + periode * 2) {
        let t = naechste;
        for (const ton of folge) {
          if (ton.hz > 0) {
            const osz = kontext.createOscillator();
            const huelle = kontext.createGain();
            osz.type = 'sine';
            osz.frequency.value = ton.hz;
            huelle.gain.setValueAtTime(0, t);
            huelle.gain.linearRampToValueAtTime(1, t + 0.01);
            huelle.gain.setValueAtTime(1, t + ton.ms / 1000 - 0.02);
            huelle.gain.linearRampToValueAtTime(0, t + ton.ms / 1000);
            osz.connect(huelle).connect(lautstaerke);
            osz.start(t);
            osz.stop(t + ton.ms / 1000);
          }
          t += ton.ms / 1000;
        }
        naechste += periode;
      }
    };
    planen();
    takt = window.setInterval(planen, 500);
  };

  if (!eigen) {
    melodieSpielen();
    return;
  }
  void (async () => {
    try {
      const datei = await eigenenTonHolen();
      const puffer = await kontext.decodeAudioData(await (datei as Blob).arrayBuffer());
      if (gestoppt) return;
      const quelle = kontext.createBufferSource();
      quelle.buffer = puffer;
      quelle.loop = true;
      quelle.connect(lautstaerke);
      quelle.start();
    } catch {
      // Datei weg oder nicht mehr lesbar: lieber die Melodie als Stille.
      if (gestoppt) return;
      lautstaerke.gain.value = verstaerkung(einstellung.lautstaerke, false);
      melodieSpielen();
    }
  })();
}

export function klingeltonAus(): void {
  laufend?.stop();
  laufend = null;
}

/** Kann dieser Browser die Datei abspielen? */
export async function tonLesbar(datei: Blob): Promise<boolean> {
  try {
    const kontext = new AudioContext();
    try {
      return (await kontext.decodeAudioData(await datei.arrayBuffer())).duration > 0;
    } finally {
      void kontext.close().catch(() => {});
    }
  } catch {
    return false;
  }
}
