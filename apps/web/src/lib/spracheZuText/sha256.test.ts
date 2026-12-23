import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Sha256 } from './sha256.js';

const soll = (d: Uint8Array) => createHash('sha256').update(d).digest('hex');

describe('Sha256 (stückweise)', () => {
  it('stimmt mit der Vorlage überein – leer, kurz, an Blockgrenzen', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
      const d = Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 255);
      expect(new Sha256().update(d).hex()).toBe(soll(d));
    }
  });
  it('gleich, egal wie die Stücke geschnitten sind', () => {
    const d = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 31) & 255);
    const s = new Sha256();
    let ab = 0;
    for (const n of [1, 63, 64, 65, 4096, 100_000, 7]) {
      s.update(d.subarray(ab, ab + n));
      ab += n;
    }
    s.update(d.subarray(ab));
    expect(s.hex()).toBe(soll(d));
  });
});
