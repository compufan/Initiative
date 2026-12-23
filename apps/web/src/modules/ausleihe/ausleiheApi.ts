/** Ausleihe und Inventar – eigene Datei neben `api.ts`, mit demselben `request`. */
import { request } from '../../lib/api.js';
import type {
  AusleihenEingabe,
  GegenstandDto,
  GegenstandEingabe,
  GegenstandMitVerlauf,
} from './typen.js';

interface Liste<T> {
  items: T[];
}

type Aktion =
  | 'bestaetigen'
  | 'ablehnen'
  | 'stornieren'
  | 'uebergeben'
  | 'zurueckgeben'
  | 'empfangen'
  | 'zurueckfordern';

export const ausleiheApi = {
  imChat: (chat: string) => request<Liste<GegenstandDto>>('GET', `/conversations/${chat}/inventar`),
  meine: () => request<Liste<GegenstandDto>>('GET', '/inventar/meine'),
  laden: (id: string) => request<GegenstandMitVerlauf>('GET', `/inventar/${id}`),
  anlegen: (body: GegenstandEingabe & { conversationId: string; name: string }) =>
    request<GegenstandDto>('POST', '/inventar', { body }),
  aendern: (id: string, body: GegenstandEingabe) =>
    request<GegenstandDto>('PATCH', `/inventar/${id}`, { body }),
  loeschen: (id: string) => request<void>('DELETE', `/inventar/${id}`),
  ausleihen: (id: string, body: AusleihenEingabe) =>
    request<GegenstandDto>('POST', `/inventar/${id}/ausleihen`, { body }),
  aktion: (
    ausleihe: string,
    aktion: Aktion,
    body: { notiz?: string | null; menge?: number; bis?: string | null } = {},
  ) => request<GegenstandDto>('POST', `/ausleihen/${ausleihe}/${aktion}`, { body }),
  ausleiheAendern: (
    ausleihe: string,
    body: { bis?: string | null; notiz?: string | null; eventId?: string | null },
  ) => request<GegenstandDto>('PATCH', `/ausleihen/${ausleihe}`, { body }),
};
