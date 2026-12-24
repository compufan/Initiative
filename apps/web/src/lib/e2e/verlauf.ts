import type { BearbeitungsverlaufDto, MessageDto } from '@initiative/shared';
import { ABSENDER_WARNUNG, absenderPruefen, warnen } from './absender.js';
import { entschluesselnInhalt, type E2eNutzlast } from './chats.js';
import { tr } from '../sprache.js';

/** So beginnt ein verschlüsselter Eintrag im Bearbeitungsverlauf (Server: `VERLAUF_VORSATZ`). */
const VORSATZ = '\u0001e2e:';

/** Frühere Fassungen einer verschlüsselten Nachricht auf dem Gerät öffnen. */
export async function verlaufOeffnen(
  message: Pick<
    MessageDto,
    'id' | 'conversationId' | 'senderId' | 'clientId' | 'createdAt' | 'body' | 'metadata'
  >,
  dto: BearbeitungsverlaufDto,
): Promise<BearbeitungsverlaufDto> {
  if (!('e2e' in (message.metadata ?? {}))) return dto;
  const items = await Promise.all(
    dto.items.map(async (f) => {
      if (!f.body?.startsWith(VORSATZ)) return f;
      try {
        const nutzlast = JSON.parse(f.body.slice(VORSATZ.length)) as E2eNutzlast;
        const [inhalt, ab] = await Promise.all([
          entschluesselnInhalt(message.conversationId, message.senderId ?? '', nutzlast),
          // Auch frühere Fassungen tragen die Unterschrift (dieselbe Kennung).
          absenderPruefen({ ...message, metadata: { ...message.metadata, e2e: nutzlast } }).catch(
            () => ({ status: 'unbekannt' as const }),
          ),
        ]);
        if (!inhalt) return { ...f, body: tr('🔒 (nicht lesbar)') };
        const text = inhalt.body ?? null;
        return {
          ...f,
          body: warnen(ab.status) ? `⚠️ ${ABSENDER_WARNUNG}: ${text ?? ''}` : text,
        };
      } catch {
        return { ...f, body: tr('🔒 (nicht lesbar)') };
      }
    }),
  );
  return { ...dto, items, aktuell: { ...dto.aktuell, body: message.body } };
}
