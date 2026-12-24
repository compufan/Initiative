import { gebiet, tr } from '../sprache.js';

/**
 * Minimal RRULE support (subset of RFC 5545) – enough for "every day / week /
 * month / year", optional interval, BYDAY for weekly rules and COUNT or UNTIL
 * as the stop condition. Expansion happens on demand for a requested window, so
 * infinite series never have to be materialised in the database.
 */

export interface ParsedRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: Date | null;
  byDay: number[] | null;
}

const DAY_INDEX: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

export function parseRrule(rrule: string | null | undefined): ParsedRule | null {
  if (!rrule) return null;
  const parts = rrule
    .replace(/^RRULE:/i, '')
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const map = new Map<string, string>();
  for (const part of parts) {
    const [key, value] = part.split('=');
    if (key && value) map.set(key.toUpperCase(), value.toUpperCase());
  }
  const freq = map.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;

  const interval = Number.parseInt(map.get('INTERVAL') ?? '1', 10);
  const countRaw = map.get('COUNT');
  const untilRaw = map.get('UNTIL');
  const byDayRaw = map.get('BYDAY');

  return {
    freq,
    interval: Number.isFinite(interval) && interval > 0 ? interval : 1,
    count: countRaw ? Number.parseInt(countRaw, 10) : null,
    until: untilRaw ? parseIcsDate(untilRaw) : null,
    byDay: byDayRaw
      ? byDayRaw
          .split(',')
          .map((d) => DAY_INDEX[d.trim().slice(-2)])
          .filter((d): d is number => d != null)
      : null,
  };
}

function parseIcsDate(value: string): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(value.trim());
  if (!match) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const [, y, m, d, hh, mm, ss] = match;
  return new Date(
    Date.UTC(
      Number(y),
      Number(m) - 1,
      Number(d),
      Number(hh ?? 0),
      Number(mm ?? 0),
      Number(ss ?? 0),
    ),
  );
}

/** Monate addieren wie `chrono::checked_add_months`: der 31. wird zum Monatsletzten, nicht zum 3. des Folgemonats. */
function addMonths(date: Date, months: number): Date {
  const next = new Date(date.getTime());
  const tag = next.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + months);
  const letzter = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(tag, letzter));
  return next;
}

function addUnits(date: Date, rule: ParsedRule, steps: number): Date {
  const next = new Date(date.getTime());
  switch (rule.freq) {
    case 'DAILY':
      next.setUTCDate(next.getUTCDate() + rule.interval * steps);
      return next;
    case 'WEEKLY':
      next.setUTCDate(next.getUTCDate() + 7 * rule.interval * steps);
      return next;
    case 'MONTHLY':
      return addMonths(date, rule.interval * steps);
    case 'YEARLY':
      return addMonths(date, 12 * rule.interval * steps);
  }
}

export interface ExpansionInput {
  startsAt: string | Date;
  endsAt: string | Date;
  rrule?: string | null;
  /** IANA-Zone, in deren Wanduhrzeit die Reihe läuft; fehlt sie: `Europe/Berlin`. */
  zeitzone?: string | null;
}

export interface ExpandedOccurrence {
  index: number;
  startsAt: Date;
  endsAt: Date;
}

const MAX_OCCURRENCES = 500;
const TAG_MS = 86_400_000;

/** Wie `STANDARD_ZEITZONE` in `apps/api/src/recurrence.rs`. */
export const STANDARD_ZEITZONE = 'Europe/Berlin';

const formate = new Map<string, Intl.DateTimeFormat | null>();

function formatFuer(zone: string): Intl.DateTimeFormat | null {
  let format = formate.get(zone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      format = null;
    }
    formate.set(zone, format);
  }
  return format;
}

/** Die Zone, wenn das Gerät sie kennt, sonst `Europe/Berlin` – wie der Server. */
export function zoneOderStandard(zone: string | null | undefined): string {
  return zone && formatFuer(zone) ? zone : STANDARD_ZEITZONE;
}

/**
 * Die Wanduhrzeit in `zone` zum Zeitpunkt `ms`, als Millisekunden „so, als
 * wäre sie UTC“ – damit rechnen die `getUTC…`-Methoden in Wanduhrzeit.
 */
