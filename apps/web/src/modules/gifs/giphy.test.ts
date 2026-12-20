import { describe, expect, it } from 'vitest';
import { anhaengen, seiteLesen, spaltenVerteilen, zuTreffer, type GifTreffer } from './giphy.js';

const eintrag = (id: string, hoehe = '150', host = 'media1.giphy.com') => ({
  id,
  title: `GIF ${id}`,
  images: {
    fixed_width: {
      url: `https://${host}/media/${id}/200w.gif?cid=x`,
      width: '200',
      height: hoehe,
      mp4: `https://${host}/media/${id}/200w.mp4?cid=x`,
      webp: `https://${host}/media/${id}/200w.webp?cid=x`,
    },
    fixed_width_still: { url: `https://${host}/media/${id}/200w_s.gif?cid=x` },
    downsized_small: { mp4: `https://${host}/media/${id}/giphy-downsized-small.mp4?cid=x` },
    original: { url: `https://${host}/media/${id}/giphy.gif`, width: '480', height: '360' },
  },
});

describe('GIPHY-Antworten', () => {
  it('nimmt nur das Nötige und lässt die Adressen unverändert', () => {
    const t = zuTreffer(eintrag('abc'))!;
    expect(t.gif).toEqual({
      id: 'abc',
      titel: 'GIF abc',
      breite: 200,
      hoehe: 150,
      quelle: 'giphy',
      mp4: 'https://media1.giphy.com/media/abc/giphy-downsized-small.mp4?cid=x',
      webp: 'https://media1.giphy.com/media/abc/200w.webp?cid=x',
      standbild: 'https://media1.giphy.com/media/abc/200w_s.gif?cid=x',
    });
    expect(t.vorschau).toBe('https://media1.giphy.com/media/abc/200w.webp?cid=x');
  });

  it('verwirft fremde Hosts und kaputte Einträge', () => {
    expect(zuTreffer(eintrag('abc', '150', 'tracker.example'))).toBeNull();
    expect(zuTreffer(eintrag('../x'))).toBeNull();
    expect(zuTreffer(eintrag('abc', '0'))).toBeNull();
    expect(zuTreffer({ id: 'x' })).toBeNull();
  });

  it('blättert bis zum Ende und hört dann auf', () => {
    const erste = seiteLesen(
      { data: [eintrag('a'), eintrag('b')], pagination: { total_count: 3, count: 2, offset: 0 } },
      0,
    );
    expect(erste.weiter).toBe(2);
    const letzte = seiteLesen(
      { data: [eintrag('c')], pagination: { total_count: 3, count: 1, offset: 2 } },
      2,
    );
    expect(letzte.weiter).toBeNull();
    expect(seiteLesen({ data: [], pagination: { count: 0 } }, 48).weiter).toBeNull();
  });

  it('hängt ohne Doppelte an', () => {
    const a = zuTreffer(eintrag('a'))!;
    const b = zuTreffer(eintrag('b'))!;
    const c = zuTreffer(eintrag('c'))!;
    expect(anhaengen([a, b], [b, c, c]).map((t) => t.gif.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('Mauerwerk', () => {
  it('füllt die jeweils kürzeste Spalte und hält die Reihenfolge', () => {
    const hoch = zuTreffer(eintrag('hoch', '400'))!;
    const flach = [1, 2, 3].map((n) => zuTreffer(eintrag(`f${n}`, '100'))!);
    const spalten = spaltenVerteilen([hoch, ...flach], 2);
    expect(spalten[0].map((t: GifTreffer) => t.gif.id)).toEqual(['hoch']);
    expect(spalten[1].map((t: GifTreffer) => t.gif.id)).toEqual(['f1', 'f2', 'f3']);
    expect(spaltenVerteilen([], 0)).toEqual([[]]);
  });
});
