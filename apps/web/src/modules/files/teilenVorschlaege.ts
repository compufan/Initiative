import type { ConversationDto } from '@initiative/shared';
import type { Person } from '../../components/PersonenWahl.js';

/**
 * Wem man eine Sammlung freigeben kann, ohne erst suchen zu müssen: alle, mit
 * denen man einen Chat teilt – ohne einen selbst, jede Person einmal. Die
 * Mitglieder des Herkunftschats der Sammlung stehen vorn (der fast immer
 * gemeinte Kreis), danach alle übrigen nach Namen.
 *
 * Vorher standen hier NUR die Mitglieder des Herkunftschats. Eine selbst
 * angelegte Sammlung hat keinen – die Liste war leer, „Alle auswählen“ blieb
 * gesperrt, und Leute erschienen erst, wenn man nach ihnen suchte.
 */
export function teilenVorschlaege(
  chats: Pick<ConversationDto, 'id' | 'members'>[],
  myId: string,
  herkunftId: string | null | undefined,
): Person[] {
  const herkunft = herkunftId ? chats.find((chat) => chat.id === herkunftId) : undefined;
  const vorn = new Map<string, Person>();
  const rest = new Map<string, Person>();
  for (const mitglied of herkunft?.members ?? []) {
    if (mitglied.userId === myId) continue;
    vorn.set(mitglied.userId, { id: mitglied.userId, displayName: mitglied.user.displayName });
  }
  for (const chat of chats) {
    for (const mitglied of chat.members) {
      if (mitglied.userId === myId || vorn.has(mitglied.userId)) continue;
      rest.set(mitglied.userId, { id: mitglied.userId, displayName: mitglied.user.displayName });
    }
  }
  const nachName = (a: Person, b: Person) => a.displayName.localeCompare(b.displayName, 'de');
  return [...[...vorn.values()].sort(nachName), ...[...rest.values()].sort(nachName)];
}
