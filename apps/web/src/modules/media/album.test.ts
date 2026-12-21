import { describe, expect, it } from 'vitest';
import { albenBilden, albumReaktionen, rasterKacheln } from './album.js';

const bild = (id: string) => ({ id, kind: 'image' as const });
function n(id: string, sekunde: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: 'image' as const,
    senderId: 'anna',
    createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, sekunde)).toISOString(),
    deletedAt: null,
    body: null,
    replyToId: null,
    metadata: {},
    attachments: [bild(`${id}a`)],
    ...extra,
  } as never;
}

describe('albenBilden', () => {
  it('fasst vier Fotos kurz hintereinander zusammen', () => {
    const alben = albenBilden([n('1', 0), n('2', 5), n('3', 9), n('4', 20)]);
    expect([...alben.keys()]).toEqual(['1']);
    expect(alben.get('1')).toHaveLength(4);
  });
  it('lässt zu wenige Medien einzeln', () => {
    expect(albenBilden([n('1', 0), n('2', 5)]).size).toBe(0);
  });
  it('zählt Medien, nicht Nachrichten', () => {
    const zwei = { attachments: [bild('x'), bild('y'), bild('z')] };
    expect(albenBilden([n('1', 0), n('2', 5, zwei)]).get('1')).toHaveLength(2);
  });
  it('bricht bei anderem Absender, Unterschrift, Lücke und Verweis ohne Freigabe', () => {
    const liste = [
      n('1', 0),
      n('2', 1),
      n('3', 2, { senderId: 'bodo' }),
      n('4', 3),
      n('5', 4, { body: 'Hallo' }),
      n('6', 5),
      n('7', 200),
      n('8', 201, { attachments: [{ id: 'g', kind: 'image', freigabeFehlt: true }] }),
    ];
    expect(albenBilden(liste).size).toBe(0);
  });
  it('lässt Videos mitlaufen', () => {
    const video = { type: 'video', attachments: [{ id: 'v', kind: 'video' }] };
    expect(albenBilden([n('1', 0), n('2', 1, video), n('3', 2), n('4', 3)]).size).toBe(1);
  });
});

describe('rasterKacheln', () => {
  it('zeigt vier Kacheln und „+N“', () => {
    expect(rasterKacheln([1, 2, 3, 4, 5, 6, 7])).toEqual({ kacheln: [1, 2, 3, 4], mehr: 4 });
    expect(rasterKacheln([1, 2, 3])).toEqual({ kacheln: [1, 2, 3], mehr: 0 });
  });
});

describe('albumReaktionen', () => {
  it('zählt die Reaktionen aller Nachrichten, jede Person je Emoji einmal', () => {
    const { reactions, meine } = albumReaktionen(
      [
        { id: 'm1', reactions: [] },
        { id: 'm2', reactions: [{ emoji: '❤️', userIds: ['bodo', 'ich'] }] },
        {
          id: 'm3',
          reactions: [
            { emoji: '❤️', userIds: ['bodo'] },
            { emoji: '👍', userIds: ['cleo'] },
          ],
        },
      ],
      'ich',
    );
    expect(reactions).toEqual([
      { emoji: '❤️', userIds: ['bodo', 'ich'] },
      { emoji: '👍', userIds: ['cleo'] },
    ]);
    expect(meine).toEqual({ '❤️': ['m2'] });
  });
});
