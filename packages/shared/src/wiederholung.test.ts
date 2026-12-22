/**
 * Wiederholungen in der Zeitzone des Termins – dieselben Fälle wie
 * `recurrence::tests::gemeinsame_testdaten` in `apps/api`. Server und App
 * müssen für jeden Fall genau dieselben Vorkommen liefern.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { expandOccurrences, lokalZuUtc, utcZuLokal } from './util/recurrence.js';

interface Fall {
  name: string;
  startsAt: string;
  endsAt: string;
  rrule: string | null;
  zeitzone: string;
  von: string;
  bis: string;
  erwartet: { index: number; startsAt: string; endsAt: string }[];
}

const hier = dirname(fileURLToPath(import.meta.url));
const { faelle } = JSON.parse(
  readFileSync(resolve(hier, 'testdaten/wiederholung.json'), 'utf8'),
) as { faelle: Fall[] };

const iso = (d: Date) => d.toISOString().replace('.000Z', 'Z');

describe('Wiederholung in der Zeitzone des Termins', () => {
  it('hat Fälle', () => {
    expect(faelle.length).toBeGreaterThanOrEqual(10);
  });

  it.each(faelle.map((fall) => [fall.name, fall] as const))('%s', (_name, fall) => {
    const ist = expandOccurrences(
      { startsAt: fall.startsAt, endsAt: fall.endsAt, rrule: fall.rrule, zeitzone: fall.zeitzone },
      new Date(fall.von),
      new Date(fall.bis),
    ).map((v) => ({ index: v.index, startsAt: iso(v.startsAt), endsAt: iso(v.endsAt) }));
    expect(ist).toEqual(fall.erwartet);
  });

  it('19 Uhr in Berlin bleibt ein ganzes Jahr lang 19 Uhr', () => {
    const start = '2026-01-06T18:00:00Z';
    const alle = expandOccurrences(
      {
        startsAt: start,
        endsAt: '2026-01-06T20:00:00Z',
        rrule: 'FREQ=WEEKLY',
        zeitzone: 'Europe/Berlin',
      },
      new Date(start),
      new Date('2027-01-06T00:00:00Z'),
    );
    expect(alle).toHaveLength(53);
    const uhrzeit = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(new Set(alle.map((v) => uhrzeit.format(v.startsAt)))).toEqual(new Set(['Di., 19:00']));
    expect(new Set(alle.map((v) => v.startsAt.getUTCHours()))).toEqual(new Set([17, 18]));
  });

  it('rechnet Wanduhrzeit hin und zurück', () => {
    const zeit = Date.parse('2026-07-01T17:00:00Z');
    const wand = utcZuLokal(zeit, 'Europe/Berlin');
    expect(new Date(wand).toISOString()).toBe('2026-07-01T19:00:00.000Z');
    expect(lokalZuUtc(wand, 'Europe/Berlin')).toBe(zeit);
    // Lücke: 02:30 am 29. März gibt es nicht – gilt als 03:30 Sommerzeit.
    expect(new Date(lokalZuUtc(Date.UTC(2026, 2, 29, 2, 30), 'Europe/Berlin')).toISOString()).toBe(
      '2026-03-29T01:30:00.000Z',
    );
    // Doppelt: 02:30 am 25. Oktober – das erste Mal (Sommerzeit).
    expect(new Date(lokalZuUtc(Date.UTC(2026, 9, 25, 2, 30), 'Europe/Berlin')).toISOString()).toBe(
      '2026-10-25T00:30:00.000Z',
    );
  });
});
