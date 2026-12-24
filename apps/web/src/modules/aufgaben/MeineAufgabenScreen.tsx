import { useCallback, useMemo } from 'react';
import type { AufgabeDto } from '@initiative/shared';
import { Screen } from '../../components/Screen.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { conversationTitle } from '../messenger/helpers.js';
import { AufgabenListe } from './AufgabenListe.js';
import { aufgabenApi } from './aufgabenApi.js';
import { useAufgabenListe } from './useAufgaben.js';
import { tr } from '../../lib/sprache.js';

/** „Meine Aufgaben“: was mir zugewiesen ist, über alle Chats. */
export function MeineAufgabenScreen() {
  const myId = useMyId();
  const conversations = useChat((state) => state.conversations);
  const chatNamen = useMemo(
    () => Object.fromEntries(conversations.map((c) => [c.id, conversationTitle(c, myId)])),
    [conversations, myId],
  );
  const laden = useCallback(() => aufgabenApi.meine(), []);
  const passt = useCallback((a: AufgabeDto) => a.zustaendig.includes(myId), [myId]);
  const l = useAufgabenListe(laden, passt);
  return (
    <Screen title={tr('Meine Aufgaben')} back="/kalender">
      <AufgabenListe
        {...l}
        meineFilter={false}
        chatNamen={chatNamen}
        leer={tr('Dir ist gerade nichts zugewiesen.')}
      />
    </Screen>
  );
}
