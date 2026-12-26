import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { halb } from '../../../scripts/edgetam.mjs';
import {
  anfangen,
  bildFeld,
  folgen,
  gedaechtnisBytes,
  maskeAus,
  paketLesen,
  probe,
  verfolgbar,
  type Feld,
  type Netz,
  type Netze,
} from './edgetamKern.js';

/** Ersatznetze: jedes Bild bekommt eine Nummer, die durch Gedächtnis und Zeiger wandert. */
function ersatz(da = 1) {
  const rufe: { netz: Netz; ein: Readonly<Record<string, Feld>> }[] = [];
  let bild = -1;
  const netze: Netze = {
    async lauf(netz, ein): Promise<Record<string, Float32Array>> {
      rufe.push({ netz, ein });
      if (netz === 'bild') {
        bild += 1;
        return {
          f0: new Float32Array(32 * 128 * 128),
          f1: new Float32Array(64 * 64 * 64),
          f2: new Float32Array(256 * 32 * 32),
        };
      }
      if (netz === 'erinnern') return { x: new Float32Array(256 * 32 * 32) };
      if (netz === 'merken') return { mem: new Float32Array(512 * 64).fill(bild) };
      const masken = new Float32Array(3 * 128 * 128).fill(-20);
      masken.fill(20, 128 * 128, 2 * 128 * 128);
      const zeiger = new Float32Array(3 * 256);
      zeiger.fill(bild, 256, 512);
      return { masken, guete: Float32Array.of(0.1, 0.9, 0.3), zeiger, da: Float32Array.of(da) };
    },
  };
  return { netze, rufe };
}

const B = 64;
const H = 36;
const leer = { width: B, height: H, data: new Uint8ClampedArray(B * H * 4) };

describe('EdgeTAM – der Ablauf', () => {
  it('hält den Anfang fest, zwei Bilder und sieben Zeiger – das jüngste zuerst', async () => {
    const { netze, rufe } = ersatz();
    let g = await anfangen(netze, leer, new Uint8Array(B * H).fill(255));
    let maske: Uint8Array = new Uint8Array();
    for (let i = 0; i < 10; i += 1) ({ maske, gedaechtnis: g } = await folgen(netze, leer, g));
    // Der beste Vorschlag (der zweite) ist überall da.
    expect(maske.every((wert) => wert === 255)).toBe(true);
    const letzter = rufe.filter((r) => r.netz === 'erinnern').at(-1)?.ein;
    const { mem, zeiger, memgilt, zeigergilt } = letzter as Record<string, Feld>;
    expect([0, 1, 2].map((i) => mem.daten[i * 512 * 64])).toEqual([0, 9, 8]);
    expect(Array.from({ length: 8 }, (_, i) => zeiger.daten[i * 256])).toEqual([
      0, 9, 8, 7, 6, 5, 4, 3,
    ]);
    expect([...memgilt.daten, ...zeigergilt.daten].every((wert) => wert === 1)).toBe(true);
    // Wächst nicht mit dem Film: drei Bilder und acht Zeiger.
    expect(gedaechtnisBytes(g)).toBe(3 * 512 * 64 * 4 + 8 * 256 * 4);
  });

  it('sagt am Anfang, was im Gedächtnis noch nicht gilt', async () => {
    const { netze, rufe } = ersatz();
    const g = await anfangen(netze, leer, new Uint8Array(B * H).fill(255));
    await folgen(netze, leer, g);
    const ein = rufe.find((r) => r.netz === 'erinnern')?.ein as Record<string, Feld>;
    expect([...ein.memgilt.daten]).toEqual([1, 0, 0]);
    expect([...ein.zeigergilt.daten]).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    // Der Anfang gibt dem Kopf die Maske mit, das Verfolgen nicht.
    const koepfe = rufe.filter((r) => r.netz === 'kopf');
    expect(koepfe.map((r) => r.ein.mit.daten[0])).toEqual([1, 0]);
    expect(koepfe[0].ein.maske.daten.every((wert) => wert === 10)).toBe(true);
  });

  it('liefert eine leere Maske, wenn der Gegenstand nicht zu sehen ist', async () => {
    const { netze } = ersatz(-1);
    const g = await anfangen(netze, leer, new Uint8Array(B * H).fill(255));
    const { maske } = await folgen(netze, leer, g);
    expect(maske.every((wert) => wert === 0)).toBe(true);
  });
});

