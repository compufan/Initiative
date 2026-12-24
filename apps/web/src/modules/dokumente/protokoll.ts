/**
 * Die Pakete der Dokument-Leitung (`/ws/dok/{id}`) – Gegenstück zu
 * `apps/api/src/modules/dokumente.rs`. Erstes Byte = Art.
 */
import { tr } from '../../lib/sprache.js';

export const ART = {
  /** S→C: Stand + Änderungen, verpackt. */
  laden: 0x00,
  /** C→S: Änderung; S→C: `[seq u64][Änderung]` eines anderen. */
  aenderung: 0x01,
  /** Beide Richtungen: Anwesenheit (Yjs-Awareness). */
  anwesenheit: 0x02,
  /** C→S: `[bis u64][Textlänge u32][Text][Stand]`. */
  stand: 0x03,
  /** S→C: Quittung `[seq u64]`. */
  quittung: 0x04,
} as const;

/** Schlusscodes, nach denen kein neuer Versuch hilft. */
export const ENDGUELTIG: Record<number, string> = {
  4403: tr('Du hast keinen Zugang (mehr) zu diesem Dokument.'),
  4410: tr('Das Dokument wurde gelöscht.'),
  4413: tr('Das Dokument ist zu groß geworden. Lösche Inhalte oder lege ein neues an.'),
};

export function mitArt(art: number, rest: Uint8Array): Uint8Array {
  const paket = new Uint8Array(rest.length + 1);
  paket[0] = art;
  paket.set(rest, 1);
  return paket;
}

export function seqLesen(daten: Uint8Array, ab: number): number {
  const sicht = new DataView(daten.buffer, daten.byteOffset + ab, 8);
  return Number(sicht.getBigUint64(0));
}

/** `[Länge u32 BE][Bytes]…` → Teile (wie `services::dokumente::entpacken`). */
export function entpacken(daten: Uint8Array): Uint8Array[] {
  const teile: Uint8Array[] = [];
  let at = 0;
  const sicht = new DataView(daten.buffer, daten.byteOffset, daten.byteLength);
  while (at < daten.length) {
    if (at + 4 > daten.length) throw new Error('kaputtes Paket');
    const laenge = sicht.getUint32(at);
    at += 4;
    if (at + laenge > daten.length) throw new Error('kaputtes Paket');
    teile.push(daten.subarray(at, at + laenge));
    at += laenge;
  }
  return teile;
}

export function packen(teile: Uint8Array[]): Uint8Array {
  const gesamt = teile.reduce((s, t) => s + t.length + 4, 0);
  const aus = new Uint8Array(gesamt);
  const sicht = new DataView(aus.buffer);
  let at = 0;
  for (const teil of teile) {
    sicht.setUint32(at, teil.length);
    at += 4;
    aus.set(teil, at);
    at += teil.length;
  }
  return aus;
}

/** Das Paket „zusammengefasster Stand“. */
export function standPaket(bis: number, text: string, stand: Uint8Array): Uint8Array {
  const textBytes = new TextEncoder().encode(text);
  const aus = new Uint8Array(1 + 8 + 4 + textBytes.length + stand.length);
  const sicht = new DataView(aus.buffer);
  aus[0] = ART.stand;
  sicht.setBigUint64(1, BigInt(bis));
  sicht.setUint32(9, textBytes.length);
  aus.set(textBytes, 13);
  aus.set(stand, 13 + textBytes.length);
  return aus;
}

/** Für Tests und den Server-Nachbau: `[art][seq u64][rest]`. */
export function mitSeq(art: number, seq: number, rest: Uint8Array = new Uint8Array()): Uint8Array {
  const aus = new Uint8Array(9 + rest.length);
  aus[0] = art;
  new DataView(aus.buffer).setBigUint64(1, BigInt(seq));
  aus.set(rest, 9);
  return aus;
}

/** Wie lange bis zum nächsten Versuch (ms), nach `versuch` gescheiterten. */
export function wartezeit(versuch: number): number {
  const stufen = [500, 1000, 2000, 5000, 10_000, 20_000, 30_000];
  return stufen[Math.min(versuch, stufen.length - 1)];
}

/** Farbe für eine Person, stabil aus ihrer Kennung. */
export function farbeFuer(kennung: string): string {
  const farben = [
    '#d9480f',
    '#2b8a3e',
    '#1971c2',
    '#9c36b5',
    '#c2255c',
    '#0c8599',
    '#e67700',
    '#5f3dc4',
  ];
  let h = 0;
  for (const z of kennung) h = (h * 31 + z.charCodeAt(0)) >>> 0;
  return farben[h % farben.length];
}
