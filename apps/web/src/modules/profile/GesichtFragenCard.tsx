import { useEffect, useState } from 'react';
import { personenApi } from '../files/personen.js';
import { toast } from '../../state/ui.js';
import { FundListe } from './FundListe.js';
import { useGesichtFragen } from './gesichtFragen.js';
import { errorMessage } from './helpers.js';
import { tr } from '../../lib/sprache.js';

/** So viele auf einmal – der Rest rückt nach. */
const ZEIGEN = 3;

/** Oben im Profil: „Bist du das?“, solange etwas offen ist. */
export function GesichtFragenCard() {
  const offen = useGesichtFragen((s) => s.offen);
  const laden = useGesichtFragen((s) => s.laden);
  const [busy, setBusy] = useState(false);
  useEffect(() => void laden(), [laden]);

  if (offen.length === 0) return null;

  async function entscheiden(fund: string, ja: boolean) {
    setBusy(true);
    try {
      await personenApi.entscheiden(fund, ja);
      await laden();
    } catch (e) {
      toast(errorMessage(e, tr('Das hat nicht geklappt')), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack prf-gesicht-fragen" data-testid="gesicht-fragen">
      <h2 className="prf-block-title">{tr('Bist du das?')}</h2>
      <p className="prf-hint">
        {offen.length === 1
          ? tr('Du wurdest auf einem Foto oder Video erkannt. Stimmt das?')
          : tr('Du wurdest auf {anzahl} Fotos und Videos erkannt. Stimmt das?', {
              anzahl: offen.length,
            })}
      </p>
      <FundListe
        funde={offen.slice(0, ZEIGEN)}
        busy={busy}
        onEntscheiden={(fund, ja) => void entscheiden(fund, ja)}
      />
    </section>
  );
}
