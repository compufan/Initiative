import type { ConversationDto } from '@initiative/shared';
import { ABSENDER_WARNUNG, warnen } from '../../lib/e2e/absender.js';
import { senderName } from './helpers.js';
import '../../lib/e2e/e2e.css';

/**
 * Unterschrift einer verschlüsselten Nachricht (Stufe 6, `lib/e2e/absender.ts`):
 * 🔏 bestätigt, 🔏 mit Bot-Hinweis, oder eine deutliche Warnung. Ältere
 * Nachrichten ohne Unterschrift zeigen nichts.
 */
export function AbsenderMarke({
  metadata: meta,
  conversation,
}: {
  metadata: object | undefined;
  conversation: ConversationDto | null;
}) {
  const metadata = meta as Record<string, unknown> | undefined;
  const status = metadata?.e2eAbsender;
  if (warnen(status)) {
    return (
      <span
        className="msg-absender msg-absender-warnung"
        data-absender={String(status)}
        title={
          status === 'fehlt'
            ? 'Ohne Unterschrift, obwohl dieser Absender sonst unterschreibt – die Nachricht kann von jemand anderem im Chat stammen.'
            : 'Die Unterschrift passt nicht zum angezeigten Absender – die Nachricht kann von jemand anderem stammen. Mitgeschickte Dateien werden nicht geöffnet.'
        }
      >
        ⚠️ {ABSENDER_WARNUNG}
      </span>
    );
  }
  if (status === 'bestaetigt') {
    return (
      <span
        className="msg-absender msg-absender-ok"
        data-absender="bestaetigt"
        role="img"
        aria-label="Absender bestätigt"
        title="Verschlüsselt und unterschrieben – Absender bestätigt"
      >
        🔏
      </span>
    );
  }
  if (status === 'bot') {
    const bot = metadata?.e2eAbsenderBot as
      { name: string; erstellerId: string | null } | undefined;
    const ersteller = bot?.erstellerId ? senderName(conversation, bot.erstellerId) : null;
    const text = `Unterschrieben vom Bot „${bot?.name ?? 'Bot'}“${ersteller ? ` (eingerichtet von ${ersteller})` : ''} – nicht von einem Menschen`;
    return (
      <span
        className="msg-absender msg-absender-bot"
        data-absender="bot"
        role="img"
        aria-label={text}
        title={text}
      >
        🤖🔏
      </span>
    );
  }
  return null;
}
