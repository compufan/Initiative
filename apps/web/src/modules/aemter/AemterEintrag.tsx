import { useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { AemterSheet } from './AemterSheet.js';
import { useAemter } from './useAemter.js';
import { tr } from '../../lib/sprache.js';

/** Der Eintrag in der Chat-Info einer Gruppe: wie viele Ämter vergeben sind. */
export function AemterEintrag({ chat }: { chat: ConversationDto }) {
  const [offen, setOffen] = useState(false);
  const { aemter } = useAemter(chat.id);
  const vergeben = aemter.filter((a) => a.inhaber.length > 0).length;
  return (
    <section className="stack">
      <button type="button" className="btn btn-block" onClick={() => setOffen(true)}>
        {tr('🎖️ Ämter')}
        {aemter.length > 0 && (
          <span className="muted">
            {' '}
            {aemter.length === 1
              ? vergeben < aemter.length
                ? tr('· 1 Amt, {anzahl} frei', { anzahl: aemter.length - vergeben })
                : tr('· 1 Amt')
              : vergeben < aemter.length
                ? tr('· {anzahl} Ämter, {anzahl2} frei', {
                    anzahl: aemter.length,
                    anzahl2: aemter.length - vergeben,
                  })
                : tr('· {anzahl} Ämter', { anzahl: aemter.length })}
          </span>
        )}
      </button>
      <AemterSheet open={offen} chat={chat} onClose={() => setOffen(false)} />
    </section>
  );
}
