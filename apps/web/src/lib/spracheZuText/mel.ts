/**
 * Log-Mel-Spektrogramm, genau wie Whisper es erwartet (`whisper/audio.py`).
 *
 * 30 s zu 16 kHz → 80 Mel-Bänder × 3000 Rahmen (Large v3 und Turbo: 128 Bänder). Fenster 400 (Hann,
 * periodisch), Schritt 160, zentriert mit Spiegelung am Rand, Leistung, Mel
 * nach Slaney (wie `librosa.filters.mel` in der Vorgabe), log10, auf 8
 * Dekaden unter dem Höchstwert begrenzt, dann `(x + 4) / 4`.
 *
 * WARUM eine direkte DFT statt FFT: 400 ist keine Zweierpotenz, und die
 * Rechnung braucht neben dem Encoder kaum Zeit (Rahmen, in denen nur Stille
 * aus dem Auffüllen liegt, werden gar nicht gerechnet).
 */

import { STUECK_SAMPLES } from './audio.js';

export const N_FFT = 400;
export const SCHRITT = 160;
export const N_MEL = 80;
export const RAHMEN = STUECK_SAMPLES / SCHRITT; // 3000
const BINS = N_FFT / 2 + 1; // 201

function hzZuMel(f: number): number {
  const fSp = 200 / 3;
  if (f < 1000) return f / fSp;
  return 1000 / fSp + Math.log(f / 1000) / (Math.log(6.4) / 27);
}

function melZuHz(m: number): number {
  const fSp = 200 / 3;
  const grenze = 1000 / fSp;
  if (m < grenze) return m * fSp;
  return 1000 * Math.exp((Math.log(6.4) / 27) * (m - grenze));
}

/** Die Filterbank `[N_MEL × 201]`, zeilenweise. */
export function melFilter(abtastrate = 16_000, nMel = N_MEL, nFft = N_FFT): Float32Array {
  const bins = nFft / 2 + 1;
  const freq = Array.from({ length: bins }, (_, i) => (i * abtastrate) / nFft);
  const melMax = hzZuMel(abtastrate / 2);
  const punkte = Array.from({ length: nMel + 2 }, (_, i) => melZuHz((i * melMax) / (nMel + 1)));
  const filter = new Float32Array(nMel * bins);
  for (let m = 0; m < nMel; m++) {
    const links = punkte[m];
    const mitte = punkte[m + 1];
    const rechts = punkte[m + 2];
    const norm = 2 / (rechts - links);
    for (let k = 0; k < bins; k++) {
      const steigend = (freq[k] - links) / (mitte - links);
      const fallend = (rechts - freq[k]) / (rechts - mitte);
      filter[m * bins + k] = Math.max(0, Math.min(steigend, fallend)) * norm;
    }
  }
  return filter;
}

let tafeln: {
  cos: Float32Array;
  sin: Float32Array;
  fenster: Float32Array;
} | null = null;
const filter = new Map<number, Float32Array>();

function filterHolen(nMel: number): Float32Array {
  let f = filter.get(nMel);
  if (!f) {
    f = melFilter(16_000, nMel);
    filter.set(nMel, f);
  }
  return f;
}

function tafelnHolen() {
  if (tafeln) return tafeln;
  const cos = new Float32Array(BINS * N_FFT);
  const sin = new Float32Array(BINS * N_FFT);
  for (let k = 0; k < BINS; k++) {
    for (let n = 0; n < N_FFT; n++) {
      const w = (2 * Math.PI * k * n) / N_FFT;
      cos[k * N_FFT + n] = Math.cos(w);
      sin[k * N_FFT + n] = Math.sin(w);
    }
  }
  const fenster = new Float32Array(N_FFT);
  for (let n = 0; n < N_FFT; n++) fenster[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT);
  tafeln = { cos, sin, fenster };
  return tafeln;
}

/** Spiegelung am Rand wie `numpy.pad(mode='reflect')`. */
function spiegeln(i: number, n: number): number {
  if (n === 1) return 0;
  const periode = 2 * (n - 1);
  let j = ((i % periode) + periode) % periode;
  if (j >= n) j = periode - j;
  return j;
}

/**
 * Das Spektrogramm eines Stücks (höchstens 30 s, wird mit Stille
 * aufgefüllt). Ergebnis `[nMel × RAHMEN]`, zeilenweise – so, wie der
 * Encoder es als `[1, nMel, 3000]` nimmt.
 */
export function logMel(ton: Float32Array, nMel = N_MEL): Float32Array {
  const { cos, sin, fenster } = tafelnHolen();
  const mel = filterHolen(nMel);
  const samples = new Float32Array(STUECK_SAMPLES);
  samples.set(ton.subarray(0, STUECK_SAMPLES));
  const halb = N_FFT / 2;
  // Rahmen, deren Fenster nur Auffüll-Stille sieht, sind exakt null.
  const letzterMitTon = Math.min(RAHMEN - 1, Math.ceil((ton.length + halb) / SCHRITT));
  const aus = new Float32Array(nMel * RAHMEN);
  const rahmen = new Float32Array(N_FFT);
  const leistung = new Float32Array(BINS);
  let hoechst = -Infinity;
  for (let t = 0; t < RAHMEN; t++) {
    if (t <= letzterMitTon) {
      const start = t * SCHRITT - halb;
      for (let n = 0; n < N_FFT; n++) {
        rahmen[n] = samples[spiegeln(start + n, STUECK_SAMPLES)] * fenster[n];
      }
      for (let k = 0; k < BINS; k++) {
        let re = 0;
        let im = 0;
        const basis = k * N_FFT;
        for (let n = 0; n < N_FFT; n++) {
          re += rahmen[n] * cos[basis + n];
          im += rahmen[n] * sin[basis + n];
        }
        leistung[k] = re * re + im * im;
      }
    } else {
      leistung.fill(0);
    }
    for (let m = 0; m < nMel; m++) {
      let summe = 0;
      const basis = m * BINS;
      for (let k = 0; k < BINS; k++) summe += mel[basis + k] * leistung[k];
      const wert = Math.log10(Math.max(summe, 1e-10));
      aus[m * RAHMEN + t] = wert;
      if (wert > hoechst) hoechst = wert;
    }
  }
  const boden = hoechst - 8;
  for (let i = 0; i < aus.length; i++) aus[i] = (Math.max(aus[i], boden) + 4) / 4;
  return aus;
}
