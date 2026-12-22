import { request } from '../api.js';

/** Öffentliche Schlüssel eines Kontos, wie der Server sie kennt. */
export interface KontoDto {
  userId: string;
  ecdhPublic: string;
  ecdsaPublic: string;
  fingerabdruck: string;
  geaendertAt: string;
}

export interface EigenesKontoDto extends KontoDto {
  hatSicherung: boolean;
}

export interface GeraeteAnfrageDto {
  id: string;
  oeffentlich: string;
  geraet: string | null;
  antwort: string | null;
  erstelltAt: string;
  laeuftAb: string;
}

export interface VerpackterSchluessel {
  userId: string;
  epoche: number;
  verpackt: string;
  vonUserId: string;
  signatur: string;
}

export interface ChatE2eDto {
  an: boolean;
  seit: string | null;
  epoche: number;
  neuNoetig: boolean;
  /** Meine verpackten Schlüssel, je Epoche. */
  schluessel: VerpackterSchluessel[];
  /** Wer welche Epoche noch nicht hat (und sehen darf). */
  fehlend: { userId: string; epoche: number }[];
  /** Mitglieder mit Schlüsseln. */
  mitglieder: KontoDto[];
  /** Mitglieder ohne eingerichtete Verschlüsselung. */
  ohneSchluessel: string[];
  /** Bots, die in diesem Chat mitlesen (Stufe 5). */
  bots: { id: string; name: string; erstellerId: string | null; ecdhPublic: string }[];
}

export interface NeueEpoche {
  epoche: number;
  schluessel: { userId: string; verpackt: string; signatur: string }[];
  /** Päckchen für die Bots des Chats (deren Schlüssel hält der Server). */
  bots: { botId: string; verpackt: string }[];
}

export interface EigenerChatSchluessel {
  conversationId: string;
  epoche: number;
  verpackt: string;
  vonUserId: string;
  signatur: string;
  vonEcdsaPublic: string | null;
}

export const e2eApi = {
  alleChatSchluessel: () => request<EigenerChatSchluessel[]>('GET', '/e2e/chat-schluessel'),
  konto: () => request<EigenesKontoDto | null>('GET', '/e2e/konto'),
  kontoSetzen: (body: { ecdhPublic: string; ecdsaPublic: string; sicherung?: string | null }) =>
    request<KontoDto>('PUT', '/e2e/konto', { body }),
  sicherung: () => request<{ sicherung: string | null }>('GET', '/e2e/konto/sicherung'),
  sicherungSetzen: (sicherung: string | null) =>
    request<void>('PUT', '/e2e/konto/sicherung', { body: { sicherung } }),
  schluessel: (ids: string[]) =>
    request<KontoDto[]>('GET', '/e2e/schluessel', { query: { ids: ids.join(',') } }),
  anfrageAnlegen: (oeffentlich: string, geraet: string) =>
    request<GeraeteAnfrageDto>('POST', '/e2e/geraete/anfragen', { body: { oeffentlich, geraet } }),
  anfragen: () => request<GeraeteAnfrageDto[]>('GET', '/e2e/geraete/anfragen'),
  anfrage: (id: string) => request<GeraeteAnfrageDto>('GET', `/e2e/geraete/anfragen/${id}`),
  anfrageBeantworten: (id: string, verpackt: string) =>
    request<void>('POST', `/e2e/geraete/anfragen/${id}/antwort`, { body: { verpackt } }),
  anfrageLoeschen: (id: string) => request<void>('DELETE', `/e2e/geraete/anfragen/${id}`),

  chat: (id: string) => request<ChatE2eDto>('GET', `/conversations/${id}/e2e`),
  chatEinschalten: (id: string, epoche: NeueEpoche) =>
    request<ChatE2eDto>('PUT', `/conversations/${id}/e2e`, { body: { an: true, epoche } }),
  chatAusschalten: (id: string) =>
    request<ChatE2eDto>('PUT', `/conversations/${id}/e2e`, {
      body: { an: false, bestaetigt: true },
    }),
  epocheAnlegen: (id: string, epoche: NeueEpoche) =>
    request<ChatE2eDto>('POST', `/conversations/${id}/e2e/epochen`, { body: epoche }),
  schluesselNachreichen: (
    id: string,
    schluessel: { userId: string; epoche: number; verpackt: string; signatur: string }[],
  ) => request<void>('POST', `/conversations/${id}/e2e/schluessel`, { body: { schluessel } }),
};
