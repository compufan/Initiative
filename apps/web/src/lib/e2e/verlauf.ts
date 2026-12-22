import type { BearbeitungsverlaufDto, MessageDto } from '@initiative/shared';
import { entschluesselnInhalt, type E2eNutzlast } from './chats.js';

/** So beginnt ein verschlüsselter Eintrag im Bearbeitungsverlauf (Server: `VERLAUF_VORSATZ`). */
const VORSATZ = '\u0001e2e:';

/** Frühere Fassungen einer verschlüsselten Nachricht auf dem Gerät öffnen. */
export async function verlaufOeffnen(
  message: Pick<MessageDto, 'conversationId' | 'senderId' | 'body' | 'metadata'>,
  dto: BearbeitungsverlaufDto,
): Promise<BearbeitungsverlaufDto> {
  if (!('e2e' in (message.metadata ?? {}))) return dto;
  const items = await Promise.all(
    dto.items.map(async (f) => {
      if (!f.body?.startsWith(VORSATZ)) return f;
      try {
        const nutzlast = JSON.parse(f.body.slice(VORSATZ.length)) as E2eNutzlast;
        const inhalt = await entschluesselnInhalt(
          message.conversationId,
          message.senderId ?? '',
          nutzlast,
        );
        return { ...f, body: inhalt ? (inhalt.body ?? null) : '🔒 (nicht lesbar)' };
      } catch {
        return { ...f, body: '🔒 (nicht lesbar)' };
      }
    }),
  );
  return { ...dto, items, aktuell: { ...dto.aktuell, body: message.body } };
}
