import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from './helpers.js';
import { Toggle } from './Toggle.js';
import { tr } from '../../lib/sprache.js';

/**
 * Verwaltung: „Zweiter Faktor für Admins verpflichtend“ (Vorgabe: aus).
 *
 * Eingeschaltet werden Admins ohne zweiten Faktor nach der Anmeldung gebeten,
 * ihn einzurichten. Mitglieder betrifft es nicht – für sie bleibt er
 * freiwillig.
 */
export function ZweiterFaktorAdmin() {
  const [pflicht, setPflicht] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.zweiterFaktor
      .adminLesen()
      .then((wert) => setPflicht(wert.adminsPflicht))
      .catch(() => setPflicht(null));
  }, []);

  if (pflicht === null) return null;
  return (
    <section className="card stack" aria-labelledby="adm-zf-title">
      <h2 className="prf-block-title" id="adm-zf-title">
        {tr('Anmeldung')}
      </h2>
      <Toggle
        label={tr('Zweiter Faktor für Admins verpflichtend')}
        description={tr(
          'Admins ohne Authenticator-App werden nach der Anmeldung gebeten, sie einzurichten.',
        )}
        checked={pflicht}
        busy={busy}
        onChange={(an) => {
          setBusy(true);
          void api.zweiterFaktor
            .adminSetzen(an)
            .then((wert) => setPflicht(wert.adminsPflicht))
            .catch((fehler) => toast(errorMessage(fehler, tr('Nicht gespeichert')), 'error'))
            .finally(() => setBusy(false));
        }}
      />
    </section>
  );
}
