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
}

export interface ExpandedOccurrence {
  index: number;
  startsAt: Date;
  endsAt: Date;
}

const MAX_OCCURRENCES = 500;
const TAG_MS = 86_400_000;

/**
 * Wie viele Schritte ganz vor `windowStart` liegen – mit einem Schritt
 * Abstand (wie `skip_steps` in `apps/api/src/recurrence.rs`).
 */
function skipSteps(
  start: Date,
  durationMs: number,
  rule: ParsedRule,
  byDay: boolean,
  windowStart: Date,
): number {
  const target = windowStart.getTime() - durationMs - (byDay ? 7 * TAG_MS : 0);
  if (target <= start.getTime()) return 0;
  const interval = Math.max(1, rule.interval);
  const tage = Math.floor((target - start.getTime()) / TAG_MS);
  let steps: number;
  if (rule.freq === 'DAILY') steps = Math.floor(tage / interval);
  else if (rule.freq === 'WEEKLY') steps = Math.floor(tage / (7 * interval));
  else {
    const ziel = new Date(target);
    const monate =
      (ziel.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      ziel.getUTCMonth() -
      start.getUTCMonth();
    steps = Math.floor(monate / (rule.freq === 'YEARLY' ? 12 * interval : interval));
  }
  return Math.max(0, steps - 1);
}

/**
 * Alle Vorkommen, die `[windowStart, windowEnd]` berühren – genau wie der
 * Server (`expand_occurrences`).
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
      candidate.setUTCHours(start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds(), 0);
      if (candidate.getTime() >= start.getTime()) aus.push(candidate);
    }
    return aus;
  };

  const skip = skipSteps(start, durationMs, rule, weeklyDays !== null, windowStart);
  let emitted =
    skip === 0 ? 0 : weeklyDays ? kandidaten(start).length + (skip - 1) * weeklyDays.length : skip;

  const result: ExpandedOccurrence[] = [];
  for (let step = skip; step < skip + MAX_OCCURRENCES; step += 1) {
    const base = addUnits(start, rule, step);
    if (Number.isNaN(base.getTime())) break;
    const earliest = weeklyDays ? wochenAnfang(base) : base;
    if (earliest.getTime() > windowEnd.getTime() && emitted > 0) break;
    if (rule.until && earliest.getTime() > rule.until.getTime()) break;

    for (const candidate of kandidaten(base)) {
      if (rule.count != null && emitted >= rule.count) return result;
      if (rule.until && candidate.getTime() > rule.until.getTime()) return result;
      emitted += 1;
      const occurrenceEnd = new Date(candidate.getTime() + durationMs);
      if (
        candidate.getTime() <= windowEnd.getTime() &&
        occurrenceEnd.getTime() >= windowStart.getTime()
      ) {
        result.push({ index: emitted - 1, startsAt: candidate, endsAt: occurrenceEnd });
      }
    }

    if (rule.count != null && emitted >= rule.count) break;
    if (earliest.getTime() > windowEnd.getTime()) break;
  }

  return result;
}

export function describeRrule(rrule: string | null | undefined): string | null {
  const rule = parseRrule(rrule);
  if (!rule) return null;
  const every = rule.interval > 1 ? `alle ${rule.interval} ` : 'jede';
  const unit = { DAILY: 'Tage', WEEKLY: 'Wochen', MONTHLY: 'Monate', YEARLY: 'Jahre' }[rule.freq];
  const singular = { DAILY: 'n Tag', WEEKLY: ' Woche', MONTHLY: 'n Monat', YEARLY: 's Jahr' }[
    rule.freq
  ];
  const base = rule.interval > 1 ? `${every}${unit}` : `${every}${singular}`;
  const suffix = rule.count
    ? `, ${rule.count}×`
    : rule.until
      ? ` bis ${rule.until.toLocaleDateString('de-DE')}`
      : '';
  return base + suffix;
}
