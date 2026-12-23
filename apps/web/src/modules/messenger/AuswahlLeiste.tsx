import { useState } from 'react';
import { messagePreview, ohneFormatierung, type ConversationDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { useChat, type ChatMessage } from '../../state/chat.js';
import { useSterne } from '../../state/sterne.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { senderName } from './helpers.js';
import { darfFremdLoeschen } from './loeschRechte.js';
import { weiterleitbar } from './WeiterleitenSheet.js';
import { SammlungAblegenSheet } from '../files/AddToCollectionSheet.js';

/**
 * Die Kopfleiste der Mehrfachauswahl: wie viele, und was mit ihnen geschehen
 * soll – antworten (bei einer), speichern, kopieren, weiterleiten, löschen.
 */
export function AuswahlLeiste({
  nachrichten,
  conversation,
  onAbbrechen,
  onAntworten,
  onWeiterleiten,
  onMehr,
}: {
  nachrichten: ChatMessage[];
  conversation: ConversationDto | null;
  onAbbrechen: () => void;
  onAntworten: (message: ChatMessage) => void;
  onWeiterleiten: (nachrichten: ChatMessage[]) => void;
  onMehr: (message: ChatMessage) => void;
}) {
  const myId = useMyId();
  const sterne = useSterne((state) => state.ids);
  const [loeschenFrage, setLoeschenFrage] = useState(false);
  const [sammlungOffen, setSammlungOffen] = useState(false);
  const anzahl = nachrichten.length;
  const eine = anzahl === 1 ? nachrichten[0] : null;
  const alleGespeichert = anzahl > 0 && nachrichten.every((item) => sterne[item.id]);
  const lebend = nachrichten.filter((item) => !item.deletedAt);
  const kannWeiterleiten = nachrichten.some(weiterleitbar);
  // Alle Fotos, Videos und Dateien der Auswahl auf einmal in eine Sammlung.
  const ablage = lebend.flatMap((item) =>
    item.metadata?.einmalAnsehen
      ? []
      : item.attachments
          .filter((anhang) => !anhang.freigabeFehlt && anhang.status === 'ready')
          .map((anhang) => ({ anhang, messageId: item.id })),
  );
  // „Für alle“ nur, wenn es für JEDE ausgewählte geht – sonst wäre unklar,
  // welche verschwinden und welche nicht.
  const kannFuerAlle =
    lebend.length === anzahl &&
    nachrichten.every(
      (item) => item.senderId === myId || darfFremdLoeschen(conversation, myId, item.senderId),
    );

  async function kopieren() {
    const text = nachrichten
      .filter((item) => item.type !== 'system')
      .map((item) => {
        const zeit = new Date(item.createdAt).toLocaleString('de-DE', {
          day: '2-digit',
          month: '2-digit',
          year: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        });
        const name = item.senderId === myId ? 'Ich' : senderName(conversation, item.senderId);
        const inhalt = item.body?.trim()
          ? item.body.trim()
          : ohneFormatierung(messagePreview(item));
        return `[${zeit}] ${name}: ${inhalt}`;
      })
      .join('\n');
    try {
      if (!navigator.clipboard) throw new Error('clipboard');
      await navigator.clipboard.writeText(text);
      toast(anzahl === 1 ? 'Nachricht kopiert' : `${anzahl} Nachrichten kopiert`, 'success');
      onAbbrechen();
    } catch {
      toast('Kopieren wird von diesem Browser nicht unterstützt', 'error');
    }
  }

  async function speichern() {
    const setzen = !alleGespeichert;
    try {
      for (const item of lebend) {
        if (Boolean(sterne[item.id]) !== setzen) await useChat.getState().toggleStern(item, setzen);
      }
      toast(setzen ? 'Gespeichert' : 'Nicht mehr gespeichert', 'success');
      onAbbrechen();
    } catch {
      toast('Speichern hat nicht geklappt', 'error');
    }
  }

  async function loeschen(scope: 'me' | 'all') {
    setLoeschenFrage(false);
    let fehler = 0;
    for (const item of nachrichten) {
      try {
        await useChat.getState().deleteMessage(item, scope);
      } catch {
        fehler += 1;
      }
    }
    if (fehler > 0) toast(`${fehler} liessen sich nicht löschen`, 'error');
    onAbbrechen();
  }

  return (
    <header className="app-header msg-header msg-auswahl-leiste" aria-label="Auswahl">
      <button type="button" className="icon-btn" aria-label="Auswahl beenden" onClick={onAbbrechen}>
        ✕
      </button>
      <span className="msg-auswahl-zahl" aria-live="polite">
        {anzahl === 1 ? '1 ausgewählt' : `${anzahl} ausgewählt`}
        {/* WARUM nur bei einer: Gleich nach dem langen Drücken ist unklar,
            was passiert ist; wer schon mehrere gewählt hat, weiss es. */}
        {anzahl === 1 && (
          <small className="msg-auswahl-erklaerung">
            Auswahl: tippe weitere Nachrichten an, um sie dazuzunehmen.
          </small>
        )}
      </span>
      <span className="msg-auswahl-knoepfe">
        {eine && !eine.deletedAt && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Antworten"
            data-tipp="Antworten"
            title="Antworten"
            onClick={() => onAntworten(eine)}
          >
            ↩️
          </button>
        )}
        {lebend.length > 0 && (
          <button
            type="button"
            className="icon-btn"
            aria-label={alleGespeichert ? 'Nicht mehr speichern' : 'Speichern'}
            data-tipp={alleGespeichert ? 'Nicht mehr speichern' : 'Speichern'}
            title={alleGespeichert ? 'Nicht mehr speichern' : 'Speichern (Stern)'}
            aria-pressed={alleGespeichert}
            onClick={() => void speichern()}
          >
            {alleGespeichert ? '☆' : '⭐'}
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label="Kopieren"
          data-tipp="Kopieren"
          title="Als Text mit Absender und Zeit kopieren"
          onClick={() => void kopieren()}
        >
          📋
        </button>
        {ablage.length > 0 && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Zur Sammlung hinzufügen"
            data-tipp="Zur Sammlung hinzufügen"
            title="Zur Sammlung hinzufügen"
            onClick={() => setSammlungOffen(true)}
          >
            📁
          </button>
        )}
        {kannWeiterleiten && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Weiterleiten"
            data-tipp="Weiterleiten"
            title="Weiterleiten"
            onClick={() => onWeiterleiten(nachrichten)}
          >
            ↪️
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label="Löschen"
          data-tipp="Löschen"
          title="Löschen"
          onClick={() => setLoeschenFrage(true)}
        >
          🗑️
        </button>
        {eine && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Weitere Aktionen"
            data-tipp="Weitere Aktionen"
            title="Weitere Aktionen"
            onClick={() => onMehr(eine)}
          >
            ⋯
          </button>
        )}
      </span>

      <Sheet
        open={loeschenFrage}
        onClose={() => setLoeschenFrage(false)}
        title={anzahl === 1 ? 'Nachricht löschen?' : `${anzahl} Nachrichten löschen?`}
      >
        <div className="list msg-action-list">
          <button type="button" className="list-row" onClick={() => void loeschen('me')}>
            <span aria-hidden="true">🙈</span>
            <span>
              Nur für mich löschen
              <small className="msg-action-hint">Die anderen sehen sie weiterhin</small>
            </span>
          </button>
          {kannFuerAlle && (
            <button
              type="button"
              className="list-row msg-action-danger"
              onClick={() => void loeschen('all')}
            >
              <span aria-hidden="true">🗑️</span>
              <span>
                Für alle löschen
                <small className="msg-action-hint">Verschwindet bei allen im Chat</small>
              </span>
            </button>
          )}
          <button type="button" className="list-row" onClick={() => setLoeschenFrage(false)}>
            <span aria-hidden="true">✕</span>
            <span>Abbrechen</span>
          </button>
        </div>
      </Sheet>
      {sammlungOffen && (
        <SammlungAblegenSheet
          eintraege={ablage}
          conversationId={conversation?.id ?? null}
          onClose={() => setSammlungOffen(false)}
        />
      )}
    </header>
  );
}
