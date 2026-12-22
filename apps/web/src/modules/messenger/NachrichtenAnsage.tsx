import { useEffect, useRef, useState } from 'react';
import { messagePreview, type ConversationDto } from '@initiative/shared';
import type { ChatMessage } from '../../state/chat.js';
import { senderName } from './helpers.js';

/**
 * Sagt einer Vorlesehilfe neu eingetroffene Nachrichten an – höflich, also
 * erst wenn sie mit dem Satz davor fertig ist (`aria-live="polite"`).
 *
 * Bewusst nicht der ganze Verlauf als `role="log"`: Der meldet JEDE Änderung
 * darin – eine Reaktion, einen Haken „gelesen“, eine nachgeladene ältere
 * Seite. Hier wird nur die jüngste fremde Nachricht angesagt, und nur, wenn
 * sie während des Lesens dazukommt; der Verlauf beim Öffnen bleibt still.
 */
export function NachrichtenAnsage({
  conversation,
  messages,
  myId,
}: {
  conversation: ConversationDto | null;
  messages: readonly ChatMessage[];
  myId: string;
}) {
  const [text, setText] = useState('');
  const bekannt = useRef<string | null | undefined>(undefined);
  const letzte = messages[messages.length - 1];

  // Beim Chatwechsel von vorn: Der neue Verlauf soll nicht angesagt werden.
  const chatId = conversation?.id;
  useEffect(() => {
    bekannt.current = undefined;
    setText('');
  }, [chatId]);

  useEffect(() => {
    const id = letzte?.id ?? null;
    // Der erste Stand (Öffnen, Chatwechsel, erste geladene Seite) ist
    // Verlauf, keine Neuigkeit.
    if (bekannt.current === undefined || bekannt.current === null) {
      bekannt.current = id;
      return;
    }
    if (id === bekannt.current) return;
    bekannt.current = id;
    if (!letzte || letzte.senderId === myId || letzte.senderId == null) return;
    if (letzte.type === 'system' || letzte.pending) return;
    const satz = `${senderName(conversation, letzte.senderId)}: ${messagePreview(letzte)}`;
    /*
     * Wo es geht, über `ariaNotify` – ohne einen zweiten Textknoten im
     * Dokument. Der Text stünde sonst doppelt in der Seite (in der Blase und
     * hier), und „Suchen“ im Browser oder eine Textsuche träfe ihn zweimal.
     */
    const dokument = document as Document & {
      ariaNotify?: (text: string, optionen?: { priority?: 'normal' | 'high' }) => void;
    };
    if (typeof dokument.ariaNotify === 'function') {
      dokument.ariaNotify(satz, { priority: 'normal' });
      return;
    }
    setText(satz);
  }, [letzte, myId, conversation]);

  // Der Rückfall räumt nach dem Ansagen wieder ab – aus demselben Grund.
  useEffect(() => {
    if (!text) return undefined;
    const uhr = window.setTimeout(() => setText(''), 4000);
    return () => window.clearTimeout(uhr);
  }, [text]);

  return (
    <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  );
}
