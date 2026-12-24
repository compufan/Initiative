import type { DienstDto, DienstPersonDto, DienstplanDto, RhythmusArt, TauschDto } from './typen.js';
import { tr } from '../../lib/sprache.js';

/** ICS-Kürzel mit deutscher Beschriftung, Montag zuerst. */
export const WOCHENTAGE: { code: string; label: string }[] = [
  { code: 'MO', label: tr('Mo') },
  { code: 'TU', label: tr('Di') },
  { code: 'WE', label: tr('Mi') },
  { code: 'TH', label: tr('Do') },
  { code: 'FR', label: tr('Fr') },
  { code: 'SA', label: tr('Sa') },
  { code: 'SU', label: tr('So') },
];

export const RHYTHMEN: { art: RhythmusArt; label: string }[] = [
  { art: 'woechentlich', label: tr('Wöchentlich') },
  { art: 'taeglich', label: tr('Täglich') },
  { art: 'monatlich', label: tr('Monatlich') },
  { art: 'termine', label: tr('An Terminen') },
];

export const ERINNERN_OPTIONEN: { std: number | null; label: string }[] = [
  { std: null, label: tr('Keine') },
  { std: 2, label: tr('2 Std vorher') },
  { std: 12, label: tr('12 Std vorher') },
  { std: 24, label: tr('1 Tag vorher') },
  { std: 48, label: tr('2 Tage vorher') },
];

/** Eintrag `von` an Stelle `nach` – außerhalb der Liste bleibt alles, wie es ist. */
export function verschieben<T>(liste: T[], von: number, nach: number): T[] {
  if (nach < 0 || nach >= liste.length || von < 0 || von >= liste.length) return liste;
  const neu = liste.slice();
  const [eintrag] = neu.splice(von, 1);
  neu.splice(nach, 0, eintrag!);
  return neu;
}

const WT = [tr('So'), tr('Mo'), tr('Di'), tr('Mi'), tr('Do'), tr('Fr'), tr('Sa')];

function teile(iso: string, zone: string): Record<string, string> {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return Object.fromEntries(fmt.formatToParts(new Date(iso)).map((t) => [t.type, t.value]));
}

const EN_WT: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** „Do 12.3.“ in der Zone des Plans (wie `zeit_text` im Server). */
export function tagText(iso: string, zone: string): string {
  const t = teile(iso, zone);
  return `${WT[EN_WT[t.weekday!] ?? 0]} ${Number(t.day)}.${Number(t.month)}.`;
}

/** „Do 12.3., 09:00“. */
export function zeitText(iso: string, zone: string): string {
  const t = teile(iso, zone);
  return `${tagText(iso, zone)}, ${t.hour}:${t.minute}`;
}

/** `JJJJ-MM-TT` des Zeitpunkts in der Zone – für Datumsfelder. */
export function datumFeld(iso: string, zone: string): string {
  const t = teile(iso, zone);
  return `${t.year}-${t.month!.padStart(2, '0')}-${t.day!.padStart(2, '0')}`;
}

export function uhrzeitFeld(iso: string, zone: string): string {
  const t = teile(iso, zone);
  return `${t.hour}:${t.minute}`;
}

export function laeuft(d: DienstDto, jetzt = Date.now()): boolean {
  return Date.parse(d.beginn) <= jetzt && jetzt < Date.parse(d.ende);
}

export function pauseAktiv(p: DienstPersonDto, jetzt = Date.now()): boolean {
  if (!p.pauseVon) return false;
  return Date.parse(p.pauseVon) <= jetzt && (!p.pauseBis || jetzt < Date.parse(p.pauseBis));
}

/** Was ich an einem Dienst darf – wie der Server. */
export function rechte(
  plan: Pick<DienstplanDto, 'darfBearbeiten'>,
  d: DienstDto,
  ich: string,
  jetzt = Date.now(),
): { tauschen: boolean; abhaken: boolean } {
  const meiner = d.personen.includes(ich);
  return {
    tauschen: meiner && Date.parse(d.beginn) > jetzt,
    abhaken: meiner || plan.darfBearbeiten,
  };
}

/** Offene Tausche, die ich annehmen kann. */
export function annehmbar(plan: DienstplanDto, ich: string): TauschDto[] {
  const imPlan = plan.personen.some((p) => p.userId === ich);
  return plan.tausche.filter((t) => {
    if (t.status !== 'offen' || t.von === ich) return false;
    if (t.an) return t.an === ich;
    if (!imPlan) return false;
    const d = plan.dienste.find((x) => x.id === t.dienstId);
    return !d || !d.personen.includes(ich);
  });
}

/** Meine eigenen offenen Angebote/Anfragen. */
export function eigeneOffene(plan: DienstplanDto, ich: string): TauschDto[] {
  return plan.tausche.filter((t) => t.status === 'offen' && t.von === ich);
}

export interface Formular {
  name: string;
  personen: string[];
  art: RhythmusArt;
  wochentage: string[];
  alleNWochen: number;
  eventId: string;
  startDatum: string;
  uhrzeit: string;
  endDatum: string;
  plaetze: number;
  erinnernStd: number | null;
  karte: boolean;
}

/** Fehlertext fürs Formular, sonst `null`. */
export function formularFehler(f: Formular): string | null {
  if (!f.name.trim()) return tr('Wie heißt der Dienst?');
  if (f.personen.length === 0) return tr('Wähle mindestens eine Person.');
  if (f.plaetze < 1 || f.plaetze > 20) return tr('1 bis 20 Personen je Dienst.');
  if (f.art === 'termine') {
    if (!f.eventId) return tr('Wähle eine Terminserie.');
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.startDatum)) return tr('Ab wann?');
    if (!/^\d{2}:\d{2}$/.test(f.uhrzeit)) return tr('Um welche Uhrzeit?');
  }
  if (f.art === 'woechentlich' && (f.alleNWochen < 1 || f.alleNWochen > 8)) {
    return tr('Alle 1 bis 8 Wochen.');
  }
  if (f.endDatum && f.art !== 'termine' && f.endDatum < f.startDatum) {
    return tr('Das Ende liegt vor dem Beginn.');
  }
  return null;
}

/** Das Formular als Anfrage an den Server. */
export function eingabeAus(f: Formular, zeitzone: string | undefined) {
  return {
    name: f.name.trim(),
    personen: f.personen,
    rhythmus:
      f.art === 'termine'
        ? { art: f.art, eventId: f.eventId }
        : f.art === 'woechentlich'
          ? { art: f.art, wochentage: f.wochentage, alleNWochen: f.alleNWochen }
          : { art: f.art },
    ...(f.art === 'termine' ? {} : { startDatum: f.startDatum, uhrzeit: f.uhrzeit }),
    endDatum: f.endDatum || null,
    ...(zeitzone ? { zeitzone } : {}),
    plaetze: f.plaetze,
    erinnernStd: f.erinnernStd,
    karte: f.karte,
  };
}
