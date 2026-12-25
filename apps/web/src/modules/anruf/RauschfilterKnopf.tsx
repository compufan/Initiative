import { useRauschfilter } from '../../lib/rauschfilter.js';
import { tr } from '../../lib/sprache.js';

/** Im Anruf: Störgeräusche aus dem eigenen Mikrofon filtern oder nicht. */
export function RauschfilterKnopf({ onClick }: { onClick: () => Promise<void> }) {
  const an = useRauschfilter((s) => s.an);
  return (
    <button
      type="button"
      className={`anruf-rund${an ? ' anruf-an' : ''}`}
      onClick={() => void onClick()}
      aria-pressed={an}
      aria-label={tr('Rauschfilter')}
      title={tr('Störgeräusche aus deinem Mikrofon entfernen')}
    >
      <span aria-hidden="true">🌬️</span>
      <span className="anruf-beschriftung">{tr('Rauschfilter')}</span>
    </button>
  );
}
