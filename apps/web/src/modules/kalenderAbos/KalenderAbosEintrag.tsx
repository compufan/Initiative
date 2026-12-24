import { useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { KalenderAbosSheet } from './KalenderAbosSheet.js';
import { tr } from '../../lib/sprache.js';

/** Der Eintrag in der Chat-Info einer Gruppe. */
export function KalenderAbosEintrag({ chat }: { chat: ConversationDto }) {
  const [offen, setOffen] = useState(false);
  return (
    <section className="stack">
      <button type="button" className="btn btn-block" onClick={() => setOffen(true)}>
        {tr('🗓️ Abonnierte Kalender')}
      </button>
      <KalenderAbosSheet open={offen} chat={chat} onClose={() => setOffen(false)} />
    </section>
  );
}
