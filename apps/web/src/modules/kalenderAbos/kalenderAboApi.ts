/** Abonnierte öffentliche Kalender – eigene Datei neben `api.ts`, mit demselben `request`. */
import { request } from '../../lib/api.js';

export interface AboDto {
  id: string;
  conversationId: string;
  name: string;
  farbe: string;
  /** Nur für Admins und die Terminverwaltung (kann einen Zugangsschlüssel enthalten). */
  url: string | null;
  anzahl: number;
  abgerufenAt: string | null;
  fehler: string | null;
  ausgeblendet: boolean;
}

export interface AboListeDto {
  darfVerwalten: boolean;
  max: number;
  abos: AboDto[];
}

export interface AboTerminDto {
  aboId: string;
  conversationId: string;
  aboName: string;
  farbe: string;
  uid: string;
  titel: string;
  beginn: string;
  ende: string;
  ganztags: boolean;
  ort: string | null;
  beschreibung: string | null;
  erinnerungMinuten: number | null;
  /** Ganztägig: erster Tag und Tag nach dem letzten (deutsche Zeit, JJJJ-MM-TT). */
  tag: string | null;
  bisTag: string | null;
}

interface Liste<T> {
  items: T[];
}

const abo = (id: string) => `/kalender-abos/${encodeURIComponent(id)}`;

export const kalenderAboApi = {
  imChat: (chat: string) =>
    request<AboListeDto>('GET', `/conversations/${encodeURIComponent(chat)}/kalender-abos`),
  alle: () => request<Liste<AboDto>>('GET', '/kalender-abos'),
  anlegen: (chat: string, body: { url: string; name?: string; farbe?: string }) =>
    request<AboDto>('POST', `/conversations/${encodeURIComponent(chat)}/kalender-abos`, { body }),
  aendern: (id: string, body: { name?: string; farbe?: string }) =>
    request<AboDto>('PATCH', abo(id), { body }),
  loeschen: (id: string) => request<void>('DELETE', abo(id)),
  aktualisieren: (id: string) => request<AboDto>('POST', `${abo(id)}/aktualisieren`),
  ausblenden: (id: string, ausgeblendet: boolean) =>
    request<AboDto>('PUT', `${abo(id)}/ausblenden`, { body: { ausgeblendet } }),
  termine: (von: Date, bis: Date) =>
    request<Liste<AboTerminDto>>(
      'GET',
      `/kalender-abos/termine?from=${encodeURIComponent(von.toISOString())}&to=${encodeURIComponent(
        bis.toISOString(),
      )}`,
    ),
  erinnerung: (t: Pick<AboTerminDto, 'aboId' | 'uid' | 'beginn'>, minuten: number | null) =>
    request<void>('PUT', `${abo(t.aboId)}/erinnerung`, {
      body: { uid: t.uid, beginn: t.beginn, minuten },
    }),
};
