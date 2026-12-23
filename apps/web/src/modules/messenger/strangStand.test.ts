import { describe, expect, it } from 'vitest';
import { standNachAntwort } from './strangStand.js';

const antwort = (von: string, extra: Record<string, unknown> = {}) => ({
  strangId: 'w',
  senderId: von,
  metadata: {},
  createdAt: '2026-01-01T10:00:00Z',
  deletedAt: null,
  ...extra,
});

describe('Stand im Strang', () => {
  it('zählt für Folgende, nicht für eigene Antworten oder im offenen Strang', () => {
    const folgt = { wurzelId: 'w', folgt: true, ungelesen: 1, zuletztAt: null };
    expect(standNachAntwort(folgt, antwort('b'), 'ich', false, false)?.ungelesen).toBe(2);
    expect(standNachAntwort(folgt, antwort('ich'), 'ich', false, false)).toBe(folgt);
    expect(standNachAntwort(folgt, antwort('b'), 'ich', false, true)?.ungelesen).toBe(1);
    const nicht = { ...folgt, folgt: false, ungelesen: 0 };
    expect(standNachAntwort(nicht, antwort('b'), 'ich', false, false)?.ungelesen).toBe(0);
  });

  it('beginnt zu folgen bei Erwähnung oder eigener Wurzel', () => {
    expect(standNachAntwort(undefined, antwort('b'), 'ich', false, false)).toBeUndefined();
    expect(
      standNachAntwort(
        undefined,
        antwort('b', { metadata: { mentions: ['ich'] } }),
        'ich',
        false,
        false,
      ),
    ).toMatchObject({ folgt: true, ungelesen: 1 });
    expect(standNachAntwort(undefined, antwort('b'), 'ich', true, false)).toMatchObject({
      folgt: true,
      ungelesen: 1,
    });
  });
});
