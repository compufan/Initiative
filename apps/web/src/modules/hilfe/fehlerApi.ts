/**
 * „Fehler melden“ – der Vertrag mit `modules/fehlermeldungen.rs`.
 *
 * Eigene Datei statt `lib/api.ts`: Sie gehört nur zu dieser Funktion und
 * benutzt denselben `request` (Token, Erneuerung, Fehlertexte).
 */
import { request } from '../../lib/api.js';
import type { Diagnose } from './diagnose.js';

export type FehlerStatus = 'offen' | 'erledigt';

export interface FehlermeldungDto {
  id: string;
  reporterId: string;
  reporterName: string | null;
  reporterUsername: string | null;
  beschreibung: string;
  diagnose: Partial<Diagnose> & Record<string, unknown>;
  bildschirmfotoId: string | null;
  status: FehlerStatus;
  antwort: string | null;
  bearbeitetVon: string | null;
  bearbeitetAt: string | null;
  createdAt: string;
}

interface Liste<T> {
  items: T[];
}

export const fehlerApi = {
  melden: (body: { beschreibung: string; diagnose: Diagnose; bildschirmfotoId?: string }) =>
    request<FehlermeldungDto>('POST', '/fehlermeldungen', { body }),
  meine: () => request<Liste<FehlermeldungDto>>('GET', '/fehlermeldungen/meine'),
  /** Das Foto kommt mit Anmeldung über die API – `<img src>` könnte keine mitschicken. */
  bildschirmfoto: (id: string) =>
    request<Blob>('GET', `/fehlermeldungen/${id}/bildschirmfoto`, { raw: true }),
  alle: (status?: FehlerStatus) =>
    request<Liste<FehlermeldungDto>>('GET', '/admin/fehlermeldungen', {
      query: { status },
    }),
  bearbeiten: (id: string, body: { status?: FehlerStatus; antwort?: string }) =>
    request<FehlermeldungDto>('PATCH', `/admin/fehlermeldungen/${id}`, { body }),
};
