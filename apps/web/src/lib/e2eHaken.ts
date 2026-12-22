/**
 * Einhängepunkte der Ende-zu-Ende-Verschlüsselung in `api.ts` und
 * `realtime.ts` – ohne dass diese die Krypto-Bausteine laden müssen.
 * `lib/e2e/einbinden.ts` füllt sie beim Start.
 *
 *  * `antwort`: jede JSON-Antwort des Servers, bevor sie jemand sieht –
 *    verschlüsselte Nachrichten werden darin entschlüsselt.
 *  * `ereignis`: dasselbe für Echtzeit-Ereignisse (in Reihenfolge).
 *  * `senden` / `bearbeiten`: verschlüsseln, wenn der Chat es ist.
 */
export interface E2eHaken {
  antwort?: (daten: unknown) => Promise<unknown>;
  ereignisBraucht?: (daten: unknown) => boolean;
  ereignis?: (daten: unknown) => Promise<unknown>;
  senden?: <T>(
    conversationId: string,
    body: Record<string, unknown>,
    weiter: (body: Record<string, unknown>) => Promise<T>,
  ) => Promise<T>;
  /** Blinde Sätze für die Suche in verschlüsselten Chats (leer: keine). */
  suche?: (q: string, conversationId?: string) => Promise<unknown[]>;
  bearbeiten?: <T>(
    messageId: string,
    body: string,
    mentions: string[] | undefined,
    weiter: () => Promise<T>,
  ) => Promise<T>;
}

export const e2eHaken: E2eHaken = {};
