/**
 * Chat-Export für verschlüsselte Chats – auf dem Gerät.
 *
 * Der Server kann den Verlauf eines verschlüsselten Chats nicht als Text
 * ausgeben (er kennt ihn nicht). Darum holt das Gerät die Nachrichten
 * seitenweise, entschlüsselt sie (über `einbinden.ts`, wie beim Anzeigen)
 * und schreibt `chat.txt` selbst. Medien bleiben draußen: Sie müssten
 * einzeln geholt und entschlüsselt werden; ihr Name steht im Text.
 */
import type { ConversationDto, MessageDto } from '@initiative/shared';
import { api } from '../api.js';
import { standImSpeicher, standLaden } from './chats.js';
import { tr } from '../sprache.js';

export async function exportAufGeraet(chat: string): Promise<boolean> {
  const stand = standImSpeicher(chat) ?? (await standLaden(chat).catch(() => null));
  return Boolean(stand?.an);
}

const zwei = (n: number) => String(n).padStart(2, '0');
function zeit(iso: string): string {
  const d = new Date(iso);
  return `${zwei(d.getDate())}.${zwei(d.getMonth() + 1)}.${d.getFullYear()}, ${zwei(d.getHours())}:${zwei(d.getMinutes())}`;
}

/** Eine Zeile wie im WhatsApp-Export: „TT.MM.JJJJ, HH:MM - Name: Text“. */
export function exportZeile(m: MessageDto, namen: Map<string, string>): string | null {
  if (m.deletedAt) return null;
  const name = m.senderId ? (namen.get(m.senderId) ?? tr('Unbekannt')) : tr('System');
  const anhaenge = (m.attachments ?? []).map((a) => `<${a.fileName ?? tr('Anhang')}>`);
  const teile = [m.body ?? '', ...anhaenge].filter(Boolean);
  if (teile.length === 0) return null;
  return `${zeit(m.createdAt)} - ${name}: ${teile.join(' ')}`;
}

export async function exportierenAufGeraet(chat: ConversationDto): Promise<void> {
  const namen = new Map(chat.members.map((m) => [m.userId, m.user.displayName]));
  const alle: MessageDto[] = [];
  let before: string | undefined;
  for (let seite = 0; seite < 500; seite += 1) {
    const { items, nextCursor } = await api.messages.list(chat.id, { before, limit: 100 });
    alle.push(...items);
    if (!nextCursor || items.length === 0) break;
    before = nextCursor;
  }
  alle.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const text = alle
    .map((m) => exportZeile(m, namen))
    .filter((z): z is string => z != null)
    .join('\n');
  const blob = new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anker = document.createElement('a');
  anker.href = url;
  anker.download = 'chat.txt';
  document.body.append(anker);
  anker.click();
  anker.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
