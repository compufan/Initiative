/**
 * Was die Geräte einander während eines Anrufs schicken – über die Leitung des
 * Anrufs selbst (Datenkanal der direkten Verbindung bzw. Datenpakete des
 * Medienservers, dort mit dem Schlüssel des Anrufs verschlüsselt). Unser
 * Server bekommt davon nichts.
 *
 * Alles ist als Stand gemeint, nicht als Schritt: Geht etwas verloren oder
 * kommt jemand später dazu, bringt die nächste Meldung ihn auf denselben Stand.
 * Was nicht genau passt, zählt nicht ({@link lesen} gibt dann `null`).
 */

/** Wohin ein Protokoll geht – aus Sicht dessen, der es führt. */
export type ProtokollStatus = 'wartet' | 'laeuft' | 'beendet' | 'erledigt';

export type Nachricht =
  /** „Ich kann das.“ Wer das nicht sagt, hat eine ältere Fassung der App. */
  | { t: 'hallo'; antwort: boolean }
  /** Ob meine eigene Stimme als Untertitel läuft. */
  | { t: 'untertitel'; an: boolean }
  /** Ein Satz von mir. `protokoll`: Er darf in dieses Protokoll. */
  | {
      t: 'text';
      id: string;
      text: string;
      sprache: string;
      beginn: number;
      protokoll: string | null;
      anzeigen: boolean;
    }
  /** „Schaltest du Untertitel für deine Stimme ein?“ */
  | { t: 'bitte' }
  | { t: 'bitte-nein' }
  /** Der Stand des Protokolls, von dem, der es führt. */
  | { t: 'protokoll'; id: string; status: ProtokollStatus; einverstanden: string[] }
  | { t: 'protokoll-ja'; id: string; ohneText: boolean }
  | { t: 'protokoll-nein'; id: string }
  | { t: 'protokoll-zurueck'; id: string; loeschen: boolean }
  /** Bestätigung: Deine Zeilen sind aus dem Entwurf gelöscht. */
  | { t: 'protokoll-geloescht'; id: string };

const HOECHSTENS = 16_000;
const TEXT_HOECHSTENS = 2_000;
const STATUS: readonly string[] = ['wartet', 'laeuft', 'beendet', 'erledigt'];

/**
 * `von` steht im Inhalt selbst: In einem verschlüsselten Anruf kennt der
 * Medienserver den Schlüssel nicht, könnte ein Paket aber einer anderen
 * Person zuschreiben – dann passt es hier nicht mehr zusammen.
 */
export function schreiben(n: Nachricht, von: string): string {
  return JSON.stringify({ ...n, v: 1, von });
}

export function lesen(roh: unknown, von: string): Nachricht | null {
  if (typeof roh !== 'string' || roh.length > HOECHSTENS) return null;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(roh) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof d !== 'object' || d === null || d.v !== 1 || d.von !== von) return null;
  const id = typeof d.id === 'string' && d.id.length > 0 && d.id.length <= 64 ? d.id : null;
  const ja = (x: unknown) => typeof x === 'boolean';
  switch (d.t) {
    case 'hallo':
      return ja(d.antwort) ? { t: 'hallo', antwort: d.antwort as boolean } : null;
    case 'untertitel':
      return ja(d.an) ? { t: 'untertitel', an: d.an as boolean } : null;
    case 'text': {
      const { text, sprache, beginn, protokoll, anzeigen } = d;
      if (!id || typeof text !== 'string' || !text.trim() || text.length > TEXT_HOECHSTENS)
        return null;
      if (typeof sprache !== 'string' || !/^[a-z]{2,3}$/.test(sprache)) return null;
      if (typeof beginn !== 'number' || !Number.isFinite(beginn) || !ja(anzeigen)) return null;
      if (protokoll !== null && typeof protokoll !== 'string') return null;
      return { t: 'text', id, text, sprache, beginn, protokoll, anzeigen: anzeigen as boolean };
    }
    case 'bitte':
    case 'bitte-nein':
      return { t: d.t };
    case 'protokoll': {
      const leute = d.einverstanden;
      if (!id || !STATUS.includes(d.status as string) || !Array.isArray(leute)) return null;
      if (leute.length > 500 || !leute.every((l) => typeof l === 'string')) return null;
      return {
        t: 'protokoll',
        id,
        status: d.status as ProtokollStatus,
        einverstanden: leute as string[],
      };
    }
    case 'protokoll-ja':
      return id && ja(d.ohneText) ? { t: d.t, id, ohneText: d.ohneText as boolean } : null;
    case 'protokoll-zurueck':
      return id && ja(d.loeschen) ? { t: d.t, id, loeschen: d.loeschen as boolean } : null;
    case 'protokoll-nein':
    case 'protokoll-geloescht':
      return id ? { t: d.t, id } : null;
    default:
      return null;
  }
}

/** Der Text einer Zeile in handlichen Stücken (Whisper kann sich verheddern). */
export function kuerzen(text: string): string {
  return text.trim().slice(0, TEXT_HOECHSTENS);
}
