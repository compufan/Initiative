import { useChat } from '../../state/chat.js';
import type { ChatMessage } from '../../state/chat.js';
import { tr } from '../../lib/sprache.js';
import { vorlesen, type Teil } from '../../lib/vorlesen/vorlesen.js';
import { namenFuer } from '../player/spieler.js';

/** Was sich davon vorlesen lässt, mit Namen bei jedem Wechsel. */
export function chatTeile(
  nachrichten: readonly ChatMessage[],
  name: (senderId: string | null) => string,
): Teil[] {
  const aus: Teil[] = [];
  let zuletzt: string | null | undefined;
  for (const m of nachrichten) {
    if (m.deletedAt || m.type === 'system' || m.metadata?.einmalAnsehen === true) continue;
    const text = m.body?.trim();
    if (!text) continue;
    aus.push({ text: m.senderId === zuletzt ? text : `${name(m.senderId)}:\n${text}` });
    zuletzt = m.senderId;
  }
  return aus;
}

export function abHierVorlesen(nachricht: ChatMessage): Promise<void> {
  const chat = nachricht.conversationId;
  const verlauf = useChat.getState().messages[chat] ?? [];
  const ab = verlauf.findIndex((m) => m.id === nachricht.id);
  return nachrichtenVorlesen(ab < 0 ? [nachricht] : verlauf.slice(ab));
}

export function nachrichtenVorlesen(nachrichten: readonly ChatMessage[]): Promise<void> {
  const chat = nachrichten[0]?.conversationId ?? '';
  return vorlesen(
    chatTeile(nachrichten, (wer) => namenFuer(chat, wer).absender),
    namenFuer(chat, null).chat || tr('Chat'),
  );
}
