import { useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import type { MessageRendererProps } from '../types.js';
import { Lightbox } from './Lightbox.js';
import { MediaCaption, PendingMedia } from './MediaFrame.js';
import { mediaSrc } from './helpers.js';
import { rezeptSenden } from './RezeptBubble.js';
import { toast } from '../../state/ui.js';
import { istHd } from './fotoQualitaet.js';
import { rasterKacheln } from './album.js';
import { FreigabeFehltKachel } from './FreigabeFehlt.js';
import { senderName } from '../messenger/helpers.js';
import { useChatFassung } from '../files/ChatFassung.js';
import { tr } from '../../lib/sprache.js';

function VideoKachel({ attachment, onOpen }: { attachment: AttachmentDto; onOpen: () => void }) {
  return (
    <button type="button" className="media-frame" onClick={onOpen} aria-label={tr('Video öffnen')}>
      {attachment.previewDataUrl && (
        <img className="media-blur" src={attachment.previewDataUrl} alt="" aria-hidden="true" />
      )}
      <span className="media-video-zeichen" aria-hidden="true">
        ▶
      </span>
    </button>
  );
}

function ImageTile({
  attachment,
  square,
  onOpen,
  absender,
}: {
  attachment: AttachmentDto;
  square: boolean;
  onOpen: () => void;
  /** Wer das Bild geschickt hat – für Alternativtext und Knopfnamen. */
  absender: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  const ratio =
    attachment.width && attachment.height ? `${attachment.width} / ${attachment.height}` : '4 / 3';

  return (
    <button
      type="button"
      className="media-frame"
      style={{ aspectRatio: square ? '1 / 1' : ratio }}
      onClick={onOpen}
      // „Bild von Anna“ statt eines Dateinamens wie IMG_2034.jpg – den sagt
      // eine Vorlesehilfe sonst Buchstabe für Buchstabe an.
      aria-label={
        istHd(attachment.width, attachment.height)
          ? tr('Foto in HD von {absender} öffnen', { absender })
          : tr('Bild von {absender} öffnen', { absender })
      }
    >
      {istHd(attachment.width, attachment.height) && (
        <span className="media-hd-abzeichen media-tile-hd" aria-hidden="true">
          {tr('HD')}
        </span>
      )}
      {attachment.previewDataUrl && (
        <img className="media-blur" src={attachment.previewDataUrl} alt="" aria-hidden="true" />
      )}
      {broken ? (
        <span className="media-frame-note">{tr('Bild nicht verfügbar')}</span>
      ) : (
        <img
          className={loaded ? 'media-image is-loaded' : 'media-image'}
          src={mediaSrc(attachment)}
          alt={tr('Bild von {absender}', { absender })}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
        />
      )}
    </button>
  );
}

/** Photo bubble – instant blurred preview, no layout jump, tap to enlarge. */
export function ImageBubble({ message, isMine, conversation }: MessageRendererProps) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const chatFassung = useChatFassung(message.conversationId);
  const absender = isMine ? tr('dir') : senderName(conversation, message.senderId);
  // Ein Album (`ChatScreen` fasst Nachrichten zusammen) trägt auch Videos.
  const album = message.metadata?.albumNachrichten;
  const images = message.attachments.filter(
    (attachment) => attachment.kind === 'image' || (album != null && attachment.kind === 'video'),
  );
  const nachrichtFuer =
    album ?? Object.fromEntries(images.map((attachment) => [attachment.id, message.id]));
  // Im Betrachter nur, was man auch öffnen darf.
  const offen = images.filter((attachment) => !attachment.freigabeFehlt);
  const oeffnen = (attachment: AttachmentDto) => {
    const index = offen.indexOf(attachment);
    if (index >= 0) setOpenIndex(index);
  };

  if (images.length === 0) {
    return (
      <PendingMedia
        emoji="📷"
        label={tr('Foto wird gesendet …')}
        message={message}
        isMine={isMine}
      />
    );
  }

  const { kacheln, mehr } = rasterKacheln(images);

  return (
    <div className="media-bubble" data-album={album ? images.length : undefined}>
      {images.length === 1 ? (
        images[0].freigabeFehlt ? (
          <FreigabeFehltKachel anhang={images[0]} />
        ) : (
          <ImageTile
            attachment={images[0]}
            square={false}
            onOpen={() => setOpenIndex(0)}
            absender={absender}
          />
        )
      ) : (
        <div
          className={images.length === 3 ? 'media-grid media-grid-3' : 'media-grid media-grid-2'}
        >
          {kacheln.map((attachment, index) => (
            <div key={attachment.id} style={{ position: 'relative' }}>
              {attachment.freigabeFehlt ? (
                <FreigabeFehltKachel anhang={attachment} />
              ) : attachment.kind === 'video' ? (
                <VideoKachel attachment={attachment} onOpen={() => oeffnen(attachment)} />
              ) : (
                <ImageTile
                  attachment={attachment}
                  square
                  onOpen={() => oeffnen(attachment)}
                  absender={absender}
                />
              )}
              {mehr > 0 && index === kacheln.length - 1 && (
                <button
                  type="button"
                  className="media-mehr"
                  aria-label={tr('{mehr} weitere öffnen', { mehr })}
                  onClick={() => oeffnen(attachment)}
                >
                  +{mehr}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <MediaCaption body={message.body} isMine={isMine} />
      {openIndex !== null && (
        <Lightbox
          items={offen}
          index={openIndex}
          onClose={() => setOpenIndex(null)}
          conversationId={message.conversationId}
          nachrichtFuer={nachrichtFuer}
          zielName={tr('Speichern')}
          alsRezept={async (original, rezept, name) => {
            /*
             * Das Original geht hinaus, wie es angekommen ist – hier steht
             * bewusst kein `prepareImage` mit einer eigenen Kante daneben:
             * `rezeptSenden` macht genau einen Lauf und schreibt die Masse,
             * die dabei herauskommen, ins Rezept.
             */
            const gesendet = await rezeptSenden(
              message.conversationId,
              original,
              rezept,
              name,
              images[0],
            );
            if (gesendet) {
              toast(
                tr('Liegt im Chat – mit dem Original und der Bearbeitung als Anweisung daneben.'),
                'success',
              );
              setOpenIndex(null);
            }
            return gesendet;
          }}
          // Bearbeitet wird eine eigene Fassung mit Verweis aufs Original –
          // gesendet wird sie erst, wenn ich es will (`useChatFassung`).
          ablegen={async (blob, name, quelle) => {
            const ok = await chatFassung.ablegen(blob, name, quelle);
            // Der Betrachter macht Platz für die Frage „Im Chat teilen?“.
            setOpenIndex(null);
            return ok;
          }}
        />
      )}
      {chatFassung.dialog}
      {/* Nur die Besitzerin bekommt das Bild trotzdem – mit diesem Hinweis. */}
      {images.some((anhang) => anhang.zurueckgezogen && !anhang.freigabeFehlt) && (
        <span className="media-zurueckgezogen" role="note">
          {tr('🔒 Freigabe zurückgezogen – nur du siehst es hier')}
        </span>
      )}
    </div>
  );
}
