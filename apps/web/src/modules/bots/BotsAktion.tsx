/**
 * „🤖 Bots“ im „＋“-Menü der Eingabezeile: dasselbe Bots-Blatt wie in der
 * Chat-Info, für diesen Chat. Wer anlegen darf, entscheidet das Blatt
 * selbst (dieselbe Regel wie dort und auf dem Server).
 */
import type { ComposerActionProps } from '../types.js';
import { useChat } from '../../state/chat.js';
import { BotsSheet } from './BotsSheet.js';

export function BotsAktion({ conversationId, onClose }: ComposerActionProps) {
  const conversation = useChat((s) => s.conversations.find((c) => c.id === conversationId));
  if (!conversation) return null;
  return <BotsSheet open conversation={conversation} onClose={onClose} />;
}
