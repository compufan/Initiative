/**
 * Diktieren in die Eingabezeile – TinyASR auf dem Gerät, wie bei den
 * Untertiteln (`modules/mitschrift`). Kein Ton verlässt das Gerät.
 */
import { uuidv7 } from '@initiative/shared';
import type { LivePaket } from '../../lib/spracheZuText/ablage.js';
import { geraeteKlasse } from '../../lib/spracheZuText/geraet.js';
import { sprachWahl } from '../../lib/sprache.js';
import { LiveSchreiber } from '../mitschrift/live.js';
import { lauschen, type Lauscher } from '../mitschrift/mikrofon.js';

/** Ein Satz an der Schreibmarke: Leerzeichen nur, wo eines fehlt. */
export function diktatFuegen(
  text: string,
  von: number,
  bis: number,
  satz: string,
): { text: string; marke: number } {
  const vor = text.slice(0, von);
  const nach = text.slice(bis);
  const davor = vor && !/\s$/.test(vor) && !/^[,.;:!?…]/.test(satz) ? ' ' : '';
  const danach = nach && !/^[\s,.;:!?…]/.test(nach) ? ' ' : '';
  const neu = `${vor}${davor}${satz}`;
  return { text: `${neu}${danach}${nach}`, marke: neu.length };
}

const SPRACHE_KEY = 'initiative.diktat-sprache';

export function diktatSprache(sprachen: readonly string[]): string | null {
  let gemerkt: string | null = null;
  try {
    gemerkt = localStorage.getItem(SPRACHE_KEY);
  } catch {
    /* dann die der App */
  }
  if (gemerkt && sprachen.includes(gemerkt)) return gemerkt;
  const app = sprachWahl();
  const wunsch = app !== 'auto' ? app : (navigator.language || 'de').split('-')[0].toLowerCase();
  return (
    sprachen.find((s) => s === wunsch) ??
    sprachen.find((s) => s.startsWith(`${wunsch}-`)) ??
    sprachen.find((s) => s === 'de') ??
    sprachen[0] ??
    null
  );
}

export function diktatSpracheMerken(sprache: string): void {
  try {
    localStorage.setItem(SPRACHE_KEY, sprache);
  } catch {
    /* gilt dann nur jetzt */
  }
}

export interface Diktat {
  /** Den angefangenen Satz noch zu Ende bringen, dann schliessen. */
  fertig(): Promise<void>;
  abbrechen(): void;
}

/** Wirft, wenn das Mikrofon oder das Modell nicht geht. */
export async function diktieren(
  paket: LivePaket,
  sprache: string,
  namen: string,
  ruf: {
    teil(text: string): void;
    satz(text: string): void;
    fehler(meldung: string): void;
  },
  abbruch: AbortSignal,
): Promise<Diktat> {
  // Zuerst das Mikrofon: Die Rückfrage gehört zum Tipp.
  const strom = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let lauscher: Lauscher | null = null;
  let zuEnde = () => {};
  const ende = new Promise<void>((ja) => (zuEnde = ja));
  const schreiber = new LiveSchreiber<null>(
    paket,
    {
      teil: (_id, text) => ruf.teil(text),
      satz: (s) => {
        ruf.teil('');
        ruf.satz(s.text);
      },
      tempo: () => {},
      fehler: (meldung) => {
        zuEnde();
        ruf.fehler(meldung);
      },
      ende: () => zuEnde(),
    },
    uuidv7,
  );
  const mikrofonAus = () => {
    lauscher?.beenden();
    lauscher = null;
    for (const spur of strom.getTracks()) spur.stop();
  };
  const schliessen = () => {
    mikrofonAus();
    schreiber.schliessen();
    zuEnde();
  };
  abbruch.addEventListener('abort', schliessen);
  try {
    const [spur] = strom.getAudioTracks();
    let bereit = false;
    // Der Worker hebt auf, was gesprochen wird, während das Modell noch startet.
    lauscher = await lauschen(spur, (ton) => bereit && schreiber.einspeisen(ton, Date.now()));
    schreiber.beginnen({
      sprache,
      namen,
      sparsam: geraeteKlasse() !== 'grafik',
      rate: lauscher.rate,
      behalten: false,
      zweck: null,
    });
    bereit = true;
    await schreiber.bereit;
    abbruch.throwIfAborted();
  } catch (fehler) {
    schliessen();
    throw fehler;
  }
  return {
    async fertig() {
      mikrofonAus();
      schreiber.beenden();
      await Promise.race([ende, new Promise((ja) => setTimeout(ja, 8_000))]);
      schliessen();
    },
    abbrechen: schliessen,
  };
}
