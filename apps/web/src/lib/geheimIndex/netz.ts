/**
 * Die Endpunkte für Geräte (`modules/inhalt_geraet.rs`) – an EINER Stelle,
 * damit sich prüfen lässt, was das Gerät verlässt: blinde Token,
 * undurchsichtige Blobs, Kennungen und Zahlen. `inhalt.test.ts` und
 * `lauf.test.ts` sehen sich die Anfragen an; `geheimIndex.spec.ts` tut es im
 * Browser.
 */
import { request } from '../api.js';
import type { DateiTreffer } from '../../modules/files/dateiSuche.js';
import type { Stufe } from './inhalt.js';

export interface Ort {
  ortId: string;
  art: 'sammlung' | 'chat';
  epoche: number;
}

export interface GeraeteAuftrag {
  wurzelId: string;
  attachmentId: string;
  url: string;
  stufe: Stufe;
  /** Schon abgelegt – weiter beim nächsten fehlenden. */
  stuecke: number[];
  orte: Ort[];
}

export interface OrtToken {
  ortId: string;
  epoche: number;
  token: string[];
}

export interface Nachtrag {
  wurzelId: string;
  attachmentId: string;
  stufe: Stufe;
  stueck: number;
  nr: number;
  blob: string;
  ort: Ort;
}

export interface GeraeteStand {
  gesamt: number;
  fertig: number;
  hier: number;
}

export interface SuchModell {
  id: 'text' | 'bild';
  name: string;
  lizenz: string;
  groesse: number;
  dateien: { typ: string; name: string; groesse: number; sha256: string }[];
}

export type GeheimeDatei = DateiTreffer & { stand: string };

export interface GeheimerBlob {
  wurzelId: string;
  stufe: Stufe;
  stueck: number;
  blob: string;
}

export interface AnfrageVektor {
  modell: string;
  werte: number[];
}

const auftragPfad = (a: { wurzelId: string; stufe: Stufe }) =>
  `/inhalt/geraet/${a.wurzelId}/${a.stufe}`;

export const netz = {
  modelle: () => request<{ pakete: SuchModell[] }>('GET', '/inhalt/geraet/modelle'),
  stand: (stufen: Stufe[]) =>
    request<GeraeteStand>('GET', '/inhalt/geraet/stand', { query: { stufen: stufen.join(',') } }),
  anspruch: (stufen: Stufe[], ausser: string[]) =>
    request<GeraeteAuftrag | null>('POST', '/inhalt/geraet/anspruch', {
      body: { stufen, ausser },
    }),
  verlaengern: (a: GeraeteAuftrag) => request<void>('POST', `${auftragPfad(a)}/verlaengern`),
  stueck: (a: GeraeteAuftrag, nr: number, blob: string, token: OrtToken[]) =>
    request<void>('PUT', `${auftragPfad(a)}/${nr}`, { body: { blob, token } }),
  fertig: (a: GeraeteAuftrag, gesamt: number, ohne: Stufe[], nichtLesbar: boolean) =>
    request<{ fehlend: number[] }>('POST', `${auftragPfad(a)}/fertig`, {
      body: { gesamt, ohne, nichtLesbar },
    }),
  freigeben: (a: GeraeteAuftrag, spaeter: boolean) =>
    request<void>('POST', `${auftragPfad(a)}/freigeben`, { body: { spaeter } }),
  neu: (stufen: Stufe[]) => request<void>('POST', '/inhalt/geraet/neu', { body: { stufen } }),
  nachtraege: () => request<Nachtrag[]>('GET', '/inhalt/geraet/nachtrag'),
  nachtragen: (
    liste: { wurzelId: string; stufe: Stufe; stueck: number; nr: number; token: OrtToken }[],
  ) => request<void>('POST', '/inhalt/geraet/nachtrag', { body: liste }),
  /** Ungeöffnet: Erst was gezeigt wird, holt Schlüssel und Vorschau. */
  geheim: (cursor?: string) =>
    request<{ items: GeheimeDatei[]; nextCursor: string | null }>('GET', '/inhalt/geheim', {
      query: { cursor },
      ungeoeffnet: true,
    }),
  blobs: (wurzeln: string[]) =>
    request<GeheimerBlob[]>('POST', '/inhalt/geheim/blobs', { body: { wurzeln } }),
  /** NUR der Suchtext – nie etwas aus einer Datei. */
  anfrageVektor: (text: string, stufen: ('text' | 'bild')[]) =>
    request<{ text: AnfrageVektor | null; bild: AnfrageVektor | null }>(
      'POST',
      '/inhalt/anfrage-vektor',
      { body: { text, stufen }, timeoutMs: 20_000 },
    ),
};
