import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Wird die Verschlüsselung ausgeschaltet, während eine Nachricht für den
 * verschlüsselten Chat noch in der Outbox liegt, darf sie nicht still im
 * Klartext hinausgehen – auch nicht beim nächsten automatischen Durchgang.
 * Erst „Unverschlüsselt senden“ schickt sie.
 */

const outbox = new Map<string, Record<string, unknown>>();
const sendMock = vi.fn();
let verschluesselt = true;

vi.mock('../lib/api.js', () => ({
  ApiError: class ApiError extends Error {
    isOffline = false;
  },
  api: {
    messages: { send: (...args: unknown[]) => sendMock(...args), list: vi.fn() },
    conversations: { list: vi.fn().mockResolvedValue({ items: [] }) },
  },
}));

vi.mock('../lib/e2e/chats.js', () => ({
  standImSpeicher: () => ({ an: verschluesselt }),
  standLaden: async () => ({ an: verschluesselt }),
}));

vi.mock('../lib/realtime.js', () => ({
  realtime: { on: () => () => {}, send: () => true, onStateChange: () => () => {} },
}));

vi.mock('../lib/db.js', () => ({
  cacheConversations: vi.fn(),
  cacheMessages: vi.fn(),
  dropCachedMessage: vi.fn(),
  enqueueOutbox: async (entry: { clientId: string }) => void outbox.set(entry.clientId, entry),
  readCachedConversations: vi.fn().mockResolvedValue([]),
  readCachedMessages: vi.fn().mockResolvedValue([]),
  readOutbox: async () => [...outbox.values()].map((entry) => ({ ...entry })),
  removeCachedConversation: vi.fn(),
  removeOutbox: async (clientId: string) => void outbox.delete(clientId),
  outboxErledigt: async (clientId: string) => void outbox.delete(clientId),
  trimMessageCache: vi.fn(),
  updateOutbox: async (entry: { clientId: string }) => void outbox.set(entry.clientId, entry),
}));

vi.mock('../lib/upload.js', () => ({ uploadBlob: vi.fn() }));

let useChat: typeof import('./chat.js').useChat;
let E2eAusFehler: typeof import('../lib/e2eHaken.js').E2eAusFehler;

beforeEach(async () => {
  vi.resetModules();
  outbox.clear();
  sendMock.mockReset();
  verschluesselt = true;
  ({ useChat } = await import('./chat.js'));
  ({ E2eAusFehler } = await import('../lib/e2eHaken.js'));
});

function antwort(conversationId: string, body: { clientId: string; body: string }) {
  return {
    id: `srv-${body.clientId}`,
    conversationId,
    clientId: body.clientId,
    senderId: 'u1',
    type: 'text',
    body: body.body,
    attachments: [],
    reactions: [],
    metadata: {},
    createdAt: '2026-01-01T00:00:00Z',
  };
}

describe('Outbox: Verschlüsselung unterwegs ausgeschaltet', () => {
  it('hält die Nachricht an, bis der Mensch entscheidet', async () => {
    // Geschrieben im verschlüsselten Chat, aber offline – liegt in der Outbox.
    const { ApiError } = await import('../lib/api.js');
    sendMock.mockRejectedValueOnce(
      Object.assign(new ApiError(0, 'offline', 'offline'), { isOffline: true }),
    );
    await useChat.getState().sendMessage('c1', { body: 'geheim' });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0]![2]).toEqual({ nurVerschluesselt: true });

    // Inzwischen ausgeschaltet: kein Senden, auch nicht beim nächsten Durchgang.
    verschluesselt = false;
    sendMock.mockImplementation(async (id: string, body: { clientId: string; body: string }) =>
      antwort(id, body),
    );
    await useChat.getState().flushOutbox();
    await useChat.getState().flushOutbox();
    expect(sendMock).toHaveBeenCalledTimes(1);
    const [eintrag] = [...outbox.values()];
    expect(eintrag!.e2eAus).toBe(true);
    const blase = useChat.getState().messages.c1!.find((m) => m.clientId === eintrag!.clientId)!;
    expect(blase.e2eAus).toBe(true);
    expect(blase.failed).toBe(true);

    // „Unverschlüsselt senden“: jetzt im Klartext, ausdrücklich.
    await useChat.getState().unverschluesseltSenden('c1', eintrag!.clientId as string);
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sendMock.mock.calls[1]![2]).toBeUndefined();
    expect(outbox.size).toBe(0);
  });

  it('meldet der Server erst beim Senden „aus“, bleibt sie ebenfalls liegen', async () => {
    sendMock.mockRejectedValue(new E2eAusFehler());
    await useChat.getState().sendMessage('c1', { body: 'geheim' });
    await useChat.getState().flushOutbox();
    expect(sendMock).toHaveBeenCalledTimes(1);
    const [eintrag] = [...outbox.values()];
    expect(eintrag!.e2eAus).toBe(true);
    // Verwerfen räumt sie weg.
    await useChat.getState().discardFailed('c1', eintrag!.clientId as string);
    expect(outbox.size).toBe(0);
  });

  it('Klartext-Chats bleiben wie gehabt', async () => {
    verschluesselt = false;
    sendMock.mockImplementation(async (id: string, body: { clientId: string; body: string }) =>
      antwort(id, body),
    );
    await useChat.getState().sendMessage('c1', { body: 'hallo' });
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0]![2]).toBeUndefined();
  });
});
