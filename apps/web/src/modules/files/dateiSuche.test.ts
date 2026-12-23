import type { AttachmentDto } from '@initiative/shared';
import { describe, expect, it } from 'vitest';
import {
  artPasst,
  cursorLesen,
  gemischtSuchen,
  serverZeiger,
  vergleichen,
  type DateiSuchSeite,
  type DateiTreffer,
  type Holen,
} from './dateiSuche.js';

/**
 * Klartext und blind als zwei Ströme, auf dem Gerät gemischt: gleiche
 * Reihenfolge wie der Server, keine Datei doppelt, Blättern ohne Lücken.
 */

function t(wurzel: string, punkte: number, tag: number, extra: Partial<DateiTreffer> = {}) {
  return {
    attachment: { id: `a-${wurzel}`, kind: 'image' } as AttachmentDto,
    wurzelId: wurzel,
    titel: null,
    sammlungen: [],
    personId: null,
    datum: `2026-12-${String(tag).padStart(2, '0')}T10:00:00Z`,
    datumArt: 'hochgeladen',
    aufgenommenAt: null,
    hochgeladenAt: `2026-12-${String(tag).padStart(2, '0')}T10:00:00Z`,
    verschluesselt: false,
    punkte,
    ...extra,
  } satisfies DateiTreffer;
}

/** Ein Strom wie der Server: sortiert, Zeiger = letzter Treffer, `limit`. */
function strom(alle: DateiTreffer[], limit: number, anfragen: (string | undefined)[]): Holen {
  const sortiert = [...alle].sort(vergleichen);
  return async (cursor) => {
    anfragen.push(cursor);
    const ab = cursor ? sortiert.findIndex((x) => serverZeiger(x) === cursor) + 1 : 0;
    const items = sortiert.slice(ab, ab + limit);
    const mehr = ab + limit < sortiert.length;
    return {
      items,
      nextCursor: mehr ? serverZeiger(items[items.length - 1]!) : null,
    } satisfies DateiSuchSeite;
  };
}

describe('gemischtSuchen', () => {
  it('mischt nach Punkten und Datum und blättert ohne Lücken und Doppelte', async () => {
    const klar = [t('k1', 3, 20), t('k2', 2, 22), t('k3', 1, 23), t('k4', 1, 1), t('d', 1, 5)];
    // „d“ kommt in beiden Strömen vor (Sammlungsname klar, Dateiname blind).
    const blind = [t('b1', 3, 21), t('b2', 1, 10), t('d', 3, 5)];
    const klarAnfragen: (string | undefined)[] = [];
    const blindAnfragen: (string | undefined)[] = [];
    const k = strom(klar, 3, klarAnfragen);
    const b = strom(blind, 3, blindAnfragen);

    const gesehen: string[] = [];
    let cursor: string | null = null;
    for (let seite = 0; seite < 10; seite += 1) {
      const r = await gemischtSuchen({
        cursor,
        limit: 2,
        klar: k,
        blind: b,
        gesehen: new Set(gesehen),
      });
      gesehen.push(...r.items.map((x) => x.wurzelId));
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    expect(gesehen).toEqual(['b1', 'k1', 'd', 'k2', 'k3', 'b2', 'k4']);
    expect(new Set(gesehen).size).toBe(gesehen.length);
    expect(cursor).toBeNull();
  });

  it('nur ein Strom: Cursor des Servers weitergereicht, Rest bleibt fertig', async () => {
    const anfragen: (string | undefined)[] = [];
    const k = strom([t('x', 1, 1), t('y', 1, 2), t('z', 1, 3)], 2, anfragen);
    const erste = await gemischtSuchen({ limit: 2, klar: k, blind: null });
    expect(erste.items.map((x) => x.wurzelId)).toEqual(['z', 'y']);
    expect(cursorLesen(erste.nextCursor).blind).toEqual({ art: 'fertig' });
    const zweite = await gemischtSuchen({
      cursor: erste.nextCursor,
      limit: 2,
      klar: k,
      blind: null,
    });
    expect(zweite.items.map((x) => x.wurzelId)).toEqual(['x']);
    expect(zweite.nextCursor).toBeNull();
    expect(anfragen).toEqual([undefined, serverZeiger(t('y', 1, 2))]);
  });

  it('reicht Personen und die Zahl verschlüsselter Sammlungen der Klartext-Seite durch', async () => {
    const r = await gemischtSuchen({
      limit: 5,
      klar: async () => ({
        items: [],
        nextCursor: null,
        personen: [{ id: 'p', anzahl: 2 }],
        verschluesselt: 1,
      }),
      blind: null,
    });
    expect(r.personen).toEqual([{ id: 'p', anzahl: 2 }]);
    expect(r.verschluesselt).toBe(1);
    expect(r.nextCursor).toBeNull();
  });
});

describe('artPasst', () => {
  it('filtert nur Verschlüsseltes nach – der Server kennt dessen Art nicht', () => {
    const video = t('v', 1, 1, {
      verschluesselt: true,
      attachment: { id: 'a', kind: 'video' } as AttachmentDto,
    });
    expect(artPasst(video, ['image'])).toBe(false);
    expect(artPasst(video, ['video', 'image'])).toBe(true);
    expect(artPasst(video, [])).toBe(true);
    expect(artPasst(t('i', 1, 1), ['video'])).toBe(true);
  });
});
