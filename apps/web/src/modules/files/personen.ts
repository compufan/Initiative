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
  /** Dürfen andere mich auf Fotos zuordnen? Eigene Einwilligung. */
  durchAndere: boolean;
  vorlagen: number;
  bestaetigt: number;
  privatErlaubt: boolean;
  privat: { id: string; name: string; anzahl: number }[];
}

export interface MeinFund {
  id: string;
  /** Leer: Jemand hat mich in einer Datei zugeordnet, die ich nicht öffnen darf. */
  attachment: AttachmentDto | null;
  /** Wer mich zugeordnet hat; leer: der Server vermutet es. */
  von: string | null;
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
  /** `abgelehnt` nur, was ich selbst über jemand anderen gesagt habe. */
  zustand: 'vorschlag' | 'bestaetigt' | 'abgelehnt';
  stelleMs: number | null;
  kasten: Kasten;
  privat: boolean;
  meins: boolean;
  /** Wer das zugeordnet hat; leer: der Server vermutet es. */
  von: string | null;
  /** Von mir zugeordnet und noch nicht bestätigt: zurücknehmbar. */
  vonMir: boolean;
  /** Eine Vermutung über jemand anderen, der ich widersprechen darf … */
  beurteilbar?: boolean;
  /** … oder zustimmen (die Person hat es erlaubt). */
  zustimmbar?: boolean;
  /** Mein „stimmt nicht“ – zurücknehmbar. */
  vonMirAbgelehnt?: boolean;
}

export interface PersonenHier {
  markierungen: { id: string; name: string; userId: string | null; loeschbar: boolean }[];
  funde: FundHier[];
  gesichter: boolean;
  zugestimmt: boolean;
  privatErlaubt: boolean;
  /** Mitglieder, die erlaubt haben, dass andere sie zuordnen. */
  zuordenbar: { id: string; name: string }[];
}

export const personenApi = {
  ich: () => request<IchAufFotos>('GET', '/gesichter/ich'),
  einwilligen: (an: boolean) => request<IchAufFotos>('PUT', '/gesichter/ich', { body: { an } }),
  /** „Andere dürfen mich zuordnen“ – nur mit der ersten Einwilligung. */
  durchAndere: (an: boolean) =>
    request<IchAufFotos>('PUT', '/gesichter/ich', { body: { durchAndere: an } }),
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
  zuordnungLoeschen: (fund: string) => request<void>('DELETE', `/gesichter/funde/${fund}`),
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
  /** Ohne `wer`: Das bin ich. `name`: private Gruppe; `userId`: Vorschlag an ein Mitglied. */
  benennen: (datei: string, kasten: Kasten, wer?: { name: string } | { userId: string }) =>
    request<void>('POST', `/dateien/${datei}/gesichter`, { body: { kasten, ...wer } }),
  admin: {
    privateGruppen: (an: boolean) =>
      request<void>('PUT', '/admin/gesichter', { body: { privateGruppen: an } }),
    modell: (modell: 'sface' | 'buffalo_l', lizenzBestaetigt: boolean) =>
      request<void>('PUT', '/admin/gesichter/modell', { body: { modell, lizenzBestaetigt } }),
  },
};
