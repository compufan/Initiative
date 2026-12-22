/**
 * Mitteilungen aus verschlüsselten Chats im Service Worker öffnen.
 *
 * Der Server schickt statt des Textes `e2e1:<Epoche>:<Absender>:<Geheimtext>`
 * (`services::verschluesselung::push_vorschau`). Der Service Worker liest den
 * Chat-Schlüssel aus dem Schlüsselbund des Geräts und zeigt den Text – ohne
 * Netz, ohne dass der Push-Dienst je Klartext gesehen hat. Fehlt der
 * Schlüssel: „🔒 Neue Nachricht“.
 *
 * Bewusst nur `krypto` und `schluesselbund` – der Service Worker soll nichts
 * von der App laden.
 */
import {
  dateiEntschluesseln,
  dateischluessel,
  epochenschluessel,
  nachrichtAad,
  textEntschluesseln,
} from './krypto.js';
import { geheimLesen } from './schluesselbund.js';

export const PUSH_GESPERRT = '🔒 Neue Nachricht';

export async function pushText(body: string, conversationId: string | undefined): Promise<string> {
  if (!body.startsWith('e2e1:')) return body;
  try {
    const [, epoche, sender, c] = body.split(':');
    if (!conversationId || !c) return PUSH_GESPERRT;
    const roh = await geheimLesen(`epoche:${conversationId}:${Number(epoche)}`);
    if (!roh) return PUSH_GESPERRT;
    const s = await epochenschluessel(roh);
    const inhalt = await textEntschluesseln<{
      body?: string | null;
      meta?: Record<string, unknown>;
    }>(s.nachricht, c, nachrichtAad(conversationId, Number(epoche), sender));
    const text = inhalt.body?.trim();
    if (!text) return inhalt.meta?.e2eDateien ? '📎 Datei' : PUSH_GESPERRT;
    // Ohne Formatierungszeichen, gekürzt wie beim Server.
    const glatt = text.replace(/\|\|[^|]*\|\|/g, '▒▒▒').replace(/[*_~`]/g, '');
    return glatt.length > 140 ? `${glatt.slice(0, 139)}…` : glatt;
  } catch {
    return PUSH_GESPERRT;
  }
}

/** Im Service Worker: Geheimtext einer Datei → Datei. `null` ohne Schlüssel. */
export async function e2eMedienOeffnen(
  id: string,
  geheim: Blob,
  typ: string,
): Promise<Blob | null> {
  const roh = await geheimLesen(`datei:${id}`);
  if (!roh) return null;
  return dateiEntschluesseln(await dateischluessel(roh), geheim, typ);
}
