/**
 * Wer liest mit? Hinweise im Chat, wenn sich der Kreis eines verschlüsselten
 * Chats ändert – festgestellt auf DIESEM Gerät.
 *
 * Die Mitgliederliste kommt vom Server, und für sie verpackt jedes Gerät den
 * neuen Chat-Schlüssel. Ein Server, der jemanden still hinzufügt, bekäme so
 * dessen Schlüssel – ohne dass eine Systemzeile („X wurde hinzugefügt“), die
 * ja auch vom Server stammt, davon erzählt. Darum merkt sich das Gerät, wer
 * zuletzt Schlüssel bekam (`kreis:<chat>`), und legt bei jeder Änderung
 * einen eigenen Hinweis in den Verlauf: „🔐 Neuer Chat-Schlüssel – X liest
 * ab jetzt mit“. Das Protokoll selbst ändert sich dadurch nicht.
 *
 * Beim ersten Blick auf einen Chat gibt es keinen Hinweis (nichts zu
 * vergleichen); ausgeschaltete Chats werden nicht verfolgt.
 */
import { uuidv7 } from '@initiative/shared';
import type { ChatE2eDto } from './api.js';
import { lesen, schreiben } from './schluesselbund.js';

export interface KreisAenderung {
  /** uuidv7 – sortiert sich zeitlich zwischen die Nachrichten. */
  id: string;
  zeit: string;
  epoche: number;
  neu: string[];
  weg: string[];
}

/** So viele Hinweise je Chat bleiben auf dem Gerät. */
const HINWEISE_MAX = 50;

const geladen = new Map<string, KreisAenderung[]>();
const hoerer = new Set<(conversationId: string) => void>();
/** Je Chat nacheinander – gleichzeitige Stände schrieben sonst denselben Hinweis zweimal. */
const reihe = new Map<string, Promise<void>>();
let letzteHinweisZeit = 0;

export function aufKreisHoeren(f: (conversationId: string) => void): () => void {
  hoerer.add(f);
  return () => hoerer.delete(f);
}

export function kreisImSpeicher(conversationId: string): KreisAenderung[] | undefined {
  return geladen.get(conversationId);
}

export async function kreisAenderungen(conversationId: string): Promise<KreisAenderung[]> {
  const da = geladen.get(conversationId);
  if (da) return da;
  const liste = (await lesen<KreisAenderung[]>(`kreis-hinweise:${conversationId}`)) ?? [];
  geladen.set(conversationId, liste);
  return liste;
}

async function vergleichen(conversationId: string, stand: ChatE2eDto): Promise<void> {
  if (!stand.an) return;
  const ids = [...new Set(stand.mitglieder.map((m) => m.userId))].sort();
  const k = `kreis:${conversationId}`;
  const alt = await lesen<{ ids: string[]; epoche: number }>(k);
  await schreiben(k, { ids, epoche: stand.epoche });
  if (!alt) return;
  const neu = ids.filter((id) => !alt.ids.includes(id));
  const weg = alt.ids.filter((id) => !ids.includes(id));
  if (neu.length === 0 && weg.length === 0) return;
  // Zwei Hinweise in derselben Millisekunde müssen trotzdem in Reihenfolge sortieren.
  letzteHinweisZeit = Math.max(Date.now(), letzteHinweisZeit + 1);
  const liste = [
    ...(await kreisAenderungen(conversationId)),
    {
      id: uuidv7(letzteHinweisZeit),
      zeit: new Date().toISOString(),
      epoche: stand.epoche,
      neu,
      weg,
    },
  ].slice(-HINWEISE_MAX);
  geladen.set(conversationId, liste);
  await schreiben(`kreis-hinweise:${conversationId}`, liste);
  for (const f of hoerer) f(conversationId);
}

/** Einen neuen Stand des Chats mit dem gemerkten Kreis vergleichen. */
export function kreisPruefen(conversationId: string, stand: ChatE2eDto): Promise<void> {
  const vorher = reihe.get(conversationId) ?? Promise.resolve();
  const jetzt = vorher.then(() => vergleichen(conversationId, stand)).catch(() => undefined);
  reihe.set(conversationId, jetzt);
  return jetzt;
}

/** Abmelden / anderes Konto. */
export function kreisVergessen(): void {
  geladen.clear();
  reihe.clear();
}
