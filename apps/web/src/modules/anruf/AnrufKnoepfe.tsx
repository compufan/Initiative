import type { ConversationDto } from '@initiative/shared';
import { counterpartOf } from '../messenger/helpers.js';
import { anrufen, useAnruf } from './anruf.js';
import { useGruppenanruf } from '../gruppenanruf/gruppenanruf.js';
import { istBelegt } from './klingelZustand.js';
import { GruppenanrufKnopf } from '../gruppenanruf/GruppenanrufKnopf.js';
import { tr } from '../../lib/sprache.js';

/**
 * „Anrufen“ und „Videoanruf“ im Kopf eines Direktchats.
 *
 * Nur im Direktchat; in Gruppen stehen hier die Knöpfe des Gruppenanrufs
 * (über einen Medienserver, `modules/gruppenanruf`). Ohne WebRTC im Browser
 * fehlen die Knöpfe ganz, statt auf einen Fehler zu führen.
 */
export function AnrufKnoepfe({
  conversation,
  myId,
}: {
  conversation: ConversationDto;
  myId: string;
}) {
  const imAnruf = useAnruf((zustand) => istBelegt(zustand));
  const inKonferenz = useGruppenanruf((s) => s.phase !== 'ruhe' && s.phase !== 'vorbei');
  const belegt = imAnruf || inKonferenz;
  if (conversation.type !== 'direct') return <GruppenanrufKnopf conversation={conversation} />;
  if (typeof RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia)
    return null;
  const gegenueber = counterpartOf(conversation, myId);
  if (!gegenueber) return null;
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Anrufen')}
        data-tipp={tr('Anrufen')}
        title={tr('Anrufen')}
        disabled={belegt}
        onClick={() => void anrufen(conversation.id, gegenueber.userId, false)}
      >
        <span aria-hidden="true">📞</span>
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Videoanruf')}
        data-tipp={tr('Videoanruf')}
        title={tr('Videoanruf')}
        disabled={belegt}
        onClick={() => void anrufen(conversation.id, gegenueber.userId, true)}
      >
        <span aria-hidden="true">🎥</span>
      </button>
    </>
  );
}
