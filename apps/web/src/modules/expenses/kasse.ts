import type { AttachmentDto } from '@initiative/shared';
import { request } from '../../lib/api.js';
import { tr } from '../../lib/sprache.js';

/**
 * Mitgliedsbeiträge und Kasse – Typen, Aufrufe und die reine Zeitraum-Rechnung.
 *
 * Soll und Ist rechnet der Server (`services/kasse.rs`). Hier steht nur, was
 * das Formular „Zahlung erfassen“ vorab braucht: Welche Zeiträume gibt es ab
 * einem Monat, und was kosten n davon. Dieselben Regeln wie auf dem Server –
 * Zeiträume ab dem Monat des Regel-Beginns, Fälligkeitstag auf das Monatsende
 * gekürzt –, damit Vorschlag und Ergebnis zusammenpassen.
 */

export type Periode = 'monat' | 'quartal' | 'jahr' | 'einmalig';
export type Methode = 'bar' | 'ueberweisung' | 'paypal' | 'sonstiges';
export type Kategorie = 'beitrag' | 'spende' | 'einnahme' | 'ausgabe';

export const PERIODE_TEXT: Record<Periode, string> = {
  monat: tr('monatlich'),
  quartal: tr('quartalsweise'),
  jahr: tr('jährlich'),
  einmalig: tr('einmalig'),
};

export const METHODE_TEXT: Record<Methode, string> = {
  bar: tr('Bar'),
  ueberweisung: tr('Überweisung'),
  paypal: tr('PayPal'),
  sonstiges: tr('Sonstiges'),
};

export const KATEGORIE_TEXT: Record<Kategorie, string> = {
  beitrag: tr('Beitrag'),
  spende: tr('Spende'),
  einnahme: tr('Sonstige Einnahme'),
  ausgabe: tr('Ausgabe'),
};

export interface Ausnahme {
  regelId: string;
  userId: string;
  art: 'normal' | 'ermaessigt' | 'befreit';
  betragCents: number | null;
  ab: string | null;
  bis: string | null;
  notiz: string | null;
}

export interface Regel {
  id: string;
  name: string;
  betragCents: number;
  currency: string;
  periode: Periode;
  beginn: string;
  ende: string | null;
  faelligTag: number;
  mitglieder: Ausnahme[];
}

export interface ZeitraumStand {
  beginn: string;
  ende: string;
  faellig: string;
  bezeichnung: string;
  sollCents: number;
  istCents: number;
  status: 'bezahlt' | 'teilweise' | 'offen' | 'kommend';
  ueberfaellig: boolean;
}

export interface RegelKonto {
  regelId: string;
  currency: string;
  art: string;
  betragCents: number;
  sollFaelligCents: number;
  bezahltCents: number;
  offenCents: number;
  guthabenCents: number;
  bezahltBis: string | null;
  offenSeit: string | null;
  naechsteFaelligkeit: string | null;
  zeitraeume: ZeitraumStand[];
}

export interface Betrag {
  currency: string;
  cents: number;
}

export interface MitgliedKonto {
  userId: string;
  offen: Betrag[];
  guthaben: Betrag[];
  ueberfaellig: boolean;
  regeln: RegelKonto[];
}

export interface ZeitraumSumme {
  regelId: string;
  currency: string;
  beginn: string;
  ende: string;
  faellig: string;
  bezeichnung: string;
  sollCents: number;
  istCents: number;
  bezahlt: number;
  offen: number;
}

export interface Zahlung {
  id: string;
  conversationId: string;
  regelId: string;
  userId: string | null;
  betragCents: number;
  bezahltAm: string;
  methode: Methode;
  notiz: string | null;
  vonPeriode: string | null;
  bisPeriode: string | null;
  status: 'bestaetigt' | 'gemeldet' | 'abgelehnt';
  erfasstVon: string | null;
  bestaetigtVon: string | null;
  bestaetigtAt: string | null;
  createdAt: string;
}

export interface Einstellungen {
  mitgliederSehenStatus: boolean;
  kassenbuchFuerMitglieder: boolean;
  erinnernTage: number | null;
  erinnernMail: boolean;
  wochenbericht: boolean;
}

export interface Rechte {
  admin: boolean;
  kassenwart: boolean;
  verwalten: boolean;
  siehtAlle: boolean;
  siehtKassenbuch: boolean;
}

export interface KasseUebersicht {
  conversationId: string;
  heute: string;
  rechte: Rechte;
  einstellungen: Einstellungen;
  kassenwarte: string[];
  regeln: Regel[];
  konten: MitgliedKonto[];
  summen: ZeitraumSumme[];
  meldungen: Zahlung[];
}

