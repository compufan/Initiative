/**
 * Einstellung und Stand des Erfassens – klein, denn die Einstellungsseite
 * und die Dateisuche laden ihn immer; Worker und Modelle kommen erst bei
 * Gebrauch. Alles je Instanz UND Konto.
 */
import { create } from 'zustand';
import { formatBytes } from '@initiative/shared';
import { useSession } from '../../state/session.js';
import { dateiHolen, freierPlatz } from '../spracheZuText.js';
import { ablageAdresse, dateiEntfernen, speicher } from '../spracheZuText/ablage.js';
import { schalterLesen, schalterSchluessel, type Gemerkt } from './schalter.js';
import { netz, type GeraeteStand, type SuchModell } from './netz.js';
import { tr } from '../sprache.js';

export type ModellId = SuchModell['id'];

interface GeheimState {
  /** Wem die Angaben gehören. */
  konto: string | null;
  an: boolean;
  pause: boolean;
  /** Warum es steht (zu wenig Speicher, abgestürzt). */
  grund: string | null;
  laeuft: boolean;
  stand: GeraeteStand | null;
  modelle: SuchModell[] | null;
  installiert: ReadonlySet<string>;
  laden: Record<string, { geladen: number; gesamt: number }>;
}

export const useGeheimIndex = create<GeheimState>(() => ({
  konto: null,
  an: false,
  pause: false,
  grund: null,
  laeuft: false,
  stand: null,
  modelle: null,
  installiert: new Set(),
  laden: {},
}));

export function kontoSetzen(konto: string | null): void {
  if (useGeheimIndex.getState().konto === konto) return;
  const g: Gemerkt = konto ? schalterLesen(konto) : {};
  useGeheimIndex.setState({
    konto,
    an: g.an === true,
    pause: g.pause === true,
    grund: g.grund ?? null,
    laeuft: false,
    stand: null,
  });
}

export function einstellen(teil: Gemerkt): void {
  const { konto } = useGeheimIndex.getState();
  if (!konto) return;
  const neu = { ...schalterLesen(konto), ...teil };
  try {
    globalThis.localStorage?.setItem(schalterSchluessel(konto), JSON.stringify(neu));
  } catch {
    /* privates Fenster: gilt nur für diese Sitzung */
  }
  useGeheimIndex.setState(teil);
}

// Immer das angemeldete Konto – auch wenn die Seite beim Wechsel nicht neu lädt.
kontoSetzen(useSession.getState().user?.id ?? null);
useSession.subscribe((s) => kontoSetzen(s.user?.id ?? null));

/**
 * Kann dieses Gerät erfassen? Ohne `OffscreenCanvas` (Safari vor 16.4) geht
 * im Worker weder das Lesen von Scans noch das Verkleinern von Bildern.
 */
export function kannErfassen(): string | null {
  if (
    typeof Worker === 'undefined' ||
    typeof WebAssembly === 'undefined' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof DecompressionStream === 'undefined'
  ) {
    return tr(
      'Dieser Browser kann Dateien nicht im Hintergrund lesen. Aktualisiere ihn oder nimm ein anderes Gerät.',
    );
  }
  return null;
}

/** Bis 2 GB Arbeitsspeicher: nur Text, keine Modelle (sie brauchen 300–600 MB). */
export function wenigSpeicher(): boolean {
  const gb = (globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined)
    ?.deviceMemory;
  return gb !== undefined && gb <= 2;
}

/* ---------- Modelle ---------- */

const MODELLE_MERKEN = 'initiative.geheimindex.modelle';

export async function modelleLaden(): Promise<void> {
  try {
    const { pakete } = await netz.modelle();
    useGeheimIndex.setState({ modelle: pakete });
    globalThis.localStorage?.setItem(MODELLE_MERKEN, JSON.stringify(pakete));
  } catch {
    if (!useGeheimIndex.getState().modelle) {
      try {
        const alt = globalThis.localStorage?.getItem(MODELLE_MERKEN);
        if (alt) useGeheimIndex.setState({ modelle: JSON.parse(alt) as SuchModell[] });
      } catch {
        /* dann beim nächsten Mal */
      }
    }
  }
  await installiertPruefen();
}

async function installiertPruefen(): Promise<void> {
  const ablage = await speicher();
  const da = new Set<string>();
  for (const m of useGeheimIndex.getState().modelle ?? []) {
    const alle = ablage
      ? await Promise.all(m.dateien.map((d) => ablage.match(ablageAdresse(d.sha256))))
      : [];
    if (alle.length > 0 && alle.every(Boolean)) da.add(m.id);
  }
  useGeheimIndex.setState({ installiert: da });
}

/** Das Modell, wenn es auf diesem Gerät liegt. */
export function modell(id: ModellId): SuchModell | null {
  const s = useGeheimIndex.getState();
  return s.installiert.has(id) && !wenigSpeicher()
    ? (s.modelle?.find((m) => m.id === id) ?? null)
    : null;
}

export function modellDateien(m: SuchModell): { modell: string; zerleger: string } {
  return {
    modell: m.dateien.find((d) => d.typ === 'modell')?.sha256 ?? '',
    zerleger: m.dateien.find((d) => d.typ === 'zerleger')?.sha256 ?? '',
  };
}

const abbrueche = new Map<string, AbortController>();

/** Ein Modell laden – nur nach dem Tipp auf „Modell laden (… MB)“. */
export async function modellHolen(id: ModellId): Promise<void> {
  if (abbrueche.has(id)) return;
  const m = useGeheimIndex.getState().modelle?.find((x) => x.id === id);
  const ablage = await speicher();
  if (!m || !ablage) throw new Error(tr('Dieser Browser kann keine Modelle speichern.'));
  const abbruch = new AbortController();
  abbrueche.set(id, abbruch);
  const stand = (geladen: number) =>
    useGeheimIndex.setState((s) => ({
      laden: { ...s.laden, [id]: { geladen, gesamt: m.groesse } },
    }));
  try {
    stand(0);
    const frei = await freierPlatz();
    if (frei !== null && frei < m.groesse * 1.05) {
      throw new Error(
        tr('Auf diesem Gerät ist zu wenig Platz frei: {formatBytes} nötig, {formatBytes2} frei.', {
          formatBytes: formatBytes(m.groesse),
          formatBytes2: formatBytes(Math.max(0, frei)),
        }),
      );
    }
    let fertig = 0;
    for (const d of m.dateien) {
      if (!(await ablage.match(ablageAdresse(d.sha256)))) {
        await dateiHolen(ablage, d, abbruch.signal, (n) => stand(fertig + n));
      }
      fertig += d.groesse;
      stand(fertig);
    }
  } finally {
    abbrueche.delete(id);
    useGeheimIndex.setState((s) => {
      const laden = { ...s.laden };
      delete laden[id];
      return { laden };
    });
    await installiertPruefen();
  }
}

export function modellAbbrechen(id: ModellId): void {
  abbrueche.get(id)?.abort();
}

export async function modellEntfernen(id: ModellId): Promise<void> {
  const ablage = await speicher();
  const m = useGeheimIndex.getState().modelle?.find((x) => x.id === id);
  if (ablage && m) for (const d of m.dateien) await dateiEntfernen(ablage, d.sha256);
  await installiertPruefen();
}
