import { useState } from 'react';
import { useUi } from '../state/ui.js';
import { tr } from '../lib/sprache.js';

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
        // Steht die Seite dann immer noch, war das Neuladen stecken geblieben:
        // Der Knopf lässt sich wieder drücken, statt für immer zu warten.
        window.setTimeout(() => setLaeuft(false), 20_000);
        anwenden();
      }}
    >
      {laeuft ? tr('Wird aktualisiert …') : tr('Aktualisieren')}
    </button>
  );
}
