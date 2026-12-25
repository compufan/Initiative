/**
 * Den eigenen Satz vom Server genauer mitschreiben lassen – nur fürs Protokoll
 * und nur, wenn ALLE im Anruf dem ausdrücklich zugestimmt haben. Das prüft
 * `mitschrift.ts` unmittelbar vor jedem Satz; der Server lehnt verschlüsselte
 * Anrufe von sich aus ab. Er behält weder Ton noch Text.
 */
import { request } from '../../lib/api.js';

/** Was der Server mitschreiben kann, oder leer: Er hilft hier nicht. */
export async function serverSprachen(anrufId: string): Promise<string[]> {
  try {
    const a = await request<{ moeglich: boolean; sprachen: string[] }>(
      'GET',
      `/anrufe/${anrufId}/mitschrift`,
    );
    return a.moeglich ? a.sprachen : [];
  } catch {
    return [];
  }
}

export function alsPcm(ton: Float32Array): Int16Array<ArrayBuffer> {
  const aus = new Int16Array(ton.length);
  for (let i = 0; i < ton.length; i++) aus[i] = Math.max(-1, Math.min(1, ton[i])) * 32767;
  return aus;
}

/** `ton`: 16 kHz, mono. */
export async function serverSatz(anrufId: string, ton: Float32Array): Promise<string> {
  const { text } = await request<{ text: string }>('POST', `/anrufe/${anrufId}/mitschrift`, {
    body: new Blob([alsPcm(ton)], { type: 'application/octet-stream' }),
    timeoutMs: 60_000,
  });
  return text.trim();
}
