import { create } from 'zustand';
import type { MessageDto, StrangStandDto } from '@initiative/shared';

import { realtime } from '../../lib/realtime.js';
import { strangApi } from '../../lib/straenge.js';
import { useSession } from '../../state/session.js';
import { useChat } from '../../state/chat.js';

/**
 * Mein Stand je Strang (folge ich, wie viel ist ungelesen) – für den Punkt an
 * der Wurzel im Verlauf. Der Server meldet Änderungen an meine Geräte
 * (`strang.stand`); neue Antworten zählt die App selbst mit, solange der
 * Strang nicht offen ist.
 */
interface StrangStaende {
  staende: Record<string, Record<string, StrangStandDto>>;
  /** Der gerade offene Strang: dort zählt nichts hoch. */
  offen: string | null;
  laden: (conversationId: string) => Promise<void>;
  setzen: (conversationId: string, stand: StrangStandDto) => void;
  oeffnen: (wurzelId: string | null) => void;
}

export const useStrangStaende = create<StrangStaende>((set) => ({
  staende: {},
  offen: null,
  async laden(conversationId) {
    verdrahten();
    try {
      const { items } = await strangApi.meine(conversationId);
      set((state) => ({
        staende: {
          ...state.staende,
          [conversationId]: Object.fromEntries(items.map((stand) => [stand.wurzelId, stand])),
        },
      }));
    } catch {
      /* offline – die Punkte bleiben, wie sie waren */
    }
  },
  setzen(conversationId, stand) {
    set((state) => ({
      staende: {
        ...state.staende,
        [conversationId]: { ...state.staende[conversationId], [stand.wurzelId]: stand },
      },
    }));
  },
  oeffnen(wurzelId) {
    set({ offen: wurzelId });
  },
}));

/**
 * Was eine neue Antwort an meinem Stand ändert (rein, für Tests): Folge ich,
 * zählt sie; erwähnt sie mich oder ist die Wurzel von mir, folge ich jetzt
 * (wie der Server es auch einträgt).
 */
export function standNachAntwort(
  bisher: StrangStandDto | undefined,
  antwort: Pick<MessageDto, 'strangId' | 'senderId' | 'metadata' | 'createdAt' | 'deletedAt'>,
  ich: string,
  wurzelVonMir: boolean,
  offen: boolean,
): StrangStandDto | undefined {
  const wurzelId = antwort.strangId;
  if (!wurzelId || antwort.senderId === ich || antwort.deletedAt) return bisher;
  const erwaehnt =
    antwort.metadata?.mentionsAlle === true || (antwort.metadata?.mentions ?? []).includes(ich);
  const folgt = bisher ? bisher.folgt : erwaehnt || wurzelVonMir;
  if (!folgt && !bisher) return undefined;
  return {
    wurzelId,
    folgt,
    ungelesen: folgt && !offen ? (bisher?.ungelesen ?? 0) + 1 : (bisher?.ungelesen ?? 0),
    zuletztAt: antwort.createdAt,
  };
}

let verdrahtet = false;

function verdrahten(): void {
  if (verdrahtet) return;
  verdrahtet = true;
  realtime.on('strang.stand', ({ conversationId, stand }) =>
    useStrangStaende.getState().setzen(conversationId, stand),
  );
  realtime.on('message.new', ({ message }) => {
    if (!message.strangId) return;
    const ich = useSession.getState().user?.id;
    if (!ich) return;
    const { staende, offen, setzen } = useStrangStaende.getState();
    const bisher = staende[message.conversationId]?.[message.strangId];
    const wurzel = (useChat.getState().messages[message.conversationId] ?? []).find(
      (item) => item.id === message.strangId,
    );
    const neu = standNachAntwort(
      bisher,
      message,
      ich,
      wurzel?.senderId === ich,
      offen === message.strangId,
    );
    if (neu && neu !== bisher) setzen(message.conversationId, neu);
  });
}
