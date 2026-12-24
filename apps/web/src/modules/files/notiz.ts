/**
 * Notizen und Sprachnotizen in Sammlungen (und im Tresor).
 *
 * Gespeichert als Dateien: Text als `text/plain` (UTF-8, höchstens 64 KB),
 * Ton wie im Chat. Eine kombinierte Notiz ist EINE Tondatei mit Text – der
 * Text steht in normalen Sammlungen am Eintrag (Titel = erste Zeile, Notiz =
 * Text, damit die Suche ihn findet), in verschlüsselten Sammlungen und im
 * Tresor nur im verschlüsselten Päckchen.
 */
import type { AttachmentDto, CollectionDto, CollectionItemDto } from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

export const NOTIZ_MAX_BYTES = 64 * 1024;
/** So viel Text steht in einer normalen Sammlung am Eintrag (Suche). */
export const EINTRAG_NOTIZ_MAX = 2000;
export const TITEL_MAX = 200;

/** Darf man hier Notizen, Sprachnotizen und Aufnahmen anlegen? */
export function notizenErlaubt(sammlung: Pick<CollectionDto, 'art'> | undefined): boolean {
  return (
    !!sammlung &&
    (sammlung.art === undefined || sammlung.art === 'normal' || sammlung.art === 'tresor')
  );
}

export function ersteZeile(text: string): string {
  const zeile = text.split(/\r?\n/).find((z) => z.trim() !== '') ?? '';
  return zeile.trim().slice(0, TITEL_MAX);
}

export function textBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Ein Dateiname aus der ersten Zeile – ohne Zeichen, die Dateisysteme stören. */
export function notizDateiname(text: string, endung = 'txt'): string {
  const basis = ersteZeile(text)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `${basis || tr('Notiz')}.${endung}`;
}

export function dauerText(ms: number | null | undefined): string {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

type MitE2e = AttachmentDto & { e2eTitel?: string | null; e2eNotiz?: string | null };

export function istTextnotiz(a: Pick<AttachmentDto, 'mime' | 'size'>): boolean {
  return a.mime.startsWith('text/plain') && a.size <= NOTIZ_MAX_BYTES + 64;
}

/** Ist dieser Eintrag eine Notiz (Text, Ton, beides)? */
export function istNotiz(item: Pick<CollectionItemDto, 'attachment'>): boolean {
  return istTextnotiz(item.attachment) || item.attachment.kind === 'audio';
}

/** Was eine Kachel über eine Notiz zeigt: Titel, Text, Dauer. */
export function notizInfo(item: Pick<CollectionItemDto, 'attachment' | 'title' | 'note'>): {
  titel: string;
  text: string | null;
  dauerMs: number | null;
} {
  const a = item.attachment as MitE2e;
  const text = a.e2eNotiz ?? item.note ?? null;
  const titel =
    a.e2eTitel ??
    item.title ??
    (text ? ersteZeile(text) : null) ??
    a.fileName?.replace(/\.[a-z0-9]+$/i, '') ??
    (a.kind === 'audio' ? tr('Sprachnotiz') : tr('Notiz'));
  return {
    titel: titel || tr('Notiz'),
    text,
    dauerMs: a.kind === 'audio' ? (a.durationMs ?? null) : null,
  };
}