export function utcZuLokal(ms: number, zone: string): number {
  const format = formatFuer(zone);
  if (!format) return ms;
  const teile: Record<string, number> = {};
  for (const teil of format.formatToParts(new Date(ms))) {
    if (teil.type !== 'literal') teile[teil.type] = Number(teil.value);
  }
  const wand = Date.UTC(
    teile.year ?? 1970,
    (teile.month ?? 1) - 1,
    teile.day ?? 1,
    teile.hour ?? 0,
    teile.minute ?? 0,
    teile.second ?? 0,
  );
  return wand + (((ms % 1000) + 1000) % 1000);
}

const versatz = (ms: number, zone: string) => utcZuLokal(ms, zone) - ms;

/**
 * Wanduhrzeit in `zone` (Millisekunden wie bei `utcZuLokal`) als Zeitpunkt.
 *
 * Wie `lokal_zu_utc` auf dem Server und RFC 5545: Eine Uhrzeit in der Lücke
 * beim Vorstellen gilt mit dem Versatz davor (02:30 wird 03:30), eine doppelte
 * beim Zurückstellen beim ersten Mal (Sommerzeit).
 */
export function lokalZuUtc(wand: number, zone: string): number {
  const vorher = versatz(wand - TAG_MS, zone);
  const nachher = versatz(wand + TAG_MS, zone);
  const a = wand - vorher;
  const b = wand - nachher;
  const aPasst = versatz(a, zone) === vorher;
  const bPasst = versatz(b, zone) === nachher;
  if (aPasst && bPasst) return Math.min(a, b);
  if (bPasst) return b;
  return a;
}

/**
 * Wie viele Schritte ganz vor `windowStart` liegen – mit einem Schritt
 * Abstand (wie `skip_steps` in `apps/api/src/recurrence.rs`). `start` und
 * `ziel` sind Wanduhrzeiten.
 */
