/** Mitfahrgelegenheiten am Termin – eigene Datei neben `api.ts`. */
import type { FahrtenDto } from '@initiative/shared';
import { request } from '../../lib/api.js';

export interface FahrtEingabe {
  art: 'angebot' | 'gesuch';
  ort?: string | null;
  abfahrt?: string | null;
  plaetze?: number;
  autoBestaetigen?: boolean;
}

export const fahrtenApi = {
  liste: (termin: string) => request<FahrtenDto>('GET', `/calendar/events/${termin}/fahrten`),
  eintragen: (termin: string, body: FahrtEingabe) =>
    request<FahrtenDto>('POST', `/calendar/events/${termin}/fahrten`, { body }),
  aendern: (id: string, body: Partial<Omit<FahrtEingabe, 'art'>>) =>
    request<FahrtenDto>('PATCH', `/fahrten/${id}`, { body }),
  austragen: (id: string) => request<void>('DELETE', `/fahrten/${id}`),
  anfragen: (id: string) => request<FahrtenDto>('POST', `/fahrten/${id}/anfragen`),
  bestaetigen: (anfrage: string) =>
    request<FahrtenDto>('POST', `/fahrten/anfragen/${anfrage}/bestaetigen`),
  ablehnen: (anfrage: string) =>
    request<FahrtenDto>('POST', `/fahrten/anfragen/${anfrage}/ablehnen`),
  zurueckziehen: (anfrage: string) => request<void>('DELETE', `/fahrten/anfragen/${anfrage}`),
};
