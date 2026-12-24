import type { AttachmentDto } from '@initiative/shared';
import { api } from '../../lib/api.js';
import { prepareImage, uploadBlob, videoPreview } from '../../lib/upload.js';
import { MAX_KANTE } from '../bild/kennwerte.js';
import { toast } from '../../state/ui.js';
import { ablageSatz, ablageZiel, type AblageOrt, type AblageZiel } from './bearbeitetZiel.js';
import { tr } from '../../lib/sprache.js';

/**
 * Eine bearbeitete Fassung speichern – für jeden Editor gleich (Foto, Video,
 * GIF aus einem Video, Rezept „Weiter bearbeiten“).
 *
 * * Sie nennt ihre Ausgangsdatei (`bearbeitetAus`); der Server prüft, ob man
 *   die sieht und ob ihre Besitzerin das Weitergeben nicht gesperrt hat.
 * * War die Ausgangsdatei verschlüsselt, wird es die Fassung auch – auf dem
 *   Gerät, wie jede verschlüsselte Datei. Nur die Kennung der Herkunft liegt
 *   im Klartext beim Server (Migration 0113).
 * * Wohin sie kommt, entscheidet `ablageZiel`: in die Sammlung, in der der
 *   Editor aufging; aus einem Chat heraus wird NICHT gesendet.
 */
export async function bearbeitetSpeichern(opt: {
  quelle: AttachmentDto;
  blob: Blob;
  name: string;
  ort: AblageOrt;
  /** Ohne Hinweis – wenn der Aufrufer selbst etwas zeigt. */
  leise?: boolean;
}): Promise<{ anhang: AttachmentDto; ziel: AblageZiel }> {
  const { quelle, blob, name } = opt;
  const ziel = ablageZiel(opt.ort);
  const vorbereitet = await vorbereiten(blob, name);
  const bearbeitung = {
    bearbeitetAus: quelle.id,
    bearbeitetIm: ziel.art === 'chat' ? ziel.chatId : undefined,
  };
  const verschluesselt = Boolean((quelle as { e2eVerschluesselt?: boolean }).e2eVerschluesselt);
  const e2e = await import('../../lib/e2e/dateiTausch.js');

  let anhang: AttachmentDto | null = null;
  if (ziel.art === 'sammlung') {
    // Verschlüsselte Sammlung: dort verschlüsselt ablegen (Päckchen inklusive).
    anhang = await e2e.inSammlungHochladen(ziel.sammlungId, vorbereitet, name, bearbeitung);
  }
  if (!anhang) {
    anhang = verschluesselt
      ? await e2e.eigenVerschluesseltHochladen(vorbereitet, bearbeitung)
      : await uploadBlob(vorbereitet, { bearbeitung });
    if (ziel.art === 'sammlung') {
      // Eine verschlüsselte Fassung in einer offenen Sammlung: Die Päckchen
      // für die Sammlung legt der Hintergrund nach (`sammlungPflegen`).
      await api.collections.addItem(ziel.sammlungId, {
        attachmentId: anhang.id,
        title: verschluesselt ? undefined : name,
      });
    }
  }
  if (!opt.leise) toast(ablageSatz(ziel), 'success');
  return { anhang, ziel };
}

/**
 * Vor dem Öffnen eines Editors: Darf ich daraus eine Fassung machen? Gibt den
 * Grund zurück, wenn nicht (Weitergabe-Sperre der Besitzerin). Bei einem
 * Netzfehler offen lassen – der Server prüft beim Speichern ohnehin.
 */
export async function bearbeitenVerwehrt(anhang: AttachmentDto): Promise<string | null> {
  try {
    const auskunft = await api.media.bearbeitung(anhang.id);
    return auskunft.darfBearbeiten
      ? null
      : (auskunft.grund ?? tr('Diese Datei darfst du nicht bearbeiten'));
  } catch {
    return null;
  }
}

/** „Im Chat teilen“: als Nachricht – verschlüsselt, wo der Chat es ist. */
export async function imChatTeilen(anhangId: string, chatId: string): Promise<void> {
  await api.media.teilen([anhangId], chatId);
  toast(tr('Im Chat geteilt.'), 'success');
}

async function vorbereiten(blob: Blob, name: string) {
  const typ = blob.type || 'application/octet-stream';
  if (typ.startsWith('video/')) {
    const video = await videoPreview(blob);
    return {
      kind: 'video' as const,
      mime: typ,
      fileName: name,
      blob,
      width: video?.width,
      height: video?.height,
      durationMs: video?.durationMs,
      previewDataUrl: video?.previewDataUrl,
    };
  }
  // `MAX_KANTE`: Was der Editor ausgibt, geht in seiner vollen Kante weiter.
  const bild = await prepareImage(blob, MAX_KANTE, true);
  // Ein GIF bleibt ein GIF – neu kodiert stünde es still.
  const gif = typ === 'image/gif';
  return {
    kind: 'image' as const,
    mime: gif ? typ : bild.mime,
    fileName: name,
    blob: gif ? blob : bild.blob,
    width: bild.width,
    height: bild.height,
    previewDataUrl: bild.previewDataUrl,
  };
}
