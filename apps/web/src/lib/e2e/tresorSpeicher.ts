/**
 * Der Tresor im Speicher – NUR im Speicher (Migration 0116).
 *
 * Der Tresorschlüssel und die Schlüssel der Tresordateien kommen nie in den
 * Schlüsselbund des Geräts (IndexedDB) und nie zum Service Worker: Sonst
 * öffnete die App den Tresor auch „gesperrt“. Gesperrt heißt hier: Der
 * Schlüssel ist aus dem Speicher, die Blob-Adressen sind freigegeben.
 *
 * Diese Datei kennt keine andere – `sammlungen.ts`, `dateiTausch.ts` und
 * `dateien.ts` fragen hier, ob eine Sammlung oder Datei zum Tresor gehört.
 */
import type { Epochenschluessel } from './krypto.js';

let tresorId: string | null = null;
let schluessel: Epochenschluessel | null = null;
/** Anhänge, deren Schlüssel nur im Speicher stehen dürfen. */
const imTresor = new Set<string>();
/** Schlüssel und Angaben der Tresordateien, solange er offen ist. */
const inhalte = new Map<string, unknown>();
const beimSperren = new Set<() => void>();
const hoerer = new Set<() => void>();

function melden(): void {
  for (const f of hoerer) f();
}

export function tresorIdSetzen(id: string | null): void {
  if (id && tresorId && id !== tresorId) sperren();
  tresorId = id;
}

export function tresorKennung(): string | null {
  return tresorId;
}

export function istTresor(collectionId: string | null | undefined): boolean {
  return !!collectionId && collectionId === tresorId;
}

export function tresorSchluessel(): Epochenschluessel | null {
  return schluessel;
}

export function istOffen(): boolean {
  return schluessel != null;
}

export function oeffnenMit(s: Epochenschluessel): void {
  schluessel = s;
  melden();
}

export function imTresorMerken(attachmentId: string): void {
  imTresor.add(attachmentId);
}

export function istImTresor(attachmentId: string): boolean {
  return imTresor.has(attachmentId);
}

export function tresorDateien(): ReadonlySet<string> {
  return imTresor;
}

/** Wer beim Sperren aufräumt (Blob-Adressen, Listen). */
export function beimSperrenAufraeumen(f: () => void): () => void {
  beimSperren.add(f);
  return () => beimSperren.delete(f);
}

export function abonnieren(f: () => void): () => void {
  hoerer.add(f);
  return () => hoerer.delete(f);
}

/** Sperren: Schlüssel weg, alles Entschlüsselte freigeben. */
export function sperren(): void {
  const war = schluessel != null;
  schluessel = null;
  for (const f of beimSperren) {
    try {
      f();
    } catch {
      /* weiter aufräumen */
    }
  }
  imTresor.clear();
  inhalte.clear();
  if (war) melden();
}

/** Angaben einer Tresordatei im Speicher ablegen (nie in die Ablage). */
export function tresorInhaltMerken(attachmentId: string, inhalt: unknown): void {
  imTresor.add(attachmentId);
  if (schluessel) inhalte.set(attachmentId, inhalt);
}

export function tresorInhalt<T>(attachmentId: string): T | undefined {
  return inhalte.get(attachmentId) as T | undefined;
}
