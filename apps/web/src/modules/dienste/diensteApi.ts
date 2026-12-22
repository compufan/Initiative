/** Dienstpläne – eigene Datei neben `api.ts`, mit demselben `request`. */
import { request } from '../../lib/api.js';
import type { DienstplanDto, DienstplanEingabe, MeineDienste, TauschDto } from './typen.js';

export const diensteApi = {
  anlegen: (body: DienstplanEingabe & { conversationId: string }) =>
    request<DienstplanDto>('POST', '/dienstplaene', { body }),
  laden: (id: string) => request<DienstplanDto>('GET', `/dienstplaene/${id}`),
  imChat: (chat: string) =>
    request<{ items: DienstplanDto[] }>('GET', `/conversations/${chat}/dienstplaene`),
  meine: () => request<MeineDienste>('GET', '/dienstplaene/meine'),
  aendern: (id: string, body: DienstplanEingabe) =>
    request<DienstplanDto>('PATCH', `/dienstplaene/${id}`, { body }),
  loeschen: (id: string) => request<void>('DELETE', `/dienstplaene/${id}`),
  pause: (id: string, person: string, von: string | null, bis: string | null) =>
    request<DienstplanDto>('PUT', `/dienstplaene/${id}/pause/${person}`, { body: { von, bis } }),
  erledigt: (dienst: string, ja: boolean) =>
    request<DienstplanDto>(ja ? 'POST' : 'DELETE', `/dienste/${dienst}/erledigt`),
  anbieten: (dienst: string, an?: string | null, gegenDienstId?: string | null) =>
    request<TauschDto>('POST', `/dienste/${dienst}/tausch`, {
      body: { an: an ?? null, gegenDienstId: gegenDienstId ?? null },
    }),
  annehmen: (tausch: string) =>
    request<DienstplanDto>('POST', `/dienst-tausche/${tausch}/annehmen`),
  ablehnen: (tausch: string) =>
    request<DienstplanDto>('POST', `/dienst-tausche/${tausch}/ablehnen`),
  zurueckziehen: (tausch: string) => request<DienstplanDto>('DELETE', `/dienst-tausche/${tausch}`),
};
