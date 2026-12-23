import { describe, expect, it } from 'vitest';
import {
  aufnahmeAusBytes,
  aufnahmeLesen,
  aufnahmeMerken,
  aufnahmeVon,
  exifZeit,
} from './aufnahme.js';

/** TIFF mit IFD0 → Exif-IFD → DateTimeOriginal (+ optional OffsetTimeOriginal). */
function tiff(datum: string, versatz: string | null, le: boolean): Uint8Array {
  const eintraege: [number, string][] = [[0x9003, `${datum}\0`]];
  if (versatz) eintraege.push([0x9011, `${versatz}\0`]);
  const exifStart = 8 + 2 + 12 + 4;
  let daten = exifStart + 2 + eintraege.length * 12 + 4;
  const b = new DataView(new ArrayBuffer(daten + 64));
  b.setUint8(0, le ? 0x49 : 0x4d);
  b.setUint8(1, le ? 0x49 : 0x4d);
  b.setUint16(2, 42, le);
  b.setUint32(4, 8, le);
  b.setUint16(8, 1, le);
  b.setUint16(10, 0x8769, le);
  b.setUint16(12, 4, le);
  b.setUint32(14, 1, le);
  b.setUint32(18, exifStart, le);
  b.setUint16(exifStart, eintraege.length, le);
  eintraege.forEach(([tag, wert], n) => {
    const e = exifStart + 2 + n * 12;
    b.setUint16(e, tag, le);
    b.setUint16(e + 2, 2, le);
    b.setUint32(e + 4, wert.length, le);
    b.setUint32(e + 8, daten, le);
    for (let i = 0; i < wert.length; i += 1) b.setUint8(daten + i, wert.charCodeAt(i));
    daten += wert.length;
  });
  return new Uint8Array(b.buffer, 0, daten);
}

function jpeg(t: Uint8Array): Uint8Array {
  const inhalt = new Uint8Array([...new TextEncoder().encode('Exif\0\0'), ...t]);
  const laenge = inhalt.length + 2;
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe1,
    laenge >> 8,
    laenge & 0xff,
    ...inhalt,
    0xff,
    0xda,
    0,
    2,
    0xff,
    0xd9,
  ]);
}

describe('Aufnahmedatum aus EXIF', () => {
  it('JPEG ohne Versatz: Ortszeit des Geräts', () => {
    const zeit = aufnahmeAusBytes(jpeg(tiff('2025:12:24 18:30:00', null, false)));
    expect(zeit?.getTime()).toBe(new Date(2025, 11, 24, 18, 30, 0).getTime());
  });

  it('mit Versatz, kleine Byte-Reihenfolge', () => {
    const zeit = aufnahmeAusBytes(jpeg(tiff('2024:07:15 12:00:00', '+02:00', true)));
    expect(zeit?.toISOString()).toBe('2024-07-15T10:00:00.000Z');
  });

  it('Unglaubhaftes und Kaputtes bleibt ohne Datum', () => {
    expect(exifZeit('0000:00:00 00:00:00')).toBeNull();
    expect(exifZeit('1980:01:01 00:00:00')).toBeNull();
    expect(exifZeit('2999:01:01 00:00:00')).toBeNull();
    expect(aufnahmeAusBytes(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
    expect(aufnahmeAusBytes(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  it('liest den Kopf eines Blobs und merkt das Datum an der neuen Fassung', async () => {
    const original = new Blob([jpeg(tiff('2023:05:01 12:00:00', '+00:00', false)) as BlobPart]);
    const iso = await aufnahmeLesen(original);
    expect(iso).toBe('2023-05-01T12:00:00.000Z');
    const fassung = new Blob(['neu kodiert']);
    aufnahmeMerken(fassung, iso);
    expect(aufnahmeVon(fassung)).toBe(iso);
    expect(aufnahmeVon(new Blob(['anderes']))).toBeUndefined();
  });
});
