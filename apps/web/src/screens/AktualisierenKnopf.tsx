import { useState } from 'react';
import { useUi } from '../state/ui.js';

/**
 * Die bereitliegende Fassung anwenden – im Band oben und in „Was ist neu“.
 *
 * Bis zum Neuladen vergehen einige Sekunden (lib/aktualisieren.ts). Der Knopf
 * sagt das; ohne Rückmeldung sah es aus, als liesse er sich nicht drücken.
 */
export function AktualisierenKnopf({ className }: { className: string }) {
  const anwenden = useUi((state) => state.swUpdateReady);
  const [laeuft, setLaeuft] = useState(false);
  if (!anwenden) return null;
  return (
    <button
      type="button"
      className={className}
      disabled={laeuft}
      onClick={() => {
        setLaeuft(true);
        anwenden();
      }}
    >
      {laeuft ? 'Wird aktualisiert …' : 'Aktualisieren'}
    </button>
  );
}
