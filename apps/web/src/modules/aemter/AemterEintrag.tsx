import { useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { AemterSheet } from './AemterSheet.js';
import { useAemter } from './useAemter.js';

/** Der Eintrag in der Chat-Info einer Gruppe: wie viele Ämter vergeben sind. */
export function AemterEintrag({ chat }: { chat: ConversationDto }) {
  const [offen, setOffen] = useState(false);
  const { aemter } = useAemter(chat.id);
  const vergeben = aemter.filter((a) => a.inhaber.length > 0).length;
  return (
    <section className="stack">
      <button type="button" className="btn btn-block" onClick={() => setOffen(true)}>
        🎖️ Ämter
        {aemter.length > 0 && (
          <span className="muted">
            {' '}
            · {aemter.length === 1 ? '1 Amt' : `${aemter.length} Ämter`}
            {vergeben < aemter.length ? `, ${aemter.length - vergeben} frei` : ''}
          </span>
        )}
      </button>
      <AemterSheet open={offen} chat={chat} onClose={() => setOffen(false)} />
    </section>
  );
}
