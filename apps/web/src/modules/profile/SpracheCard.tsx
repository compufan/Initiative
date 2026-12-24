import { profilSichern, useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { sprachWahl, tr, wahlMerken, type SprachWahl } from '../../lib/sprache.js';
import { useAnruf } from '../anruf/anruf.js';
import { useGruppenanruf } from '../gruppenanruf/gruppenanruf.js';
import { errorMessage, patchMe } from './helpers.js';
import { SPRACH_NAMEN } from './sprachNamen.js';

/** Deutsch, Englisch oder wie das Gerät – gilt für das ganze Konto. */
export function SpracheCard() {
  // Vom Konto abgelesen, damit eine Änderung am anderen Gerät hier zu sehen ist.
  const imKonto = useSession((state) => state.user?.sprache);
  const id = useSession((state) => state.user?.id);
  const wahl = imKonto ?? sprachWahl();

  async function waehlen(next: SprachWahl) {
    if (!id || next === wahl) return;
    try {
      await patchMe({ sprache: next });
    } catch (error) {
      toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error');
      return;
    }
    if (!wahlMerken(next, id)) return;
    // Neu laden risse ein Gespräch ab.
    const imGespraech =
      useAnruf.getState().phase !== 'ruhe' || useGruppenanruf.getState().phase !== 'ruhe';
    if (imGespraech) toast(tr('Die neue Sprache gilt nach dem Gespräch, sobald du neu lädst.'));
    else {
      await profilSichern();
      window.location.reload();
    }
  }

  return (
    <section className="card stack" aria-labelledby="prf-sprache-title">
      <h2 className="prf-block-title" id="prf-sprache-title">
        Sprache / Language
      </h2>
      <p className="prf-hint">
        {tr(
          'Gilt für die App, Benachrichtigungen und E-Mails. „Automatisch“ folgt der Sprache deines Geräts.',
        )}
      </p>
      <div className="prf-segment" role="group" aria-labelledby="prf-sprache-title">
        {SPRACH_NAMEN.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`prf-segment-btn${wahl === option.value ? ' is-active' : ''}`}
            aria-pressed={wahl === option.value}
            lang={option.value === 'auto' ? undefined : option.value}
            onClick={() => void waehlen(option.value)}
          >
            <span className="prf-segment-icon" aria-hidden="true">
              {option.icon}
            </span>
            {option.label}
          </button>
        ))}
      </div>
    </section>
  );
}
