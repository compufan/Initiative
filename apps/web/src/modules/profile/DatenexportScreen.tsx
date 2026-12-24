import { useState } from 'react';
import { Screen } from '../../components/Screen.js';
import { ApiError } from '../../lib/api.js';
import { herunterladen } from '../../lib/herunterladen.js';
import { mailApi } from '../../lib/mailApi.js';
import { tr } from '../../lib/sprache.js';

/** Den Token aus `#t=…` lesen – im Fragment, damit er in keinem Protokoll steht. */
export function exportToken(hash: string = window.location.hash): string | null {
  return new URLSearchParams(hash.replace(/^#/, '')).get('t');
}

/**
 * `/datenexport#t=…` – Ziel des Links aus der Mail. Nur angemeldet erreichbar
 * (die App zeigt sonst die Anmeldung), und der Server prüft zusätzlich, dass
 * der Link zu diesem Konto gehört. Abgeholt wird erst auf Knopfdruck, weil
 * der Link nur einmal gilt – ein Vorschau-Abruf durch das Mailprogramm soll
 * ihn nicht verbrauchen.
 */
export function DatenexportScreen() {
  const [token] = useState(() => exportToken());
  const [zustand, setZustand] = useState<'bereit' | 'laeuft' | 'fertig' | 'fehler'>('bereit');
  const [meldung, setMeldung] = useState('');

  async function abholen() {
    if (!token) return;
    setZustand('laeuft');
    try {
      const daten = await mailApi.exportAbholen(token);
      const blob = new Blob([JSON.stringify(daten, null, 2)], { type: 'application/json' });
      await herunterladen(
        blob,
        `initiative-meine-daten-${new Date().toISOString().slice(0, 10)}.json`,
      );
      // Den Token aus der Adresse entfernen – er ist ohnehin verbraucht.
      window.history.replaceState(null, '', window.location.pathname);
      setZustand('fertig');
    } catch (fehler) {
      setMeldung(
        fehler instanceof ApiError
          ? fehler.message
          : tr('Das hat nicht geklappt. Versuch es erneut.'),
      );
      setZustand('fehler');
    }
  }

  return (
    <Screen title={tr('Datenexport')} back="/profil/einstellungen">
      <section className="card stack">
        {!token ? (
          <p>
            {tr(
              'Dieser Link ist unvollständig. Fordere unter Einstellungen → Deine Daten einen neuen Export an.',
            )}
          </p>
        ) : zustand === 'fertig' ? (
          <p role="status">
            {tr('Fertig – der Export ist heruntergeladen. Der Link gilt jetzt nicht mehr.')}
          </p>
        ) : (
          <>
            <p>
              {tr(
                'Dein Export liegt bereit. Er lässt sich genau einmal herunterladen; danach wird er auf dem Server gelöscht.',
              )}
            </p>
            {zustand === 'fehler' && (
              <p className="prf-note is-warn" role="alert">
                {meldung}
              </p>
            )}
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={zustand === 'laeuft'}
              onClick={() => void abholen()}
            >
              {zustand === 'laeuft' ? tr('Wird geladen …') : tr('Export herunterladen')}
            </button>
          </>
        )}
      </section>
    </Screen>
  );
}
