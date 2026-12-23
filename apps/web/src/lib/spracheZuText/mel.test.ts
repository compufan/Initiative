import { describe, expect, it } from 'vitest';
import { logMel, melFilter, N_MEL, RAHMEN } from './mel.js';

describe('melFilter (Slaney wie librosa)', () => {
  const f = melFilter();
  it('hat 80 × 201 Gewichte, jedes Band ist nicht leer', () => {
    expect(f.length).toBe(N_MEL * 201);
    for (let m = 0; m < N_MEL; m++) {
      const zeile = f.subarray(m * 201, (m + 1) * 201);
      expect(Math.max(...zeile)).toBeGreaterThan(0);
    }
  });
  it('Slaney-Norm: Fläche je Band ≈ 2/(Breite in Hz) × Breite/2 × Bin-Abstand', () => {
    // Jede Dreiecksfläche (in Hz) ist 1 – also Summe × 40 Hz ≈ 1.
    for (const m of [5, 40, 79]) {
      let summe = 0;
      for (let k = 0; k < 201; k++) summe += f[m * 201 + k];
      expect(summe * 40).toBeGreaterThan(0.7);
      expect(summe * 40).toBeLessThan(1.3);
    }
  });
  it('erstes Band beginnt bei 0 Hz (Bin 0 hat Gewicht 0, Bin 1 nicht)', () => {
    expect(f[0]).toBe(0);
    expect(f[1]).toBeGreaterThan(0);
  });
});

describe('logMel', () => {
  it('liefert [80 × 3000], Stille ist überall gleich', () => {
    const mel = logMel(new Float32Array(1600));
    expect(mel.length).toBe(N_MEL * RAHMEN);
    // log10(1e-10) = -10, Höchstwert -10, also (−10 + 4) / 4 = −1.5
    expect(new Set(mel).size).toBe(1);
    expect(mel[0]).toBeCloseTo(-1.5);
  });

  it('ein 1-kHz-Ton landet im passenden Band und nur am Anfang', () => {
    const ton = Float32Array.from({ length: 16_000 }, (_, i) =>
      Math.sin((2 * Math.PI * 1000 * i) / 16_000),
    );
    const mel = logMel(ton);
    const rahmen = 50;
    let best = 0;
    for (let m = 0; m < N_MEL; m++) {
      if (mel[m * RAHMEN + rahmen] > mel[best * RAHMEN + rahmen]) best = m;
    }
    // 1000 Hz ≈ 15 Mel (Slaney) → Band um 15/(Mel-Abstand ≈ 0,563)
    expect(best).toBeGreaterThanOrEqual(25);
    expect(best).toBeLessThanOrEqual(28);
    // Boden: 8 Dekaden unter dem Höchstwert, nach /4 also genau 2 darunter.
    const max = mel.reduce((a, b) => Math.max(a, b), -Infinity);
    const min = mel.reduce((a, b) => Math.min(a, b), Infinity);
    expect(max - min).toBeCloseTo(2, 5);
    // Nach dem Ton (ab ~1 s) liegt der Boden.
    expect(mel[best * RAHMEN + 200]).toBeCloseTo(min, 5);
  });
});

describe('128 Mel-Bänder (Large v3 / Turbo)', () => {
  it('liefert [128 × 3000], jedes Band nicht leer', () => {
    const f = melFilter(16_000, 128);
    expect(f.length).toBe(128 * 201);
    for (let m = 0; m < 128; m++) {
      expect(f.subarray(m * 201, (m + 1) * 201).some((w) => w > 0)).toBe(true);
    }
    expect(logMel(new Float32Array(1600), 128).length).toBe(128 * RAHMEN);
  });
});
