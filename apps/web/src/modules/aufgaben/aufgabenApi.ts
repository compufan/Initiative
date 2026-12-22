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
  /** `updatedAt` der bearbeiteten Fassung – ist sie veraltet, kommt 409. */
  stand?: string;
}

type Felder = Required<Omit<AufgabeEingabe, 'stand'>>;

/**
 * Nur, was im Formular wirklich geändert wurde, dazu der Stand: So
 * überschreibt Speichern weder ein gleichzeitiges „Übernehmen“ noch die
 * Änderung eines anderen an einem Feld, das man gar nicht angefasst hat.
 */
export function nurGeaendert(alt: AufgabeDto, neu: Felder): AufgabeEingabe {
  const aus: AufgabeEingabe = { stand: alt.updatedAt };
  if (neu.titel !== alt.titel) aus.titel = neu.titel;
  if (neu.beschreibung !== alt.beschreibung) aus.beschreibung = neu.beschreibung;
  const z = [...neu.zustaendig].sort().join();
  if (z !== [...alt.zustaendig].sort().join()) aus.zustaendig = neu.zustaendig;
  if (neu.werWill !== alt.werWill) aus.werWill = neu.werWill;
  const zeit = (iso: string | null) => (iso ? Date.parse(iso) : null);
  if (zeit(neu.frist) !== zeit(alt.frist)) aus.frist = neu.frist;
  if (neu.eventId !== alt.eventId) aus.eventId = neu.eventId;
  if (neu.erinnernMin !== alt.erinnernMin) aus.erinnernMin = neu.erinnernMin;
  if (neu.prioritaet !== alt.prioritaet) aus.prioritaet = neu.prioritaet;
  return aus;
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
