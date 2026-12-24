import type { MessageDto, StrangDto, StrangStandDto } from '@initiative/shared';

import { request } from './api.js';
import { gebiet, tr } from './sprache.js';

/**
 * Antwortstränge in Gruppen: Eine Antwort mit `strangId` steht unter ihrer
 * Wurzel – ohne „Auch im Chat senden“ nur dort, nicht im Verlauf.
 *
 * Gesendet wird über denselben Weg wie jede Nachricht (Outbox, genau einmal,
 * Verschlüsselung samt Unterschrift); hier steht nur, was der Strang selbst
 * braucht.
 */

/** Eine Seite des Strangs: die Wurzel (wenn ich sie sehen darf) und Antworten. */
export interface StrangSeite {
  wurzel: MessageDto | null;
  wurzelId: string;
  conversationId: string;
  /** Älteste zuerst. */
  items: MessageDto[];
  nextCursor: string | null;
  folgt: boolean;
  ungelesen: number;
}

export const strangApi = {
  /** Wurzel und Antworten – auch über die Kennung einer Antwort. */
  lesen: (id: string, query: { before?: string; limit?: number } = {}) =>
    request<StrangSeite>('GET', `/messages/${id}/strang`, { query }),
  /** Bis hier gelesen (nur vorwärts). */
  gelesen: (wurzelId: string, messageId: string) =>
    request<StrangStandDto>('PUT', `/messages/${wurzelId}/strang/gelesen`, {
      body: { messageId },
    }),
  folgen: (wurzelId: string, folgen: boolean) =>
    request<StrangStandDto>('PUT', `/messages/${wurzelId}/strang/folgen`, { body: { folgen } }),
  /** Meine Stränge in einem Chat (wo ich geschrieben habe, erwähnt bin, folge). */
  meine: (conversationId: string) =>
    request<{ items: StrangStandDto[] }>('GET', `/conversations/${conversationId}/straenge`),
};

/** Gehört in den Hauptverlauf (alles außer „nur im Strang“). */
export function imVerlauf(message: Pick<MessageDto, 'nurImStrang'>): boolean {
  return message.nurImStrang !== true;
}

/** Die Antworten eines Strangs aus einer Nachrichtenliste, in Reihenfolge. */
export function antwortenIm<T extends Pick<MessageDto, 'strangId' | 'id' | 'createdAt'>>(
  liste: readonly T[],
  wurzelId: string,
): T[] {
  return liste
    .filter((message) => message.strangId === wurzelId && message.id !== wurzelId)
    .sort((a, b) => (a.createdAt === b.createdAt ? 0 : a.createdAt < b.createdAt ? -1 : 1));
}

function gleicherTag(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** „5 Antworten · zuletzt 14:03“ (gestern: „zuletzt gestern“, sonst Datum). */
export function strangZeile(strang: StrangDto, jetzt: Date = new Date()): string {
  const zahl =
    strang.antworten === 1
      ? tr('1 Antwort')
      : tr('{antworten} Antworten', { antworten: strang.antworten });
  if (!strang.zuletztAt) return zahl;
  const zuletzt = new Date(strang.zuletztAt);
  if (Number.isNaN(zuletzt.getTime())) return zahl;
  const gestern = new Date(jetzt);
  gestern.setDate(gestern.getDate() - 1);
  let wann: string;
  if (gleicherTag(zuletzt, jetzt)) {
    wann = zuletzt.toLocaleTimeString(gebiet(), { hour: '2-digit', minute: '2-digit' });
  } else if (gleicherTag(zuletzt, gestern)) {
    wann = tr('gestern');
  } else {
    wann = zuletzt.toLocaleDateString(gebiet(), { day: 'numeric', month: 'numeric' });
  }
  return tr('{zahl} · zuletzt {wann}', { zahl, wann });
}

/**
 * Wohin gerade gesendet wird: Solange ein Strang offen ist, gehen alle
 * Nachrichten dieses Chats dorthin – auch Anhänge, Standort, GIFs und alles
 * andere aus dem „＋“-Menü, die `sendMessage` selbst aufrufen.
 */
interface StrangZiel {
  conversationId: string;
  wurzelId: string;
  auchImChat: boolean;
}

let ziel: StrangZiel | null = null;

export function strangZielSetzen(neu: StrangZiel | null): void {
  ziel = neu;
}

/** Das Ziel für eine Nachricht in diesem Chat – oder `null` (Hauptverlauf). */
export function strangZielFuer(conversationId: string): StrangZiel | null {
  return ziel && ziel.conversationId === conversationId ? ziel : null;
}
