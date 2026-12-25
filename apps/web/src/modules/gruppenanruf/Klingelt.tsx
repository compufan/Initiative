import { useEffect, useRef } from 'react';
import { Avatar } from '../../components/Avatar.js';
import { tr } from '../../lib/sprache.js';
import { klingelndesAblehnen, klingelndesAnnehmen } from './klingeln.js';
import type { Klingelnd } from './logik.js';

/** Es klingelt: ein Gruppenanruf beginnt, oder jemand holt mich dazu. */
export function Klingelt({ wer }: { wer: Klingelnd }) {
  const annehmenRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => annehmenRef.current?.focus(), [wer.anrufId]);
  const name = wer.persoenlich ? wer.vonName : (wer.titel ?? tr('Gruppenanruf'));
  const status = wer.persoenlich
    ? wer.video
      ? tr('Video-Konferenz – eingehend')
      : tr('Konferenz – eingehend')
    : wer.video
      ? tr('Gruppen-Videoanruf von {name}', { name: wer.vonName })
      : tr('Gruppenanruf von {name}', { name: wer.vonName });
  return (
    <div
      className="anruf anruf-klingelt"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ganruf-klingelt-titel"
      aria-describedby="ganruf-klingelt-status"
      data-testid="gruppenanruf-klingelt"
      onKeyDown={(ereignis) => {
        if (ereignis.key === 'Escape') void klingelndesAblehnen(wer);
      }}
    >
      <div className="anruf-kopf">
        <Avatar name={name} id={wer.von ?? wer.anrufId} url={null} size={96} />
        <h2 id="ganruf-klingelt-titel" className="anruf-name">
          {name}
        </h2>
        <p id="ganruf-klingelt-status" className="anruf-status">
          {wer.verschluesselt && (
            <span
              title={tr('Ende-zu-Ende verschlüsselt')}
              aria-label={tr('Ende-zu-Ende verschlüsselt')}
            >
              🔒{' '}
            </span>
          )}
          {status}
        </p>
      </div>
      <div className="anruf-knoepfe">
        <button
          type="button"
          className="anruf-rund anruf-rot"
          onClick={() => void klingelndesAblehnen(wer)}
          aria-label={tr('Ablehnen')}
        >
          <span aria-hidden="true">✕</span>
          <span className="anruf-beschriftung">{tr('Ablehnen')}</span>
        </button>
        <button
          ref={annehmenRef}
          type="button"
          className="anruf-rund anruf-gruen"
          onClick={() => void klingelndesAnnehmen(wer)}
          aria-label={tr('Annehmen')}
        >
          <span aria-hidden="true">{wer.video ? '🎥' : '📞'}</span>
          <span className="anruf-beschriftung">{tr('Annehmen')}</span>
        </button>
      </div>
    </div>
  );
}
