import { toast } from '../../state/ui.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { AbbruchError, engineInfo, firstUseMb } from '../stickers/engines/index.js';
import { edgetamAbbrechen, edgetamEinrichten, edgetamEntfernen, useEdgetam } from './edgetam.js';

/** Der Knopf zum Paket „Genauer verfolgen“: laden, Fortschritt, entfernen. */
export function FolgerAngebot({ entfernbar = false }: { entfernbar?: boolean }) {
  const { bereit, laedt } = useEdgetam();
  if (laedt !== null) {
    return (
      <span className="folger-angebot">
        <span aria-live="polite">
          {laedt < 1
            ? tr('Modell wird geladen … {geladen} %', { geladen: Math.round(laedt * 100) })
            : tr('Modell wird auf diesem Gerät geprüft …')}
        </span>{' '}
        <button type="button" className="btn btn-ghost btn-sm" onClick={edgetamAbbrechen}>
          {tr('Abbrechen')}
        </button>
      </span>
    );
  }
  if (bereit) {
    return entfernbar ? (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => void edgetamEntfernen()}
      >
        {tr('Modell entfernen')}
      </button>
    ) : null;
  }
  return (
    <button
      type="button"
      className="btn btn-sm"
      data-testid="folger-laden"
      onClick={() =>
        void edgetamEinrichten()
          .then(() => toast(tr('Masken werden ab jetzt genauer verfolgt.'), 'success'))
          .catch((fehler) => {
            if (fehler instanceof AbbruchError) return;
            toast(
              fehler instanceof Error ? fehler.message : tr('Laden hat nicht geklappt'),
              'error',
            );
          })
      }
    >
      {tr('Modell laden ({mb} MB)', {
        mb: firstUseMb(engineInfo('folgen')).toLocaleString(gebiet()),
      })}
    </button>
  );
}
