import type { GesichtWahl } from './personen.js';
import { tr } from '../../lib/sprache.js';

/** Kleine Ausschnitte zum Antippen: Welches Gesicht ist gemeint? */
export function GesichterWahl({
  gesichter,
  gewaehlt,
  busy,
  onWahl,
}: {
  gesichter: GesichtWahl[];
  gewaehlt?: GesichtWahl | null;
  busy?: boolean;
  onWahl: (gesicht: GesichtWahl) => void;
}) {
  if (gesichter.length === 0) {
    return (
      <p className="fil-hint" role="status">
        {tr('Hier ist kein Gesicht gross und deutlich genug zu sehen.')}
      </p>
    );
  }
  return (
    <div className="per-gesichter" role="group" aria-label={tr('Gesichter in diesem Bild')}>
      {gesichter.map((g, i) => (
        <button
          key={g.kasten.join()}
          type="button"
          className={g === gewaehlt ? 'per-gesicht is-an' : 'per-gesicht'}
          aria-label={tr('Gesicht {i} von {anzahl}', { i: i + 1, anzahl: gesichter.length })}
          aria-pressed={gewaehlt === undefined ? undefined : g === gewaehlt}
          data-testid="gesicht"
          disabled={busy}
          onClick={() => onWahl(g)}
        >
          {g.bild ? <img src={`data:image/jpeg;base64,${g.bild}`} alt="" /> : <span>👤</span>}
        </button>
      ))}
    </div>
  );
}