describe('EdgeTAM – Bilder und Masken', () => {
  it('streckt das Bild und lässt Farben und Kanten, wo sie sind', () => {
    const data = new Uint8ClampedArray(1024 * 256 * 4).fill(255);
    for (let y = 0; y < 256; y += 1) for (let x = 0; x < 512; x += 1) data[(y * 1024 + x) * 4] = 0;
    const { daten, form } = bildFeld({ width: 1024, height: 256, data });
    expect(form).toEqual([1, 3, 512, 512]);
    expect(daten[200 * 512 + 100]).toBeCloseTo(-0.485 / 0.229, 4);
    expect(daten[200 * 512 + 400]).toBeCloseTo((1 - 0.485) / 0.229, 4);
    expect(daten[512 * 512 + 200 * 512 + 100]).toBeCloseTo((1 - 0.456) / 0.224, 4);
  });

  it('macht aus den Werten eine weiche Kante mit der Grenze bei der Hälfte', () => {
    const roh = new Float32Array(128 * 128);
    for (let i = 0; i < roh.length; i += 1) roh[i] = i % 128 < 64 ? -8 : 8;
    const maske = maskeAus(roh, 256, 128);
    expect(maske[10]).toBe(0);
    expect(maske[250]).toBe(255);
    expect(maske[127]).toBeLessThan(128);
    expect(maske[128]).toBeGreaterThan(127);
  });

  it('fängt mit fast nichts gar nicht erst an', () => {
    const maske = new Uint8Array(512 * 512);
    expect(verfolgbar(maske)).toBe(false);
    maske.fill(255, 0, 39);
    expect(verfolgbar(maske)).toBe(false);
    maske.fill(255, 0, 40);
    expect(verfolgbar(maske)).toBe(true);
  });
});

describe('EdgeTAM – das Paket', () => {
  it('rechnet Gewichte richtig in halbe Genauigkeit', () => {
    // Gegenprobe: NumPy, float32 → float16.
    const paare: [number, number][] = [
      [0, 0],
      [1, 0x3c00],
      [-2, 0xc000],
      [0.1, 0x2e66],
      [65504, 0x7bff],
      [70000, 0x7c00],
      [6.1e-5, 0x03ff],
      [5.960464477539063e-8, 1],
      [1e-9, 0],
      [1.00048828125, 0x3c00],
      [1.00146484375, 0x3c02],
    ];
    for (const [wert, bits] of paare) expect(halb(wert), String(wert)).toBe(bits);
  });

  const datei = join(__dirname, '../../../public/models/edgetam-512.bin');
  it.skipIf(!existsSync(datei))(
    'folgt mit dem echten Modell einer wandernden Scheibe',
    async () => {
      const ordner = dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
      const ort = await import('onnxruntime-web/wasm');
      ort.env.wasm.wasmBinary = new Uint8Array(
        readFileSync(join(ordner, 'ort-wasm-simd-threaded.wasm')),
      ) as unknown as ArrayBuffer;
      ort.env.wasm.numThreads = 1;
      const teile = paketLesen(new Uint8Array(readFileSync(datei)));
      const sitzungen: Record<string, import('onnxruntime-web').InferenceSession> = {};
      for (const netz of ['bild', 'erinnern', 'kopf', 'merken'] as const)
        sitzungen[netz] = await ort.InferenceSession.create(teile[netz], {
          executionProviders: ['wasm'],
          externalData: [{ path: 'w', data: teile.gewichte }],
        });
      const deckung = await probe({
        async lauf(netz, ein): Promise<Record<string, Float32Array>> {
          const felder = Object.fromEntries(
            Object.entries(ein).map(([name, f]) => [
              name,
              new ort.Tensor('float32', f.daten, [...f.form]),
            ]),
          );
          const aus = await sitzungen[netz].run(felder);
          return Object.fromEntries(
            Object.entries(aus).map(([name, wert]) => [name, wert.data as Float32Array]),
          );
        },
      });
      expect(deckung).toBeGreaterThan(0.98);
    },
    60_000,
  );
});
