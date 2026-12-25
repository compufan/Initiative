import { useState } from 'react';
import { formatDuration, type AttachmentDto } from '@initiative/shared';
import { mediaSrc } from '../media/helpers.js';
import type { Kasten, MeinFund } from '../files/personen.js';
import '../files/styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * „Bist du das?“ – Vermutungen zum Bestätigen oder Ablehnen. Von Dateien, die
 * man nicht öffnen darf, kommt vom Server kein Bild; dort geht nur das Nein.
 */
export function FundListe({
  funde,
  busy,
  onEntscheiden,
}: {
  funde: MeinFund[];
  busy: boolean;
  onEntscheiden: (fund: string, ja: boolean) => void;
}) {
  return (
    <ul className="per-funde">
      {funde.map((f) => (
        <li key={f.id} data-testid="mein-fund">
          {f.attachment?.kind === 'image' ? (
            <Ausschnitt bild={f.attachment} kasten={f.kasten} />
          ) : (
            <span className="per-ausschnitt per-video" aria-hidden="true">
              {f.attachment ? '🎬' : '🔒'}
            </span>
          )}
          <span className="fil-meta truncate">
            {f.attachment
              ? (f.attachment.fileName ?? tr('Datei'))
              : tr('Eine Datei, die du nicht öffnen darfst')}
            {f.von && tr(' · zugeordnet von {von}', { von: f.von })}
            {f.stelleMs != null &&
              tr(' · ab {formatDuration}', { formatDuration: formatDuration(f.stelleMs) })}
          </span>
          <span className="per-knoepfe">
            {f.attachment && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => onEntscheiden(f.id, true)}
              >
                {tr('Das bin ich')}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => onEntscheiden(f.id, false)}
            >
              {tr('Das bin ich nicht')}
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Das Gesicht aus dem Foto, mit etwas Rand – ohne eigenes Bild vom Server. */
function Ausschnitt({ bild, kasten }: { bild: AttachmentDto; kasten: Kasten }) {
  const [x, y, b, h] = kasten;
  // Quadratisch in Bildpunkten, damit nichts verzerrt.
  const [[w, v], setMasse] = useState([bild.width || 1, bild.height || 1] as [number, number]);
  const seite = Math.min(w, v, 1.8 * Math.max(b * w, h * v));
  const breite = seite / w;
  const hoehe = seite / v;
  const links = Math.min(1 - breite, Math.max(0, x + b / 2 - breite / 2));
  const oben = Math.min(1 - hoehe, Math.max(0, y + h / 2 - hoehe / 2));
  return (
    <span className="per-ausschnitt">
      <img
        src={mediaSrc(bild)}
        alt={tr('Gesicht aus diesem Foto')}
        loading="lazy"
        onLoad={(e) => setMasse([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
        style={{
          width: `${100 / breite}%`,
          height: `${100 / hoehe}%`,
          left: `${(-links / breite) * 100}%`,
          top: `${(-oben / hoehe) * 100}%`,
        }}
      />
    </span>
  );
}
