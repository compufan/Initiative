/**
 * Wie es auf DIESEM Gerät klingelt – Melodie, Lautstärke, Vibration.
 *
 * Die App braucht es sofort (localStorage), der Service Worker kommt an
 * localStorage nicht heran. Deshalb liegt eine Abschrift in einer kleinen
 * Ablage (IndexedDB), je Instanz eine. Dort liegt auch der eigene Ton und was
 * App und Service Worker einander über einzelne Anrufe sagen:
 *
 * - `ruhe:<Anruf>` – hier klingelt es nicht mehr (abgelehnt, weggewischt,
 *   vorbei). Eine verspätete Mitteilung bleibt dann still.
 * - `annehmen` – in der Mitteilung wurde „Annehmen“ getippt. Das steht
 *   absichtlich nicht in der Adresse: Ein Link darf keinen Anruf annehmen.
 */
import { imSpeicher } from './instanz.js';

export const MELODIEN = ['glocken', 'klassisch', 'marimba', 'aufsteigend', 'sanft'] as const;
export type Melodie = (typeof MELODIEN)[number];
export const VIBRATIONEN = ['aus', 'kurz', 'lang', 'herzschlag', 'dringend'] as const;
export type Vibration = (typeof VIBRATIONEN)[number];

export interface KlingelEinstellung {
  melodie: Melodie | 'eigen';
  /** 0–100. */
  lautstaerke: number;
  vibration: Vibration;
  /** Klingeln, wenn in einer Gruppe ein Anruf beginnt. */
  gruppen: boolean;
  /** Dateiname des eigenen Tons (die Datei selbst liegt in der Ablage). */
  eigenerName: string | null;
}

export const KLINGEL_VORGABE: KlingelEinstellung = {
  melodie: 'glocken',
  lautstaerke: 80,
  vibration: 'lang',
  gruppen: true,
  eigenerName: null,
};

/** Muster für `navigator.vibrate` und Mitteilungen (an, aus, an … in ms). */
export const MUSTER: Record<Vibration, number[]> = {
  aus: [],
  kurz: [200, 150, 200],
  lang: [600, 300, 600, 300, 600],
  herzschlag: [120, 120, 260, 700, 120, 120, 260],
  dringend: [300, 100, 300, 100, 300, 100, 300, 100, 300],
};

/** So gross darf der eigene Ton sein. */
export const EIGENER_TON_MAX = 3 * 1024 * 1024;

const SCHLUESSEL = 'initiative.klingeln';
const NAME = 'initiative-klingeln';
const STORE = 'stand';
/** So lange gilt „hier ist Ruhe“ – jeder Anruf ist dann längst vorbei. */
const RUHE_MS = 60 * 60_000;
/** So lange gilt ein „Annehmen“ aus der Mitteilung. */
const ANNEHMEN_MS = 30_000;

/** Unbekanntes und Kaputtes wird zur Vorgabe, nicht zum Fehler. */
export function klingelnPruefen(roh: unknown): KlingelEinstellung {
  const w = (roh && typeof roh === 'object' ? roh : {}) as Partial<
    Record<keyof KlingelEinstellung, unknown>
  >;
  const aus = <T extends string>(liste: readonly T[], wert: unknown, sonst: T): T =>
    liste.includes(wert as T) ? (wert as T) : sonst;
  const zahl = typeof w.lautstaerke === 'number' ? w.lautstaerke : NaN;
  return {
    melodie: aus([...MELODIEN, 'eigen'] as const, w.melodie, KLINGEL_VORGABE.melodie),
    lautstaerke: Number.isFinite(zahl)
      ? Math.min(100, Math.max(0, Math.round(zahl)))
      : KLINGEL_VORGABE.lautstaerke,
    vibration: aus(VIBRATIONEN, w.vibration, KLINGEL_VORGABE.vibration),
    gruppen: typeof w.gruppen === 'boolean' ? w.gruppen : KLINGEL_VORGABE.gruppen,
    eigenerName: typeof w.eigenerName === 'string' ? w.eigenerName.slice(0, 120) : null,
  };
}

function mitAblage<T>(
  modus: IDBTransactionMode,
  arbeit: (store: IDBObjectStore, fertig: (wert: T) => void) => void,
  slug?: string | null,
): Promise<{ ok: boolean; wert?: T }> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve({ ok: false });
      return;
    }
    const anfrage = indexedDB.open(imSpeicher(NAME, slug), 1);
    anfrage.onupgradeneeded = () => anfrage.result.createObjectStore(STORE);
    anfrage.onerror = () => resolve({ ok: false });
    anfrage.onsuccess = () => {
      const db = anfrage.result;
      let wert: T | undefined;
      const ende = (ok: boolean) => {
        db.close();
        resolve(ok ? { ok, wert } : { ok });
      };
      try {
        const tx = db.transaction(STORE, modus);
        arbeit(tx.objectStore(STORE), (w) => {
          wert = w;
        });
        tx.oncomplete = () => ende(true);
        tx.onabort = () => ende(false);
      } catch {
        ende(false);
      }
    };
  });
}

