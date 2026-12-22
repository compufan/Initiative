/**
 * Whispers Wortschatz – nur die Richtung Zahl → Text.
 *
 * Whisper benutzt das Byte-BPE von GPT-2: Jedes Token ist eine Folge von
 * Bytes, in `vocab.json` als druckbare Zeichen verkleidet (`bytes_to_unicode`).
 * Zum Lesen braucht es also keine Merge-Regeln, nur die Rückübersetzung der
 * Zeichen in Bytes und am Ende UTF-8. Eingaben in Text-Form gibt es hier
 * nicht – der Anfang ist immer aus Sondertokens.
 */

/** Die Zeichen, als die GPT-2 die 256 Bytes schreibt – umgekehrt. */
export function byteTafel(): Map<string, number> {
  const bytes: number[] = [];
  for (let b = 33; b <= 126; b++) bytes.push(b);
  for (let b = 161; b <= 172; b++) bytes.push(b);
  for (let b = 174; b <= 255; b++) bytes.push(b);
  const zeichen = [...bytes];
  let extra = 0;
  for (let b = 0; b < 256; b++) {
    if (!bytes.includes(b)) {
      bytes.push(b);
      zeichen.push(256 + extra++);
    }
  }
  const tafel = new Map<string, number>();
  bytes.forEach((b, i) => tafel.set(String.fromCodePoint(zeichen[i]), b));
  return tafel;
}

export class Wortschatz {
  private readonly tokens: string[] = [];
  private readonly tafel = byteTafel();

  /** `vocab` wie in `vocab.json`: Token-Text → Nummer. */
  constructor(vocab: Record<string, number>) {
    for (const [text, id] of Object.entries(vocab)) this.tokens[id] = text;
  }

  get groesse(): number {
    return this.tokens.length;
  }

  /**
   * Text zu den Nummern. Sondertokens (ab `<|endoftext|>`) und Unbekanntes
   * fallen weg; halbe UTF-8-Zeichen am Ende werden ersetzt, nicht geworfen.
   */
  lesen(ids: readonly number[], ersteSonder = SONDER_AB): string {
    const bytes: number[] = [];
    for (const id of ids) {
      if (id >= ersteSonder) continue;
      const text = this.tokens[id];
      if (text === undefined) continue;
      for (const zeichen of text) {
        const b = this.tafel.get(zeichen);
        if (b !== undefined) bytes.push(b);
      }
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
  }
}

/** `<|endoftext|>` – ab hier ist alles Sondertoken. */
export const SONDER_AB = 50257;
