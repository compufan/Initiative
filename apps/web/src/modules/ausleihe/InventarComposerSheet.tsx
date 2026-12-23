import type { ComposerActionProps } from '../types.js';
import { InventarSheet } from './InventarSheet.js';

/** „＋ → Ausleihe“ im Chat. */
export function InventarComposerSheet({ conversationId, onClose }: ComposerActionProps) {
  return <InventarSheet open conversationId={conversationId} onClose={onClose} />;
}
