/** Dienstpläne – wie `services::dienstplaene` im Server sie liefert. */

export type RhythmusArt = 'taeglich' | 'woechentlich' | 'monatlich' | 'termine';

export interface DienstPersonDto {
  userId: string;
  position: number;
  pauseVon: string | null;
  pauseBis: string | null;
  /** Bis wann die Person laut Profil abwesend ist (nur während). */
  abwesendBis: string | null;
  /** Wie viele Dienste sie schon hatte. */
  anzahl: number;
}

export interface DienstDto {
  id: string;
  dienstplanId: string;
  beginn: string;
  ende: string;
  personen: string[];
  getauscht: boolean;
  erledigtAt: string | null;
  erledigtVon: string | null;
}

export type TauschStatus = 'offen' | 'angenommen' | 'abgelehnt' | 'zurueckgezogen' | 'verfallen';

export interface TauschDto {
  id: string;
  dienstplanId: string;
  dienstId: string | null;
  dienstBeginn: string;
  von: string;
  /** `null`: an alle („Wer übernimmt?“). */
  an: string | null;
  gegenDienstId: string | null;
  gegenBeginn: string | null;
  status: TauschStatus;
  angenommenVon: string | null;
  createdAt: string;
  entschiedenAt: string | null;
}

export interface DienstplanDto {
  id: string;
  conversationId: string;
  createdBy: string | null;
  name: string;
  art: RhythmusArt;
  rrule: string | null;
  rhythmusText: string;
  eventId: string | null;
  eventTitel: string | null;
  beginn: string;
  ende: string | null;
  zeitzone: string;
  plaetze: number;
  erinnernStd: number | null;
  karte: boolean;
  personen: DienstPersonDto[];
  /** Der laufende und die nächsten acht. */
  dienste: DienstDto[];
  verlauf: DienstDto[];
  tausche: TauschDto[];
  darfBearbeiten: boolean;
  /** Verwalten darf auch, wer dieses Amt gerade hat. */
  verwaltungAmtId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MeinDienst {
  dienst: DienstDto;
  name: string;
  conversationId: string;
  zeitzone: string;
}

export interface MeineDienste {
  dienste: MeinDienst[];
  tausche: (TauschDto & { name: string; conversationId: string; zeitzone: string })[];
}

export interface RhythmusEingabe {
  art: RhythmusArt;
  wochentage?: string[];
  alleNWochen?: number;
  eventId?: string | null;
}

export interface DienstplanEingabe {
  name?: string;
  personen?: string[];
  rhythmus?: RhythmusEingabe;
  startDatum?: string;
  uhrzeit?: string;
  endDatum?: string | null;
  zeitzone?: string;
  plaetze?: number;
  erinnernStd?: number | null;
  karte?: boolean;
  verwaltungAmtId?: string | null;
}
