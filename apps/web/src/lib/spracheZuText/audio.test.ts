import { describe, expect, it } from 'vitest';
import {
  ABTASTRATE,
  sprachAnteil,
  sprachRahmen,
  STUECK_SAMPLES,
  stuecke,
  umtasten,
  vorbereiten,
  zuMono,
} from './audio.js';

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

describe('vorbereiten (Stille, Pausen, Lautheit)', () => {
  /** „Sprache“: ein Ton mit Schwankung; davor/danach leises Rauschen. */
  const rauschen = (sekunden: number, pegel = 0.0005) => {
    const z = zufall(7);
    return Float32Array.from({ length: sekunden * ABTASTRATE }, () => (z() - 0.5) * 2 * pegel);
  };
  const laut = (sekunden: number, pegel: number) =>
    sinus(700, ABTASTRATE, sekunden).map(
      (x, i) => x * pegel * (0.6 + 0.4 * Math.sin((2 * Math.PI * 3 * i) / ABTASTRATE)),
    );
  const zufall = (samen: number) => {
    let a = samen;
    return () => (a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  };
  const kette = (...teile: Float32Array[]) => {
    const aus = new Float32Array(teile.reduce((s, t) => s + t.length, 0));
    let pos = 0;
    for (const t of teile) {
      aus.set(t, pos);
      pos += t.length;
    }
    return aus;
  };

  it('schneidet Stille vorne und hinten ab (mit etwas Rand)', () => {
    const ton = kette(rauschen(3), laut(2, 0.2), rauschen(5));
    const { ton: aus } = vorbereiten(ton);
    const sekunden = aus.length / ABTASTRATE;
    expect(sekunden).toBeGreaterThan(2);
    expect(sekunden).toBeLessThan(3.6);
  });
  it('kürzt lange Pausen, lässt kurze', () => {
    const lang = vorbereiten(kette(laut(1, 0.2), rauschen(4), laut(1, 0.2))).ton;
    expect(lang.length / ABTASTRATE).toBeLessThan(3.5);
    const kurz = vorbereiten(kette(laut(1, 0.2), rauschen(0.5), laut(1, 0.2))).ton;
    expect(kurz.length / ABTASTRATE).toBeGreaterThan(2.4);
  });
  it('hebt leise Aufnahmen an, ohne zu übersteuern', () => {
    const { ton } = vorbereiten(kette(rauschen(1, 0.00005), laut(2, 0.005)));
    let spitze = 0;
    for (const x of ton) spitze = Math.max(spitze, Math.abs(x));
    expect(spitze).toBeGreaterThan(0.1);
    expect(spitze).toBeLessThanOrEqual(0.99);
  });
  it('ganz still: nichts bleibt', () => {
    expect(vorbereiten(new Float32Array(ABTASTRATE * 2)).ton.length).toBe(0);
  });
  it('gleichmässig laut (kein Unterschied auszumachen): alles bleibt', () => {
    const ton = laut(4, 0.3);
    expect(vorbereiten(ton).ton.length).toBe(ton.length);
  });
  it('sprachAnteil zählt die Sprachrahmen im Bereich', () => {
    const maske = sprachRahmen(kette(rauschen(1), laut(1, 0.2)));
    expect(sprachAnteil(maske, 0, 0.5 * ABTASTRATE)).toBe(0);
    expect(sprachAnteil(maske, 1.3 * ABTASTRATE, 2 * ABTASTRATE)).toBe(1);
  });
});
