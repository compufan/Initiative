import { useState } from 'react';
import type { AttachmentDto, ConversationDto, MessageDto } from '@initiative/shared';
import { api } from '../../lib/api.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import type { MessageActionProps } from '../types.js';
import { canModerate } from './helpers.js';
import { tr } from '../../lib/sprache.js';

/**
 * Dateien, die niemandem mehr gehören – ihr Konto ist gelöscht. „Überall
 * löschen“ hat damit niemand mehr; damit sie nicht für immer im Chat liegen,
 * dürfen die Admins der Gruppe sie hier entfernen (nur den Chat-Weg:
 * Sammlungen anderer behalten sie).
 */
export function dateienOhneBesitz(message: MessageDto): AttachmentDto[] {
  return message.attachments.filter(
    (anhang) => !anhang.besitzerId && !anhang.freigabeFehlt && anhang.status === 'ready',
  );
}

export function dateiOhneBesitzMoeglich(
  message: MessageDto,
  conversation: ConversationDto | null,
): boolean {
  const ich = useSession.getState().user?.id ?? '';
  return (
    !message.deletedAt &&
    conversation?.type === 'group' &&
    canModerate(conversation, ich) &&
    dateienOhneBesitz(message).length > 0
  );
}

export function DateiOhneBesitzAktion({ message, conversation, onClose }: MessageActionProps) {
  const [busy, setBusy] = useState(false);
  const dateien = dateienOhneBesitz(message);

  async function entfernen() {
    if (!conversation) return;
    setBusy(true);
    try {
      for (const datei of dateien) {
        await api.conversations.dateiEntfernen(conversation.id, datei.id);
      }
      toast(
        dateien.length === 1
          ? tr('Datei entfernt')
          : tr('{anzahl} Dateien entfernt', { anzahl: dateien.length }),
        'success',
      );
      onClose();
    } catch (fehler) {
      toast(fehler instanceof Error ? fehler.message : tr('Entfernen hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      danger
      busy={busy}
      title={tr('Datei eines gelöschten Kontos entfernen?')}
      description={tr(
        'Das Konto, dem diese Datei gehörte, gibt es nicht mehr. Sie wird überall in diesem Chat entfernt – auch dort, wo sie weitergeleitet wurde. In Sammlungen anderer bleibt sie.',
      )}
      confirmLabel={tr('Im ganzen Chat entfernen')}
      onCancel={onClose}
      onConfirm={() => void entfernen()}
    />
  );
}
