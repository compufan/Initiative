import { useEffect } from 'react';

let offene = 0;

/**
 * Solange `an` gilt, liegen Blätter über der Anruf-Oberfläche statt dahinter
 * (`data-ueber-anruf` in `styles.css`). Gezählt, weil zwei davon einander
 * ablösen können: Das erste, das zugeht, nimmt dem zweiten sonst die Ebene.
 */
export function useUeberAnruf(an: boolean): void {
  useEffect(() => {
    if (!an) return undefined;
    offene += 1;
    document.documentElement.dataset.ueberAnruf = '';
    return () => {
      offene -= 1;
      if (offene === 0) delete document.documentElement.dataset.ueberAnruf;
    };
  }, [an]);
}
