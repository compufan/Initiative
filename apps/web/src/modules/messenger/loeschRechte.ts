import type { ConversationDto } from '@initiative/shared';
import { roleLabel } from './helpers.js';
import { tr } from '../../lib/sprache.js';

/**
 * Wer welche Nachricht für alle löschen darf – dieselbe Regel wie der Server
 * (`services::messages::regeln::fremd_loeschen_erlaubt`), damit die
 * Oberfläche nichts anbietet, was der Server ablehnt.
 *
 * Eigene Nachrichten: binnen der Frist (Admins einer Gruppe ohne). Fremde:
 * nur in Gruppen und nur echt darunter – Besitzer > Admin > Mitglied, wie
 * beim Entfernen von Mitgliedern. Nachrichten ohne Absender (gelöschtes
 * Konto, Bot, WhatsApp-Gast) und von Ausgetretenen darf die Verwaltung.
 */
export function rang(rolle: string | null | undefined): number {
  return rolle === 'owner' ? 3 : rolle === 'admin' ? 2 : 1;
}

export function darfFremdLoeschen(
  conversation: Pick<ConversationDto, 'type' | 'members'> | null,
  myId: string,
  senderId: string | null,
): boolean {
  if (!conversation || conversation.type !== 'group') return false;
  const ich = conversation.members.find((m) => m.userId === myId);
  if (!ich || rang(ich.role) < rang('admin')) return false;
  if (senderId == null) return true;
  const absender = conversation.members.find((m) => m.userId === senderId);
  return rang(absender?.role ?? 'member') < rang(ich.role);
}

interface Nachrichtlein {
  id: string;
  senderId: string | null;
  type: string;
  metadata?: { bot?: unknown; importiert?: unknown } | null;
  pending?: boolean;
  failed?: boolean;
}

/** Noch nicht beim Server: lokal, ohne Absender, aber meine. */
export function istLokal(message: Nachrichtlein): boolean {
  return Boolean(message.pending || message.failed) || message.id.startsWith('local:');
}

/**
 * Vom Server, ohne Absender, kein Bot, kein WhatsApp-Gast: Das Konto ist
 * gelöscht (`on delete set null`). Vorher galt so eine Nachricht als „meine“.
 */
export function istGeloeschtesKonto(message: Nachrichtlein): boolean {
  return (
    message.senderId == null &&
    message.type !== 'system' &&
    !message.metadata?.bot &&
    !message.metadata?.importiert &&
    !istLokal(message)
  );
}

/** „Nachricht von Anna wurde von Ben (Admin) gelöscht“. */
export function fremdGeloeschtText(
  absender: string | null,
  von: string,
  rolle: string | null | undefined,
): string {
  const zusatz = rolle === 'owner' || rolle === 'admin' ? ` (${roleLabel(rolle)})` : '';
  return absender
    ? tr('Nachricht von {absender} wurde von {von}{zusatz} gelöscht', { absender, von, zusatz })
    : tr('Eine Nachricht wurde von {von}{zusatz} gelöscht', { von, zusatz });
}

/**
 * Bestätigt das Abgetippte den Namen der Gruppe? Gross-/Kleinschreibung und
 * Leerraum am Rand zählen nicht (wie beim Server); eine Gruppe ohne Namen
 * heisst „Gruppe“.
 */
export function gruppenNameBestaetigt(eingabe: string, titel: string | null | undefined): boolean {
  const erwartet = titel?.trim() ? titel : tr('Gruppe');
  return eingabe.trim().toLowerCase() === erwartet.trim().toLowerCase();
}
