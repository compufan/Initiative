import { useChat, type ChatMessage } from './chat.js';
import { useFiles } from '../modules/files/state.js';

/**
 * Eine Datei ist überall gelöscht: sofort aus allem nehmen, was sie noch zeigt.
 *
 * Bisher lud nur die gerade offene Sammlung neu. In jeder anderen (und in der
 * Suche) blieb die Vorschau stehen, bis die App neu startete – ein Tipp
 * darauf ging ins Leere.
 */
const horcher = new Set<(ids: ReadonlySet<string>) => void>();

/** Für Ansichten mit eigener Liste (Suche). Rückgabe: wieder abmelden. */
export function beiVergessen(tun: (ids: ReadonlySet<string>) => void): () => void {
  horcher.add(tun);
  return () => void horcher.delete(tun);
}

export function dateiVergessen(...ids: string[]): void {
  const weg = new Set(ids);
  const trifft = (a: { id: string }) => weg.has(a.id);

  useFiles.setState((state) => {
    const items = { ...state.items };
    for (const [sammlung, liste] of Object.entries(items)) {
      const rest = liste.filter((eintrag) => !trifft(eintrag.attachment));
      if (rest.length !== liste.length) items[sammlung] = rest;
    }
    // Verweise auf dieselbe Datei tragen eigene Kennungen, die nur der Server
    // kennt: andere Sammlungen beim nächsten Öffnen neu laden.
    return { items, loaded: {} };
  });
  void useFiles.getState().load();

  useChat.setState((state) => {
    const messages: Record<string, ChatMessage[]> = {};
    for (const [chat, liste] of Object.entries(state.messages)) {
      messages[chat] = liste.some((n) => n.attachments.some(trifft))
        ? liste.map((n) => ({ ...n, attachments: n.attachments.filter((a) => !trifft(a)) }))
        : liste;
    }
    return { messages };
  });
  for (const tun of horcher) tun(weg);
}
