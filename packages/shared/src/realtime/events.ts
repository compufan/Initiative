import type { ConversationDto } from '../schemas/conversation.js';
import type { MessageDto, ReactionDto } from '../schemas/message.js';
import type { ExpenseDto } from '../schemas/expense.js';
import type { PollDto } from '../schemas/poll.js';
import type { CalendarEventDto } from '../schemas/calendar.js';
import type { GameSessionDto } from '../schemas/game.js';
import type { AufgabeDto } from '../schemas/aufgabe.js';
import type { UserDto } from '../schemas/user.js';
import type { EntwurfDto, StrangStandDto, TippArt } from '../schemas/message.js';
import type { AnrufClientEreignis, AnrufServerEreignis } from '../schemas/anruf.js';
import type { GruppenanrufServerEreignis } from '../schemas/gruppenanruf.js';

/**
 * Realtime protocol.
 *
 * Both directions use the same envelope so future modules can add their own
 * event types without touching the transport: unknown `type` values are ignored
 * by older clients instead of breaking the connection.
 */
export interface RealtimeEnvelope<T = unknown> {
  v: number;
  /** Monotonic id per connection, used to correlate acks. */
  id?: string;
  type: string;
  ts: string;
  payload: T;
}

export type ServerEvent =
  | { type: 'hello'; payload: { userId: string; connectionId: string; serverTime: string } }
  | { type: 'pong'; payload: { ts: string } }
  | { type: 'message.new'; payload: { message: MessageDto } }
  | { type: 'message.updated'; payload: { message: MessageDto } }
  | {
      type: 'message.deleted';
      payload: {
        conversationId: string;
        messageId: string;
        /** Fremd gelöscht: Die Nachricht bleibt als Platzhalter mit dem Namen stehen. */
        geloeschtVon?: string;
        geloeschtRolle?: 'owner' | 'admin';
      };
    }
  | {
      type: 'message.reactions';
      payload: { conversationId: string; messageId: string; reactions: ReactionDto[] };
    }
  | { type: 'conversation.updated'; payload: { conversation: ConversationDto } }
  | { type: 'conversation.removed'; payload: { conversationId: string } }
  | {
      type: 'read.updated';
      payload: { conversationId: string; userId: string; lastReadMessageId: string };
    }
  | {
      type: 'typing';
      payload: {
        conversationId: string;
        userId: string;
        until: string;
        /** `audio`: nimmt eine Sprachnachricht auf. Ältere Server senden nichts (= Text). */
        art?: TippArt;
      };
    }
  /** Ein Gerät dieses Mitglieds hat den Chat bis hierhin empfangen. */
  | {
      type: 'delivery.updated';
      payload: { conversationId: string; userId: string; deliveredMessageId: string };
    }
  /** Eigene Sternchen – an die eigenen anderen Geräte. */
  | {
      type: 'star.updated';
      payload: { conversationId: string; messageId: string; starred: boolean };
    }
  /**
   * Neue Beitrittsanfrage (Einladungslink mit Freigabe) – an die Admins des
   * Chats. Ohne Inhalt: Die Liste holt der Client selbst.
   */
  | { type: 'beitritt.anfrage'; payload: { conversationId: string } }
  /** Eigener Entwurf eines Chats – an die eigenen anderen Geräte. */
  | { type: 'draft.updated'; payload: { draft: EntwurfDto } }
  | { type: 'presence'; payload: { userId: string; online: boolean; lastSeenAt: string | null } }
  | { type: 'poll.updated'; payload: { poll: PollDto } }
  | { type: 'event.updated'; payload: { event: CalendarEventDto } }
  | {
      type: 'event.deleted';
      payload: {
        eventId: string;
        conversationId: string | null;
        /**
         * `geloescht`: der Termin ist weg. `ausgeladen`: er besteht weiter, nur
         * nicht mehr für den Empfänger. Ältere Server senden nichts.
         */
        grund?: 'geloescht' | 'ausgeladen';
      };
    }
  | { type: 'game.updated'; payload: { session: GameSessionDto } }
  /** Ein Admin hat die Spiele dieser Instanz geändert – Katalog neu laden. */
  | { type: 'spiele.freigabe'; payload: { spiele: string[] } }
  /** Aufgaben: neuer Stand an alle Mitglieder des Chats. */
  | { type: 'aufgabe.updated'; payload: { aufgabe: AufgabeDto } }
  | { type: 'aufgabe.deleted'; payload: { aufgabeId: string; conversationId: string } }
  /** Mitfahrgelegenheiten eines Termins geändert – neu laden. */
  | { type: 'fahrten.updated'; payload: { eventId: string } }
  /** Dienstplan geändert (Dienste, Tausch, Pause) – die Apps laden nach. */
  | { type: 'dienstplan.updated'; payload: { dienstplanId: string; conversationId: string } }
  | { type: 'dienstplan.deleted'; payload: { dienstplanId: string; conversationId: string } }
  /** Inventar geändert (Gegenstand, Ausleihe, Rückgabe) – die Apps laden nach. */
  | { type: 'inventar.updated'; payload: { conversationId: string; gegenstandId: string } }
  /**
   * Eine Ausgabe hat sich geändert.
   *
   * Jeder bekommt seine **eigene** Fassung: Der Zustand einer Ausgabe hängt am
   * Betrachter (wer schuldet, sieht etwas anderes als wer ausgelegt hat), und
   * wer sie nicht sehen soll, bekommt gar nichts – sonst hätte die
   * Verbergen-Regel für Geschenke ein Loch, das niemand vermutet.
   */
  | { type: 'expense.updated'; payload: { expense: ExpenseDto } }
  | { type: 'expense.deleted'; payload: { expenseId: string } }
  /** Die Kasse eines Chats hat sich geändert – neu laden (`/kasse/{chat}`). */
  | { type: 'kasse.updated'; payload: { conversationId: string } }
  | { type: 'aemter.updated'; payload: { conversationId: string } }
  | { type: 'kalenderabos.updated'; payload: { conversationId: string | null } }
  /** Zwischen zwei Personen wurde abgerechnet. */
  | {
      type: 'expense.settled';
      payload: {
        byUserId: string;
        withUserId: string;
        /** Nur bei genau einer Währung gefüllt, sonst 0 – siehe `amounts`. */
        amountCents: number;
        currency?: string | null;
        /** Die Summen je Währung; Beträge verschiedener Währungen addiert niemand. */
        amounts?: { currency: string; amountCents: number }[];
        settled: boolean;
      };
    }
  /**
   * Ein Antrag auf den Verlauf hat sich geaendert – gestellt, beantwortet,
   * zurueckgezogen. Bewusst ohne Inhalt: Der Client holt die Liste selbst,
   * denn die Antwort haengt davon ab, wer fragt.
   */
  | { type: 'verlauf.antrag'; payload: { conversationId: string } }
  /**
   * Ein WhatsApp-Name eines Imports ist neu zugeordnet (oder wieder offen):
   * Seine Nachrichten zeigen jetzt `userId` – `null` heisst „nicht
   * zugeordnet“. `durch` hat es getan (bei „Das bin ich nicht“ die Person
   * selbst). `bestaetigt`: Die Person hat „Ja, das bin ich“ gesagt (dann ist
   * `userId` = `vorher` = `durch`); ändern kann es danach nur sie.
   */
  | {
      type: 'whatsapp.zuordnung';
      payload: {
        conversationId: string;
        importId: string;
        name: string;
        userId: string | null;
        vorher: string | null;
        durch: string;
        bestaetigt?: boolean;
      };
    }
  /** Die angehefteten Nachrichten eines Chats haben sich geändert – neu holen. */
  | { type: 'conversation.angeheftet'; payload: { conversationId: string } }
  /** Mein Stand in einem Antwortstrang (an meine Geräte): folgen, ungelesen. */
  | { type: 'strang.stand'; payload: { conversationId: string; stand: StrangStandDto } }
  /** Nur an die eigenen Geräte: die Liste „Geplant“ eines Chats hat sich geändert. */
  | { type: 'geplant.updated'; payload: { conversationId: string } }
  /** Die Bots eines Chats haben sich geändert (angelegt, pausiert, abgeschaltet) – neu holen. */
  | { type: 'bots.updated'; payload: { conversationId: string } }
  /** Eine Sitzung (Tagesordnung, Beschlüsse, Protokoll) hat sich geändert – neu holen. */
  | { type: 'meeting.updated'; payload: { meetingId: string; conversationId: string } }
  | { type: 'meeting.deleted'; payload: { meetingId: string; conversationId: string } }
  | { type: 'user.updated'; payload: { user: UserDto } }
  /** Payload too large for the broadcast bus – clients should refetch. */
  | {
      type: 'sync.hint';
      payload: {
        conversationId?: string;
        /** Bei einem zu grossen Termin-Rundruf: Welchen Termin es nachzuladen gilt. */
        eventId?: string;
        /**
         * Der `stand` der gekürzten Fassung. Wer diesen Stand (oder einen
         * höheren) schon kennt, muss nichts nachladen.
         */
        stand?: number;
        scope: string;
      };
    }
  | { type: 'error'; payload: { code: string; message: string } }
  /** 1:1-Anrufe (`schemas/anruf.ts`). */
  | AnrufServerEreignis
  /** Gruppenanrufe (`schemas/gruppenanruf.ts`). */
  | GruppenanrufServerEreignis;

export type ServerEventType = ServerEvent['type'];

export type ClientEvent =
  | { type: 'ping'; payload: Record<string, never> }
  | { type: 'typing'; payload: { conversationId: string; typing: boolean; art?: TippArt } }
  | { type: 'read'; payload: { conversationId: string; messageId: string } }
  /** Welchen Chat diese Leitung gerade vor Augen hat; `null`: keinen. */
  | { type: 'chat.sichtbar'; payload: { conversationId: string | null } }
  | { type: 'subscribe'; payload: { conversationIds: string[] } }
  | AnrufClientEreignis;

export type ClientEventType = ClientEvent['type'];

export function envelope<T>(type: string, payload: T, id?: string): RealtimeEnvelope<T> {
  return { v: 1, type, ts: new Date().toISOString(), payload, ...(id ? { id } : {}) };
}

export function parseEnvelope(raw: string): RealtimeEnvelope | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as RealtimeEnvelope).type === 'string'
    ) {
      return value as RealtimeEnvelope;
    }
  } catch {
    /* ignore malformed frames */
  }
  return null;
}

/** Typing indicators expire on their own so a dropped socket cannot pin them. */
export const TYPING_TTL_MS = 6000;
export const HEARTBEAT_INTERVAL_MS = 25_000;
