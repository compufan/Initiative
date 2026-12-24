/**
 * Personen auf Fotos und in Videos (`modules/gesichter.rs`).
 *
 * Zwei getrennte Dinge: Markierungen von Hand (immer möglich, keine
 * Biometrie) und das Wiedererkennen – nur für Leute, die für SICH zugestimmt
 * haben, und für eigene private Gruppen, wenn der Admin sie erlaubt.
 */
import type { AttachmentDto } from '@initiative/shared';
import { request } from '../../lib/api.js';

/** x, y, Breite, Höhe als Anteil am Bild. */
export type Kasten = [number, number, number, number];

export interface GesichtWahl {
  kasten: Kasten;
  /** Kleiner Ausschnitt (JPEG, base64). */
  bild?: string;
}

export interface IchAufFotos {
  dienst: boolean;
  zugestimmtAt: string | null;
  vorlagen: number;
  bestaetigt: number;
  privatErlaubt: boolean;
  privat: { id: string; name: string; anzahl: number }[];
}

export interface MeinFund {
  id: string;
  attachment: AttachmentDto;
  zustand: 'vorschlag' | 'bestaetigt';
  stelleMs: number | null;
  kasten: Kasten;
}

export interface MeineMarkierung {
  id: string;
  /** Leer: Diese Datei darf ich nicht öffnen. */
  fileName: string | null;
  von: string | null;
  erstelltAt: string;
}

export interface FundHier {
  id: string;
  name: string;
  userId: string | null;
  zustand: 'vorschlag' | 'bestaetigt';
  stelleMs: number | null;
  kasten: Kasten;
  privat: boolean;
  meins: boolean;
}

export interface PersonenHier {
  markierungen: { id: string; name: string; userId: string | null; loeschbar: boolean }[];
  funde: FundHier[];
  gesichter: boolean;
  zugestimmt: boolean;
  privatErlaubt: boolean;
}

export const personenApi = {
  ich: () => request<IchAufFotos>('GET', '/gesichter/ich'),
  einwilligen: (an: boolean) => request<IchAufFotos>('PUT', '/gesichter/ich', { body: { an } }),
  /** Ein Foto zeigen, ohne es abzulegen. Mit `kasten`: dieses Gesicht bin ich. */
  fotoZeigen: (foto: Blob, kasten?: Kasten) =>
    request<{ gesichter?: GesichtWahl[] }>('POST', '/gesichter/ich/foto', {
      body: foto,
      query: { kasten: kasten?.join(',') },
      timeoutMs: 120_000,
    }),
  meineFunde: () => request<{ items: MeinFund[] }>('GET', '/gesichter/ich/funde'),
  entscheiden: (fund: string, ja: boolean) =>
    request<void>('PUT', `/gesichter/funde/${fund}`, { body: { ja } }),
  meineMarkierungen: () => request<{ items: MeineMarkierung[] }>('GET', '/gesichter/markierungen'),
  privatLoeschen: (id: string) => request<void>('DELETE', `/gesichter/privat/${id}`),
  hier: (datei: string) => request<PersonenHier>('GET', `/dateien/${datei}/personen`),
  markieren: (datei: string, wer: { userId: string } | { name: string }) =>
    request<void>('POST', `/dateien/${datei}/personen`, { body: wer }),
  markierungLoeschen: (id: string) => request<void>('DELETE', `/dateien/personen/${id}`),
  gesichter: (datei: string) =>
    request<{ gesichter: GesichtWahl[] }>('GET', `/dateien/${datei}/gesichter`, {
      timeoutMs: 120_000,
    }),
  /** Ohne `name`: Das bin ich. Mit: eine private Gruppe, nur für mich. */
  benennen: (datei: string, kasten: Kasten, name?: string) =>
    request<void>('POST', `/dateien/${datei}/gesichter`, { body: { kasten, name } }),
  admin: {
    privateGruppen: (an: boolean) =>
      request<void>('PUT', '/admin/gesichter', { body: { privateGruppen: an } }),
    modell: (modell: 'sface' | 'buffalo_l', lizenzBestaetigt: boolean) =>
      request<void>('PUT', '/admin/gesichter/modell', { body: { modell, lizenzBestaetigt } }),
  },
};
