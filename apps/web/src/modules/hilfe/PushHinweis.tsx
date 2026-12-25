import { useEffect, useState } from 'react';
import {
  aboAuffrischen,
  aboVorhanden,
  enablePush,
  isIos,
  isStandalone,
  pushMeldung,
  pushStatus,
  pushWunsch,
  wunschMerken,
} from '../../lib/push.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { notificationSettings } from '../profile/helpers.js';
import { appName, zuBesuchAus } from '../../lib/instanz.js';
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
  const [blockiert, setBlockiert] = useState(false);
  const [grund, setGrund] = useState<string | null>(null);

  useEffect(() => {
    const status = pushStatus();
    if (!gewollt || !isStandalone() || zuBesuchAus() || pushWunsch() === 'aus') return undefined;
    if (status === 'denied') {
      // Hier hilft kein Knopf der App: Der Weg steht im Hinweis selbst.
      setBlockiert(true);
      setZeigen(true);
      return undefined;
    }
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

  // Zurück aus den Einstellungen des Geräts: Ist es jetzt erlaubt?
  useEffect(() => {
    if (!blockiert) return undefined;
    const pruefen = () => {
      if (document.visibilityState !== 'visible' || pushStatus() === 'denied') return;
      setBlockiert(false);
      setGrund(null);
      void enablePush().then((ergebnis) => ergebnis.ok && setZeigen(false));
    };
    document.addEventListener('visibilitychange', pruefen);
    return () => document.removeEventListener('visibilitychange', pruefen);
  }, [blockiert]);

  if (!zeigen) return null;
  const schliessen = (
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
  );
  if (blockiert) {
    return (
      <div className="hlf-band" role="region" aria-label={tr('Mitteilungen')}>
        <div className="hlf-band-haupt hlf-band-fest" data-testid="push-blockiert">
          <span aria-hidden="true">🔕</span>
          <span className="hlf-band-text">
            <strong>
              {tr('Dein Gerät blockiert die Mitteilungen von {appName}.', { appName: appName() })}
            </strong>{' '}
            {isIos()
              ? tr(
                  'So erlaubst du sie: iPhone-Einstellungen → Apps → {appName} → Mitteilungen → „Mitteilungen erlauben“.',
                  { appName: appName() },
                )
              : tr(
                  'So erlaubst du sie: Das App-Symbol lange drücken → „App-Info“ (ⓘ) → „Benachrichtigungen“ → einschalten. Danach hierher zurückkommen.',
                )}
          </span>
        </div>
        {schliessen}
      </div>
    );
  }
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
              } else if (ergebnis.grund === 'blockiert') setBlockiert(true);
              else setGrund(pushMeldung(ergebnis));
            })
            .finally(() => setLaeuft(false));
        }}
      >
        <span aria-hidden="true">🔔</span>
        <span className="hlf-band-text">
          {tr('Auf diesem Gerät kommen keine Mitteilungen an.')}
          {grund && (
            <span className="hlf-band-grund" role="alert">
              {grund}
            </span>
          )}
        </span>
        <span className="hlf-band-mehr">{tr('Einschalten ›')}</span>
      </button>
      {schliessen}
    </div>
  );
}
