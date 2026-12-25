import { Link } from 'react-router-dom';
import { formatBytes } from '@initiative/shared';
import type { MessageRendererProps } from '../types.js';
import { MediaCaption, PendingMedia, surfaceClass } from './MediaFrame.js';
import { fileIconFor, mediaDownloadSrc } from './helpers.js';
import { useOeffenbar } from '../office/office.js';
import { tr } from '../../lib/sprache.js';

/** File bubble – icon by mime type, name, size and a download link. */
export function FileBubble({ message, isMine }: MessageRendererProps) {
  const attachment =
    message.attachments.find((item) => item.kind === 'file') ?? message.attachments[0];
  const office = useOeffenbar(attachment);

  if (!attachment) {
    return (
      <PendingMedia
        emoji="📎"
        label={tr('Datei wird gesendet …')}
        message={message}
        isMine={isMine}
      />
    );
  }

  const name = attachment.fileName ?? tr('Datei');

  if (office) {
    return (
      <div className="media-bubble">
        <div className={surfaceClass('media-file', isMine)}>
          <Link className="media-file-oeffnen" to={`/office/${attachment.id}`}>
            <span className="media-file-icon" aria-hidden="true">
              {fileIconFor(attachment.mime, attachment.fileName)}
            </span>
            <span className="media-file-text">
              <span className="media-file-name truncate">{name}</span>
              <span className="media-file-meta">
                {tr('{formatBytes} · In der App öffnen', {
                  formatBytes: formatBytes(attachment.size),
                })}
              </span>
            </span>
          </Link>
          <a
            className="media-file-arrow"
            href={mediaDownloadSrc(attachment)}
            target="_blank"
            rel="noreferrer"
            aria-label={tr('Herunterladen')}
            data-tipp={tr('Herunterladen')}
          >
            ⬇
          </a>
        </div>
        <MediaCaption body={message.body} isMine={isMine} />
      </div>
    );
  }

  return (
    <div className="media-bubble">
      <a
        className={surfaceClass('media-file', isMine)}
        href={mediaDownloadSrc(attachment)}
        target="_blank"
        rel="noreferrer"
      >
        <span className="media-file-icon" aria-hidden="true">
          {fileIconFor(attachment.mime, attachment.fileName)}
        </span>
        <span className="media-file-text">
          <span className="media-file-name truncate">{name}</span>
          <span className="media-file-meta">
            {tr('{formatBytes} · Herunterladen', { formatBytes: formatBytes(attachment.size) })}
          </span>
        </span>
        <span className="media-file-arrow" aria-hidden="true">
          ⬇
        </span>
      </a>
      <MediaCaption body={message.body} isMine={isMine} />
    </div>
  );
}
