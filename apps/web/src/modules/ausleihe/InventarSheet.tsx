import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sheet } from '../../components/Sheet.js';
import { GegenstandFormular } from './GegenstandFormular.js';
import { InventarListe } from './InventarListe.js';
import { useInventar } from './useInventar.js';

/** „Ausleihe & Inventar“ eines Chats – aus der Chat-Info und über „＋“. */
export function InventarSheet({
  open,
  conversationId,
  onClose,
}: {
  open: boolean;
  conversationId: string;
  onClose: () => void;
}) {
  const [neu, setNeu] = useState(false);
  const navigate = useNavigate();
  const l = useInventar(open ? conversationId : null);
  return (
    <Sheet open={open} onClose={onClose} title="Ausleihe & Inventar">
      <button type="button" className="btn btn-block" onClick={() => setNeu(true)}>
        ＋ Gegenstand eintragen
      </button>
      <InventarListe
        {...l}
        leer="Noch nichts eingetragen – etwa Beamer, Bierbänke oder den Schlüssel."
      />
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        onClick={() => {
          onClose();
          navigate('/ausleihe');
        }}
      >
        Was ich habe – über alle Chats
      </button>
      {neu && (
        <GegenstandFormular
          conversationId={conversationId}
          onClose={() => setNeu(false)}
          onGespeichert={l.setzen}
        />
      )}
    </Sheet>
  );
}
