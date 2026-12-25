import type { AttachmentDto } from '@initiative/shared';
import { mediaSrc } from '../media/helpers.js';
import type { FundHier, GesichtWahl, Kasten } from './personen.js';
import { tr } from '../../lib/sprache.js';

/** Wer dieses Gesicht (vermutlich) ist. */
export function fundZu(funde: FundHier[], kasten: Kasten): FundHier | undefined {
  return funde.find(
    (f) => f.zustand !== 'abgelehnt' && f.stelleMs == null && deckung(f.kasten, kasten) > 0.3,
  );
}

function deckung(a: Kasten, b: Kasten): number {
  const breite = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const hoehe = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  if (breite <= 0 || hoehe <= 0) return 0;
  const gemeinsam = breite * hoehe;
  return gemeinsam / (a[2] * a[3] + b[2] * b[3] - gemeinsam);
}

/** Das Foto mit einem Rahmen um jedes Gesicht – antippen, um es zuzuordnen. */
export function GesichterImBild({
  datei,
  gesichter,
  funde,
  ich,
  gewaehlt,
  busy,
  onWahl,
}: {
  datei: AttachmentDto;
  gesichter: GesichtWahl[];
  funde: FundHier[];
  ich: string | null | undefined;
  gewaehlt: GesichtWahl | null;
  busy: boolean;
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
    <div className="per-bild" role="group" aria-label={tr('Gesichter in diesem Bild')}>
      <img src={mediaSrc(datei)} alt="" />
      {gesichter.map((g, i) => {
        const fund = fundZu(funde, g.kasten);
        const wer = fund ? (fund.userId && fund.userId === ich ? tr('Du') : fund.name) : null;
        // Eine Vermutung trägt ein Fragezeichen, Bestätigtes nicht.
        const schild = wer && fund?.zustand === 'vorschlag' ? `${wer}?` : wer;
        const nummer = tr('Gesicht {i} von {anzahl}', { i: i + 1, anzahl: gesichter.length });
        const [x, y, b, h] = g.kasten;
        return (
          <button
            key={g.kasten.join()}
            type="button"
            className={g === gewaehlt ? 'per-rahmen is-an' : 'per-rahmen'}
            style={{
              left: `${x * 100}%`,
              top: `${y * 100}%`,
              width: `${b * 100}%`,
              height: `${h * 100}%`,
            }}
            aria-label={schild ? `${nummer}: ${schild}` : nummer}
            aria-pressed={g === gewaehlt}
            data-testid="gesicht"
            disabled={busy}
            onClick={() => onWahl(g)}
          >
            {schild && <span className="per-schild truncate">{schild}</span>}
          </button>
        );
      })}
    </div>
  );
}
