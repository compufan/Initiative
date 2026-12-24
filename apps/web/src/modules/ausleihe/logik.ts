import type { AusleiheDto, GegenstandDto } from './typen.js';
import { gebiet, tr } from '../../lib/sprache.js';

/** Grenzen wie in `services/ausleihe.rs`. */
export const NAME_MAX = 120;
export const KURZ_MAX = 120;
export const TEXT_MAX = 2000;
export const MENGE_MAX = 9999;

const OFFEN = new Set(['angefragt', 'reserviert', 'ausgeliehen', 'rueckgabe']);

export function istOffen(a: Pick<AusleiheDto, 'status'>): boolean {
  return OFFEN.has(a.status);
}

/** Überfällig – live gerechnet, nicht nur zum Zeitpunkt der Serverantwort. */
export function istUeberfaellig(
  a: Pick<AusleiheDto, 'status' | 'bis'>,
  jetzt: Date = new Date(),
): boolean {
  return a.status === 'ausgeliehen' && !!a.bis && new Date(a.bis).getTime() <= jetzt.getTime();
}

/** Ein belegter Zeitraum `[von, bis)` in Millisekunden; `bis` null = offen. */
export interface Belegung {
  von: number;
  bis: number | null;
  menge: number;
}

/** Spiegel von `belegung` im Server: Eine überfällige Ausleihe belegt offen. */
export function belegung(
  a: Pick<AusleiheDto, 'status' | 'von' | 'bis' | 'menge' | 'entleiherImChat'>,
  jetzt: number,
): Belegung | null {
  const von = new Date(a.von).getTime();
  const bis = a.bis ? new Date(a.bis).getTime() : null;
  if (a.status === 'ausgeliehen' || a.status === 'rueckgabe') {
    return {
      von: Math.min(von, jetzt),
      bis: bis !== null && bis > jetzt ? bis : null,
      menge: a.menge,
    };
  }
  if (a.status === 'reserviert' && a.entleiherImChat) return { von, bis, menge: a.menge };
  return null;
}

/** Die höchste gleichzeitige Belegung in `[von, bis)` – wie im Server. */
export function hoechsteBelegung(belegt: Belegung[], von: number, bis: number | null): number {
  const enthaelt = (b: Belegung, t: number) => b.von <= t && (b.bis === null || b.bis > t);
  const punkte = [
    von,
    ...belegt.filter((b) => b.von > von && (bis === null || b.von < bis)).map((b) => b.von),
  ];
  return Math.max(
    0,
    ...punkte.map((t) => belegt.filter((b) => enthaelt(b, t)).reduce((s, b) => s + b.menge, 0)),
  );
}

/** Wie viele Stück im Zeitraum frei sind (für den Hinweis im Formular). */
export function freiImZeitraum(
  g: Pick<GegenstandDto, 'menge' | 'ausleihen'>,
  von: Date,
  bis: Date | null,
  jetzt: Date = new Date(),
): number {
  const t = jetzt.getTime();
  const belegt = g.ausleihen.map((a) => belegung(a, t)).filter((b): b is Belegung => b !== null);
  return Math.max(0, g.menge - hoechsteBelegung(belegt, von.getTime(), bis ? bis.getTime() : null));
}

export type Ansicht = 'alle' | 'ausgeliehen' | 'meine' | 'ueberfaellig' | 'anfragen';

/** Passt ein Gegenstand in die Ansicht? „Anfragen“: was auf mich wartet. */
export function passt(
  g: GegenstandDto,
  ansicht: Ansicht,
  ich: string,
  jetzt = new Date(),
): boolean {
  switch (ansicht) {
    case 'alle':
      return true;
    case 'ausgeliehen':
      return g.ausleihen.some((a) => a.status === 'ausgeliehen' || a.status === 'rueckgabe');
    case 'meine':
      return g.ausleihen.some((a) => a.entleiherId === ich && istOffen(a));
    case 'ueberfaellig':
      return g.ausleihen.some((a) => istUeberfaellig(a, jetzt));
    case 'anfragen':
      return (
        g.rechte.verwalten &&
        g.ausleihen.some((a) => a.status === 'angefragt' || a.status === 'rueckgabe')
      );
  }
}

export function zaehlen(liste: GegenstandDto[], ich: string, jetzt = new Date()) {
  const n = (a: Ansicht) => liste.filter((g) => passt(g, a, ich, jetzt)).length;
  return {
    alle: liste.length,
    ausgeliehen: n('ausgeliehen'),
    meine: n('meine'),
    ueberfaellig: n('ueberfaellig'),
    anfragen: n('anfragen'),
  };
}

/** Nach Kategorie, dann Name – wie der Server. */
export function sortieren(liste: GegenstandDto[]): GegenstandDto[] {
  return [...liste].sort(
    (a, b) =>
      (a.kategorie ?? '').localeCompare(b.kategorie ?? '', 'de') ||
      a.name.localeCompare(b.name, 'de'),
  );
}

export const STATUS_TEXT: Record<AusleiheDto['status'], string> = {
  angefragt: tr('angefragt'),
  reserviert: tr('reserviert'),
  ausgeliehen: tr('ausgeliehen'),
  rueckgabe: tr('Rückgabe gemeldet'),
  zurueck: tr('zurück'),
  abgelehnt: tr('abgelehnt'),
  storniert: tr('abgesagt'),
};

/** Was ich an einer Ausleihe tun kann – Spiegel der Regeln im Server. */
export interface Aktionen {
  bestaetigen: boolean;
  ablehnen: boolean;
  stornieren: boolean;
  uebergeben: boolean;
  zurueckgeben: boolean;
  empfangen: boolean;
  zurueckfordern: boolean;
  verlaengern: boolean;
}

export function aktionen(a: AusleiheDto, g: Pick<GegenstandDto, 'rechte'>, ich: string): Aktionen {
  const v = g.rechte.verwalten;
  const meine = a.entleiherId === ich;
  return {
    bestaetigen: v && a.status === 'angefragt',
    ablehnen: v && a.status === 'angefragt',
    stornieren: (meine || v) && (a.status === 'angefragt' || a.status === 'reserviert'),
    uebergeben: v && a.status === 'reserviert',
    zurueckgeben: meine && a.status === 'ausgeliehen',
    empfangen: v && (a.status === 'rueckgabe' || (a.status === 'ausgeliehen' && !meine)),
    zurueckfordern: g.rechte.zurueckfordern && a.status === 'ausgeliehen' && !meine,
    verlaengern: v && (a.status === 'ausgeliehen' || a.status === 'reserviert'),
  };
}

/** „heute 18:00“, „morgen“, „Fr., 3.1.“ – kurz für Listen. */
export function datumText(iso: string, jetzt: Date = new Date()): string {
  const d = new Date(iso);
  const tag = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const tage = Math.round((tag(d) - tag(jetzt)) / 86_400_000);
  const uhr = d.toLocaleTimeString(gebiet(), { hour: '2-digit', minute: '2-digit' });
  if (tage === 0) return tr('heute {uhr}', { uhr });
  if (tage === 1) return tr('morgen {uhr}', { uhr });
  if (tage === -1) return tr('gestern {uhr}', { uhr });
  return d.toLocaleDateString(gebiet(), {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    ...(d.getFullYear() !== jetzt.getFullYear() ? { year: 'numeric' } : {}),
  });
}
