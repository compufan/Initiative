/**
 * Dokumente – eigene Datei neben `api.ts`, mit demselben `request`.
 */
import { request } from '../../lib/api.js';

export interface DokumentDto {
  id: string;
  titel: string;
  conversationId: string | null;
  collectionId: string | null;
  messageId: string | null;
  createdBy: string | null;
  gesperrt: boolean;
  darfSchreiben: boolean;
  darfVerwalten: boolean;
  groesse: number;
  createdAt: string;
  updatedAt: string;
}

export interface DokumentVersionDto {
  id: string;
  name: string;
  automatisch: boolean;
  groesse: number;
  createdBy: string | null;
  createdAt: string;
}

interface Liste<T> {
  items: T[];
}

export type DokSortierung = 'relevanz' | 'neu' | 'alt' | 'titel';

async function bytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

export const dokumenteApi = {
  anlegen: (body: { titel: string; conversationId?: string; collectionId?: string }) =>
    request<DokumentDto>('POST', '/dokumente', { body }),
  laden: (id: string) => request<DokumentDto>('GET', `/dokumente/${id}`),
  liste: (query: {
    conversationId?: string;
    collectionId?: string;
    q?: string;
    sortierung?: DokSortierung;
  }) => request<Liste<DokumentDto>>('GET', '/dokumente', { query }).then((r) => r.items),
  aendern: (id: string, body: { titel?: string; gesperrt?: boolean }) =>
    request<DokumentDto>('PATCH', `/dokumente/${id}`, { body }),
  loeschen: (id: string) => request<void>('DELETE', `/dokumente/${id}`),
  stand: async (id: string) =>
    bytes(await request<Blob>('GET', `/dokumente/${id}/stand`, { raw: true })),
  versionen: (id: string) =>
    request<Liste<DokumentVersionDto>>('GET', `/dokumente/${id}/versionen`).then((r) => r.items),
  versionSpeichern: (id: string, name?: string) =>
    request<DokumentVersionDto>('POST', `/dokumente/${id}/versionen`, { body: { name } }),
  version: async (id: string, version: string) =>
    bytes(
      await request<Blob>('GET', `/dokumente/${id}/versionen/${version}`, {
        raw: true,
      }),
    ),
};
