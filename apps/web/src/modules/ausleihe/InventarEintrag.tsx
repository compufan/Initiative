import { useState } from 'react';
import { useMyId } from '../../state/session.js';
import { InventarSheet } from './InventarSheet.js';
import { zaehlen } from './logik.js';
import { useInventar } from './useInventar.js';
import { tr } from '../../lib/sprache.js';

/** Der Eintrag in der Chat-Info: kurz, was unterwegs und überfällig ist. */
export function InventarEintrag({ conversationId }: { conversationId: string }) {
  const myId = useMyId();
  const [offen, setOffen] = useState(false);
  const { liste } = useInventar(conversationId);
  const z = zaehlen(liste, myId);
  const teile = [
    z.ausgeliehen > 0 && tr('{ausgeliehen} ausgeliehen', { ausgeliehen: z.ausgeliehen }),
    z.meine > 0 && tr('{meine} bei dir', { meine: z.meine }),
    z.ueberfaellig > 0 && tr('{ueberfaellig} überfällig', { ueberfaellig: z.ueberfaellig }),
    z.anfragen > 0 && tr('{anfragen} warten auf dich', { anfragen: z.anfragen }),
  ].filter(Boolean);
  return (
    <section className="stack">
      <button type="button" className="btn btn-block" onClick={() => setOffen(true)}>
        {tr('📦 Ausleihe & Inventar')}
        {teile.length > 0 && <span className="muted"> · {teile.join(' · ')}</span>}
      </button>
      <InventarSheet open={offen} conversationId={conversationId} onClose={() => setOffen(false)} />
    </section>
  );
}
