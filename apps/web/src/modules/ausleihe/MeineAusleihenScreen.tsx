import { useCallback, useEffect, useMemo, useState } from 'react';
import { Screen } from '../../components/Screen.js';
import { realtime } from '../../lib/realtime.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { conversationTitle } from '../messenger/helpers.js';
import { InventarListe } from './InventarListe.js';
import { ausleiheApi } from './ausleiheApi.js';
import type { GegenstandDto } from './typen.js';
import { tr } from '../../lib/sprache.js';

/** „Was habe ich“ über alle Chats – Ausleihen, Reservierungen, Anfragen. */
export function MeineAusleihenScreen() {
  const myId = useMyId();
  const conversations = useChat((s) => s.conversations);
  const chatNamen = useMemo(
    () => Object.fromEntries(conversations.map((c) => [c.id, conversationTitle(c, myId)])),
    [conversations, myId],
  );
  const [liste, setListe] = useState<GegenstandDto[]>([]);
  const [laedt, setLaedt] = useState(true);
  const [fehler, setFehler] = useState(false);
  const neuLaden = useCallback(() => {
    setLaedt(true);
    ausleiheApi
      .meine()
      .then(({ items }) => {
        setListe(items);
        setFehler(false);
      })
      .catch(() => setFehler(true))
      .finally(() => setLaedt(false));
  }, []);
  useEffect(() => {
    neuLaden();
    return realtime.on('inventar.updated', () => neuLaden());
  }, [neuLaden]);
  useEffect(() => realtime.nachVerbindung(neuLaden), [neuLaden]);

  return (
    <Screen title={tr('Meine Ausleihen')} back="/chats">
      <InventarListe
        liste={liste}
        laedt={laedt}
        fehler={fehler}
        neuLaden={neuLaden}
        chatNamen={chatNamen}
        anfang="meine"
        leer={tr('Du hast gerade nichts ausgeliehen.')}
      />
    </Screen>
  );
}
