/** Lautschrift → Zahlen, die eine Piper-Stimme versteht. */

export interface StimmConfig {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  phoneme_id_map: Record<string, number[]>;
  num_speakers?: number;
  /** Doppellaute, die diese Stimme als einen Laut gelernt hat. */
  vowel_clusters?: string[][];
}

/** Was espeak ausgibt: ohne Sprachwechsel-Marken, in einer Zeile. */
export function lautschrift(roh: string): string {
  return roh
    .replace(/\([a-z][a-z0-9-]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function kennungen(laute: string, config: StimmConfig): number[] {
  const karte = config.phoneme_id_map;
  const paare = new Set((config.vowel_clusters ?? []).map((p) => p.join('')));
  const zeichen = [...laute.normalize('NFD')];
  const luecke = karte['_'] ?? [0];
  const aus = [...(karte['^'] ?? [1]), ...luecke];
  for (let i = 0; i < zeichen.length; i += 1) {
    let laut = zeichen[i]!;
    const paar = laut + (zeichen[i + 1] ?? '');
    if (paar !== laut && paare.has(paar) && karte[paar]) {
      laut = paar;
      i += 1;
    }
    const nr = karte[laut];
    if (nr) aus.push(...nr, ...luecke);
  }
  aus.push(...(karte['$'] ?? [2]));
  return aus;
}

/** Eine WAV-Datei (16 Bit, mono) mit etwas Stille am Ende. */
export function wav(ton: Float32Array, rate: number, pauseS = 0): ArrayBuffer {
  const n = ton.length + Math.round(rate * pauseS);
  const puffer = new ArrayBuffer(44 + n * 2);
  const d = new DataView(puffer);
  const text = (ab: number, t: string) =>
    [...t].forEach((z, i) => d.setUint8(ab + i, z.charCodeAt(0)));
  text(0, 'RIFF');
  d.setUint32(4, 36 + n * 2, true);
  text(8, 'WAVEfmt ');
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true);
  d.setUint16(22, 1, true);
  d.setUint32(24, rate, true);
  d.setUint32(28, rate * 2, true);
  d.setUint16(32, 2, true);
  d.setUint16(34, 16, true);
  text(36, 'data');
  d.setUint32(40, n * 2, true);
  for (let i = 0; i < ton.length; i += 1)
    d.setInt16(44 + i * 2, Math.max(-1, Math.min(1, ton[i]!)) * 32767, true);
  return puffer;
}
