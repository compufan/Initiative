import { request } from './api.js';

/**
 * Die Endpunkte rund um Mails, die nicht zum Konto-Grundbestand in `api.ts`
 * gehören: Datenexport per Link.
 */
export const mailApi = {
  /** Export asynchron erstellen lassen; der Link kommt per Mail (24 h, einmalig). */
  exportAnfordern: () => request<{ hinweis: string }>('POST', '/users/me/export/anfordern'),
  /** Den Export mit dem Token aus dem Link abholen – nur angemeldet, nur einmal. */
  exportAbholen: (token: string) =>
    request<Record<string, unknown>>('POST', '/users/me/export/abholen', { body: { token } }),
};
