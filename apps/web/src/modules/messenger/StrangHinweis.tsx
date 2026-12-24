import type { ConversationDto } from '@initiative/shared';

import { Avatar } from '../../components/Avatar.js';
import { strangZeile } from '../../lib/straenge.js';
import type { ChatMessage } from '../../state/chat.js';
import { memberName } from './helpers.js';
import { mitgliedIn } from './profilAnzeige.js';
import { useStrangStaende } from './strangStand.js';
import './strang.css';
import { tr } from '../../lib/sprache.js';

/**
 * Unter einer Nachricht im Verlauf: „💬 5 Antworten · zuletzt 14:03“ mit den
 * zuletzt Antwortenden – ein Tipp öffnet den Strang. Eine Antwort, die auch
 * im Chat steht, verweist auf ihren Strang.
 */
export function StrangHinweis({
  message,
  conversation,
  mine,
  onOeffnen,
}: {
  message: ChatMessage;
  conversation: ConversationDto | null;
  mine: boolean;
  onOeffnen: (wurzelId: string) => void;
}) {
  const wurzelId = message.strangId ?? message.id;
  const ungelesen = useStrangStaende(
    (state) => state.staende[message.conversationId]?.[wurzelId]?.ungelesen ?? 0,
  );
  const strang = message.strang;
  const klasse = `strang-hinweis${mine ? ' strang-hinweis-mine' : ''}`;

  if (message.strangId) {
    return (
      <div className={klasse}>
        <button
          type="button"
          className="strang-knopf strang-knopf-klein"
          onClick={() => onOeffnen(message.strangId!)}
        >
          {tr('↳ Antwort im Strang')}
        </button>
      </div>
    );
  }
  if (!strang || strang.antworten <= 0 || message.deletedAt) return null;
  return (
    <div className={klasse}>
      <button
        type="button"
        className="strang-knopf"
        data-testid="strang-oeffnen"
        onClick={() => onOeffnen(message.id)}
        aria-label={
          ungelesen > 0
            ? tr('Strang öffnen: {strangZeile}, {ungelesen} ungelesen', {
                strangZeile: strangZeile(strang),
                ungelesen,
              })
            : tr('Strang öffnen: {strangZeile}', { strangZeile: strangZeile(strang) })
        }
      >
        <span className="strang-avatare" aria-hidden="true">
          {strang.teilnehmer.map((id) => {
            const mitglied = mitgliedIn(conversation, id);
            return (
              <Avatar
                key={id}
                id={id}
                name={mitglied ? memberName(mitglied) : '?'}
                url={mitglied?.user.avatarUrl ?? null}
                size={18}
              />
            );
          })}
        </span>
        <span>💬 {strangZeile(strang)}</span>
        {ungelesen > 0 && <span className="chat-badge strang-badge">{ungelesen}</span>}
      </button>
    </div>
  );
}
