import { useState, type ChangeEvent } from 'react';
import { formatBytes } from '@initiative/shared';
import { maxUploadBytesFuer } from '../../lib/uploadGrenzen.js';
import { Sheet } from '../../components/Sheet.js';
import { EmptyState } from '../../components/Feedback.js';
import type { ComposerActionProps } from '../types.js';
import {
  buildAttachment,
  fileIconFor,
  mimeForFile,
  sendMedia,
  withinUploadLimit,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

/** Any file, checked against the shared upload ceiling before it is queued. */
export function FileSheet({ conversationId, onClose }: ComposerActionProps) {
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState('');
  const [sending, setSending] = useState(false);

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0] ?? null;
    event.target.value = '';
    if (!chosen) return;
    if (!withinUploadLimit('file', chosen.size, chosen.name)) return;
    setFile(chosen);
  };

  const send = async () => {
    if (!file || sending) return;
    setSending(true);
    const ok = await sendMedia(conversationId, 'file', caption, [
      buildAttachment({
        kind: 'file',
        mime: mimeForFile(file),
        fileName: file.name,
        blob: file,
      }),
    ]);
    setSending(false);
    if (ok) onClose();
  };

  return (
    <Sheet open onClose={onClose} title={tr('Datei senden')}>
      <label className="btn btn-primary btn-block">
        {file ? tr('Andere Datei wählen') : tr('Datei auswählen')}
        <input type="file" className="media-visually-hidden" onChange={pick} />
      </label>
      {file ? (
        <>
          <div className="card media-file-card">
            <span className="media-file-icon" aria-hidden="true">
              {fileIconFor(mimeForFile(file), file.name)}
            </span>
            <span className="media-file-text">
              <span className="media-file-name truncate">{file.name}</span>
              <span className="media-file-meta">{formatBytes(file.size)}</span>
            </span>
          </div>
          <input
            className="input"
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
            placeholder={tr('Nachricht dazu (optional)')}
            aria-label={tr('Nachricht zur Datei')}
          />
          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={() => void send()}
            disabled={sending}
          >
            {sending ? tr('Wird gesendet …') : tr('Senden')}
          </button>
        </>
      ) : (
        <EmptyState
          emoji="📎"
          title={tr('Noch keine Datei gewählt')}
          description={tr('Dokumente, PDFs, Archive – bis zu {formatBytes} pro Datei.', {
            formatBytes: formatBytes(maxUploadBytesFuer('file')),
          })}
        />
      )}
    </Sheet>
  );
}
