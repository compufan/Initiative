import { create } from 'zustand';

/**
 * Ob der Server gerade erreichbar ist – aus Sicht der Anfragen.
 *
 * Der Websocket allein reicht dafür nicht: Er meldet sich erst nach seinem
 * eigenen Rückzug, und beim Kaltstart ohne Netz ist er noch gar nicht
 * verbunden. `request` (lib/api.ts) meldet hier jede Antwort und jeden
 * Abbruch; der Banner (`components/OfflineBanner.tsx`) liest es.
 *
 * Eine misslungene Anfrage allein heisst noch nichts: Beim Aufwachen des
 * Handys bricht oft eine ab, eine lange Suche läuft ins Zeitlimit, und ein
 * 503 kann nur einen Zusatzdienst meinen (Gesichter, Übersetzen). Deshalb
 * fragt eine Gegenprobe (`/healthz`) nach, bevor „nicht erreichbar“ dasteht –
 * und so lange weiter, bis der Server wieder antwortet.
 */
interface VerbindungsStand {
  /** Der Browser sagt selbst: kein Netz. */
  netzWeg: boolean;
  /** Auch die Gegenprobe kam nicht an: Der Server ist wirklich nicht da. */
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
  } else {
    void gegenprobe();
  }
}

/** Fragt der Server nach, ob er da ist. Setzt `api.ts` (sonst Import im Kreis). */
let probe: () => Promise<boolean> = () => Promise.resolve(false);
export function probeSetzen(neu: () => Promise<boolean>): void {
  probe = neu;
}

/** Pausen zwischen den Proben (ms); die letzte gilt weiter. */
const PAUSEN = [1_500, 3_000, 5_000, 10_000];
let laeuft = false;

const verborgen = () => typeof document !== 'undefined' && document.hidden;

/**
 * Probt, bis der Server antwortet. Erst die zweite Probe ohne Antwort macht
 * daraus „nicht erreichbar“. Im Hintergrund ruht sie – dort friert das Handy
 * Anfragen ein, das sagt nichts über den Server.
 */
async function gegenprobe(): Promise<void> {
  if (laeuft) return;
  laeuft = true;
  try {
    for (let i = 0; !verborgen(); i += 1) {
      if (await probe().catch(() => false)) {
        verbindungMelden(true);
        return;
      }
      if (i > 0 && !verborgen() && !useVerbindung.getState().serverWeg) {
        useVerbindung.setState({ serverWeg: true });
      }
      await new Promise((weiter) => setTimeout(weiter, PAUSEN[Math.min(i, PAUSEN.length - 1)]));
    }
  } finally {
    laeuft = false;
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
  // Zurück im Vordergrund: Stand das Banner, gleich nachsehen, ob es noch stimmt.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && useVerbindung.getState().serverWeg) void gegenprobe();
  });
}
