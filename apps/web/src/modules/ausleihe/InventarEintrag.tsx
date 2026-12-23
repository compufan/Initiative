import { useState } from 'react';
import { useMyId } from '../../state/session.js';
import { InventarSheet } from './InventarSheet.js';
import { zaehlen } from './logik.js';
import { useInventar } from './useInventar.js';

/** Der Eintrag in der Chat-Info: kurz, was unterwegs und überfällig ist. */
export function InventarEintrag({ conversationId }: { conversationId: string }) {
  const myId = useMyId();
  const [offen, setOffen] = useState(false);
  const { liste } = useInventar(conversationId);
  const z = zaehlen(liste, myId);
  const teile = [
    z.ausgeliehen > 0 && `${z.ausgeliehen} ausgeliehen`,
    z.meine > 0 && `${z.meine} bei dir`,
    z.ueberfaellig > 0 && `${z.ueberfaellig} überfällig`,
    z.anfragen > 0 && `${z.anfragen} warten auf dich`,
  ].filter(Boolean);
  return (
    <section className="stack">
      <button type="button" className="btn btn-block" onClick={() => setOffen(true)}>
        📦 Ausleihe & Inventar
        {teile.length > 0 && <span className="muted"> · {teile.join(' · ')}</span>}
      </button>
      <InventarSheet open={offen} conversationId={conversationId} onClose={() => setOffen(false)} />
    </section>
  );
}
