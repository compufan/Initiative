import { useMemo, useState } from 'react';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { conversationLabel } from '../calendar/helpers.js';
import type { AboDto } from './kalenderAboApi.js';
import { ebeneUmschalten } from './useKalenderAbos.js';
import './kalenderAbos.css';
import { tr } from '../../lib/sprache.js';

/**
 * Die abonnierten Kalender als Ebenen über dem Kalender: antippen blendet
 * eine Ebene für mich aus oder wieder ein. Ohne Abos erscheint nichts.
 */
export function AboEbenen({ ebenen }: { ebenen: AboDto[] }) {
  const myId = useMyId();
  const chats = useChat((s) => s.conversations);
  const [busy, setBusy] = useState<string | null>(null);
  const namen = useMemo(
    () => new Map(chats.map((c) => [c.id, conversationLabel(c, myId) ?? tr('Gruppe')])),
    [chats, myId],
  );
  if (ebenen.length === 0) return null;
  const mehrereGruppen = new Set(ebenen.map((e) => e.conversationId)).size > 1;

  async function umschalten(abo: AboDto) {
    setBusy(abo.id);
    try {
      await ebeneUmschalten(abo, !abo.ausgeblendet);
    } catch {
      toast(tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="abo-ebenen" role="group" aria-label={tr('Abonnierte Kalender')}>
      {ebenen.map((abo) => (
        <button
          key={abo.id}
          type="button"
          className="abo-ebene"
          aria-pressed={!abo.ausgeblendet}
          disabled={busy === abo.id}
          title={
            abo.ausgeblendet
              ? tr('Für mich ausgeblendet – antippen zum Einblenden')
              : tr('Antippen zum Ausblenden')
          }
          onClick={() => void umschalten(abo)}
        >
          <span className="abo-punkt" style={{ background: abo.farbe }} aria-hidden="true" />
          {abo.name}
          {mehrereGruppen && <span className="muted"> · {namen.get(abo.conversationId)}</span>}
        </button>
      ))}
    </div>
  );
}
