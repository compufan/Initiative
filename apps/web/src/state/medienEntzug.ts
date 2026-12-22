import { useChat, type ChatMessage } from './chat.js';

/**
 * Der Dienst-Arbeiter meldet: Diese Anhänge darf man nicht mehr sehen
 * (`medien-entzogen`, siehe `sw.ts`). Er hat sie schon aus dem Speicher
 * geworfen; hier bekommen die Nachrichten auf dem Schirm dieselbe Kachel, die
 * der Server dafür schickt – „🔒 Freigabe fehlt“ statt „Bild nicht verfügbar“,
 * und ohne die eingebettete Vorschau, die sonst weiter zu sehen wäre.
 *
 * Gibt dieselbe Liste zurück, wenn nichts betroffen ist – sonst liefe jeder
 * Chat einmal neu durch die Darstellung.
 */
export function entzogenMarkieren(
  messages: Record<string, ChatMessage[]>,
  ids: ReadonlySet<string>,
): Record<string, ChatMessage[]> {
  let neu: Record<string, ChatMessage[]> | null = null;
  for (const [chat, liste] of Object.entries(messages)) {
    let geaendert = false;
    const naechste = liste.map((nachricht) => {
      if (!nachricht.attachments.some((a) => ids.has(a.id) && !a.freigabeFehlt)) return nachricht;
      geaendert = true;
      return {
        ...nachricht,
        attachments: nachricht.attachments.map((a) =>
          ids.has(a.id) ? { ...a, freigabeFehlt: true, previewDataUrl: null } : a,
        ),
      };
    });
    if (geaendert) {
      neu ??= { ...messages };
      neu[chat] = naechste;
    }
  }
  return neu ?? messages;
}

export function anhaengeEntzogen(ids: readonly string[]): void {
  if (ids.length === 0) return;
  const menge = new Set(ids);
  useChat.setState((state) => {
    const messages = entzogenMarkieren(state.messages, menge);
    return messages === state.messages ? state : { messages };
  });
}
