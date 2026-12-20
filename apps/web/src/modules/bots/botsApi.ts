/**
 * Bots eines Chats – eigene Datei neben `api.ts`, wie `verwaltungApi.ts`:
 * derselbe `request` (Token, Erneuerung, Fehlertexte), der Vertrag an einer
 * Stelle je Funktion.
 */
import type { BotDto, BotLaufDto, BotRegeln, BotTestErgebnis } from '@initiative/shared';
import { request } from '../../lib/api.js';

export const botsApi = {
  liste: (chat: string) => request<BotDto[]>('GET', `/conversations/${chat}/bots`),
  anlegen: (chat: string, body: { name: string; vorlage?: string | null; regeln: BotRegeln }) =>
    request<BotDto>('POST', `/conversations/${chat}/bots`, { body }),
  aendern: (id: string, body: { name?: string; regeln?: BotRegeln; aktiv?: boolean }) =>
    request<BotDto>('PATCH', `/bots/${id}`, { body }),
  loeschen: (id: string) => request<void>('DELETE', `/bots/${id}`),
  kopieren: (id: string, zielConversationId: string) =>
    request<BotDto>('POST', `/bots/${id}/kopieren`, { body: { zielConversationId } }),
  webhookNeu: (id: string) => request<BotDto>('POST', `/bots/${id}/webhook`),
  laeufe: (id: string) => request<BotLaufDto[]>('GET', `/bots/${id}/laeufe`),
  knopf: (nachricht: string, knopf: number) =>
    request<{ knopf: string; laeufe: number }>('POST', `/messages/${nachricht}/bot-knopf`, {
      body: { knopf },
    }),
  testen: (
    chat: string,
    body: { name: string; regeln: BotRegeln; regelId: string; text?: string; webhook?: unknown },
  ) => request<BotTestErgebnis>('POST', `/conversations/${chat}/bots/testen`, { body }),
};
