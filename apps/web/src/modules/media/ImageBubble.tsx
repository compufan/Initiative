import { useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import type { MessageRendererProps } from '../types.js';
import { Lightbox } from './Lightbox.js';
import { MediaCaption, PendingMedia } from './MediaFrame.js';
import { buildAttachment, mediaSrc, sendMedia } from './helpers.js';
import { rezeptSenden } from './RezeptBubble.js';
import { prepareImage } from '../../lib/upload.js';
import { toast } from '../../state/ui.js';
import { MAX_KANTE } from '../bild/kennwerte.js';
import { istHd } from './fotoQualitaet.js';
import { rasterKacheln } from './album.js';
import { FreigabeFehltKachel } from './FreigabeFehlt.js';
import { senderName } from '../messenger/helpers.js';

function VideoKachel({ attachment, onOpen }: { attachment: AttachmentDto; onOpen: () => void }) {
  return (
    <button type="button" className="media-frame" onClick={onOpen} aria-label="Video öffnen">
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
      aria-label={`${istHd(attachment.width, attachment.height) ? 'Foto in HD' : 'Bild'} von ${absender} öffnen`}
    >
      {istHd(attachment.width, attachment.height) && (
        <span className="media-hd-abzeichen media-tile-hd" aria-hidden="true">
          HD
        </span>
      )}
      {attachment.previewDataUrl && (
        <img className="media-blur" src={attachment.previewDataUrl} alt="" aria-hidden="true" />
      )}
      {broken ? (
        <span className="media-frame-note">Bild nicht verfügbar</span>
      ) : (
        <img
          className={loaded ? 'media-image is-loaded' : 'media-image'}
          src={mediaSrc(attachment)}
          alt={`Bild von ${absender}`}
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
  const absender = isMine ? 'dir' : senderName(conversation, message.senderId);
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
      <PendingMedia emoji="📷" label="Foto wird gesendet …" message={message} isMine={isMine} />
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
                  aria-label={`${mehr} weitere öffnen`}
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
          zielName="In den Chat"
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
                'Liegt im Chat – mit dem Original und der Bearbeitung als Anweisung daneben.',
                'success',
              );
              setOpenIndex(null);
            }
            return gesendet;
          }}
          ablegen={async (blob, name) => {
            // Als neue Nachricht, nicht als Ersatz: Das Original bleibt im
            // Verlauf stehen, wo es steht.
            // `MAX_KANTE`, nicht 1920: Was der Editor ausgibt, geht in seiner
            // vollen Kante weiter. (Das Argument stand vorher auf 1920 und
            // wurde von `fertig` stillschweigend übergangen – jetzt gilt es,
            // also muss hier stehen, was wirklich gemeint ist.)
            const bild = await prepareImage(blob, MAX_KANTE, true);
            const gesendet = await sendMedia(message.conversationId, 'image', null, [
              buildAttachment({
                kind: 'image',
                mime: bild.mime,
                fileName: name,
                blob: bild.blob,
                width: bild.width,
                height: bild.height,
                previewDataUrl: bild.previewDataUrl,
              }),
            ]);
            /*
             * Bei Erfolg macht der Betrachter den Weg frei.
             *
             * Der Rückgabewert wurde nicht ausgewertet: Der Editor schloss
             * sich, der Vollbildbetrachter blieb aber mit dem UNBEARBEITETEN
             * Original offen. Wer gerade zugeschnitten hatte, sah sein altes
             * Bild und hielt das Senden für gescheitert – die neue Nachricht
             * lag die ganze Zeit dahinter im Chat.
             *
             * Ging es schief, bleibt der Betrachter stehen: Dort steht das
             * Bild noch, mit dem sich der zweite Versuch machen lässt.
             */
            /*
             * „Liegt im Chat", nicht „ist angekommen".
             *
             * `sendMedia` gibt true zurück, sobald die Nachricht in der Outbox
             * liegt und ein Sendeversuch angestossen wurde – ohne Netz ist das
             * genauso wahr wie mit. „Geschickt" wäre dort eine Behauptung über
             * etwas, das noch niemand bestätigt hat. Was wirklich zählt, steht
             * an der Blase selbst: Sanduhr, Haken oder Warnzeichen.
             */
            if (gesendet) {
              toast(
                'Liegt im Chat – der Haken an der Blase zeigt, wann es angekommen ist.',
                'success',
              );
              setOpenIndex(null);
            }
            return gesendet;
          }}
        />
      )}
      {/* Nur die Besitzerin bekommt das Bild trotzdem – mit diesem Hinweis. */}
      {images.some((anhang) => anhang.zurueckgezogen && !anhang.freigabeFehlt) && (
        <span className="media-zurueckgezogen" role="note">
          🔒 Freigabe zurückgezogen – nur du siehst es hier
        </span>
      )}
    </div>
  );
}
