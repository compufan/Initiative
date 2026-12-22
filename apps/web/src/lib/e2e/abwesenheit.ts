/**
 * Automatische Antworten (Abwesenheit) in verschlüsselten Chats.
 *
 * Der Server kann dort nicht antworten – er hat keine Schlüssel, und eine
 * Antwort im Klartext hätte in einem verschlüsselten Chat nichts zu suchen.
 * Er merkt sich nur, wem geantwortet werden soll. Sobald ein Gerät der
 * abwesenden Person online ist, schickt es die Antwort verschlüsselt
 * (`hintergrund` in `einbinden.ts`). Bis dahin steht nichts im Chat.
 */
import { ApiError } from '../api.js';
import { e2eApi } from './api.js';
import { fuerSenden, verschluesseln } from './chats.js';
import { suchindexFuer } from './suche.js';

export async function offeneAntwortenSchicken(ich: string): Promise<number> {
  const offen = await e2eApi.abwesenheitOffen();
  let geschickt = 0;
  for (const o of offen) {
    if (!o.antwort.trim()) {
      await e2eApi.abwesenheitVerwerfen(o.id).catch(() => undefined);
      continue;
    }
    for (let versuch = 0; versuch < 2; versuch += 1) {
      const bereit = await fuerSenden(o.conversationId, versuch > 0).catch(() => null);
      if (!bereit) {
        // Nicht (mehr) verschlüsselt oder kein Schlüssel: dann keine Antwort.
        await e2eApi.abwesenheitVerwerfen(o.id).catch(() => undefined);
        break;
      }
      try {
        await e2eApi.abwesenheitSenden(o.id, {
          e2e: await verschluesseln(
            o.conversationId,
            ich,
            bereit,
            { body: o.antwort, meta: {} },
            o.id,
          ),
          suchindex: await suchindexFuer(bereit.schluessel, o.antwort),
        });
        geschickt += 1;
        break;
      } catch (fehler) {
        if (fehler instanceof ApiError && fehler.status === 409 && versuch === 0) continue;
        if (fehler instanceof ApiError && (fehler.status === 404 || fehler.status === 403)) break;
        throw fehler;
      }
    }
  }
  return geschickt;
}
