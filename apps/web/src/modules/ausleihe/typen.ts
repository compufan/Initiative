import type { AttachmentDto } from '@initiative/shared';

/** Spiegel der DTOs aus `services/ausleihe.rs`. */
export type AusleiheStatus =
  'angefragt' | 'reserviert' | 'ausgeliehen' | 'rueckgabe' | 'zurueck' | 'abgelehnt' | 'storniert';

export interface AusleiheDto {
  id: string;
  gegenstandId: string;
  entleiherId: string | null;
  entleiherName: string | null;
  entleiherImChat: boolean;
  menge: number;
  status: AusleiheStatus;
  von: string;
  bis: string | null;
  notiz: string | null;
  rueckgabeNotiz: string | null;
  eventId: string | null;
  eventTitel: string | null;
  angelegtVon: string | null;
  bestaetigtVon: string | null;
  bestaetigtAt: string | null;
  ausgegebenAt: string | null;
  rueckgabeGemeldetAt: string | null;
  zurueckAt: string | null;
  zurueckVon: string | null;
  zurueckgefordertAt: string | null;
  ueberfaellig: boolean;
  createdAt: string;
}

export interface GegenstandDto {
  id: string;
  conversationId: string;
  name: string;
  beschreibung: string | null;
  kategorie: string | null;
  menge: number;
  lagerort: string | null;
  /** null: gehört der Gruppe. */
  besitzerId: string | null;
  besitzerName: string | null;
  besitzerWeg: boolean;
  zustand: string | null;
  foto: AttachmentDto | null;
  createdBy: string | null;
  verfuegbar: number;
  ausleihen: AusleiheDto[];
  rechte: { verwalten: boolean; zurueckfordern: boolean };
  createdAt: string;
  updatedAt: string;
}

export interface GegenstandMitVerlauf extends GegenstandDto {
  verlauf: AusleiheDto[];
}

export interface GegenstandEingabe {
  name?: string;
  beschreibung?: string | null;
  kategorie?: string | null;
  menge?: number;
  lagerort?: string | null;
  besitzerId?: string | null;
  gruppe?: boolean;
  zustand?: string | null;
  fotoId?: string | null;
}

export interface AusleihenEingabe {
  menge?: number;
  von?: string | null;
  bis?: string | null;
  notiz?: string | null;
  eventId?: string | null;
  entleiherId?: string | null;
}
