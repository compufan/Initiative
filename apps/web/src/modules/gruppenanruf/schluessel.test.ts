import { describe, expect, it } from 'vitest';
import { datenSchluessel, entsiegeln, versiegeln } from './schluessel.js';

const roh = (wert: number) => new Uint8Array(32).fill(wert).buffer;

describe('Text im verschlüsselten Anruf', () => {
  it('liest nur, wer den Schlüssel des Anrufs hat, und nur Unverändertes', async () => {
    const eins = await datenSchluessel(roh(1));
    const zwei = await datenSchluessel(roh(2));
    const klar = new TextEncoder().encode('{"t":"hallo"}');
    const zu = await versiegeln(eins, 1, klar);
    expect(new TextDecoder('latin1').decode(zu)).not.toContain('hallo');
    expect(await entsiegeln(new Map([[1, eins]]), zu)).toEqual(klar);
    expect(await entsiegeln(new Map([[1, zwei]]), zu)).toBeNull();
    expect(await entsiegeln(new Map([[0, eins]]), zu)).toBeNull();
    zu[20] ^= 1;
    expect(await entsiegeln(new Map([[1, eins]]), zu)).toBeNull();
    // Klartext, wie ihn der Medienserver unterschieben könnte.
    expect(await entsiegeln(new Map([[123, eins]]), klar)).toBeNull();
  });
});
