/**
 * Sitzungen (`/meetings`, `modules/meetings.rs` im Server).
 *
 * Eigene Datei neben `api.ts` (wie `uebersichtApi.ts`): Der Vertrag gehört
 * genau zu diesem Modul und benutzt denselben `request`.
 */
import type { AttachmentDto } from '@initiative/shared';
import { request } from '../../lib/api.js';

export type Mehrheit = 'einfach' | 'absolut' | 'zweidrittel';
export type SitzungStatus = 'vorbereitung' | 'laufend' | 'beendet' | 'freigegeben';
export type TopStatus = 'vorgeschlagen' | 'angenommen' | 'abgelehnt' | 'zusammengefuehrt';
export type Anwesenheit = 'anwesend' | 'entschuldigt' | 'abwesend';
export type Ergebnis = 'angenommen' | 'abgelehnt';

export interface TopDto {
  id: string;
  position: number;
  titel: string;
  beschreibung: string | null;
  vorgeschlagenVon: string | null;
  vorgeschlagenVonName: string | null;
  dauerMin: number | null;
  status: TopStatus;
  zusammengefuehrtIn: string | null;
  notizen: string;
  anhaenge: AttachmentDto[];
}

export interface BeschlussDto {
  id: string;
  meetingId: string;
  topId: string | null;
  position: number;
  text: string;
  ja: number | null;
  nein: number | null;
  enthaltung: number | null;
  ergebnis: Ergebnis | null;
  pollId: string | null;
  geheim: boolean;
  createdAt: string;
}

export interface TeilnehmerDto {
  userId: string;
  name: string;
  anwesenheit: Anwesenheit | null;
}

export interface SitzungDto {
  id: string;
  conversationId: string;
  eventId: string | null;
  messageId: string | null;
  createdBy: string | null;
  titel: string;
  beginn: string;
  ort: string | null;
  leitungId: string | null;
  protokollId: string | null;
  /** Protokollführung an ein Amt: wer es gerade hat (statt einer Person). */
  protokollAmtId: string | null;
  mehrheit: Mehrheit;
  status: SitzungStatus;
  aktuellerTop: string | null;
  gaeste: string[];
  protokollText: string | null;
  protokollFassung: number;
  freigegebenAt: string | null;
  freigegebenVon: string | null;
  protokollMessageId: string | null;
  pdfMessageId: string | null;
  createdAt: string;
  updatedAt: string;
  tops: TopDto[];
  beschluesse: BeschlussDto[];
  teilnehmer: TeilnehmerDto[];
  rechte: { leiten: boolean; protokollieren: boolean; vorschlagen: boolean };
}

export interface SitzungKurzDto {
  id: string;
  conversationId: string;
  eventId: string | null;
  titel: string;
  beginn: string;
  ort: string | null;
  status: SitzungStatus;
  topAnzahl: number;
  beschlussAnzahl: number;
  freigegebenAt: string | null;
}

export interface BeschlussEintragDto {
  id: string;
  meetingId: string;
  meetingTitel: string;
  beginn: string;
  meetingStatus: SitzungStatus;
  topId: string | null;
  topTitel: string | null;
  text: string;
  ja: number | null;
  nein: number | null;
  enthaltung: number | null;
  ergebnis: Ergebnis | null;
  geheim: boolean;
}

export interface SitzungAnlegen {
  conversationId: string;
  titel?: string;
  beginn?: string;
  eventId?: string | null;
  ort?: string | null;
  leitungId?: string | null;
  protokollId?: string | null;
  protokollAmtId?: string | null;
  mehrheit?: Mehrheit;
}

export interface BeschlussEingabe {
  topId?: string | null;
  text?: string;
  ja?: number | null;
  nein?: number | null;
  enthaltung?: number | null;
  ergebnis?: Ergebnis | null;
}

interface Liste<T> {
  items: T[];
}

const m = (id: string) => `/meetings/${encodeURIComponent(id)}`;

