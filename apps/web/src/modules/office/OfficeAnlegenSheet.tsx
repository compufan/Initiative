import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/Sheet.js';
import { api, ApiError } from '../../lib/api.js';
import { standImSpeicher } from '../../lib/e2e/chats.js';
import { useChat } from '../../state/chat.js';
import { toast } from '../../state/ui.js';
import { useFiles } from '../files/state.js';
import type { ComposerActionProps } from '../types.js';
import { officeApi, type OfficeArt } from './office.js';
import { tr } from '../../lib/sprache.js';

const ARTEN: { art: OfficeArt; icon: string; name: string }[] = [
  { art: 'docx', icon: '📘', name: tr('Word') },
  { art: 'xlsx', icon: '📗', name: tr('Excel') },
  { art: 'pptx', icon: '📙', name: tr('PowerPoint') },
];

/**
 * „Office-Datei“ im Plus-Menü des Chats – oder „Neu“ in einer Sammlung: legt
 * eine leere Datei an, schickt sie ab und öffnet sie gleich.
 */
export function OfficeAnlegenSheet({
  conversationId,
  collectionId,
  onClose,
}: Partial<ComposerActionProps> & { collectionId?: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [art, setArt] = useState<OfficeArt>('docx');
  const [name, setName] = useState('');
  const [laeuft, setLaeuft] = useState(false);
  const geheim = conversationId ? standImSpeicher(conversationId)?.an === true : false;

  async function anlegen(): Promise<void> {
    const n = name.trim();
    if (!n || laeuft) return;
    setLaeuft(true);
    try {
      const datei = await officeApi.anlegen(art, n);
      if (collectionId) {
        await api.collections.addItem(collectionId, { attachmentId: datei.id });
        void useFiles.getState().loadItems(collectionId, true);
      } else if (conversationId) {
        await useChat
          .getState()
          .sendMessage(conversationId, { type: 'file', attachmentIds: [datei.id] });
      }
      onClose();
      navigate(`/office/${datei.id}`, { state: { schreiben: true } });
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Anlegen fehlgeschlagen'), 'error');
      setLaeuft(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={tr('Neue Office-Datei')}>
      {geheim ? (
        <p className="muted">
          {tr(
            'In verschlüsselten Chats geht das nicht: Zum Bearbeiten müsste der Server die Datei lesen.',
          )}
        </p>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void anlegen();
          }}
        >
          <div className="office-arten" role="radiogroup" aria-label={tr('Art der Datei')}>
            {ARTEN.map((a) => (
              <button
                key={a.art}
                type="button"
                role="radio"
                aria-checked={art === a.art}
                className={art === a.art ? 'office-art is-an' : 'office-art'}
                onClick={() => setArt(a.art)}
              >
                <span aria-hidden="true">{a.icon}</span> {a.name}
              </button>
            ))}
          </div>
          <div className="field">
            <label htmlFor="office-name">{tr('Name')}</label>
            <input
              id="office-name"
              className="input"
              value={name}
              maxLength={120}
              autoFocus
              placeholder={tr('z. B. Einkaufsliste, Abrechnung')}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <p className="muted" style={{ margin: 0 }}>
            {tr('Alle, die die Datei sehen, können sie gleichzeitig bearbeiten.')}
          </p>
          <div className="row row-between">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={laeuft}>
              {tr('Abbrechen')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={laeuft || !name.trim()}>
              {laeuft ? tr('Wird angelegt …') : tr('Anlegen und öffnen')}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