export interface Buchung {
  id: string;
  art: 'einnahme' | 'ausgabe';
  kategorie: Kategorie;
  betragCents: number;
  currency: string;
  datum: string;
  titel: string;
  notiz: string | null;
  personId: string | null;
  zahlungId: string | null;
  expenseId: string | null;
  beleg: AttachmentDto | null;
  erfasstVon: string | null;
  saldoCents: number;
  createdAt: string;
}

export interface Saldo {
  currency: string;
  einnahmenCents: number;
  ausgabenCents: number;
  saldoCents: number;
}

const basis = (chat: string) => `/kasse/${chat}`;

export const kasseApi = {
  uebersicht: (chat: string) => request<KasseUebersicht>('GET', basis(chat)),
  einstellungen: (chat: string, body: Einstellungen) =>
    request<Einstellungen>('PUT', `${basis(chat)}/einstellungen`, { body }),
  kassenwart: (chat: string, userId: string, an: boolean) =>
    request<void>(an ? 'PUT' : 'DELETE', `${basis(chat)}/kassenwarte/${userId}`),
  regelAnlegen: (chat: string, body: Partial<Omit<Regel, 'id' | 'mitglieder'>>) =>
    request<{ id: string }>('POST', `${basis(chat)}/regeln`, { body }),
  regelAendern: (chat: string, id: string, body: Partial<Omit<Regel, 'id' | 'mitglieder'>>) =>
    request<void>('PATCH', `${basis(chat)}/regeln/${id}`, { body }),
  regelEntfernen: (chat: string, id: string) =>
    request<void>('DELETE', `${basis(chat)}/regeln/${id}`),
  ausnahme: (
    chat: string,
    regelId: string,
    userId: string,
    body: Pick<Ausnahme, 'art' | 'betragCents' | 'ab' | 'bis' | 'notiz'> | null,
  ) =>
    body
      ? request<void>('PUT', `${basis(chat)}/regeln/${regelId}/mitglieder/${userId}`, { body })
      : request<void>('DELETE', `${basis(chat)}/regeln/${regelId}/mitglieder/${userId}`),
  zahlungen: (chat: string, userId?: string) =>
    request<{ items: Zahlung[] }>('GET', `${basis(chat)}/zahlungen`, { query: { userId } }),
  zahlungAnlegen: (
    chat: string,
    body: {
      regelId: string;
      userId?: string;
      betragCents: number;
      bezahltAm?: string;
      methode: Methode;
      notiz?: string;
      vonPeriode?: string;
      bisPeriode?: string;
    },
  ) => request<Zahlung>('POST', `${basis(chat)}/zahlungen`, { body }),
  bestaetigen: (chat: string, id: string) =>
    request<Zahlung>('POST', `${basis(chat)}/zahlungen/${id}/bestaetigen`),
  ablehnen: (chat: string, id: string) =>
    request<Zahlung>('POST', `${basis(chat)}/zahlungen/${id}/ablehnen`),
  zahlungEntfernen: (chat: string, id: string) =>
    request<void>('DELETE', `${basis(chat)}/zahlungen/${id}`),
  buchungen: (chat: string) =>
    request<{ items: Buchung[]; salden: Saldo[] }>('GET', `${basis(chat)}/buchungen`),
  buchungAnlegen: (
    chat: string,
    body: {
      kategorie?: Kategorie;
      betragCents?: number;
      currency?: string;
      datum?: string;
      titel?: string;
      notiz?: string;
      personId?: string;
      expenseId?: string;
      belegId?: string | null;
    },
  ) => request<{ id: string }>('POST', `${basis(chat)}/buchungen`, { body }),
  buchungAendern: (chat: string, id: string, body: { belegId?: string | null; notiz?: string }) =>
    request<void>('PATCH', `${basis(chat)}/buchungen/${id}`, { body }),
  buchungEntfernen: (chat: string, id: string) =>
    request<void>('DELETE', `${basis(chat)}/buchungen/${id}`),
  export: (chat: string, was: 'konten' | 'kassenbuch') =>
    request<Blob>('GET', `${basis(chat)}/export`, { query: { was }, raw: true }),
};

/* ---------- Reine Zeitraum-Rechnung (wie services/kasse.rs) ---------------- */

/** `YYYY-MM-DD` ohne Zeitzonen-Überraschung. */
export function datum(jahr: number, monat: number, tag: number): string {
  return `${String(jahr).padStart(4, '0')}-${String(monat).padStart(2, '0')}-${String(tag).padStart(2, '0')}`;
}

function teile(iso: string): [number, number, number] {
  const [j, m, t] = iso.split('-').map(Number);
  return [j ?? 1970, m ?? 1, t ?? 1];
}

export function tageImMonat(jahr: number, monat: number): number {
  // Tag 0 des Folgemonats ist der letzte dieses Monats – in UTC, damit keine
  // Sommerzeit dazwischenfunkt.
  return new Date(Date.UTC(jahr, monat, 0)).getUTCDate();
}