export const sitzungApi = {
  anlegen: (eingabe: SitzungAnlegen) => request<SitzungDto>('POST', '/meetings', { body: eingabe }),
  laden: (id: string) => request<SitzungDto>('GET', m(id)),
  aendern: (
    id: string,
    eingabe: Partial<
      Pick<
        SitzungDto,
        | 'titel'
        | 'beginn'
        | 'ort'
        | 'leitungId'
        | 'protokollId'
        | 'protokollAmtId'
        | 'mehrheit'
        | 'aktuellerTop'
        | 'gaeste'
      > & { status: Exclude<SitzungStatus, 'freigegeben'> }
    >,
  ) => request<SitzungDto>('PATCH', m(id), { body: eingabe }),
  loeschen: (id: string) => request<void>('DELETE', m(id)),
  imChat: (chat: string) =>
    request<Liste<SitzungKurzDto>>('GET', `/conversations/${encodeURIComponent(chat)}/meetings`),
  amTermin: (termin: string) =>
    request<Liste<SitzungKurzDto>>(
      'GET',
      `/calendar/events/${encodeURIComponent(termin)}/meetings`,
    ),
  beschluesse: (chat: string, filter: { q?: string; von?: string; bis?: string } = {}) =>
    request<Liste<BeschlussEintragDto>>(
      'GET',
      `/conversations/${encodeURIComponent(chat)}/beschluesse`,
      { query: filter },
    ),
  topVorschlagen: (
    id: string,
    eingabe: {
      titel: string;
      beschreibung?: string | null;
      dauerMin?: number | null;
      attachmentIds?: string[];
    },
  ) => request<SitzungDto>('POST', `${m(id)}/tops`, { body: eingabe }),
  topAendern: (
    id: string,
    top: string,
    eingabe: Partial<Pick<TopDto, 'titel' | 'beschreibung' | 'dauerMin' | 'notizen'>> & {
      status?: Exclude<TopStatus, 'zusammengefuehrt'>;
    },
  ) => request<SitzungDto>('PATCH', `${m(id)}/tops/${top}`, { body: eingabe }),
  topLoeschen: (id: string, top: string) => request<SitzungDto>('DELETE', `${m(id)}/tops/${top}`),
  reihenfolge: (id: string, ids: string[]) =>
    request<SitzungDto>('POST', `${m(id)}/tops/reihenfolge`, { body: { ids } }),
  zusammenfuehren: (id: string, top: string, ziel: string) =>
    request<SitzungDto>('POST', `${m(id)}/tops/${top}/zusammenfuehren`, { body: { ziel } }),
  anwesenheit: (id: string, userId: string, status: Anwesenheit | null) =>
    request<SitzungDto>('PUT', `${m(id)}/anwesenheit`, { body: { userId, status } }),
  beschlussAnlegen: (id: string, eingabe: BeschlussEingabe) =>
    request<SitzungDto>('POST', `${m(id)}/beschluesse`, { body: eingabe }),
  beschlussAendern: (id: string, b: string, eingabe: BeschlussEingabe) =>
    request<SitzungDto>('PATCH', `${m(id)}/beschluesse/${b}`, { body: eingabe }),
  beschlussLoeschen: (id: string, b: string) =>
    request<SitzungDto>('DELETE', `${m(id)}/beschluesse/${b}`),
  abstimmungStarten: (id: string, b: string, geheim: boolean) =>
    request<SitzungDto>('POST', `${m(id)}/beschluesse/${b}/abstimmung`, { body: { geheim } }),
  abstimmungUebernehmen: (id: string, b: string) =>
    request<SitzungDto>('POST', `${m(id)}/beschluesse/${b}/abstimmung/uebernehmen`),
  protokollSpeichern: (id: string, text: string) =>
    request<SitzungDto>('PUT', `${m(id)}/protokoll`, { body: { text } }),
  freigeben: (id: string, fassung: number, pdfAttachmentId: string | null) =>
    request<SitzungDto>('POST', `${m(id)}/freigeben`, { body: { fassung, pdfAttachmentId } }),
};
