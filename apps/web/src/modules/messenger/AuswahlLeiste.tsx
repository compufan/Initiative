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
import { nachrichtenVorlesen } from './vorlesenChat.js';
import { gebiet, tr } from '../../lib/sprache.js';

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
        const zeit = new Date(item.createdAt).toLocaleString(gebiet(), {
          day: '2-digit',
          month: '2-digit',
          year: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        });
        const name = item.senderId === myId ? tr('Ich') : senderName(conversation, item.senderId);
        const inhalt = item.body?.trim()
          ? item.body.trim()
          : ohneFormatierung(messagePreview(item));
        return `[${zeit}] ${name}: ${inhalt}`;
      })
      .join('\n');
    try {
      if (!navigator.clipboard) throw new Error('clipboard');
      await navigator.clipboard.writeText(text);
      toast(
        anzahl === 1 ? tr('Nachricht kopiert') : tr('{anzahl} Nachrichten kopiert', { anzahl }),
        'success',
      );
      onAbbrechen();
    } catch {
      toast(tr('Kopieren wird von diesem Browser nicht unterstützt'), 'error');
    }
  }

  async function speichern() {
    const setzen = !alleGespeichert;
    try {
      for (const item of lebend) {
        if (Boolean(sterne[item.id]) !== setzen) await useChat.getState().toggleStern(item, setzen);
      }
      toast(setzen ? tr('Gespeichert') : tr('Nicht mehr gespeichert'), 'success');
      onAbbrechen();
    } catch {
      toast(tr('Speichern hat nicht geklappt'), 'error');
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
    if (fehler > 0) toast(tr('{fehler} liessen sich nicht löschen', { fehler }), 'error');
    onAbbrechen();
  }

  return (
    <header className="app-header msg-header msg-auswahl-leiste" aria-label={tr('Auswahl')}>
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Auswahl beenden')}
        onClick={onAbbrechen}
      >
        ✕
      </button>
      <span className="msg-auswahl-zahl" aria-live="polite">
        {anzahl === 1 ? tr('1 ausgewählt') : tr('{anzahl} ausgewählt', { anzahl })}
        {/* WARUM nur bei einer: Gleich nach dem langen Drücken ist unklar,
            was passiert ist; wer schon mehrere gewählt hat, weiss es. */}
        {anzahl === 1 && (
          <small className="msg-auswahl-erklaerung">
            {tr('Auswahl: tippe weitere Nachrichten an, um sie dazuzunehmen.')}
          </small>
        )}
      </span>
      <span className="msg-auswahl-knoepfe">
        {eine && !eine.deletedAt && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Antworten')}
            data-tipp={tr('Antworten')}
            title={tr('Antworten')}
            onClick={() => onAntworten(eine)}
          >
            ↩️
          </button>
        )}
        {lebend.length > 0 && (
          <button
            type="button"
            className="icon-btn"
            aria-label={alleGespeichert ? tr('Nicht mehr speichern') : tr('Speichern')}
            data-tipp={alleGespeichert ? tr('Nicht mehr speichern') : tr('Speichern')}
            title={alleGespeichert ? tr('Nicht mehr speichern') : tr('Speichern (Stern)')}
            aria-pressed={alleGespeichert}
            onClick={() => void speichern()}
          >
            {alleGespeichert ? '☆' : '⭐'}
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Kopieren')}
          data-tipp={tr('Kopieren')}
          title={tr('Als Text mit Absender und Zeit kopieren')}
          onClick={() => void kopieren()}
        >
          📋
        </button>
        {/* Bei einer steht es unter „⋯“ – sonst würde die Leiste zu voll. */}
        {!eine && lebend.some((item) => item.body?.trim()) && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Vorlesen')}
            data-tipp={tr('Vorlesen')}
            title={tr('Vorlesen')}
            onClick={() => {
              void nachrichtenVorlesen(nachrichten);
              onAbbrechen();
            }}
          >
            🔊
          </button>
        )}
        {ablage.length > 0 && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Zur Sammlung hinzufügen')}
            data-tipp={tr('Zur Sammlung hinzufügen')}
            title={tr('Zur Sammlung hinzufügen')}
            onClick={() => setSammlungOffen(true)}
          >
            📁
          </button>
        )}
        {kannWeiterleiten && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Weiterleiten')}
            data-tipp={tr('Weiterleiten')}
            title={tr('Weiterleiten')}
            onClick={() => onWeiterleiten(nachrichten)}
          >
            ↪️
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Löschen')}
          data-tipp={tr('Löschen')}
          title={tr('Löschen')}
          onClick={() => setLoeschenFrage(true)}
        >
          🗑️
        </button>
        {eine && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Weitere Aktionen')}
            data-tipp={tr('Weitere Aktionen')}
            title={tr('Weitere Aktionen')}
            onClick={() => onMehr(eine)}
          >
            ⋯
          </button>
        )}
      </span>
      <Sheet
        open={loeschenFrage}
        onClose={() => setLoeschenFrage(false)}
        title={
          anzahl === 1 ? tr('Nachricht löschen?') : tr('{anzahl} Nachrichten löschen?', { anzahl })
        }
      >
        <div className="list msg-action-list">
          <button type="button" className="list-row" onClick={() => void loeschen('me')}>
            <span aria-hidden="true">🙈</span>
            <span>
              {tr('Nur für mich löschen')}
              <small className="msg-action-hint">{tr('Die anderen sehen sie weiterhin')}</small>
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
                {tr('Für alle löschen')}
                <small className="msg-action-hint">{tr('Verschwindet bei allen im Chat')}</small>
              </span>
            </button>
          )}
          <button type="button" className="list-row" onClick={() => setLoeschenFrage(false)}>
            <span aria-hidden="true">✕</span>
            <span>{tr('Abbrechen')}</span>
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
