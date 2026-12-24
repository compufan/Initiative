import { useEffect } from 'react';
import {
  appName,
  ERSTE_INSTANZ,
  kopfLesen,
  SOFTWARE_NAME,
  wechseln,
  zuBesuchAus,
} from '../lib/instanz.js';
import { dialogeOffen } from '../lib/dialogVerlauf.js';
import { useAnruf } from '../modules/anruf/anruf.js';
import { istBelegt } from '../modules/anruf/klingelZustand.js';
import { useAppName } from '../modules/instanzen/stand.js';
import { tr } from '../lib/sprache.js';

/** Wer so lange weg war, hat den Besuch beendet. */
const WEG_MS = 30_000;
/** So lange nach dem Zurückkommen kann noch eine Mitteilung das Ziel nennen. */
const WARTEN_MS = 1500;

/**
 * Eine Mitteilung aus einer anderen Instanz ging in dieser App auf (das
 * entscheidet das Betriebssystem, siehe `lib/instanz.ts`): sagen, wo man ist,
 * und zurückführen – per Knopf, und von allein, wenn man die App später
 * wieder nach vorn holt.
 */
export function BesuchLeiste() {
  const eigene = zuBesuchAus();
  const hier = useAppName();

  useEffect(() => {
    if (!eigene) return undefined;
    let wegSeit: number | null = null;
    let frist: ReturnType<typeof setTimeout> | undefined;
    const beiWechsel = () => {
      clearTimeout(frist);
      if (document.visibilityState === 'hidden') {
        wegSeit = Date.now();
        return;
      }
      const lange = wegSeit !== null && Date.now() - wegSeit >= WEG_MS;
      wegSeit = null;
      if (!lange) return;
      frist = setTimeout(() => {
        // Mitten in einem Anruf oder Dialog nicht wegreissen.
        if (istBelegt(useAnruf.getState()) || dialogeOffen() > 0) return;
        wechseln(eigene);
      }, WARTEN_MS);
    };
    // Eine neue Mitteilung angetippt: Man will hierher.
    const beiNachricht = (event: MessageEvent) => {
      if ((event.data as { type?: string } | undefined)?.type === 'navigate') clearTimeout(frist);
    };
    document.addEventListener('visibilitychange', beiWechsel);
    navigator.serviceWorker?.addEventListener('message', beiNachricht);
    return () => {
      clearTimeout(frist);
      document.removeEventListener('visibilitychange', beiWechsel);
      navigator.serviceWorker?.removeEventListener('message', beiNachricht);
    };
  }, [eigene]);

  if (!eigene) return null;
  const zurueck = kopfLesen(eigene)?.name ?? (eigene === ERSTE_INSTANZ ? SOFTWARE_NAME : eigene);
  return (
    <div className="row row-between besuch-leiste" role="status" data-testid="besuch-leiste">
      <span>{tr('Du bist gerade in „{name}“.', { name: hier || appName() })}</span>
      <button type="button" className="btn btn-sm btn-primary" onClick={() => wechseln(eigene)}>
        {tr('Zurück zu {name}', { name: zurueck })}
      </button>
    </div>
  );
}
