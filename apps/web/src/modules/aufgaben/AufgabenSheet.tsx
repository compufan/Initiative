import { useCallback, useState } from 'react';
import type { AufgabeDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { AufgabeSheet } from './AufgabeSheet.js';
import { AufgabenListe } from './AufgabenListe.js';
import { aufgabenApi } from './aufgabenApi.js';
import { useAufgabenListe } from './useAufgaben.js';
import { tr } from '../../lib/sprache.js';

/** „Aufgaben“ in der Chat-Info: alle Aufgaben dieses Chats. */
export function AufgabenSheet({
  open,
  conversationId,
  onClose,
}: {
  open: boolean;
  conversationId: string;
  onClose: () => void;
}) {
  const [neu, setNeu] = useState(false);
  const laden = useCallback(() => aufgabenApi.imChat(conversationId), [conversationId]);
  const passt = useCallback(
    (a: AufgabeDto) => a.conversationId === conversationId,
    [conversationId],
  );
  const l = useAufgabenListe(open ? laden : null, passt);
  return (
    <Sheet open={open} onClose={onClose} title={tr('Aufgaben')}>
      <button type="button" className="btn btn-block" onClick={() => setNeu(true)}>
        {tr('＋ Neue Aufgabe')}
      </button>
      <AufgabenListe {...l} leer={tr('Hier gibt es nichts zu tun.')} />
      {neu && (
        <AufgabeSheet
          conversationId={conversationId}
          onClose={() => setNeu(false)}
          onSaved={l.setzen}
        />
      )}
    </Sheet>
  );
}
