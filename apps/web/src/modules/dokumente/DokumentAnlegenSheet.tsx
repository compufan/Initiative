import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import type { ComposerActionProps } from '../types.js';
import { dokumenteApi } from './dokumenteApi.js';
import { tr } from '../../lib/sprache.js';

/** Höchstlänge des Titels – wie `services::dokumente::TITEL_MAX`. */
export const TITEL_MAX = 200;

/**
 * „Dokument“ im Plus-Menü des Chats – oder „Neues Dokument“ in einer Sammlung.
 * Legt an und öffnet gleich den Editor.
 */
export function DokumentAnlegenSheet({
  conversationId,
  collectionId,
  onClose,
}: Partial<ComposerActionProps> & { collectionId?: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [titel, setTitel] = useState('');
  const [laeuft, setLaeuft] = useState(false);

  async function anlegen(): Promise<void> {
    const t = titel.trim();
    if (!t || laeuft) return;
    setLaeuft(true);
    try {
      const dok = await dokumenteApi.anlegen(
        collectionId ? { titel: t, collectionId } : { titel: t, conversationId },
      );
      onClose();
      navigate(`/dokument/${dok.id}`);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Anlegen fehlgeschlagen'), 'error');
      setLaeuft(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={tr('Neues Dokument')}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void anlegen();
        }}
      >
        <p className="muted" style={{ margin: 0 }}>
          {collectionId
            ? tr(
                'Alle mit Zugang zur Sammlung können es öffnen; wer dort ändern darf, kann mitschreiben.',
              )
            : tr(
                'Alle im Chat können es öffnen und gleichzeitig mitschreiben – wie bei Google Docs, nur auf eurem Server.',
              )}
        </p>
        <div className="field">
          <label htmlFor="dok-titel">{tr('Titel')}</label>
          <input
            id="dok-titel"
            className="input"
            value={titel}
            maxLength={TITEL_MAX}
            autoFocus
            placeholder={tr('z. B. Protokoll, Packliste, Ideen')}
            onChange={(e) => setTitel(e.target.value)}
          />
        </div>
        <div className="row row-between">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={laeuft}>
            {tr('Abbrechen')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={laeuft || !titel.trim()}>
            {laeuft ? tr('Wird angelegt …') : tr('Anlegen und öffnen')}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
