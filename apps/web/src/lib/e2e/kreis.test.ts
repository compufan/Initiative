import { describe, expect, it, vi } from 'vitest';

/**
 * Hinweise im Chat, wenn sich ändert, wer in einem verschlüsselten Chat
 * Schlüssel bekommt – vom Gerät selbst festgestellt, nicht vom Server erzählt.
 */

const ablage = new Map<string, unknown>();
vi.mock('./schluesselbund.js', () => ({
  lesen: async (k: string) => ablage.get(k),
  schreiben: async (k: string, v: unknown) => void ablage.set(k, v),
}));

const { kreisAenderungen, kreisPruefen, kreisVergessen } = await import('./kreis.js');

function stand(ids: string[], epoche: number, an = true) {
  return {
    an,
    seit: null,
    epoche,
    neuNoetig: false,
    schluessel: [],
    fehlend: [],
    mitglieder: ids.map((userId) => ({
      userId,
      ecdhPublic: '',
      ecdsaPublic: '',
      fingerabdruck: '',
      geaendertAt: '',
    })),
    ohneSchluessel: [],
    bots: [],
  };
}

describe('kreisPruefen', () => {
  it('erster Blick still, danach jede Änderung als Hinweis', async () => {
    await kreisPruefen('c1', stand(['a', 'b'], 1));
    expect(await kreisAenderungen('c1')).toEqual([]);

    // Gleichzeitige Stände (mehrere Ladevorgänge): nur EIN Hinweis.
    await Promise.all([
      kreisPruefen('c1', stand(['a', 'b', 'x'], 2)),
      kreisPruefen('c1', stand(['a', 'b', 'x'], 2)),
    ]);
    await kreisPruefen('c1', stand(['a', 'x'], 3));
    const liste = await kreisAenderungen('c1');
    expect(liste.map((h) => [h.neu, h.weg])).toEqual([
      [['x'], []],
      [[], ['b']],
    ]);
    expect(liste[0]!.id < liste[1]!.id).toBe(true);

    // Nach dem Neuladen (Speicher weg) liegen sie noch auf dem Gerät.
    kreisVergessen();
    expect(await kreisAenderungen('c1')).toHaveLength(2);
  });

  it('ausgeschaltete Chats werden nicht verfolgt', async () => {
    await kreisPruefen('c2', stand(['a'], 1, false));
    expect(ablage.has('kreis:c2')).toBe(false);
  });
});
