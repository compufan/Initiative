import { useEffect, useState } from 'react';
import {
  aboAuffrischen,
  aboVorhanden,
  enablePush,
  isStandalone,
  pushMeldung,
  pushStatus,
  pushWunsch,
  wunschMerken,
} from '../../lib/push.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { notificationSettings } from '../profile/helpers.js';
import { zuBesuchAus } from '../../lib/instanz.js';
import { tr } from '../../lib/sprache.js';
import './hilfe.css';

/**
 * „Auf diesem Gerät kommen keine Mitteilungen an“ – oben in der Chatliste der
 * installierten App.
 *
 * Wer die App neu installiert, verliert das Push-Abo, und die Einstellung im
 * Konto steht trotzdem auf „an“: Es kam nichts mehr, und niemand sagte es.
 */
export function PushHinweis() {
  const gewollt = useSession((state) => notificationSettings(state.user).push);
  const [zeigen, setZeigen] = useState(false);
  const [laeuft, setLaeuft] = useState(false);

  useEffect(() => {
    const status = pushStatus();
    if (!gewollt || !isStandalone() || zuBesuchAus() || pushWunsch() === 'aus') return undefined;
    if (status !== 'granted' && status !== 'default') return undefined;
    let aktiv = true;
    // Erst die stille Reparatur abwarten – sie erledigt die meisten Fälle.
    void aboAuffrischen()
      .then(() => aboVorhanden())
      .then((ja) => aktiv && setZeigen(!ja))
      .catch(() => {});
    return () => {
      aktiv = false;
    };
  }, [gewollt]);

  if (!zeigen) return null;
  return (
    <div className="hlf-band" role="region" aria-label={tr('Mitteilungen')}>
      <button
        type="button"
        className="hlf-band-haupt"
        disabled={laeuft}
        data-tipp={tr('Mitteilungen auf diesem Gerät einschalten')}
        onClick={() => {
          setLaeuft(true);
          // Kein `await` davor: Safari fragt nur im Takt des Tippens.
          void enablePush()
            .then((ergebnis) => {
              if (ergebnis.ok) {
                setZeigen(false);
                toast(tr('Benachrichtigungen sind an'), 'success');
              } else toast(pushMeldung(ergebnis), 'error');
            })
            .finally(() => setLaeuft(false));
        }}
      >
        <span aria-hidden="true">🔔</span>
        <span className="hlf-band-text">
          {tr('Auf diesem Gerät kommen keine Mitteilungen an.')}
        </span>
        <span className="hlf-band-mehr">{tr('Einschalten ›')}</span>
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Ohne Mitteilungen weiter')}
        data-tipp={tr('Ohne Mitteilungen weiter – einschalten geht später in den Einstellungen')}
        onClick={() => {
          wunschMerken('aus');
          setZeigen(false);
        }}
      >
        ✕
      </button>
    </div>
  );
}
