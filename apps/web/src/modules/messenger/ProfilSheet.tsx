import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { verwaltung } from '../../lib/verwaltungApi.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { MitgliedSheet } from './GruppenVerwaltung.js';

/**
 * Profil einer Person aus Sicht eines Chats: Tippen auf ein Profilbild (in
 * der Chatliste, im Chatkopf, an einer Nachricht) öffnet es. Was darin steht,
 * hat der Server schon nach der Privatsphäre der Person gefiltert.
 */
interface ProfilZiel {
  chatId: string;
  userId: string;
}

const useProfilZiel = create<{ ziel: ProfilZiel | null }>(() => ({ ziel: null }));

export function profilOeffnen(chatId: string, userId: string) {
  useProfilZiel.setState({ ziel: { chatId, userId } });
}

function schliessen() {
  useProfilZiel.setState({ ziel: null });
}

/** Einmal in der App eingehängt; zeigt das Profilblatt, wenn eines offen ist. */
export function ProfilHost() {
  const ziel = useProfilZiel((state) => state.ziel);
  const myId = useMyId();
  const chat = useChat((state) =>
    ziel ? state.conversations.find((c) => c.id === ziel.chatId) : undefined,
  );
  const [gesperrt, setGesperrt] = useState(false);
  const userId = ziel?.userId;

  useEffect(() => {
    setGesperrt(false);
    if (!userId || userId === myId) return;
    let weg = false;
    verwaltung.sperren
      .liste()
      .then(({ items }) => {
        if (!weg) setGesperrt(items.some((person) => person.id === userId));
      })
      .catch(() => {
        // Ohne Liste zeigt der Knopf „Blockieren“ – der Server weiss es besser.
      });
    return () => {
      weg = true;
    };
  }, [userId, myId]);

  const mitglied = chat?.members.find((m) => m.userId === userId);
  if (!ziel || !chat || !mitglied) return null;
  return (
    <MitgliedSheet
      chat={chat}
      mitglied={mitglied}
      myId={myId}
      gesperrt={gesperrt}
      onSperreGeaendert={setGesperrt}
      onClose={schliessen}
    />
  );
}
