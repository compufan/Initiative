/**
 * Den fertigen Entwurf vom eigenen Server zusammenfassen lassen (Versuch).
 *
 * Das dauert Minuten. Der Server rechnet weiter, auch wenn das Handy zwischen-
 * durch schläft; hier wird nur nachgefragt. Nach dem Abholen vergisst er es.
 */
import { request } from '../../lib/api.js';
import { tr } from '../../lib/sprache.js';
import type { Protokoll } from './protokoll.js';

const NACHFRAGEN_MS = 4000;
/** So viele Fehlversuche in Folge (Funkloch) sind noch kein Scheitern. */
const GEDULD = 30;

/** So viele Zeichen fasst der Server zusammen; 0: gar nicht eingerichtet. */
export async function zusammenfassenHoechstens(): Promise<number> {
  try {
    const a = await request<{ an: boolean; hoechstens: number }>('GET', '/zusammenfassung');
    return a.an ? a.hoechstens : 0;
  } catch {
    return 0;
  }
}

export function alsText(p: Protokoll): string {
  return p.zeilen
    .filter((z) => z.text.trim())
    .map((z) => `${z.name}: ${z.text.trim()}`)
    .join('\n');
}

export async function zusammenfassen(p: Protokoll, abbruch: AbortSignal): Promise<string> {
  const { id } = await request<{ id: string }>('POST', '/zusammenfassung', {
    body: { conversationId: p.conversationId, text: alsText(p) },
  });
  try {
    let fehlversuche = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, NACHFRAGEN_MS));
      abbruch.throwIfAborted();
      let a: { stand: string; text?: string };
      try {
        a = await request('GET', `/zusammenfassung/${id}`);
        fehlversuche = 0;
      } catch (fehler) {
        // 404: Der Server ist neu gestartet und weiss nichts mehr davon.
        const status = (fehler as { status?: number }).status;
        if (status === 404 || ++fehlversuche >= GEDULD) throw fehler;
        continue;
      }
      if (a.stand === 'fertig' && a.text) return a.text;
      if (a.stand !== 'laeuft') throw new Error(tr('Das Zusammenfassen hat nicht geklappt.'));
    }
  } finally {
    void request('DELETE', `/zusammenfassung/${id}`).catch(() => {});
  }
}
