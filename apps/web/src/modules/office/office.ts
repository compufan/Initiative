/**
 * Word-, Excel- und PowerPoint-Dateien in der App bearbeiten (Server:
 * `modules/office.rs`, Editor: Collabora Online auf dem eigenen Server).
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { AttachmentDto } from '@initiative/shared';
import { request } from '../../lib/api.js';
import { mediaSrc } from '../media/helpers.js';

export type OfficeArt = 'docx' | 'xlsx' | 'pptx';

export interface OfficeOffen {
  adresse: string;
  herkunft: string;
  ausweis: string;
  gueltigBis: number;
  name: string | null;
  schreiben: boolean;
  besitzer: boolean;
  mitbearbeiten: boolean;
}

export interface OfficeFassung {
  id: string;
  size: number;
  standAt: string;
  person: string | null;
}

export const officeApi = {
  an: () => request<{ an: boolean; endungen: string[] }>('GET', '/office'),
  anlegen: (art: OfficeArt, name: string) =>
    request<AttachmentDto>('POST', '/office', { body: { art, name } }),
  oeffnen: (id: string, sprache: string, nurLesen: boolean) =>
    request<OfficeOffen>('POST', `/office/${id}/oeffnen`, { body: { sprache, nurLesen } }),
  mitbearbeiten: (id: string, an: boolean) =>
    request<void>('PUT', `/office/${id}/mitbearbeiten`, { body: { an } }),
  fassungen: (id: string) => request<OfficeFassung[]>('GET', `/office/${id}/fassungen`),
  zurueckholen: (id: string, fassung: string) =>
    request<void>('POST', `/office/${id}/fassungen/${fassung}`),
};

interface Stand {
  /** `null`: noch nicht gefragt (oder ohne Netz gescheitert). */
  endungen: string[] | null;
}

const useStand = create<Stand>(() => ({ endungen: null }));
let laufend: Promise<void> | null = null;

function fragen(): void {
  if (useStand.getState().endungen !== null) return;
  laufend ??= officeApi
    .an()
    .then(({ endungen }) => useStand.setState({ endungen }))
    .catch(() => undefined)
    .finally(() => {
      laufend = null;
    });
}

/** Welche Endungen der Server bearbeiten kann; leer, wenn er es nicht anbietet. */
function useEndungen(): string[] {
  const endungen = useStand((s) => s.endungen);
  useEffect(fragen, []);
  return endungen ?? [];
}

export function useOfficeSichtbar(): boolean {
  return useEndungen().length > 0;
}

export function officeEndung(name: string | null | undefined): string {
  return /\.([a-z0-9]+)$/i.exec(name ?? '')?.[1]?.toLowerCase() ?? '';
}

/** Lässt sich diese Datei hier öffnen? Verschlüsselte nie: Der Server müsste sie lesen. */
export function useOeffenbar(datei: AttachmentDto | undefined): boolean {
  const endungen = useEndungen();
  return (
    datei !== undefined &&
    endungen.includes(officeEndung(datei.fileName)) &&
    !/^(blob:|\/e2e-medien\/)/.test(mediaSrc(datei))
  );
}
