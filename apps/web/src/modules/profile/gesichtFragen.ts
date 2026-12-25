import { create } from 'zustand';
import { realtime } from '../../lib/realtime.js';
import { personenApi, type MeinFund } from '../files/personen.js';

/**
 * Offene Fragen „Bist du das?“ – für die Karte oben im Profil und die Zahl am
 * Profil-Reiter. Ohne Einwilligung liefert der Server keine.
 */
interface GesichtFragen {
  offen: MeinFund[];
  setzen: (funde: MeinFund[]) => void;
  laden: () => Promise<void>;
}

export const useGesichtFragen = create<GesichtFragen>((set, get) => ({
  offen: [],
  setzen: (funde) => set({ offen: funde.filter((f) => f.zustand === 'vorschlag') }),
  laden: async () => {
    try {
      get().setzen((await personenApi.meineFunde()).items);
    } catch {
      // Offline oder ein älterer Server: Es bleibt beim letzten Stand.
    }
  },
}));

/** Beim Start und nach jedem Verbindungsaufbau nachsehen, dazu halbstündlich. */
export function gesichtFragenStarten(): () => void {
  const laden = () => void useGesichtFragen.getState().laden();
  laden();
  const takt = setInterval(laden, 30 * 60_000);
  const ab = realtime.on('hello', laden);
  return () => {
    clearInterval(takt);
    ab();
    useGesichtFragen.setState({ offen: [] });
  };
}
