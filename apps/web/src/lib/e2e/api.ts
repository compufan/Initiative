import type { AttachmentDto } from '@initiative/shared';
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

/** Verschlüsselte Sammlung (Stufe 3): wie ein Chat, Kreis = alle mit Zugriff. */
export interface SammlungE2eDto {
  an: boolean;
  seit: string | null;
  epoche: number;
  neuNoetig: boolean;
  darfSchalten: boolean;
  schluessel: (VerpackterSchluessel & { vonEcdsaPublic: string | null })[];
  fehlend: { userId: string; epoche: number }[];
  mitglieder: KontoDto[];
  ohneSchluessel: string[];
  /** Wie viele Dateien noch im Klartext liegen und verschlüsselt werden sollen. */
  ausstehend: number;
  ohnePaeckchen: { attachmentId: string; wurzelId: string }[];
}

export interface EigenerSammlungSchluessel {
  collectionId: string;
  epoche: number;
  verpackt: string;
  vonUserId: string;
  signatur: string;
  vonEcdsaPublic: string | null;
}

export interface DateiE2eDto {
  attachmentId: string;
  wurzelId: string;
  besitzerId: string | null;
  zustand: 'ausstehend' | 'verschluesselt' | null;
  darfVerschluesseln: boolean;
  grund: string | null;
  sammlungen: { collectionId: string; epoche: number }[];
  empfaenger: KontoDto[];
  /** Die Datei (Klartext-Angaben, solange sie nicht verschlüsselt ist). */
  anhang: AttachmentDto;
}

export interface DateiSchluesselDto {
  attachmentId: string;
  wurzelId: string;
  direkt: {
    verpackt: string;
    vonUserId: string;
    signatur: string;
    vonEcdsaPublic: string | null;
  } | null;
  sammlungen: { collectionId: string; epoche: number; verpackt: string }[];
}

export interface DirektPaeckchen {
  userId: string;
  verpackt: string;
  signatur: string;
}

export interface SammlungsPaeckchen {
  collectionId: string;
  wurzelId?: string;
  epoche: number;
  verpackt: string;
  suchindex?: string[];
}

export interface DateiAufgaben {
  ausstehend: { attachmentId: string; wurzelId: string }[];
  fehlend: { attachmentId: string; wurzelId: string; userId: string; ecdhPublic: string }[];
}

export interface AbwesenheitOffen {
  id: string;
  conversationId: string;
  messageId: string;
  absenderId: string | null;
  antwort: string;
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

  sammlung: (id: string) => request<SammlungE2eDto>('GET', `/collections/${id}/e2e`),
  sammlungEinschalten: (id: string, epoche: Omit<NeueEpoche, 'bots'>) =>
    request<SammlungE2eDto>('PUT', `/collections/${id}/e2e`, { body: { an: true, epoche } }),
  sammlungAusschalten: (id: string) =>
    request<SammlungE2eDto>('PUT', `/collections/${id}/e2e`, {
      body: { an: false, bestaetigt: true },
    }),
  sammlungEpoche: (id: string, epoche: Omit<NeueEpoche, 'bots'>) =>
    request<SammlungE2eDto>('POST', `/collections/${id}/e2e/epochen`, { body: epoche }),
  sammlungNachreichen: (
    id: string,
    schluessel: { userId: string; epoche: number; verpackt: string; signatur: string }[],
  ) => request<void>('POST', `/collections/${id}/e2e/schluessel`, { body: { schluessel } }),
  sammlungDateien: (id: string, dateien: SammlungsPaeckchen[]) =>
    request<void>('POST', `/collections/${id}/e2e/dateien`, { body: { dateien } }),
  alleSammlungSchluessel: () =>
    request<EigenerSammlungSchluessel[]>('GET', '/e2e/sammlung-schluessel'),

  datei: (id: string) => request<DateiE2eDto>('GET', `/e2e/dateien/${id}`),
  dateiAnfordern: (id: string) => request<void>('POST', `/e2e/dateien/${id}/anfordern`),
  dateiTauschen: (
    id: string,
    body: { neu: string; schluessel: DirektPaeckchen[]; sammlungen: SammlungsPaeckchen[] },
  ) => request<void>('POST', `/e2e/dateien/${id}/tauschen`, { body }),
  dateiAnmelden: (
    id: string,
    body: { schluessel: DirektPaeckchen[]; sammlungen: SammlungsPaeckchen[] },
  ) => request<void>('POST', `/e2e/dateien/${id}/anmelden`, { body }),
  dateiSchluessel: (ids: string[]) =>
    request<DateiSchluesselDto[]>('GET', '/e2e/dateien/schluessel', {
      query: { ids: ids.join(',') },
    }),
  dateiSchluesselNachreichen: (schluessel: (DirektPaeckchen & { wurzelId: string })[]) =>
    request<void>('POST', '/e2e/dateien/schluessel', { body: { schluessel } }),
  dateiAufgaben: () => request<DateiAufgaben>('GET', '/e2e/dateien/aufgaben'),

  abwesenheitOffen: () => request<AbwesenheitOffen[]>('GET', '/e2e/abwesenheit/offen'),
  abwesenheitSenden: (id: string, body: { e2e: { e: number; c: string }; suchindex: string[] }) =>
    request<unknown>('POST', `/e2e/abwesenheit/offen/${id}`, { body }),
  abwesenheitVerwerfen: (id: string) => request<void>('DELETE', `/e2e/abwesenheit/offen/${id}`),
};