/** Der Erste des Monats `n` Monate nach dem Monat von `iso`. */
export function monatsanfangPlus(iso: string, n: number): string {
  const [j, m] = teile(iso);
  const gesamt = j * 12 + (m - 1) + n;
  return datum(Math.floor(gesamt / 12), (gesamt % 12) + 1, 1);
}

export function faelligkeit(monatIso: string, tag: number): string {
  const [j, m] = teile(monatIso);
  return datum(j, m, Math.min(Math.max(tag, 1), tageImMonat(j, m)));
}

const MONATE = [
  tr('Jan'),
  tr('Feb'),
  tr('Mär'),
  tr('Apr'),
  tr('Mai'),
  tr('Jun'),
  tr('Jul'),
  tr('Aug'),
  tr('Sep'),
  tr('Okt'),
  tr('Nov'),
  tr('Dez'),
];

export interface Zeitraum {
  beginn: string;
  ende: string;
  faellig: string;
}

function monate(periode: Periode): number {
  return periode === 'monat' ? 1 : periode === 'quartal' ? 3 : periode === 'jahr' ? 12 : 0;
}

/** Zeitraum Nummer `k` einer Regel (ab 0); `null` nach dem Ende. */
export function zeitraum(
  regel: Pick<Regel, 'periode' | 'beginn' | 'ende' | 'faelligTag'>,
  k: number,
): Zeitraum | null {
  if (regel.periode === 'einmalig') {
    return k === 0 ? { beginn: regel.beginn, ende: regel.beginn, faellig: regel.beginn } : null;
  }
  const n = monate(regel.periode);
  const beginn = monatsanfangPlus(regel.beginn, k * n);
  if (regel.ende && beginn > regel.ende) return null;
  const naechster = monatsanfangPlus(beginn, n);
  const [j, m] = teile(naechster);
  const vorher = m === 1 ? datum(j - 1, 12, 31) : datum(j, m - 1, tageImMonat(j, m - 1));
  return { beginn, ende: vorher, faellig: faelligkeit(beginn, regel.faelligTag) };
}

/** Die Nummer des Zeitraums, in dem `iso` liegt (0, falls davor). */
export function nummer(regel: Pick<Regel, 'periode' | 'beginn'>, iso: string): number {
  if (regel.periode === 'einmalig' || iso <= regel.beginn) return 0;
  const [j1, m1] = teile(regel.beginn);
  const [j2, m2] = teile(iso);
  return Math.floor(Math.max(0, (j2 - j1) * 12 + (m2 - m1)) / monate(regel.periode));
}

export function bezeichnung(regel: Pick<Regel, 'periode'>, z: Zeitraum): string {
  const [jb, mb] = teile(z.beginn);
  const [je, me] = teile(z.ende);
  const m = (x: number) => MONATE[x - 1] ?? '';
  switch (regel.periode) {
    case 'einmalig': {
      const [j, mo, t] = teile(z.faellig);
      return `${String(t).padStart(2, '0')}.${String(mo).padStart(2, '0')}.${j}`;
    }
    case 'monat':
      return `${m(mb)} ${jb}`;
    default:
      if (regel.periode === 'jahr' && mb === 1) return String(jb);
      return jb === je ? `${m(mb)}–${m(me)} ${jb}` : `${m(mb)} ${jb}–${m(me)} ${je}`;
  }
}

/**
 * Vorschlag für „Zahlung erfassen“: ab dem ersten offenen Zeitraum `anzahl`
 * Zeiträume – mit Beginn des ersten und des letzten (so erwartet es der
 * Server) und dem Betrag dafür.
 */
export function vorschlag(
  regel: Pick<Regel, 'periode' | 'beginn' | 'ende' | 'faelligTag'>,
  ab: string,
  anzahl: number,
  betragJeZeitraum: number,
): { von: string; bis: string; betragCents: number; text: string } | null {
  const k0 = nummer(regel, ab);
  const erster = zeitraum(regel, k0);
  if (!erster) return null;
  let letzter = erster;
  let n = 1;
  for (let k = k0 + 1; n < Math.max(1, anzahl); k += 1) {
    const z = zeitraum(regel, k);
    if (!z) break;
    letzter = z;
    n += 1;
  }
  const text =
    n === 1
      ? bezeichnung(regel, erster)
      : tr('{bezeichnung} bis {bezeichnung2}', {
          bezeichnung: bezeichnung(regel, erster),
          bezeichnung2: bezeichnung(regel, letzter),
        });
  return { von: erster.beginn, bis: letzter.beginn, betragCents: n * betragJeZeitraum, text };
}

/** „31.03.2027“ */
export function datumText(iso: string | null | undefined): string {
  if (!iso) return '';
  const [j, m, t] = teile(iso);
  return `${String(t).padStart(2, '0')}.${String(m).padStart(2, '0')}.${j}`;
}
