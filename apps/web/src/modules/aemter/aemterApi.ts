/** Ämter in Gruppen – eigene Datei neben `api.ts`, mit demselben `request`. */
import { request } from '../../lib/api.js';

/** Die Rechte-Bündel, die ein Amt gewähren kann – nie ein Rang. */
export type AmtsRecht = 'kasse' | 'protokoll' | 'dienstplan' | 'inventar' | 'termine';

export type VorlageSchluessel =
  'kassenwart' | 'schriftfuehrer' | 'dienstplan' | 'inventarwart' | 'termine';

export interface AmtDto {
  id: string;
  conversationId: string;
  /** Gesetzt bei Vorlagen (Kassenwart …): Die Rechte stehen dann fest. */
  vorlage: VorlageSchluessel | null;
  name: string;
  emoji: string;
  rechte: AmtsRecht[];
  inhaber: string[];
}

export interface VorlageDto {
  schluessel: VorlageSchluessel;
  name: string;
  emoji: string;
  rechte: AmtsRecht[];
  angelegt: boolean;
}

export interface RechtDto {
  schluessel: AmtsRecht;
  bezeichnung: string;
  beschreibung: string;
}

export interface AemterDto {
  conversationId: string;
  darfVerwalten: boolean;
  aemter: AmtDto[];
  vorlagen: VorlageDto[];
  rechte: RechtDto[];
}

export interface AmtEingabe {
  vorlage?: VorlageSchluessel;
  name?: string;
  emoji?: string;
  rechte?: AmtsRecht[];
}

const basis = (chat: string) => `/conversations/${encodeURIComponent(chat)}/aemter`;

export const aemterApi = {
  laden: (chat: string) => request<AemterDto>('GET', basis(chat)),
  anlegen: (chat: string, body: AmtEingabe) => request<AemterDto>('POST', basis(chat), { body }),
  aendern: (chat: string, amt: string, body: AmtEingabe) =>
    request<AemterDto>('PATCH', `${basis(chat)}/${encodeURIComponent(amt)}`, { body }),
  aufloesen: (chat: string, amt: string) =>
    request<void>('DELETE', `${basis(chat)}/${encodeURIComponent(amt)}`),
  vergeben: (chat: string, amt: string, person: string) =>
    request<void>(
      'PUT',
      `${basis(chat)}/${encodeURIComponent(amt)}/inhaber/${encodeURIComponent(person)}`,
    ),
  entziehen: (chat: string, amt: string, person: string) =>
    request<void>(
      'DELETE',
      `${basis(chat)}/${encodeURIComponent(amt)}/inhaber/${encodeURIComponent(person)}`,
    ),
};
