import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useSession } from '../../state/session.js';
import { tr } from '../../lib/sprache.js';

/**
 * Admins ohne zweiten Faktor bitten, ihn einzurichten – nur wenn die Instanz
 * das verlangt (Verwaltung → „Zweiter Faktor für Admins verpflichtend“).
 *
 * Eine Bitte, keine Sperre: „Später“ schließt das Blatt bis zum nächsten
 * Start. Wer gerade ausgesperrt würde, weil das Handy fehlt, soll die App
 * trotzdem benutzen können.
 */
export function ZweiterFaktorHinweis() {
  const userId = useSession((state) => state.user?.id);
  const navigate = useNavigate();
  const [offen, setOffen] = useState(false);

  useEffect(() => {
    if (!userId) return undefined;
    let aus = false;
    void api.zweiterFaktor
      .stand()
      .then((stand) => {
        if (!aus && stand.pflicht && !stand.aktiv) setOffen(true);
      })
      .catch(() => undefined);
    return () => {
      aus = true;
    };
  }, [userId]);

  if (!offen) return null;
  return (
    <Sheet
      open
      onClose={() => setOffen(false)}
      title={tr('Zweiten Faktor einrichten')}
      actions={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => setOffen(false)}>
            {tr('Später')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setOffen(false);
              navigate('/profil/einstellungen#zweiter-faktor');
            }}
          >
            {tr('Jetzt einrichten')}
          </button>
        </>
      }
    >
      <p className="prf-hint">
        {tr(
          'Auf dieser Instanz ist für Admins ein zweiter Faktor (Authenticator-App) verpflichtend. Bitte richte ihn ein – das dauert eine Minute.',
        )}
      </p>
    </Sheet>
  );
}
