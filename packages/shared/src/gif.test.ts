import { describe, expect, it } from 'vitest';
import { giphyMedienUrl, sendMessageSchema } from './index.js';

const gif = {
  id: 'abc123',
  titel: 'Winken',
  breite: 200,
  hoehe: 150,
  quelle: 'giphy' as const,
  mp4: 'https://media1.giphy.com/media/abc123/200w.mp4?cid=x&ct=g',
};

describe('GIF-Nachrichten', () => {
  it('kennt nur GIPHYs Medien-Hosts (wie der Server)', () => {
    expect(giphyMedienUrl(gif.mp4)).toBe(true);
    expect(giphyMedienUrl('https://i.giphy.com/abc.webp')).toBe(true);
    for (const fremd of [
      'http://media.giphy.com/media/a/x.mp4',
      'https://media.giphy.com.example.org/media/a/x.mp4',
      'https://media.giphy.com@example.org/media/a/x.mp4',
      'https://media.giphy.com:444/media/a/x.mp4',
      'https://media12.giphy.com/media/a/x.mp4',
      'https://media.giphy.com/pixel.gif',
    ]) {
      expect(giphyMedienUrl(fremd), fremd).toBe(false);
    }
  });

  it('ein GIF ist eine vollständige Nachricht', () => {
    expect(sendMessageSchema.safeParse({ type: 'gif', metadata: { gif } }).success).toBe(true);
    const fremd = { ...gif, mp4: 'https://tracker.example/p.mp4' };
    expect(sendMessageSchema.safeParse({ type: 'gif', metadata: { gif: fremd } }).success).toBe(false);
    const extra = { ...gif, onload: 'x' };
    expect(sendMessageSchema.safeParse({ type: 'gif', metadata: { gif: extra } }).success).toBe(false);
  });
});
