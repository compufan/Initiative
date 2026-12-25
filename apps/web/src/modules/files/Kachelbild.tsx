import { useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { miniaturSrc } from '../media/helpers.js';
import { KachelRahmen } from './FundAnzeige.js';
import type { Kasten } from './fundstellen.js';
import { istTextnotiz } from './notiz.js';

const SYMBOLE: Record<string, string> = {
  image: '🖼️',
  video: '🎬',
  audio: '🎵',
  file: '📄',
  sticker: '🌟',
};

/**
 * Das Bild einer Kachel – erst der Klecks, dann das Miniaturbild.
 *
 * Die eingebettete Vorschau steht sofort da (sie liegt schon in der Liste),
 * das Miniaturbild vom Server wird darüber eingeblendet. Ohne den Klecks
 * darunter blitzte beim Blättern eine leere Fläche auf; ohne das Miniaturbild
 * bliebe es bei 160 Punkten, und das ist auf einer Kachel eines Tablets
 * sichtbar zu wenig.
 *
 * `loading="lazy"`: In einem Ordner mit vierzig Dateien sind höchstens sechs
 * zu sehen. Ohne das holte der Browser alle vierzig.
 *
 * Schlägt das Miniaturbild fehl – ein Video, ein HEIC vom iPhone, eine PDF –,
 * bleibt der Klecks stehen beziehungsweise das Symbol. Das ist die richtige
 * Antwort und kein Fehler: Für diese Typen kann der Server keines rechnen.
 */
export function Kachelbild({
  attachment,
  kaesten,
}: {
  attachment: AttachmentDto;
  /** Aus der Suche: wo auf dem Foto das Gesuchte steckt. */
  kaesten?: Kasten[];
}) {
  const [masse, setMasse] = useState<[number, number]>([0, 0]);
  const [da, setDa] = useState(false);
  const [kaputt, setKaputt] = useState(false);
  const bildhaft = attachment.kind === 'image' || attachment.kind === 'sticker';

  if (!attachment.previewDataUrl && !bildhaft) {
    return (
      <span className="fil-thumb fil-thumb-icon" aria-hidden="true">
        {istTextnotiz(attachment) ? '📝' : (SYMBOLE[attachment.kind] ?? '📄')}
      </span>
    );
  }

  return (
    <span className="fil-thumb-stapel">
      {attachment.previewDataUrl && (
        <img className="fil-thumb fil-thumb-klecks" src={attachment.previewDataUrl} alt="" />
      )}
      {bildhaft && !kaputt && (
        <img
          className={da ? 'fil-thumb is-da' : 'fil-thumb'}
          src={miniaturSrc(attachment, 160)}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={(e) => {
            setDa(true);
            setMasse([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight]);
          }}
          onError={() => setKaputt(true)}
        />
      )}
      {kaesten && kaesten.length > 0 && (
        <KachelRahmen breite={masse[0]} hoehe={masse[1]} kaesten={kaesten} />
      )}
      {!attachment.previewDataUrl && !da && (
        <span className="fil-thumb fil-thumb-icon" aria-hidden="true">
          {SYMBOLE[attachment.kind] ?? '📄'}
        </span>
      )}
    </span>
  );
}