function skipSteps(start: Date, rule: ParsedRule, ziel: Date): number {
  if (ziel.getTime() <= start.getTime()) return 0;
  const interval = Math.max(1, rule.interval);
  const tage = Math.floor((ziel.getTime() - start.getTime()) / TAG_MS);
  let steps: number;
  if (rule.freq === 'DAILY') steps = Math.floor(tage / interval);
  else if (rule.freq === 'WEEKLY') steps = Math.floor(tage / (7 * interval));
  else {
    const monate =
      (ziel.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      ziel.getUTCMonth() -
      start.getUTCMonth();
    steps = Math.trunc(monate / (rule.freq === 'YEARLY' ? 12 * interval : interval));
  }
  return Math.max(0, steps - 1);
}

/**
 * Alle Vorkommen, die `[windowStart, windowEnd]` berühren – genau wie der
 * Server (`expand_occurrences`).
 *
 * Die Reihe läuft in der Wanduhrzeit der Zone des Termins: „dienstags 19 Uhr“
 * bleibt 19 Uhr in Berlin, auch nach der Zeitumstellung, und BYDAY meint den
 * Wochentag dort. Erst jedes Vorkommen wird zum Zeitpunkt (`lokalZuUtc`).
 * Beide Seiten laufen gegen `testdaten/wiederholung.json`.
 *
 * Bisher zählte die Schleife immer ab dem ersten Vorkommen, und nach 500
 * Schritten war Schluss: Ein täglicher Termin, der vor mehr als 500 Tagen
 * begann, verschwand aus dem Kalender. Ausserdem fehlte bei BYDAY der Montag
 * einer Woche, deren Schritt (etwa ein Mittwoch) schon hinter dem Fenster lag.
 */
export function expandOccurrences(
  input: ExpansionInput,
  windowStart: Date,
  windowEnd: Date,
): ExpandedOccurrence[] {
  const start = input.startsAt instanceof Date ? input.startsAt : new Date(input.startsAt);
  const end = input.endsAt instanceof Date ? input.endsAt : new Date(input.endsAt);
  const durationMs = Math.max(0, end.getTime() - start.getTime());
  const rule = parseRrule(input.rrule);

  if (!rule) {
    return start.getTime() <= windowEnd.getTime() && end.getTime() >= windowStart.getTime()
      ? [{ index: 0, startsAt: start, endsAt: end }]
      : [];
  }

  const zone = zoneOderStandard(input.zeitzone);
  // Ab hier sind alle `Date`s Wanduhrzeiten (UTC-Getter), bis `zuUtc`.
  const lokalStart = new Date(utcZuLokal(start.getTime(), zone));
  // Das erste Vorkommen ist der gespeicherte Beginn selbst.
  const zuUtc = (lokal: Date): number =>
    lokal.getTime() === lokalStart.getTime() ? start.getTime() : lokalZuUtc(lokal.getTime(), zone);

  const weeklyDays =
    rule.freq === 'WEEKLY' && rule.byDay?.length ? [...rule.byDay].sort((a, b) => a - b) : null;

  const wochenAnfang = (base: Date): Date => {
    const anfang = new Date(base.getTime());
    anfang.setUTCDate(anfang.getUTCDate() - anfang.getUTCDay());
    return anfang;
  };

  const kandidaten = (base: Date): Date[] => {
    if (!weeklyDays) return [base];
    const anfang = wochenAnfang(base);
    const aus: Date[] = [];
    for (const day of weeklyDays) {
      const candidate = new Date(anfang.getTime());
      candidate.setUTCDate(candidate.getUTCDate() + day);
      candidate.setUTCHours(
        lokalStart.getUTCHours(),
        lokalStart.getUTCMinutes(),
        lokalStart.getUTCSeconds(),
        lokalStart.getUTCMilliseconds(),
      );
      if (candidate.getTime() >= lokalStart.getTime()) aus.push(candidate);
    }
    return aus;
  };

  const ziel = windowStart.getTime() - durationMs - (weeklyDays ? 7 * TAG_MS : 0);
  const skip = skipSteps(lokalStart, rule, new Date(utcZuLokal(ziel, zone)));
  let emitted =
    skip === 0
      ? 0
      : weeklyDays
        ? kandidaten(lokalStart).length + (skip - 1) * weeklyDays.length
        : skip;

  const result: ExpandedOccurrence[] = [];
  for (let step = skip; step < skip + MAX_OCCURRENCES; step += 1) {
    const base = addUnits(lokalStart, rule, step);
    if (Number.isNaN(base.getTime())) break;
    const earliest = zuUtc(weeklyDays ? wochenAnfang(base) : base);
    if (Number.isNaN(earliest)) break;
    if (earliest > windowEnd.getTime() && emitted > 0) break;
    if (rule.until && earliest > rule.until.getTime()) break;

    for (const lokal of kandidaten(base)) {
      const candidate = zuUtc(lokal);
      if (rule.count != null && emitted >= rule.count) return result;
      if (rule.until && candidate > rule.until.getTime()) return result;
      emitted += 1;
      const occurrenceEnd = candidate + durationMs;
      if (candidate <= windowEnd.getTime() && occurrenceEnd >= windowStart.getTime()) {
        result.push({
          index: emitted - 1,
          startsAt: new Date(candidate),
          endsAt: new Date(occurrenceEnd),
        });
      }
    }

    if (rule.count != null && emitted >= rule.count) break;
    if (earliest > windowEnd.getTime()) break;
  }

  return result;
}

export function describeRrule(rrule: string | null | undefined): string | null {
  const rule = parseRrule(rrule);
  if (!rule) return null;
  const every =
    rule.interval > 1 ? tr('alle {interval} ', { interval: rule.interval }) : tr('jede');
  const unit = {
    DAILY: tr('Tage'),
    WEEKLY: tr('Wochen'),
    MONTHLY: tr('Monate'),
    YEARLY: tr('Jahre'),
  }[rule.freq];
  const singular = { DAILY: 'n Tag', WEEKLY: tr(' Woche'), MONTHLY: 'n Monat', YEARLY: 's Jahr' }[
    rule.freq
  ];
  const base = rule.interval > 1 ? `${every}${unit}` : `${every}${singular}`;
  const suffix = rule.count
    ? `, ${rule.count}×`
    : rule.until
      ? tr(' bis {until}', { until: rule.until.toLocaleDateString(gebiet()) })
      : '';
  return base + suffix;
}
