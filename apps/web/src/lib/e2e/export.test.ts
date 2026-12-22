import { describe, expect, it, vi } from 'vitest';
import type { MessageDto } from '@initiative/shared';

vi.mock('../api.js', () => ({ api: {} }));
vi.mock('./chats.js', () => ({ standImSpeicher: () => null, standLaden: async () => null }));

const { exportZeile } = await import('./export.js');

describe('Export auf dem Gerät', () => {
  it('schreibt Zeilen wie der WhatsApp-Export und lässt Gelöschtes weg', () => {
    const namen = new Map([['u1', 'Anna']]);
    const basis = {
      senderId: 'u1',
      createdAt: new Date(2026, 0, 3, 9, 5).toISOString(),
      deletedAt: null,
      attachments: [],
    } as unknown as MessageDto;
    expect(exportZeile({ ...basis, body: 'Hallo' }, namen)).toBe('03.01.2026, 09:05 - Anna: Hallo');
    expect(
      exportZeile(
        { ...basis, body: null, attachments: [{ fileName: 'bild.png' }] } as unknown as MessageDto,
        namen,
      ),
    ).toBe('03.01.2026, 09:05 - Anna: <bild.png>');
    expect(exportZeile({ ...basis, body: 'x', deletedAt: 'jetzt' }, namen)).toBeNull();
  });
});
