import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Regressionstest: Scheiterte das Senden, war der Entwurf schon fort.
 *
 * `sendMessage` leerte den gespeicherten Entwurf, BEVOR die Nachricht in der
 * Outbox lag. Ging das Ablegen schief, holte der Composer den Text zwar in die
 * Zeile zurück – nach einem Neuladen war er aber verloren.
 */

const outbox = new Map<string, Record<string, unknown>>();
let ablegenScheitert = false;

vi.mock('../lib/api.js', () => ({
  ApiError: class ApiError extends Error {
    isOffline = false;
  },
  api: {
    messages: {
      send: () => Promise.reject(new Error('offline')),
      list: vi.fn(),
      entwurfSetzen: () => new Promise(() => {}),
    },
    conversations: { list: vi.fn().mockResolvedValue({ items: [] }) },
  },
}));

vi.mock('../lib/realtime.js', () => ({
  realtime: { on: () => () => {}, send: () => true, onStateChange: () => () => {} },
}));

vi.mock('../lib/db.js', () => ({
  cacheConversations: vi.fn(),
  cacheMessages: vi.fn(),
  dropCachedMessage: vi.fn(),
  enqueueOutbox: async (entry: { clientId: string }) => {
    if (ablegenScheitert) throw new Error('QuotaExceededError');
    outbox.set(entry.clientId, entry);
  },
  readCachedConversations: vi.fn().mockResolvedValue([]),
  readCachedMessages: vi.fn().mockResolvedValue([]),
  readOutbox: async () => [...outbox.values()].map((entry) => ({ ...entry })),
  removeCachedConversation: vi.fn(),
  removeOutbox: async (clientId: string) => void outbox.delete(clientId),
  outboxErledigt: async (clientId: string) => void outbox.delete(clientId),
  trimMessageCache: vi.fn(),
  updateOutbox: async (entry: { clientId: string }) => void outbox.set(entry.clientId, entry),
  readMeta: vi.fn().mockResolvedValue(undefined),
  writeMeta: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/upload.js', () => ({ uploadBlob: vi.fn() }));

let chat: typeof import('./chat.js');
let entwuerfe: typeof import('./entwuerfe.js');

beforeEach(async () => {
  vi.resetModules();
  outbox.clear();
  ablegenScheitert = false;
  chat = await import('./chat.js');
  entwuerfe = await import('./entwuerfe.js');
});

describe('sendMessage und der Entwurf', () => {
  it('behält den Entwurf, wenn die Nachricht nicht in die Outbox kam', async () => {
    entwuerfe.entwurfSetzen('c1', 'Hallo Welt', null);
    ablegenScheitert = true;
    await expect(
      chat.useChat.getState().sendMessage('c1', { type: 'text', body: 'Hallo Welt' }),
    ).rejects.toThrow();
    expect(entwuerfe.useEntwuerfe.getState().entwuerfe.c1?.text).toBe('Hallo Welt');
    // Und keine Blase, die für immer auf „wird gesendet“ steht.
    expect(chat.useChat.getState().messages.c1 ?? []).toHaveLength(0);
  });

  it('leert den Entwurf, sobald die Nachricht sicher abgelegt ist', async () => {
    entwuerfe.entwurfSetzen('c1', 'Hallo Welt', null);
    const senden = chat.useChat.getState().sendMessage('c1', { type: 'text', body: 'Hallo Welt' });
    await senden;
    expect(outbox.size).toBe(1);
    expect(entwuerfe.useEntwuerfe.getState().entwuerfe.c1?.text ?? '').toBe('');
  });

  it('lässt einen Entwurf stehen, der erst nach dem Absenden entstand', async () => {
    const senden = chat.useChat.getState().sendMessage('c1', { type: 'text', body: 'Erste' });
    entwuerfe.entwurfSetzen('c1', 'Zweite, schon angefangen', null);
    await senden;
    expect(entwuerfe.useEntwuerfe.getState().entwuerfe.c1?.text).toBe('Zweite, schon angefangen');
  });
});