function holen<T>(schluessel: string, slug?: string | null): Promise<T | undefined> {
  return mitAblage<T>(
    'readonly',
    (store, fertig) => {
      const anfrage = store.get(schluessel);
      anfrage.onsuccess = () => fertig(anfrage.result as T);
    },
    slug,
  ).then((ergebnis) => ergebnis.wert);
}

/* ---------- Einstellung ------------------------------------------------------ */

export function klingelnLesen(): KlingelEinstellung {
  try {
    return klingelnPruefen(JSON.parse(localStorage.getItem(imSpeicher(SCHLUESSEL)) ?? 'null'));
  } catch {
    return { ...KLINGEL_VORGABE };
  }
}

export function klingelnSetzen(teil: Partial<KlingelEinstellung>): KlingelEinstellung {
  const neu = klingelnPruefen({ ...klingelnLesen(), ...teil });
  try {
    localStorage.setItem(imSpeicher(SCHLUESSEL), JSON.stringify(neu));
  } catch {
    /* privater Modus */
  }
  void mitAblage<void>('readwrite', (store) => {
    store.put(neu, 'einstellung');
  });
  return neu;
}

/** Im Service Worker: die Abschrift der Instanz, aus der der Anruf kommt. */
export async function klingelnFuerArbeiter(slug: string | null): Promise<KlingelEinstellung> {
  return klingelnPruefen(await holen('einstellung', slug));
}

/* ---------- Eigener Ton ------------------------------------------------------ */

/** `false`: Das Gerät hat keinen Platz (oder keine Ablage). */
export async function eigenenTonAblegen(datei: Blob): Promise<boolean> {
  const { ok } = await mitAblage<void>('readwrite', (store) => {
    store.put(datei, 'eigenerTon');
  });
  return ok;
}

export async function eigenenTonHolen(): Promise<Blob | null> {
  const wert = await holen<unknown>('eigenerTon');
  return wert instanceof Blob ? wert : null;
}

export async function eigenenTonLoeschen(): Promise<void> {
  await mitAblage<void>('readwrite', (store) => {
    store.delete('eigenerTon');
  });
}

/* ---------- Einzelne Anrufe -------------------------------------------------- */

export async function ruheMerken(anrufId: string, slug?: string | null): Promise<void> {
  await mitAblage<void>(
    'readwrite',
    (store) => {
      store.put(Date.now(), `ruhe:${anrufId}`);
      // Nebenbei aufräumen: Was eine Stunde alt ist, fragt niemand mehr.
      const zeiger = store.openCursor(IDBKeyRange.bound('ruhe:', 'ruhe:\uffff'));
      zeiger.onsuccess = () => {
        const c = zeiger.result;
        if (!c) return;
        if (typeof c.value !== 'number' || c.value < Date.now() - RUHE_MS) c.delete();
        c.continue();
      };
    },
    slug,
  );
}

export async function istRuhe(anrufId: string, slug?: string | null): Promise<boolean> {
  return typeof (await holen<number>(`ruhe:${anrufId}`, slug)) === 'number';
}

export async function annehmenMerken(anrufId: string, slug?: string | null): Promise<void> {
  await mitAblage<void>(
    'readwrite',
    (store) => {
      store.put({ anrufId, zeit: Date.now() }, 'annehmen');
    },
    slug,
  );
}

/**
 * In der Klingel-App (Android) angenommen: Sie öffnet uns mit
 * `annehmen=<anruf>.<nachweis>`. Den Nachweis kennt nur, wem der Server das
 * Klingeln geschickt hat; ohne ihn könnte jeder Link einen Anruf annehmen und
 * das Mikrofon öffnen. Geprüft wird er deshalb beim Server (`klingelt`).
 */
export async function annehmenAusAdresse(
  suche: string,
  person: string,
  fragen: (nachweis: { person: string; anruf: string; nachweis: string }) => Promise<boolean>,
): Promise<string | null> {
  const treffer = /^([0-9a-f-]{36})\.([\w-]+)$/i.exec(
    new URLSearchParams(suche).get('annehmen') ?? '',
  );
  if (!treffer?.[1] || !treffer[2]) return null;
  const gilt = await fragen({ person, anruf: treffer[1], nachweis: treffer[2] }).catch(() => false);
  return gilt ? treffer[1] : null;
}

/** Einmal abholen: Welcher Anruf wurde in der Mitteilung angenommen? */
export async function annehmenAbholen(): Promise<string | null> {
  const { wert } = await mitAblage<{ anrufId?: unknown; zeit?: unknown }>(
    'readwrite',
    (store, fertig) => {
      const anfrage = store.get('annehmen');
      anfrage.onsuccess = () => {
        if (anfrage.result) store.delete('annehmen');
        fertig(anfrage.result as { anrufId?: unknown; zeit?: unknown });
      };
    },
  );
  if (!wert || typeof wert.anrufId !== 'string' || typeof wert.zeit !== 'number') return null;
  return Date.now() - wert.zeit <= ANNEHMEN_MS ? wert.anrufId : null;
}
