/**
 * Stehen auf dem Gerät noch Mitteilungen, die erledigt sind?
 *
 * Gelesen wird oft anderswo – am Rechner, in einer anderen App. Vom Handy
 * nimmt die Mitteilung dann niemand: Der Server kann eine zugestellte nicht
 * zurückholen, und eine stille Nachricht dafür zeigte Android als „im
 * Hintergrund aktualisiert“. Jede Mitteilung trägt deshalb ihren Nachweis mit
 * (`push::nachweis`); damit fragt das Gerät nach, sobald es ohnehin wach ist:
 * wenn eine neue ankommt und wenn die App nach vorn kommt.
 */
import { ZUSAMMEN_TAG, type OffeneNachricht, type PushNachweis } from './gelesenMarken.js';
import { slugAusAdresse, ohneInstanzPfad } from './instanz.js';

/** Mehr stehen selten; der Rest ist beim nächsten Mal dran. */
const HOECHSTENS = 30;

export interface MitteilungsDaten {
  url?: string;
  nachricht?: string;
  pruefen?: PushNachweis;
  offen?: OffeneNachricht[];
  weitere?: number;
  anruf?: string;
}

/** `null`: keine Antwort – dann gilt sie weiter als ungelesen. */
export async function istUngelesen(
  [chat, nachricht, pruefen]: OffeneNachricht,
  instanz: string | null,
  fristMs: number,
): Promise<boolean | null> {
  if (!pruefen) return null;
  try {
    const antwort = await fetch('/api/v1/push/ungelesen', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(instanz ? { 'x-initiative-instanz': instanz } : {}),
      },
      body: JSON.stringify({ chat, nachricht, ...pruefen }),
      credentials: 'omit',
      signal: AbortSignal.timeout(fristMs),
    });
    if (!antwort.ok) return null;
    const { ungelesen } = (await antwort.json()) as { ungelesen?: unknown };
    return typeof ungelesen === 'boolean' ? ungelesen : null;
  } catch {
    return null;
  }
}

/** Schliesst, was laut Server inzwischen gelesen ist. */
export async function geleseneNachfragen(
  registration: ServiceWorkerRegistration,
  fristMs = 10_000,
): Promise<void> {
  const stehen = (await registration.getNotifications()).slice(-HOECHSTENS);
  await Promise.all(
    stehen.map(async (m) => {
      const daten = m.data as MitteilungsDaten | null;
      if (!daten) return;
      const chat = m.tag.startsWith('conversation:') ? m.tag.slice('conversation:'.length) : null;
      const dahinter: OffeneNachricht[] =
        m.tag === ZUSAMMEN_TAG
          ? daten.weitere
            ? []
            : (daten.offen ?? [])
          : chat && daten.nachricht
            ? [[chat, daten.nachricht, daten.pruefen]]
            : [];
      if (dahinter.length === 0) return;
      const instanz = slugAusAdresse(daten.url ?? '');
      const antworten = await Promise.all(
        dahinter.slice(-HOECHSTENS).map((n) => istUngelesen(n, instanz, fristMs)),
      );
      if (antworten.every((a) => a === false)) m.close();
    }),
  );
}

/** Führt die Mitteilung genau zu der Seite, die gerade offen ist? */
export function zeigtAuf(
  ziel: string | undefined,
  adresse: string,
  instanz: string | null,
): boolean {
  if (!ziel) return false;
  const pfad = (a: string) =>
    ohneInstanzPfad(new URL(a, 'http://x').pathname).replace(/\/+$/, '') || '/';
  try {
    if (pfad(ziel) === '/' || pfad(ziel) !== pfad(adresse)) return false;
    return (slugAusAdresse(ziel) ?? instanz) === instanz;
  } catch {
    return false;
  }
}

/**
 * Termin, Spiel, Ausgabe …: Wer die Seite offen hat, zu der die Mitteilung
 * führt, hat sie gesehen. Nachrichten haben ihre eigene Lesemarke; die
 * Testmitteilung („system“) soll stehen bleiben, Anrufe klingeln weiter.
 */
export async function geseheneSchliessen(
  registration: ServiceWorkerRegistration,
  adresse: string,
  instanz: string | null,
): Promise<void> {
  for (const m of await registration.getNotifications()) {
    const daten = m.data as MitteilungsDaten | null;
    if (!daten || daten.nachricht || daten.offen || daten.anruf || m.tag === 'system') continue;
    if (zeigtAuf(daten.url, adresse, instanz)) m.close();
  }
}
