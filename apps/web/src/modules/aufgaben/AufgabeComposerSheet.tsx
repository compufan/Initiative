import type { ComposerActionProps } from '../types.js';
import { AufgabeSheet } from './AufgabeSheet.js';

/** „＋ → Aufgabe“ im Chat. */
export function AufgabeComposerSheet({ conversationId, onClose }: ComposerActionProps) {
  return <AufgabeSheet conversationId={conversationId} onClose={onClose} />;
}
