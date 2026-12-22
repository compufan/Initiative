import { describe, expect, it } from 'vitest';
import { ABTASTRATE, STUECK_SAMPLES, stuecke, umtasten, zuMono } from './audio.js';

const sinus = (hz: number, rate: number, sekunden: number) =>
  Float32Array.from({ length: Math.round(rate * sekunden) }, (_, i) =>
    Math.sin((2 * Math.PI * hz * i) / rate),
  );

/** Amplitude einer Frequenz (Goertzel-artig über die ganze Länge). */
function amplitude(ton: Float32Array, hz: number, rate: number): number {
  let re = 0;
  let im = 0;
  for (let i = 0; i < ton.length; i++) {
    re += ton[i] * Math.cos((2 * Math.PI * hz * i) / rate);
    im += ton[i] * Math.sin((2 * Math.PI * hz * i) / rate);
  }
  return (2 * Math.hypot(re, im)) / ton.length;
}

describe('zuMono', () => {
  it('mittelt die Spuren', () => {
    const aus = zuMono([Float32Array.of(1, 0, 0.5), Float32Array.of(0, 1, 0.5)]);
    expect([...aus]).toEqual([0.5, 0.5, 0.5]);
  });
  it('lässt eine Spur, wie sie ist', () => {
    const spur = Float32Array.of(0.1, 0.2);
    expect(zuMono([spur])).toBe(spur);
  });
});

describe('umtasten', () => {
  it('48 kHz → 16 kHz: Länge und Ton bleiben', () => {
    const ein = sinus(440, 48_000, 0.5);
    const aus = umtasten(ein, 48_000, ABTASTRATE);
    expect(aus.length).toBe(8000);
    expect(amplitude(aus.subarray(200, 7800), 440, ABTASTRATE)).toBeGreaterThan(0.9);
  });

  it('dämpft Töne über 8 kHz, statt sie zurückzufalten', () => {
    // 12 kHz bei 48 kHz fiele ohne Tiefpass als 4 kHz in die Sprache.
    const ein = sinus(12_000, 48_000, 0.25);
    const aus = umtasten(ein, 48_000, ABTASTRATE);
    expect(amplitude(aus.subarray(100, aus.length - 100), 4000, ABTASTRATE)).toBeLessThan(0.05);
  });

  it('44,1 kHz (Safari-Weg) → 16 kHz', () => {
    const aus = umtasten(sinus(1000, 44_100, 1), 44_100, ABTASTRATE);
    expect(aus.length).toBe(16_000);
    expect(amplitude(aus.subarray(500, 15_500), 1000, ABTASTRATE)).toBeGreaterThan(0.9);
  });

  it('gleiche Rate: unverändert', () => {
    const ein = Float32Array.of(1, 2, 3);
    expect(umtasten(ein, 16_000, 16_000)).toBe(ein);
  });
});

describe('stuecke', () => {
  it('teilt in 30-s-Stücke', () => {
    const ton = new Float32Array(STUECK_SAMPLES * 2 + ABTASTRATE).fill(0.5);
    const teile = stuecke(ton);
    expect(teile.map((t) => t.length)).toEqual([STUECK_SAMPLES, STUECK_SAMPLES, ABTASTRATE]);
  });
  it('lässt einen stillen Rest unter einer halben Sekunde weg', () => {
    const ton = new Float32Array(STUECK_SAMPLES + 1000);
    ton.fill(0.5, 0, STUECK_SAMPLES);
    expect(stuecke(ton)).toHaveLength(1);
  });
  it('kurze Nachricht: ein Stück', () => {
    expect(stuecke(new Float32Array(16_000))).toHaveLength(1);
  });
});
