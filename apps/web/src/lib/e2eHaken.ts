import { tr } from './sprache.js';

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
    optionen?: SendeOptionen,
  ) => Promise<T>;
  /** Live-Standort nachführen – verschlüsselt, wenn die Nachricht es ist. */
  standort?: <T>(
    messageId: string,
    punkt: { lat: number; lon: number; genauigkeit?: number },
    weiter: () => Promise<T>,
  ) => Promise<T>;
  /**
   * Die blinde Anfrage für die Suche in verschlüsselten Chats und Sammlungen
   * – OHNE Suchbegriff, aufgefüllt (`null`: keine Schlüssel, kein Begriff).
   */
  suche?: (
    q: string,
    conversationId?: string,
    /** Auch im Inhalt verschlüsselter Dateien („Nach Inhalt suchen“). */
    inhalt?: boolean,
  ) => Promise<{ begriffe: number; laengster: number; blind: unknown[] } | null>;
  /** „Suche in unverschlüsselten Inhalten auf dem Server“ (Vorgabe: an). */
  klarSucheErlaubt?: () => boolean;
  /** Dateien in einen verschlüsselten Chat weitergeben (sonst `null`: normal). */
  teilen?: (
    ids: string[],
    conversationId: string,
    body: string | undefined,
  ) => Promise<unknown | null>;
  bearbeiten?: <T>(
    messageId: string,
    body: string,
    mentions: string[] | undefined,
    weiter: () => Promise<T>,
  ) => Promise<T>;
}

export interface SendeOptionen {
  /**
   * Geschrieben für einen verschlüsselten Chat: Ist er inzwischen nicht mehr
   * verschlüsselt, geht die Nachricht NICHT im Klartext hinaus, sondern
   * [`E2eAusFehler`] – erst der Mensch entscheidet („Unverschlüsselt senden“).
   */
  nurVerschluesselt?: boolean;
}

/**
 * Die Verschlüsselung des Chats wurde ausgeschaltet, während eine Nachricht
 * für ihn unterwegs war. Sie bleibt ungesendet in der Outbox.
 */
export class E2eAusFehler extends Error {
  constructor() {
    super(tr('Nicht gesendet – die Verschlüsselung wurde ausgeschaltet'));
    this.name = 'E2eAusFehler';
  }
}

export const e2eHaken: E2eHaken = {};
