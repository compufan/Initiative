import type {
  AnrufKontoDto,
  EinladbarDto,
  EinladungBody,
  EinladungErgebnisDto,
  GruppenanrufBeitrittDto,
  GruppenanrufDto,
  GruppenanrufKlingeltDto,
  GruppenanrufStandDto,
} from '@initiative/shared';
import { request } from '../../lib/api.js';

/** Gruppenanrufe – Server: `apps/api/src/modules/gruppenanrufe.rs`. */
export const gruppenanrufApi = {
  stand: (chat: string) =>
    request<GruppenanrufStandDto>('GET', `/conversations/${chat}/gruppenanruf`),
  beitreten: (chat: string, video: boolean, e2eEpoche: number | null) =>
    request<GruppenanrufBeitrittDto>('POST', `/conversations/${chat}/gruppenanruf`, {
      body: { video, e2eEpoche },
    }),
  /** Abheben, wenn es klingelt – auch als Gast, der den Chat nicht kennt. */
  annehmen: (id: string) =>
    request<GruppenanrufBeitrittDto & { gast: boolean }>('POST', `/gruppenanrufe/${id}/annehmen`),
  ablehnen: (id: string) => request<{ ok: true }>('POST', `/gruppenanrufe/${id}/ablehnen`),
  /** Was bei mir klingelt; `einzeln` ist ein Anruf zu zweit. */
  klingelt: () =>
    request<{ anrufe: GruppenanrufKlingeltDto[]; einzeln: string | null }>(
      'GET',
      '/gruppenanrufe/klingelt',
    ),
  einladbar: (ids: string[]) =>
    request<{ items: EinladbarDto[] }>('GET', '/gruppenanrufe/einladbar', {
      query: { ids: ids.join(',') },
    }),
  einladen: (id: string, body: EinladungBody) =>
    request<EinladungErgebnisDto>('POST', `/gruppenanrufe/${id}/einladen`, { body }),
  /** Aus einem Anruf zu zweit eine Konferenz machen. */
  ausAnruf: (anrufId: string, body: EinladungBody & { konferenzId: string }) =>
    request<EinladungErgebnisDto>('POST', `/anrufe/${anrufId}/konferenz`, { body }),
  umgezogen: (anrufId: string) => request<{ ok: true }>('POST', `/anrufe/${anrufId}/umgezogen`),
  schluessel: (id: string) =>
    request<{ verpackt: string; signatur: string; von: AnrufKontoDto | null }>(
      'GET',
      `/gruppenanrufe/${id}/schluessel`,
    ),
  puls: (id: string) => request<{ anruf: GruppenanrufDto }>('POST', `/gruppenanrufe/${id}/puls`),
  verlassen: (id: string) => request<{ ok: true }>('POST', `/gruppenanrufe/${id}/verlassen`),
  beenden: (id: string) => request<{ ok: true }>('POST', `/gruppenanrufe/${id}/beenden`),
  stummschalten: (id: string, userId: string, trackSid: string) =>
    request<{ ok: true }>('POST', `/gruppenanrufe/${id}/stummschalten`, {
      body: { userId, trackSid },
    }),
  entfernen: (id: string, userId: string) =>
    request<{ ok: true }>('POST', `/gruppenanrufe/${id}/entfernen`, { body: { userId } }),
};
