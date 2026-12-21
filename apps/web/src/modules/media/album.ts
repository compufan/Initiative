import type { MessageDto, ReactionDto } from '@initiative/shared';

/**
 * Alben wie bei WhatsApp: Mehrere Fotos und Videos, die jemand kurz
 * hintereinander schickt, erscheinen als EINE Blase mit Raster („+N“).
 *
 * Zusammengefasst wird nur in der Anzeige. Auf dem Server bleiben es einzelne
 * Nachrichten – Löschen, Weiterleiten, Lesebestätigungen gelten weiter je
 * Nachricht; das Album wählt beim langen Drücken einfach alle aus.
 */

/** Höchstens so viel Zeit zwischen zwei Nachrichten eines Albums. */
export const ALBUM_ABSTAND_MS = 2 * 60_000;
/** Ab so vielen Medien insgesamt lohnt ein Album (wie bei WhatsApp). */
export const ALBUM_MINDEST = 4;
/** So viele Kacheln zeigt das Raster; die letzte trägt dann „+N“. */
export const RASTER_KACHELN = 4;

type Nachricht = Pick<
  MessageDto,
  | 'id'
  | 'type'
  | 'senderId'
  | 'createdAt'
  | 'deletedAt'
  | 'body'
  | 'replyToId'
  | 'metadata'
  | 'attachments'
> & { pending?: boolean; failed?: boolean };

export function albumfaehig(message: Nachricht): boolean {
  if (message.type !== 'image' && message.type !== 'video') return false;
  if (message.deletedAt || message.pending || message.failed || message.replyToId) return false;
  if ((message.metadata as Record<string, unknown> | null)?.einmalAnsehen === true) return false;
  if (message.attachments.length === 0) return false;
  return message.attachments.every(
    (anhang) => (anhang.kind === 'image' || anhang.kind === 'video') && !anhang.freigabeFehlt,
  );
}

/**
 * Welche Nachrichten bilden ein Album? Schlüssel ist die erste Nachricht, Wert
 * alle (mindestens zwei). Eine Bildunterschrift darf nur die erste tragen –
 * eine zweite Unterschrift mitten im Album ginge verloren.
 */
export function albenBilden<T extends Nachricht>(messages: T[]): Map<string, T[]> {
  const alben = new Map<string, T[]>();
  let lauf: T[] = [];
  const abschliessen = () => {
    const medien = lauf.reduce((summe, item) => summe + item.attachments.length, 0);
    if (lauf.length >= 2 && medien >= ALBUM_MINDEST) alben.set(lauf[0].id, lauf);
    lauf = [];
  };
  for (const message of messages) {
    const vorige = lauf[lauf.length - 1];
    const passt =
      vorige != null &&
      albumfaehig(message) &&
      message.senderId === vorige.senderId &&
      !message.body?.trim() &&
      new Date(message.createdAt).getTime() - new Date(vorige.createdAt).getTime() <=
        ALBUM_ABSTAND_MS;
    if (passt) {
      lauf.push(message);
      continue;
    }
    abschliessen();
    if (albumfaehig(message)) lauf = [message];
  }
  abschliessen();
  return alben;
}

/** Kacheln fürs Raster: die ersten vier, und wie viele danach noch kommen. */
export function rasterKacheln<T>(items: T[]): { kacheln: T[]; mehr: number } {
  if (items.length <= RASTER_KACHELN) return { kacheln: items, mehr: 0 };
  return {
    kacheln: items.slice(0, RASTER_KACHELN),
    mehr: items.length - (RASTER_KACHELN - 1),
  };
}

/**
 * Die Reaktionen eines Albums: die aller seiner Nachrichten zusammen. Auf dem
 * Server hängen sie an der einzelnen Nachricht – ohne das hier sah man nur die
 * der ersten. Je Emoji zählt jede Person einmal.
 *
 * `meine` sagt, an welchen Nachrichten die eigene Reaktion hängt: Zurücknehmen
 * muss sie dort entfernen, nicht an der ersten.
 */
export function albumReaktionen(
  glieder: Pick<MessageDto, 'id' | 'reactions'>[],
  ich: string,
): { reactions: ReactionDto[]; meine: Record<string, string[]> } {
  const personen = new Map<string, Set<string>>();
  const meine: Record<string, string[]> = {};
  for (const glied of glieder) {
    for (const reaktion of glied.reactions ?? []) {
      const menge = personen.get(reaktion.emoji) ?? new Set<string>();
      for (const id of reaktion.userIds) menge.add(id);
      personen.set(reaktion.emoji, menge);
      if (reaktion.userIds.includes(ich)) (meine[reaktion.emoji] ??= []).push(glied.id);
    }
  }
  return {
    reactions: [...personen].map(([emoji, menge]) => ({ emoji, userIds: [...menge] })),
    meine,
  };
}
