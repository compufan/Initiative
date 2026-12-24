import { freigabeHinweis, type AttachmentDto } from '@initiative/shared';
import type { MessageRendererProps } from '../types.js';
import { tr } from '../../lib/sprache.js';

/**
 * Ein Bild, das jemand aus einer Sammlung in den Chat gestellt hat, die man
 * selbst nicht sieht. Der Server schickt dann weder Vorschau noch Namen (siehe
 * `services::attachments::schwaerzen`) – hier steht nur, woran es liegt.
 */
export function FreigabeFehltKachel({ anhang }: { anhang: AttachmentDto }) {
  const art =
    anhang.kind === 'video' ? tr('Video') : anhang.kind === 'image' ? tr('Foto') : tr('Datei');
  return (
    <div
      className="media-frame media-freigabe-fehlt"
      role="note"
      aria-label={`${art}: ${freigabeHinweis(anhang)}`}
    >
      <span className="media-frame-note">{freigabeHinweis(anhang)}</span>
    </div>
  );
}

export function FreigabeFehltBubble({ message }: MessageRendererProps) {
  return (
    <div className="media-bubble">
      {message.attachments.map((anhang) => (
        <FreigabeFehltKachel key={anhang.id} anhang={anhang} />
      ))}
    </div>
  );
}
