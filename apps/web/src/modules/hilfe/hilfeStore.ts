import { create } from 'zustand';

/**
 * Welches Hilfe-Blatt gerade offen ist.
 *
 * Eins für die ganze App, damit „Fehler melden“, „Was ist neu“ und „Erste
 * Schritte“ von überall aufgehen (Einstellungen, Profil, nach einem Update)
 * und nie zwei davon übereinander liegen. Die Blätter selbst hängen einmal
 * in `HilfeHost`.
 */
export type HilfeBlatt = 'fehler' | 'meineFehler' | 'neuigkeiten' | 'ersteSchritte';

interface HilfeZustand {
  blatt: HilfeBlatt | null;
  oeffnen: (blatt: HilfeBlatt) => void;
  schliessen: () => void;
}

export const useHilfe = create<HilfeZustand>((set) => ({
  blatt: null,
  oeffnen: (blatt) => set({ blatt }),
  schliessen: () => set({ blatt: null }),
}));

export function hilfeOeffnen(blatt: HilfeBlatt): void {
  useHilfe.getState().oeffnen(blatt);
}
