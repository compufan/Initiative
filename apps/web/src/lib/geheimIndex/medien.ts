import { tr } from '../sprache.js';

/** Bilder aus Videos – auf der Seite, denn ein Worker hat kein `<video>`. */

/** Ein Bild alle fünf Sekunden, höchstens so viele je Video … */
const BILDER_MAX = 120;
const ABSTAND_MS = 5000;
/** … und so viele je Stück. */
export const BILDER_JE_STUECK = 20;

/** Die Zeitpunkte – nur aus der Dauer, damit ein anderes Gerät dieselben Stücke bildet. */
export function zeitpunkte(dauerMs: number): number[] {
  const anzahl = Math.max(1, Math.min(BILDER_MAX, Math.ceil(dauerMs / ABSTAND_MS)));
  const schritt = dauerMs / anzahl;
  return Array.from({ length: anzahl }, (_, i) => Math.round(schritt * (i + 0.5)));
}

function warten(ziel: EventTarget, ereignis: string, ms: number): Promise<void> {
  return new Promise((ja, nein) => {
    const t = setTimeout(() => nein(new Error(tr('Das Video antwortet nicht'))), ms);
    ziel.addEventListener(
      ereignis,
      () => {
        clearTimeout(t);
        ja();
      },
      { once: true },
    );
    ziel.addEventListener(
      'error',
      () => {
        clearTimeout(t);
        nein(new Error(tr('Dieses Video kann der Browser nicht lesen')));
      },
      { once: true },
    );
  });
}

export class VideoBilder {
  private constructor(
    private readonly video: HTMLVideoElement,
    private readonly adresse: string,
    readonly dauerMs: number,
  ) {}

  static async oeffnen(datei: Blob): Promise<VideoBilder> {
    const adresse = URL.createObjectURL(datei);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    try {
      video.src = adresse;
      await warten(video, 'loadeddata', 20_000);
      let dauer = video.duration;
      if (!Number.isFinite(dauer)) {
        // Aufnahmen aus dem Browser (WebM) kennen ihre Länge erst am Ende.
        video.currentTime = 1e7;
        await warten(video, 'seeked', 20_000);
        dauer = Number.isFinite(video.duration) ? video.duration : video.currentTime;
      }
      return new VideoBilder(video, adresse, Math.max(1, Math.round(dauer * 1000)));
    } catch (fehler) {
      URL.revokeObjectURL(adresse);
      throw fehler;
    }
  }

  async bild(ms: number): Promise<ImageBitmap> {
    const bereit = warten(this.video, 'seeked', 20_000);
    this.video.currentTime = ms / 1000;
    await bereit;
    return createImageBitmap(this.video);
  }

  schliessen(): void {
    this.video.removeAttribute('src');
    this.video.load();
    URL.revokeObjectURL(this.adresse);
  }
}
