import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from './chat.js';

vi.mock('./chat.js', () => ({ useChat: { setState: vi.fn() } }));

const { entzogenMarkieren } = await import('./medienEntzug.js');

function nachricht(id: string, anhaenge: string[]): ChatMessage {
  return {
    id,
    attachments: anhaenge.map((a) => ({ id: a, previewDataUrl: 'data:image/png;base64,AA' })),
  } as unknown as ChatMessage;
}

describe('entzogenMarkieren', () => {
  it('setzt „Freigabe fehlt“ und nimmt die Vorschau weg', () => {
    const vorher = { c1: [nachricht('m1', ['a', 'b'])], c2: [nachricht('m2', ['x'])] };
    const nachher = entzogenMarkieren(vorher, new Set(['b']));
    const [a, b] = nachher.c1[0].attachments;
    expect(b.freigabeFehlt).toBe(true);
    expect(b.previewDataUrl).toBeNull();
    expect(a.freigabeFehlt).toBeUndefined();
    // Unbetroffene Chats bleiben dieselben Objekte.
    expect(nachher.c2).toBe(vorher.c2);
  });

  it('gibt ohne Treffer dieselbe Liste zurück', () => {
    const vorher = { c1: [nachricht('m1', ['a'])] };
    expect(entzogenMarkieren(vorher, new Set(['z']))).toBe(vorher);
  });
});
