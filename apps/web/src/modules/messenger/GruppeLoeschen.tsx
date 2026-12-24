import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ConversationDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { conversationTitle } from './helpers.js';
import { gruppenNameBestaetigt } from './loeschRechte.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/**
 * „Gruppe für alle löschen“ in der Chat-Info – nur für den Besitzer.
 *
 * Zweimal bestätigt: erst die Frage, dann der Name der Gruppe zum Abtippen.
 * Das ist das Einzige in der App, das einen ganzen Verlauf samt Dateien,
 * Terminen, Umfragen und Kasse für ALLE unwiederbringlich entfernt – ein
 * versehentlicher Tipp darf dafür nicht reichen.
 */
export function GruppeLoeschen({
  conversation,
  onGeloescht,
}: {
  conversation: ConversationDto;
  onGeloescht: () => void;
}) {
  const myId = useMyId();
  const navigate = useNavigate();
  const [schritt, setSchritt] = useState<'zu' | 'frage' | 'name'>('zu');
  const [eingabe, setEingabe] = useState('');
  const [busy, setBusy] = useState(false);
  const ich = conversation.members.find((m) => m.userId === myId);
  if (conversation.type !== 'group' || ich?.role !== 'owner') return null;
  const name = conversationTitle(conversation, myId);
  const passt = gruppenNameBestaetigt(eingabe, conversation.title);

  function schliessen() {
    setSchritt('zu');
    setEingabe('');
  }

  async function loeschen() {
    if (!passt) return;
    setBusy(true);
    try {
      await api.conversations.gruppeLoeschen(conversation.id, eingabe);
      useChat.getState().removeConversation(conversation.id);
      toast(tr('Gruppe „{name}“ gelöscht', { name }), 'success');
      schliessen();
      onGeloescht();
      navigate('/chats', { replace: true });
    } catch (fehler) {
      toast(fehler instanceof Error ? fehler.message : tr('Löschen hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn btn-danger btn-block"
        data-testid="gruppe-loeschen"
        disabled={busy}
        onClick={() => setSchritt('frage')}
      >
        {tr('🗑️ Gruppe für alle löschen')}
      </button>
      <ConfirmDialog
        open={schritt === 'frage'}
        danger
        title={tr('„{name}“ für alle löschen?', { name })}
        description={tr(
          'Die Gruppe verschwindet bei allen Mitgliedern – mit allen Nachrichten, Dateien im Chat, Terminen, Umfragen, Aufgaben, Dienstplänen, Kasse und Dokumenten. Dateien, die jemand in eine eigene Sammlung gelegt hat, bleiben dort. Das lässt sich nicht rückgängig machen.',
        )}
        confirmLabel={tr('Weiter')}
        onCancel={schliessen}
        onConfirm={() => setSchritt('name')}
      />
      <Sheet
        open={schritt === 'name'}
        onClose={schliessen}
        variant="modal"
        title={tr('Zur Bestätigung den Namen eingeben')}
      >
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void loeschen();
          }}
        >
          <div className="field">
            <label htmlFor="gruppe-loeschen-name">
              {trx('Tippe {name} ein, um die Gruppe für alle zu löschen.', {
                name: <strong>{name}</strong>,
              })}
            </label>
            <input
              id="gruppe-loeschen-name"
              className="input"
              value={eingabe}
              autoFocus
              autoComplete="off"
              onChange={(event) => setEingabe(event.target.value)}
            />
          </div>
          <div className="prf-dialog-actions">
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={schliessen}>
              {tr('Abbrechen')}
            </button>
            <button type="submit" className="btn btn-danger" disabled={busy || !passt}>
              {tr('Gruppe für alle löschen')}
            </button>
          </div>
        </form>
      </Sheet>
    </>
  );
}
