/**
 * Aufgaben – eigene Datei neben `api.ts` (wie
 * `verwaltungApi.ts`), mit demselben `request`.
 */
import type { AufgabeDto } from '@initiative/shared';
import { request } from '../../lib/api.js';

interface Liste<T> {
  items: T[];
}

export interface AufgabeEingabe {
  titel?: string;
  beschreibung?: string | null;
  zustaendig?: string[];
  werWill?: boolean;
  frist?: string | null;
  eventId?: string | null;
  erinnernMin?: number | null;
  prioritaet?: 1 | 2 | 3 | null;
}

export const aufgabenApi = {
  anlegen: (body: AufgabeEingabe & { conversationId: string; titel: string }) =>
    request<AufgabeDto>('POST', '/aufgaben', { body }),
  laden: (id: string) => request<AufgabeDto>('GET', `/aufgaben/${id}`),
  aendern: (id: string, body: AufgabeEingabe) =>
    request<AufgabeDto>('PATCH', `/aufgaben/${id}`, { body }),
  loeschen: (id: string) => request<void>('DELETE', `/aufgaben/${id}`),
  uebernehmen: (id: string) => request<AufgabeDto>('POST', `/aufgaben/${id}/uebernehmen`),
  abhaken: (id: string) => request<AufgabeDto>('POST', `/aufgaben/${id}/erledigt`),
  oeffnen: (id: string) => request<AufgabeDto>('POST', `/aufgaben/${id}/oeffnen`),
  imChat: (chat: string) => request<Liste<AufgabeDto>>('GET', `/conversations/${chat}/aufgaben`),
  meine: () => request<Liste<AufgabeDto>>('GET', '/aufgaben/meine'),
  amTermin: (termin: string) =>
    request<Liste<AufgabeDto>>('GET', `/calendar/events/${termin}/aufgaben`),
};
