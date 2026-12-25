/**
 * Untertitel in der eigenen Sprache lesen – jede Person wählt für sich.
 *
 * Immer nur auf dem Gerät: Untertitel gehen grundsätzlich nicht an den Server,
 * also auch nicht zum Übersetzen, ob der Anruf verschlüsselt ist oder nicht.
 * Fehlt das Sprachpaket, steht das da, mit dem Knopf zum Herunterladen.
 */
import { create } from 'zustand';
import { aufDemGeraetUebersetzen } from '../../lib/uebersetzen/geraet.js';
import type { Paar } from '../../lib/uebersetzen/pakete.js';
import {
  geraetMoeglich,
  paareMitFortschritt,
  sprachName,
  sprachenLaden,
  uebersetzenPlanen,
  useUebersetzen,
  zielSprachen,
  type Sprache,
} from '../../lib/uebersetzen.js';
import { tr } from '../../lib/sprache.js';

const ZIEL_KEY = 'initiative.untertitel-ziel';
/** Unter diesem Namen steht der Download in `useUebersetzen().laden`. */
export const LADE_NAME = 'untertitel';
/** So viele Sätze dürfen auf ihre Übersetzung warten; ältere bleiben im Original. */
const VORRAT = 6;

export interface UebersetzungStand {
  /** `null`: wie gesprochen. */
  ziel: string | null;
  fertig: Record<string, string>;
  fehlt: { paare: Paar[]; sprachen: string[]; groesse: number } | null;
  /** Warum es nicht geht. */
  grund: string | null;
}

export interface Uebersetzbar {
  id: string;
  text: string;
  sprache: string;
}

function gemerkt(): string | null {
  try {
    return localStorage.getItem(ZIEL_KEY);
  } catch {
    return null;
  }
}

export const useUntertitelSprache = create<UebersetzungStand>(() => ({
  ziel: gemerkt(),
  fertig: {},
  fehlt: null,
  grund: null,
}));

const set = useUntertitelSprache.setState;
const get = useUntertitelSprache.getState;

let wartend: Uebersetzbar[] = [];
let laeuft = false;

/** Was der eigene Server übersetzen könnte, zählt hier nicht. */
const nurGeraet = () => ({ ...useUebersetzen.getState(), an: false, sprachen: [] });

export function leseSprachen(): Sprache[] {
  const s = nurGeraet();
  return geraetMoeglich(s) ? zielSprachen(s) : [];
}

export function zielWaehlen(ziel: string | null, sichtbar: readonly Uebersetzbar[]): void {
  try {
    if (ziel) localStorage.setItem(ZIEL_KEY, ziel);
    else localStorage.removeItem(ZIEL_KEY);
  } catch {
    /* gilt dann bis zum Schliessen */
  }
  wartend = [];
  set({ ziel, fertig: {}, fehlt: null, grund: null });
  sichtbar.forEach(uebersetzen);
}

export function uebersetzen(zeile: Uebersetzbar): void {
  if (!get().ziel || get().fertig[zeile.id] !== undefined) return;
  wartend = [...wartend, zeile].slice(-VORRAT);
  void abarbeiten();
}

async function abarbeiten(): Promise<void> {
  if (laeuft) return;
  laeuft = true;
  try {
    await sprachenLaden();
    for (let zeile = wartend.shift(); zeile; zeile = wartend.shift()) {
      const { ziel } = get();
      if (!ziel) break;
      const { text, weg } = uebersetzenPlanen(
        zeile.text,
        { quelle: zeile.sprache, ziel },
        nurGeraet(),
      );
      if (weg.art === 'gleich') continue;
      if (weg.art === 'paket-fehlt') {
        set({ fehlt: { paare: weg.paare, sprachen: weg.sprachen, groesse: weg.groesse } });
        continue;
      }
      if (weg.art !== 'geraet') {
        set({
          grund: tr('Von {von} nach {nach} kann dieses Gerät nicht übersetzen.', {
            von: sprachName(zeile.sprache),
            nach: sprachName(ziel),
          }),
        });
        continue;
      }
      try {
        const fertig = await aufDemGeraetUebersetzen(text, weg.paare);
        const { id } = zeile;
        // Nur die letzten behalten – es ist kein Protokoll.
        if (get().ziel === ziel)
          set((s) => ({
            fertig: Object.fromEntries([...Object.entries(s.fertig), [id, fertig]].slice(-60)),
            grund: null,
          }));
      } catch (fehler) {
        set({ grund: fehler instanceof Error ? fehler.message : null });
      }
    }
  } finally {
    laeuft = false;
  }
}

/** Das fehlende Sprachpaket holen, dann das Sichtbare übersetzen. */
export async function paketHolen(sichtbar: readonly Uebersetzbar[]): Promise<void> {
  const { fehlt } = get();
  if (!fehlt) return;
  try {
    await paareMitFortschritt(LADE_NAME, fehlt.paare);
    set({ fehlt: null, grund: null });
    sichtbar.forEach(uebersetzen);
  } catch (fehler) {
    set({
      grund:
        fehler instanceof Error ? fehler.message : tr('Das Sprachpaket ließ sich nicht laden.'),
    });
  }
}

/** Nach dem Anruf: nichts davon behalten. */
export function uebersetzungenVergessen(): void {
  wartend = [];
  set({ fertig: {}, fehlt: null, grund: null });
}
