/**
 * Was ein Gerät aus einem Stück einer verschlüsselten Datei gelesen hat, und
 * wie es zum Server geht: als EIN undurchsichtiger Blob, verschlüsselt mit
 * einem Schlüssel aus dem Dateischlüssel und an Datei, Stufe und Stück
 * gebunden (Zusatzdaten). Aufgefüllt auf volle KiB, damit die Länge nicht
 * verrät, wie viel Text ein Foto hat.
 */
import {
  aesEntschluesseln,
  aesVerschluesseln,
  b64,
  inhaltsschluessel,
  unb64,
} from '../e2e/krypto.js';

export type Stufe = 'text' | 'bild' | 'ton';

/** Eine Stelle: Seiten (Dokument) oder Millisekunden (Ton, Video). */
export interface Passage {
  von?: number;
  bis?: number;
  /** Fotos: einer der neun Ausschnitte (0–8, Raster wie auf dem Server). */
  teil?: number;
  text?: string;
  /** Normierter Vektor, auf ganze Zahlen −127…127 gestaucht. */
  vektor?: Int8Array;
}

export interface Inhalt {
  /** Das Modell der Vektoren (Name wie auf dem Server). */
  modell?: string;
  passagen: Passage[];
}

const BLOCK = 1024;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const inhaltAad = (wurzel: string, stufe: Stufe, stueck: number) =>
  `initiative-e2e/inhalt|${wurzel}|${stufe}|${stueck}`;

/** Normieren und stauchen – der Kosinus bleibt auf gut zwei Stellen gleich. */
export function stauchen(v: ArrayLike<number>): Int8Array {
  let max = 0;
  for (let i = 0; i < v.length; i += 1) max = Math.max(max, Math.abs(v[i]!));
  const raus = new Int8Array(v.length);
  if (max > 0) for (let i = 0; i < v.length; i += 1) raus[i] = Math.round((v[i]! / max) * 127);
  return raus;
}

export function kosinus(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i += 1) {
    ab += a[i]! * b[i]!;
    aa += a[i]! * a[i]!;
    bb += b[i]! * b[i]!;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/**
 * Wie `kosinus`, aber die Länge der Frage zählt mit: Der Suchvektor für
 * Bilder hat „irgendein Foto“ schon abgezogen und ist deshalb kürzer als 1 –
 * die Schwellen (auf dem Server wie hier) sind darauf geeicht.
 */
export function naehe(a: ArrayLike<number>, frage: ArrayLike<number>): number {
  return kosinus(a, frage) * Math.hypot(...Array.from(frage));
}

/** Ausschnitte eines Fotos: halbe Kante, 3 × 3 (`HAELFTEN` im Dienst). */
export const AUSSCHNITTE = Array.from({ length: 9 }, (_, i): [number, number, number, number] => [
  (i % 3) / 4,
  Math.floor(i / 3) / 4,
  0.5,
  0.5,
]);

export async function inhaltVerschluesseln(
  dateischluessel: string,
  wurzel: string,
  stufe: Stufe,
  stueck: number,
  inhalt: Inhalt,
): Promise<string> {
  const json = JSON.stringify({
    v: 1,
    m: inhalt.modell,
    p: inhalt.passagen.map((p) => ({
      v: p.von,
      b: p.bis,
      k: p.teil,
      t: p.text,
      e: p.vektor ? b64(new Uint8Array(p.vektor)) : undefined,
    })),
  });
  const roh = enc.encode(json);
  const voll = new Uint8Array(Math.ceil(roh.length / BLOCK) * BLOCK).fill(0x20);
  voll.set(roh);
  const schluessel = await inhaltsschluessel(unb64(dateischluessel));
  return b64(await aesVerschluesseln(schluessel, voll, inhaltAad(wurzel, stufe, stueck)));
}

export async function inhaltEntschluesseln(
  dateischluessel: string,
  wurzel: string,
  stufe: Stufe,
  stueck: number,
  blob: string,
): Promise<Inhalt> {
  const schluessel = await inhaltsschluessel(unb64(dateischluessel));
  const roh = await aesEntschluesseln(schluessel, unb64(blob), inhaltAad(wurzel, stufe, stueck));
  const j = JSON.parse(dec.decode(roh)) as {
    m?: string;
    p: { v?: number; b?: number; k?: number; t?: string; e?: string }[];
  };
  return {
    modell: j.m,
    passagen: j.p.map((p) => ({
      von: p.v,
      bis: p.b,
      ...(p.k !== undefined ? { teil: p.k } : {}),
      text: p.t,
      vektor: p.e ? new Int8Array(unb64(p.e).buffer) : undefined,
    })),
  };
}
