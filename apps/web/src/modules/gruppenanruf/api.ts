import type {
  GruppenanrufBeitrittDto,
  GruppenanrufDto,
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
