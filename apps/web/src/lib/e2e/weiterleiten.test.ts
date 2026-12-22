import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageDto } from '@initiative/shared';

/**
 * Weiterleiten in verschlüsselte Chats (`weiterleitenMitE2e`): Der Server
 * legt keine Klartext-Kopie an (`409 e2e_weiterleiten`); das Gerät sendet
 * neu wie frisch – Text und GIF über `api.messages.send` (verschlüsselt im
 * Ziel), Sticker und Anhänge über die Outbox mit geladenem Bild. Klartext-
 * Ziele kopiert weiter der Server.
 */

const verschluesselteChats = new Set<string>();
const weiterleiten = vi.fn();
const send = vi.fn(async (ziel: string, body: Record<string, unknown>) => ({
  id: `neu-${ziel}`,
  conversationId: ziel,
  ...body,
}));
const sendMessage = vi.fn(async (..._args: unknown[]) => undefined);

vi.mock('./chats.js', () => ({
  standLaden: async (id: string) => ({ an: verschluesselteChats.has(id) }),
}));
vi.mock('../../state/chat.js', () => ({
  useChat: { getState: () => ({ sendMessage }) },
}));
vi.mock('../api.js', async () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    API_BASE: 'https://api.test',
    ApiError,
    api: { messages: { weiterleiten: (...a: unknown[]) => weiterleiten(...a), send } },
  };
});

const { weiterleitenMitE2e } = await import('./weiterleiten.js');
const { ApiError } = await import('../api.js');

const abgelehnt = () => new ApiError(409, 'e2e_weiterleiten', 'nein');

function nachricht(teil: Partial<MessageDto>): MessageDto {
  return {
    id: 'm1',
    conversationId: 'quelle',
    type: 'text',
    body: null,
    metadata: {},
    attachments: [],
    ...teil,
  } as MessageDto;
}

const eingabe = (ids: string[]) => ({ conversationIds: ids, herkunft: true, clientId: 'cid' });

beforeEach(() => {
  verschluesselteChats.clear();
  weiterleiten.mockReset();
  send.mockClear();
  sendMessage.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Blob(['bild'], { type: 'image/webp' }))),
  );
});

describe('weiterleitenMitE2e', () => {
  it('Klartext-Chats: der Server kopiert', async () => {
    weiterleiten.mockResolvedValue({ items: [{ id: 'kopie' }] });
    const { items } = await weiterleitenMitE2e(nachricht({ body: 'hi' }), eingabe(['a']));
    expect(items).toEqual([{ id: 'kopie' }]);
    expect(send).not.toHaveBeenCalled();
  });

  it('Sticker in einen verschlüsselten Chat: neu wie frisch gewählt, Bild als Datei', async () => {
    verschluesselteChats.add('geheim');
    weiterleiten.mockImplementation(async (_id: string, e: { conversationIds: string[] }) => {
      if (e.conversationIds.includes('geheim')) throw abgelehnt();
      return { items: [{ id: 'kopie-klar' }] };
    });
    const sticker = {
      id: 's1',
      packId: 'p',
      packName: 'Tiere',
      url: '/stickers/s1.webp',
      tonUrl: null,
      emoji: '🐱',
      width: 128,
      height: 128,
      createdAt: '2026-01-01T00:00:00Z',
    };
    const { items } = await weiterleitenMitE2e(
      nachricht({ type: 'sticker', metadata: { stickerId: 's1' }, sticker } as Partial<MessageDto>),
      eingabe(['klar', 'geheim']),
    );
    // Der Klartext-Chat bekommt die Kopie vom Server – nur er.
    expect(weiterleiten).toHaveBeenLastCalledWith(
      'm1',
      expect.objectContaining({ conversationIds: ['klar'] }),
    );
    expect(items).toEqual([{ id: 'kopie-klar' }]);
    expect(fetch).toHaveBeenCalledWith('https://api.test/stickers/s1.webp', {
      credentials: 'include',
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [ziel, draft] = sendMessage.mock.calls[0] as [string, Record<string, unknown>];
    expect(ziel).toBe('geheim');
    expect(draft.type).toBe('sticker');
    // Keine Kennung, keine Adresse beim Server – die Angaben gehen in den Geheimtext.
    expect(draft.metadata).toEqual({
      sticker: expect.not.objectContaining({ url: expect.anything() }),
    });
    expect((draft.metadata as { sticker: { id: string } }).sticker.id).toBe('s1');
    expect(draft.attachments).toEqual([
      expect.objectContaining({ kind: 'image', fileName: 'sticker', width: 128 }),
    ]);
  });

  it('GIF und Text: über `send`, das im Ziel verschlüsselt', async () => {
    verschluesselteChats.add('geheim');
    weiterleiten.mockRejectedValue(abgelehnt());
    const gif = { id: 'abc', breite: 200, hoehe: 150, quelle: 'giphy', mp4: 'https://x' };
    const { items } = await weiterleitenMitE2e(
      nachricht({ type: 'gif', metadata: { gif } as MessageDto['metadata'] }),
      eingabe(['geheim']),
    );
    expect(send).toHaveBeenCalledWith('geheim', {
      type: 'gif',
      metadata: { gif },
      clientId: 'cid0',
    });
    expect(items).toHaveLength(1);
    await weiterleitenMitE2e(nachricht({ body: 'hallo' }), eingabe(['geheim']));
    expect(send).toHaveBeenLastCalledWith('geheim', {
      type: 'text',
      body: 'hallo',
      clientId: 'cid0',
    });
  });

  it('Foto: geladen und über die Outbox neu (dort verschlüsselt hochgeladen)', async () => {
    verschluesselteChats.add('geheim');
    weiterleiten.mockRejectedValue(abgelehnt());
    await weiterleitenMitE2e(
      nachricht({
        type: 'image',
        body: 'Urlaub',
        attachments: [
          {
            id: 'a1',
            kind: 'image',
            mime: 'image/jpeg',
            size: 4,
            fileName: 'x.jpg',
            width: 10,
            height: 20,
            durationMs: null,
            waveform: null,
            previewDataUrl: null,
            url: '/media/a1',
            status: 'ready',
          } as unknown as MessageDto['attachments'][number],
        ],
      }),
      eingabe(['geheim']),
    );
    expect(fetch).toHaveBeenCalledWith('https://api.test/media/a1', { credentials: 'include' });
    const [, draft] = sendMessage.mock.calls[0] as [string, Record<string, unknown>];
    expect(draft).toMatchObject({ type: 'image', body: 'Urlaub' });
    expect(draft.attachments).toEqual([
      expect.objectContaining({ kind: 'image', mime: 'image/jpeg', fileName: 'x.jpg', width: 10 }),
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it('verschlüsselter Anhang ohne Schlüssel: kein Geheimtext als Datei', async () => {
    verschluesselteChats.add('geheim');
    weiterleiten.mockRejectedValue(abgelehnt());
    await expect(
      weiterleitenMitE2e(
        nachricht({
          type: 'file',
          metadata: { e2e: { e: 1, c: 'X' } } as unknown as MessageDto['metadata'],
          attachments: [
            {
              id: 'a1',
              kind: 'file',
              mime: 'application/octet-stream',
              fileName: 'verschluesselt.bin',
              url: '/media/a1',
              status: 'ready',
            } as unknown as MessageDto['attachments'][number],
          ],
        }),
        eingabe(['geheim']),
      ),
    ).rejects.toThrow(/nicht entschlüsseln/);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
