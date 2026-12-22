import type { MessageDto } from '@initiative/shared';
import { api, ApiError } from '../api.js';

/**
 * Weiterleiten mit Verschlüsselung: Der Server kann Verschlüsseltes weder
 * lesen noch für einen anderen Chat neu verschlüsseln (`409
 * e2e_weiterleiten`). Dann schickt das Gerät den Text als neue Nachricht in
 * jeden Ziel-Chat – `api.messages.send` verschlüsselt sie dort, wenn nötig.
 */
export async function weiterleitenMitE2e(
  nachricht: MessageDto,
  eingabe: { conversationIds: string[]; herkunft: boolean; clientId: string },
): Promise<{ items: MessageDto[] }> {
  try {
    return await api.messages.weiterleiten(nachricht.id, eingabe);
  } catch (fehler) {
    if (!(fehler instanceof ApiError) || fehler.code !== 'e2e_weiterleiten') throw fehler;
  }
  if (nachricht.attachments.length > 0 || !nachricht.body) {
    throw new Error(
      'Dateien aus oder in verschlüsselte Chats lassen sich noch nicht weiterleiten – bitte speichern und neu senden.',
    );
  }
  const items: MessageDto[] = [];
  for (const [i, ziel] of eingabe.conversationIds.entries()) {
    items.push(
      await api.messages.send(ziel, {
        type: 'text',
        body: nachricht.body,
        clientId: `${eingabe.clientId.slice(0, 30)}${i}`,
      }),
    );
  }
  return { items };
}
