import { create } from 'zustand';

/**
 * Ob der Server gerade erreichbar ist – aus Sicht der Anfragen.
 *
 * Der Websocket allein reicht dafür nicht: Er meldet sich erst nach seinem
 * eigenen Rückzug, und beim Kaltstart ohne Netz ist er noch gar nicht
 * verbunden. `request` (lib/api.ts) meldet hier jede Antwort und jeden
 * Abbruch; der Banner (`components/OfflineBanner.tsx`) liest es.
 */
interface VerbindungsStand {
  /** Der Browser sagt selbst: kein Netz. */
  netzWeg: boolean;
  /** Die letzte Anfrage kam nicht an (kein Netz, Zeitlimit, 502/503/504). */
  serverWeg: boolean;
  /** Mindestens eine Antwort kam aus dem Vorrat auf dem Gerät. */
  ausVorrat: boolean;
  /** Änderungen, die auf die Verbindung warten (`lib/warteschlange.ts`). */
  wartend: number;
  /** Zählt abgelehnte Änderungen hoch – Listen laden dann den Serverstand neu. */
  abgelehnt: number;
}

export const useVerbindung = create<VerbindungsStand>(() => ({
  netzWeg: typeof navigator !== 'undefined' && navigator.onLine === false,
  serverWeg: false,
  ausVorrat: false,
  wartend: 0,
  abgelehnt: 0,
}));

/** Eine Anfrage kam an (`true`) oder nicht (`false`). */
export function verbindungMelden(da: boolean): void {
  const jetzt = useVerbindung.getState();
  if (da) {
    if (jetzt.serverWeg || jetzt.ausVorrat || jetzt.netzWeg) {
      useVerbindung.setState({ serverWeg: false, ausVorrat: false, netzWeg: false });
    }
  } else if (!jetzt.serverWeg) {
    useVerbindung.setState({ serverWeg: true });
  }
}

export function ausVorratGemeldet(): void {
  if (!useVerbindung.getState().ausVorrat) useVerbindung.setState({ ausVorrat: true });
}

/** Ist der Server gerade (vermutlich) nicht erreichbar? */
export function istOffline(): boolean {
  const s = useVerbindung.getState();
  return s.netzWeg || s.serverWeg;
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => useVerbindung.setState({ netzWeg: true }));
  window.addEventListener('online', () => useVerbindung.setState({ netzWeg: false }));
}
