import type { AufgabeDto } from '@initiative/shared';
import { gebiet, tr } from '../../lib/sprache.js';

/** Grenzen wie in `services/aufgaben.rs`. */
export const TITEL_MAX = 200;
export const BESCHREIBUNG_MAX = 2000;

/** Erinnerung vor der Frist – die Auswahl im Formular (Minuten). */
export const ERINNERN_WAHL: { minuten: number; label: string }[] = [
  { minuten: 60, label: tr('1 Stunde vorher') },
  { minuten: 180, label: tr('3 Stunden vorher') },
  { minuten: 1440, label: tr('1 Tag vorher') },
  { minuten: 2880, label: tr('2 Tage vorher') },
  { minuten: 10080, label: tr('1 Woche vorher') },
];

export const PRIORITAETEN: { wert: 1 | 2 | 3; label: string }[] = [
  { wert: 3, label: tr('Hoch') },
  { wert: 2, label: tr('Normal') },
  { wert: 1, label: tr('Niedrig') },
];

export function prioritaetLabel(p: AufgabeDto['prioritaet']): string | null {
  return PRIORITAETEN.find((eintrag) => eintrag.wert === p)?.label ?? null;
}

/** Überfällig – live gerechnet, nicht nur zum Zeitpunkt der Serverantwort. */
export function istUeberfaellig(
  aufgabe: Pick<AufgabeDto, 'frist' | 'erledigtAt'>,
  jetzt: Date = new Date(),
): boolean {
  if (aufgabe.erledigtAt || !aufgabe.frist) return false;
  return new Date(aufgabe.frist).getTime() <= jetzt.getTime();
}

/** Was eine Person an der Aufgabe darf – Spiegel von `rechte` im Server. */
export interface Rechte {
  bearbeiten: boolean;
  loeschen: boolean;
  uebernehmen: boolean;
  abhaken: boolean;
}

export function rechte(aufgabe: AufgabeDto, ich: string, admin: boolean): Rechte {
  const ersteller = aufgabe.createdBy === ich;
  const zustaendig = aufgabe.zustaendig.includes(ich);
  const frei = aufgabe.werWill || aufgabe.zustaendig.length === 0;
  return {
    bearbeiten: ersteller || admin || zustaendig,
    loeschen: ersteller || admin,
    uebernehmen: !aufgabe.erledigtAt && frei && !zustaendig,
    abhaken: ersteller || admin || zustaendig || aufgabe.zustaendig.length === 0,
  };
}

/** `datetime-local` (lokale Zeit) ↔ ISO. Leer heisst keine Frist. */
export function lokalNachIso(wert: string): string | null {
  if (!wert) return null;
  const datum = new Date(wert);
  return Number.isNaN(datum.getTime()) ? null : datum.toISOString();
}

export function isoNachLokal(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const zwei = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}T${zwei(d.getHours())}:${zwei(d.getMinutes())}`;
}

/** „heute 18:00“, „morgen 9:30“, „Fr., 3.1. 18:00“, „vor 2 Tagen“. */
export function fristText(iso: string, jetzt: Date = new Date()): string {
  const d = new Date(iso);
  const tag = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const tage = Math.round((tag(d) - tag(jetzt)) / 86_400_000);
  const uhr = d.toLocaleTimeString(gebiet(), { hour: '2-digit', minute: '2-digit' });
  if (tage === 0) return tr('heute {uhr}', { uhr });
  if (tage === 1) return tr('morgen {uhr}', { uhr });
  if (tage === -1) return tr('gestern {uhr}', { uhr });
  if (tage < -1 && tage >= -14) return tr('vor {wert} Tagen', { wert: -tage });
  const datum = d.toLocaleDateString(gebiet(), {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    ...(d.getFullYear() !== jetzt.getFullYear() ? { year: 'numeric' } : {}),
  });
  return `${datum} ${uhr}`;
}

export type StatusFilter = 'offen' | 'erledigt' | 'alle';

/**
 * Filtern und ordnen wie im Server: offen vor erledigt, dann nach Frist (ohne
 * Frist zuletzt), dann neueste zuerst.
 */
export function filtern(
  liste: AufgabeDto[],
  status: StatusFilter,
  nurMeine: boolean,
  ich: string,
): AufgabeDto[] {
  return liste
    .filter((a) =>
      status === 'alle' ? true : status === 'offen' ? !a.erledigtAt : Boolean(a.erledigtAt),
    )
    .filter((a) => !nurMeine || a.zustaendig.includes(ich))
    .sort(vergleichen);
}

export function vergleichen(a: AufgabeDto, b: AufgabeDto): number {
  const erledigt = Number(Boolean(a.erledigtAt)) - Number(Boolean(b.erledigtAt));
  if (erledigt !== 0) return erledigt;
  const fa = a.frist ? new Date(a.frist).getTime() : Number.POSITIVE_INFINITY;
  const fb = b.frist ? new Date(b.frist).getTime() : Number.POSITIVE_INFINITY;
  if (fa !== fb) return fa < fb ? -1 : 1;
  return b.createdAt.localeCompare(a.createdAt);
}

/** Einen neuen Stand in eine Liste einsetzen (live), ohne Doppelte. */
export function einsetzen(liste: AufgabeDto[], neu: AufgabeDto): AufgabeDto[] {
  const ohne = liste.filter((a) => a.id !== neu.id);
  return [...ohne, neu].sort(vergleichen);
}
