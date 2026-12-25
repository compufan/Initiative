/**
 * Welches Sprachmodell live mitschreibt, und ob das Gerät hinterherkommt.
 * Rein (`modell.test.ts`).
 */
import type { GeraeteKlasse } from '../../lib/spracheZuText/wahl.js';
import type { WhisperPaket } from '../../lib/spracheZuText/ablage.js';

/**
 * Live kommen nur die kleinen Modelle in Frage (`fuer: 'schwach'`): Whisper
 * rechnet je Stück gleich viel, egal wie kurz es ist, und Small braucht auf
 * dem Prozessor dafür länger, als gesprochen wird.
 */
export function liveModelle(pakete: readonly WhisperPaket[]): WhisperPaket[] {
  const klein = pakete.filter((p) => p.fuer === 'schwach');
  return (klein.length > 0 ? klein : pakete.slice(0, 1)).sort((a, b) => a.groesse - b.groesse);
}

/**
 * Was genommen wird: von den vorhandenen das genaueste, das hier noch nicht
 * als zu langsam aufgefallen ist – sonst das, was geladen werden sollte
 * (`fehlt`).
 *
 * Gemessen (`tempo.test.ts`, ein Prozessorkern ohne Grafikeinheit): Tiny
 * rechnet gut halb so lange, wie gesprochen wird, versteht Deutsch aber nur
 * grob – jedes zweite Wort falsch, gegen gut jedes vierte bei Base. Base
 * braucht etwa so lange wie das Gesprochene; im Gespräch, wo man auch zuhört,
 * reicht das meist. Deshalb Base, und Tiny nur auf schwachen Geräten oder wenn
 * Base nicht nachkommt.
 */
export function modellWaehlen(
  pakete: readonly WhisperPaket[],
  installiert: ReadonlySet<string>,
  klasse: GeraeteKlasse,
  zuLangsam: ReadonlySet<string>,
): { paket: WhisperPaket; fehlt: boolean } | null {
  const live = liveModelle(pakete);
  if (live.length === 0) return null;
  const brauchbar = live.filter((p) => !zuLangsam.has(p.id));
  const wahl = brauchbar.length > 0 ? brauchbar : [live[0]];
  const da = wahl.filter((p) => installiert.has(p.id));
  if (da.length > 0) return { paket: da[da.length - 1], fehlt: false };
  return { paket: klasse === 'schwach' ? wahl[0] : wahl[wahl.length - 1], fehlt: true };
}

/** So lange darf ein Satz warten, bis er dran ist. */
const WARTEN_HOECHSTENS_MS = 8_000;
/** Mehr Abschnitte auf Vorrat heisst: Es kommt nicht mehr nach. */
export const SCHLANGE_HOECHSTENS = 2;

/** Rechenzeit je Sekunde Sprache, laufend gemittelt. Über 1 kommt es nicht nach. */
export class Tempo {
  private rechnen = 0;
  private sprechen = 0;
  private zahl = 0;

  messen(rechenMs: number, tonS: number): void {
    // Ältere Messungen verblassen: Ein Handy wird warm und drosselt.
    this.rechnen = this.rechnen * 0.8 + rechenMs / 1000;
    this.sprechen = this.sprechen * 0.8 + tonS;
    this.zahl += 1;
  }

  get faktor(): number | null {
    return this.sprechen > 0 ? this.rechnen / this.sprechen : null;
  }

  zuLangsam(aeltesterWartetMs: number): boolean {
    if (aeltesterWartetMs > WARTEN_HOECHSTENS_MS) return true;
    return this.zahl >= 4 && (this.faktor ?? 0) > 1;
  }
}
