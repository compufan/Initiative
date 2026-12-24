/** Small formatting helpers shared by client and server (notifications, ICS). */

import { serverText } from '../serverTexte.js';
import { ohneFormatierung } from './formatierung.js';
import { tr } from '../sprache.js';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** One-line preview of a message, used in chat lists and push notifications. */
export function messagePreview(message: {
  type: string;
  body?: string | null;
  metadata?: { erinnerung?: unknown } | null;
  deletedAt?: string | null;
}): string {
  if (message.deletedAt) return tr('Nachricht gelöscht');
  switch (message.type) {
    case 'image':
      return tr('📷 Foto');
    case 'video':
      return tr('🎬 Video');
    case 'audio':
      return tr('🎤 Sprachnachricht');
    case 'file':
      return tr('📎 Datei');
    case 'sticker':
      return tr('🌟 Sticker');
    case 'rezept':
      return tr('📷 Foto mit Bearbeitung');
    case 'poll':
      return tr('📊 Umfrage');
    case 'event':
      return message.metadata?.erinnerung ? tr('🔔 Erinnerung') : tr('📅 Termin');
    case 'game':
      return tr('🎮 Spiel');
    case 'location':
      return tr('📍 Standort');
    case 'contact':
      return tr('👤 Kontakt');
    case 'gif':
      return tr('🎞️ GIF');
    case 'dokument':
      return tr('📝 Dokument');
    default:
      // Ohne Markierungen: In der Chatliste und der Mitteilung stünden sonst
      // Sternchen und Unterstriche – und ein Spoiler verriete, was er
      // verbergen soll.
      return message.body?.trim()
        ? ohneFormatierung(
            // Karten (Aufgabe, Sitzung, Dienst): der Text kommt vom Server.
            message.metadata &&
              Object.keys(message.metadata).length > 0 &&
              /^[☑📋🔁]/u.test(message.body)
              ? serverText(message.body.trim())
              : message.body.trim(),
          ).trim() || tr('Nachricht')
        : tr('Nachricht');
  }
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
}
