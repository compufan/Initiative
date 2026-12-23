import { useEffect } from 'react';
import { create } from 'zustand';
import type { GameInfoDto } from '@initiative/shared';
import { api, request } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';

/**
 * Die Spiele, die diese Instanz eingeschaltet hat (Server: `games::freigabe`).
 *
 * Eine ausdrückliche Liste – ohne Freigabe bietet die App kein Spiel an. Ein
 * Admin ändert sie unter Verwaltung → „Spiele dieser Instanz“; alle anderen
 * erfahren es über `spiele.freigabe` und laden den Katalog neu, ohne dass die
 * Seite neu geladen werden muss. (Ein Wechsel der Instanz lädt die Seite
 * ohnehin neu – der Stand hier gehört also immer zur aktiven Instanz.)
 */
interface FreigabeStand {
  games: GameInfoDto[];
  /** Ob der Server schon einmal geantwortet hat. */
  geladen: boolean;
  laedt: boolean;
  fehler: boolean;
  laden: () => Promise<void>;
}

let laufend: Promise<void> | null = null;

export const useSpieleFreigabe = create<FreigabeStand>((set) => ({
  games: [],
  geladen: false,
  laedt: false,
  fehler: false,
  laden: () => {
    laufend ??= (async () => {
      set({ laedt: true });
      try {
        const { items } = await api.games.catalog();
        set({ games: items, geladen: true, fehler: false });
      } catch {
        set({ fehler: true });
      } finally {
        set({ laedt: false });
        laufend = null;
      }
    })();
    return laufend;
  },
}));

/** Lädt beim ersten Gebrauch; danach hält `verdrahten` den Stand frisch. */
export function useFreigegebeneSpiele(): FreigabeStand {
  const stand = useSpieleFreigabe();
  useEffect(() => {
    const { geladen, laedt, laden } = useSpieleFreigabe.getState();
    if (!geladen && !laedt) void laden();
  }, []);
  return stand;
}

/** Ob überhaupt ein Spiel eingeschaltet ist – blendet Leiste und ＋-Menü. */
export function useSpieleSichtbar(): boolean {
  return useFreigegebeneSpiele().games.length > 0;
}

/** Beim Start der App: Katalog holen und auf Änderungen hören. */
export function verdrahten(): () => void {
  void useSpieleFreigabe.getState().laden();
  const aus = realtime.on('spiele.freigabe', () => void useSpieleFreigabe.getState().laden());
  return aus;
}

/* ---------- Verwaltung ---------- */

export interface FreigabeEintrag extends GameInfoDto {
  an: boolean;
}

export const freigabeApi = {
  lesen: () => request<{ items: FreigabeEintrag[] }>('GET', '/games/freigabe').then((r) => r.items),
  setzen: (spiele: string[]) =>
    request<{ items: FreigabeEintrag[] }>('PUT', '/games/freigabe', { body: { spiele } }).then(
      (r) => r.items,
    ),
};
