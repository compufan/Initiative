/**
 * Wer im importierten WhatsApp-Verlauf wer ist – die reinen Regeln dazu.
 *
 * Der Server führt je Import eine Liste „WhatsApp-Name → Mitglied oder
 * offen“ (`modules/whatsapp_import/zuordnung.rs`). Ändert sie sich, kommt
 * `whatsapp.zuordnung`, und die geladenen Nachrichten werden hier umgestellt,
 * ohne den ganzen Verlauf neu zu holen.
 */
import type { MessageDto } from '@initiative/shared';
import { request } from '../../../lib/api.js';
import { gebiet, tr } from '../../../lib/sprache.js';

export interface ZuordnungsEreignis {
  conversationId: string;
  importId: string;
  name: string;
  userId: string | null;
}

/** Gehört diese Nachricht zu diesem Namen dieses Imports? */
function betrifft(nachricht: MessageDto, e: ZuordnungsEreignis): boolean {
  const imp = nachricht.metadata?.importiert;
  return (
    nachricht.conversationId === e.conversationId &&
    nachricht.type !== 'system' &&
    imp?.id === e.importId &&
    imp.name === e.name
  );
}

/**
 * Die Nachrichten nach einer neuen Zuordnung: Absender gesetzt (oder leer)
 * und `gast` passend. Gibt `null` zurück, wenn sich nichts ändert – dann
 * braucht niemand neu zu zeichnen oder zu speichern.
 */
export function zuordnungAnwenden<T extends MessageDto>(
  nachrichten: T[],
  e: ZuordnungsEreignis,
): { alle: T[]; geaendert: T[] } | null {
  const geaendert: T[] = [];
  const alle = nachrichten.map((nachricht) => {
    if (!betrifft(nachricht, e)) return nachricht;
    const imp = nachricht.metadata!.importiert!;
    const gast = e.userId == null;
    if (nachricht.senderId === e.userId && Boolean(imp.gast) === gast) return nachricht;
    const { gast: _alt, ...rest } = imp;
    const neu: T = {
      ...nachricht,
      senderId: e.userId,
      metadata: { ...nachricht.metadata, importiert: gast ? { ...rest, gast: true } : rest },
    };
    geaendert.push(neu);
    return neu;
  });
  return geaendert.length > 0 ? { alle, geaendert } : null;
}

/**
 * Die Namen, deren Person auch einem anderen Namen zugeordnet ist – eine
 * Person steht je Import für höchstens einen Namen (der Server lehnt es
 * sonst ab).
 */
export function doppeltZugeordnet(zuordnung: Record<string, string | null>): Set<string> {
  const je = new Map<string, string[]>();
  for (const [name, person] of Object.entries(zuordnung)) {
    if (!person) continue;
    je.set(person, [...(je.get(person) ?? []), name]);
  }
  const doppelt = new Set<string>();
  for (const namen of je.values()) if (namen.length > 1) for (const n of namen) doppelt.add(n);
  return doppelt;
}

/**
 * Wer zur Wahl steht, wenn `name` zugeordnet wird: alle Mitglieder außer
 * denen, die schon einen anderen Namen haben, und außer denen, die genau
 * diese Zuordnung abgelehnt haben (es sei denn, ich bin es selbst).
 */
export function waehlbar<M extends { userId: string }>(
  mitglieder: M[],
  name: string,
  namen: { name: string; userId: string | null }[],
  abgelehnt: string[],
  ich: string | null,
): M[] {
  const vergeben = new Set(
    namen.filter((n) => n.name !== name && n.userId).map((n) => n.userId as string),
  );
  return mitglieder.filter(
    (m) => !vergeben.has(m.userId) && (!abgelehnt.includes(m.userId) || m.userId === ich),
  );
}

export interface ImportName {
  name: string;
  userId: string | null;
  zugeordnetVon: string | null;
  zugeordnetVonName: string | null;
  zugeordnetAt: string | null;
  nachrichten: number;
  dateien: number;
  abgelehntVon: string[];
  /** „Ja, das bin ich“ – ändern oder aufheben kann es nur noch die Person. */
  bestaetigt: boolean;
}

export interface ImportInfo {
  id: string;
  importerId: string | null;
  importerName: string | null;
  createdAt: string;
  anzahl: number;
  darfZuordnen: boolean;
  namen: ImportName[];
}

export interface OffeneDatei {
  nachrichtId: string;
  anhang: import('@initiative/shared').AttachmentDto;
}

export interface Herkunft {
  importId: string;
  importiertVon: string | null;
  importiertVonName: string | null;
  importiertAm: string;
  name: string | null;
  zugeordnet: string | null;
  zugeordnetName: string | null;
}

/** „Importiert aus WhatsApp von Anna am 12.03.2025 · dort „Bodo WA“ · nicht zugeordnet“ */
export function herkunftText(h: Herkunft): string {
  const am = new Date(h.importiertAm).toLocaleDateString(gebiet());
  const teile = [
    tr('Importiert aus WhatsApp von {importiertVonName} am {am}', {
      importiertVonName: h.importiertVonName ?? tr('jemandem'),
      am,
    }),
  ];
  if (h.name) teile.push(tr('dort „{name}“', { name: h.name }));
  teile.push(
    h.zugeordnet
      ? tr('zugeordnet: {zugeordnetName}', { zugeordnetName: h.zugeordnetName ?? tr('jemand') })
      : tr('nicht zugeordnet'),
  );
  return teile.join(' · ');
}

const basis = (chat: string) => `/conversations/${chat}/whatsapp-importe`;

export const zuordnungApi = {
  liste: (chat: string) => request<ImportInfo[]>('GET', basis(chat)),
  setzen: (chat: string, importId: string, name: string, userId: string | null) =>
    request<{ name: string; userId: string | null; nachrichten: number; dateien: number }>(
      'PUT',
      `${basis(chat)}/${importId}/zuordnung`,
      { body: { name, userId } },
    ),
  ablehnen: (chat: string, importId: string, name: string) =>
    request<{ name: string }>('POST', `${basis(chat)}/${importId}/ablehnen`, { body: { name } }),
  bestaetigen: (chat: string, importId: string, name: string) =>
    request<void>('POST', `${basis(chat)}/${importId}/bestaetigen`, { body: { name } }),
  dateien: (chat: string, importId: string, name: string, vor?: string | null) =>
    request<{ items: OffeneDatei[]; nextCursor: string | null }>(
      'GET',
      `${basis(chat)}/${importId}/dateien?name=${encodeURIComponent(name)}${
        vor ? `&vor=${vor}` : ''
      }`,
    ),
  dateiLoeschen: (chat: string, importId: string, anhangId: string) =>
    request<void>('DELETE', `${basis(chat)}/${importId}/dateien/${anhangId}`),
  herkunft: (anhangId: string) => request<Herkunft>('GET', `/media/${anhangId}/whatsapp-herkunft`),
};
