import { useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { toast } from '../../state/ui.js';
import { bearbeitetSpeichern, imChatTeilen } from './bearbeitetSpeichern.js';
import { tr } from '../../lib/sprache.js';

/**
 * Bearbeiten aus einem Chat heraus (Migration 0113).
 *
 * Die Fassung geht NICHT von selbst hinaus: Sie steht – nur bei mir, markiert
 * „Nicht im Chat geteilt“ – in der Sammlung des Chats und in „Bearbeitete
 * Dateien“. Gleich danach fragt die App, ob sie in den Chat soll; „Später“
 * lässt sie liegen, teilen geht dann in der Sammlung des Chats.
 */
export function useChatFassung(chatId: string) {
  const [gespeichert, setGespeichert] = useState<AttachmentDto | null>(null);
  const [teilt, setTeilt] = useState(false);

  async function ablegen(blob: Blob, name: string, quelle: AttachmentDto): Promise<boolean> {
    const { anhang } = await bearbeitetSpeichern({
      quelle,
      blob,
      name,
      ort: { chatId },
      leise: true,
    });
    setGespeichert(anhang);
    return true;
  }

  const dialog = (
    <ConfirmDialog
      open={gespeichert !== null}
      title={tr('Bearbeitete Version gespeichert')}
      description={tr(
        'Sie ist noch nicht im Chat geteilt – nur du siehst sie in der Sammlung des Chats und in „Bearbeitete Dateien“.',
      )}
      confirmLabel={tr('Im Chat teilen')}
      cancelLabel={tr('Später')}
      busy={teilt}
      onCancel={() => setGespeichert(null)}
      onConfirm={() => {
        if (!gespeichert) return;
        setTeilt(true);
        imChatTeilen(gespeichert.id, chatId)
          .then(() => setGespeichert(null))
          .catch((fehler: unknown) =>
            toast(fehler instanceof Error ? fehler.message : tr('Teilen fehlgeschlagen'), 'error'),
          )
          .finally(() => setTeilt(false));
      }}
    />
  );
  return { ablegen, dialog };
}
