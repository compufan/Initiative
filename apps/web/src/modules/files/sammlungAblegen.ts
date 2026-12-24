/**
 * Eine neue Datei (Notiz, Sprachnotiz, Aufnahme) direkt in eine Sammlung legen
 * – verschlüsselt, wenn die Sammlung es ist (immer im Tresor), sonst wie beim
 * Hochladen. `ersetzt`: neue Fassung für diesen Eintrag (Notiz bearbeiten).
 */
import type { AttachmentKind } from '@initiative/shared';
import { api } from '../../lib/api.js';
import { uploadBlob } from '../../lib/upload.js';
import { istTresor } from '../../lib/e2e/tresorSpeicher.js';
import { EINTRAG_NOTIZ_MAX, TITEL_MAX } from './notiz.js';
import { useFiles } from './state.js';
import { tr } from '../../lib/sprache.js';

export interface NeueDatei {
  kind: AttachmentKind;
  mime: string;
  fileName: string;
  blob: Blob;
  width?: number;
  height?: number;
  durationMs?: number;
  waveform?: number[];
  previewDataUrl?: string;
}

export async function inSammlungAblegen(
  collectionId: string,
  datei: NeueDatei,
  extra: { titel?: string | null; notiz?: string | null } = {},
  ersetzt?: string,
): Promise<void> {
  const titel = extra.titel?.trim().slice(0, TITEL_MAX) || null;
  const notiz = extra.notiz?.trim() ? extra.notiz : null;
  const { inSammlungHochladen } = await import('../../lib/e2e/dateiTausch.js');
  const geheim = await inSammlungHochladen(
    collectionId,
    { ...datei, titel, notiz },
    null,
    undefined,
    ersetzt,
  );
  if (!geheim) {
    // Der Tresor ist immer verschlüsselt – im Klartext geht dort nichts hin.
    if (istTresor(collectionId)) throw new Error(tr('Der Tresor ist gesperrt.'));
    const anhang = await uploadBlob(datei);
    const eintrag = {
      attachmentId: anhang.id,
      ...(titel ? { title: titel } : {}),
      ...(notiz ? { note: notiz.slice(0, EINTRAG_NOTIZ_MAX) } : {}),
    };
    if (ersetzt) {
      await api.collections.itemErsetzen(collectionId, ersetzt, {
        ...eintrag,
        title: titel,
        note: notiz ? notiz.slice(0, EINTRAG_NOTIZ_MAX) : null,
      });
    } else {
      await api.collections.addItem(collectionId, eintrag);
    }
  }
  await useFiles.getState().loadItems(collectionId, true);
}
