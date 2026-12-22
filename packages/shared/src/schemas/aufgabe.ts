/**
 * Aufgaben (je Chat) und Mitfahrgelegenheiten (je Termin) – gespiegelt aus
 * `services/aufgaben.rs` und `services/fahrten.rs` der API.
 */

export interface AufgabeDto {
  id: string;
  conversationId: string;
  createdBy: string | null;
  /** Die Karte im Chat; `null`, wenn sie gelöscht wurde. */
  messageId: string | null;
  titel: string;
  beschreibung: string | null;
  /** „Wer will“: jedes Mitglied darf übernehmen, solange niemand zuständig ist. */
  werWill: boolean;
  zustaendig: string[];
  frist: string | null;
  eventId: string | null;
  eventTitel: string | null;
  /** Erinnerung so viele Minuten vor der Frist. */
  erinnernMin: number | null;
  /** 1 niedrig, 2 normal, 3 hoch. */
  prioritaet: 1 | 2 | 3 | null;
  erledigtAt: string | null;
  erledigtVon: string | null;
  /** Vom Server zum Zeitpunkt der Antwort berechnet. */
  ueberfaellig: boolean;
  createdAt: string;
  updatedAt: string;
}

export type FahrtAnfrageStatus = 'offen' | 'bestaetigt' | 'abgelehnt';

export interface FahrtAnfrageDto {
  id: string;
  userId: string;
  status: FahrtAnfrageStatus;
  createdAt: string;
}

export interface FahrtAngebotDto {
  id: string;
  userId: string;
  ort: string | null;
  abfahrt: string | null;
  plaetze: number;
  belegt: number;
  frei: number;
  autoBestaetigen: boolean;
  anfragen: FahrtAnfrageDto[];
  createdAt: string;
}

export interface FahrtGesuchDto {
  id: string;
  userId: string;
  ort: string | null;
  createdAt: string;
}

export interface FahrtenDto {
  eventId: string;
  angebote: FahrtAngebotDto[];
  gesuche: FahrtGesuchDto[];
}
