import { useNamen } from '../../state/leute.js';
import { useMyId } from '../../state/session.js';
import type { MessageRendererProps } from '../types.js';
import { memberName } from './helpers.js';
import { fremdGeloeschtText } from './loeschRechte.js';
import { tr } from '../../lib/sprache.js';

/**
 * Platzhalter einer Nachricht, die jemand ANDERES für alle gelöscht hat –
 * ein Admin oder der Besitzer der Gruppe. Er sagt, wer es war; eine eigene
 * Löschung zeigt weiter nur „Diese Nachricht wurde gelöscht“.
 *
 * Für jeden Nachrichtentyp derselbe – die Karte (Umfrage, Termin, Bild …)
 * gibt es ja nicht mehr.
 */
export function FremdGeloeschtBubble({ message, isMine, conversation }: MessageRendererProps) {
  const myId = useMyId();
  const von = message.metadata?.geloeschtVon ?? null;
  const namen = useNamen([message.senderId, von]);
  const name = (id: string) => {
    const mitglied = conversation?.members.find((m) => m.userId === id);
    return mitglied ? memberName(mitglied) : namen(id);
  };
  const vonName = !von ? tr('jemandem') : von === myId ? tr('dir') : name(von);
  const absender = message.senderId
    ? message.senderId === myId
      ? null
      : name(message.senderId)
    : null;
  const text =
    message.senderId && message.senderId === myId
      ? fremdGeloeschtText(null, vonName, message.metadata?.geloeschtRolle).replace(
          tr('Eine Nachricht'),
          tr('Deine Nachricht'),
        )
      : fremdGeloeschtText(absender, vonName, message.metadata?.geloeschtRolle);
  return (
    <div
      className={`msg-bubble ${isMine ? 'msg-bubble-mine' : 'msg-bubble-theirs'} msg-bubble-deleted`}
      data-testid="fremd-geloescht"
    >
      <em>
        <span aria-hidden="true">🛡️ </span>
        {text}
      </em>
    </div>
  );
}
