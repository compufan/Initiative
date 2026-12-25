/**
 * Der Umzug eines Anrufs zu zweit in eine Konferenz.
 *
 * Holt einer der beiden jemanden dazu, meldet der Server beiden
 * `anruf.konferenz`. Jedes Gerät baut dann den Raum beim Medienserver auf,
 * WÄHREND der alte Anruf weiterläuft – mit Kopien der laufenden Spuren, also
 * ohne neue Rückfrage und so stumm oder ohne Bild, wie man gerade ist. Erst
 * wenn beide im Raum sind, wechseln Bild und Ton, und die direkte Verbindung
 * geht zu. Klappt es nicht, telefonieren beide weiter wie zuvor.
 */
import { realtime } from '../../lib/realtime.js';
import { roheSpur } from '../../lib/rauschfilter.js';
import { tr } from '../../lib/sprache.js';
import { setzeUmzugHaken, umgezogen, umzugMelden, useAnruf } from '../anruf/anruf.js';
import { istBelegt } from '../anruf/klingelZustand.js';
import { gruppenanrufApi } from './api.js';
import {
  angleichen,
  hintergrundVerlassen,
  imGruppenanruf,
  imHintergrundVerbinden,
  inDenVordergrund,
  istImRaum,
  useGruppenanruf,
  type Mitgebracht,
} from './gruppenanruf.js';

/** So lange darf der Umzug dauern, bevor es beim alten Anruf bleibt. */
const FRIST_MS = 25_000;

interface Umzug {
  anrufId: string;
  konferenzId: string;
  /** Aufgelegt, umgezogen oder gescheitert – mehr als einmal geht nicht. */
  fertig: boolean;
}

let laufend: Umzug | null = null;

const warten = (ms: number) => new Promise((weiter) => window.setTimeout(weiter, ms));

function kopie(strom: MediaStream | null, art: 'audio' | 'video'): MediaStreamTrack | null {
  const spur = strom?.getTracks().find((s) => s.kind === art && s.readyState === 'live');
  // Vom Mikrofon selbst: Die gefilterte Spur verstummt mit dem alten Anruf,
  // drüben kommt der Filter neu davor.
  return spur ? roheSpur(spur).clone() : null;
}

function mitnehmen(): Mitgebracht {
  const a = useAnruf.getState();
  return {
    // Stumm heisst: gar nicht erst senden. Einschalten holt das Mikrofon neu.
    mikrofon: a.stumm ? null : kopie(a.lokal, 'audio'),
    kamera: a.kameraAus ? null : kopie(a.lokal, 'video'),
    bildschirm: kopie(a.bildschirm, 'video'),
    frontKamera: a.frontKamera,
    klein: a.klein,
  };
}

function wegwerfen(mit: Mitgebracht): void {
  for (const spur of [mit.mikrofon, mit.kamera, mit.bildschirm]) spur?.stop();
}

/** Beide sind drüben (oder das Gegenüber ist weg): Die Konferenz übernimmt. */
function abschliessen(u: Umzug, melden: boolean): void {
  if (u.fertig) return;
  u.fertig = true;
  laufend = null;
  // Erst der Ton der Konferenz, dann der alte zu – so fehlt kein Wort.
  useGruppenanruf.setState({ klein: useAnruf.getState().klein });
  inDenVordergrund();
  umgezogen(u.anrufId);
  if (melden) void gruppenanrufApi.umgezogen(u.anrufId).catch(() => {});
}

/** Zurück zum Anruf zu zweit – der lief die ganze Zeit weiter. */
function abbrechen(u: Umzug, hinweis: string | null): void {
  if (u.fertig) return;
  u.fertig = true;
  laufend = null;
  void hintergrundVerlassen();
  umzugMelden(false, hinweis);
}

async function umziehen(anrufId: string, konferenzId: string): Promise<void> {
  const a = useAnruf.getState();
  if (laufend || a.anrufId !== anrufId || !istBelegt(a) || a.phase === 'klingelt_ein') return;
  if (imGruppenanruf() || !a.conversationId || !a.gegenueber) return;
  const gegenueber = a.gegenueber;
  const u: Umzug = { anrufId, konferenzId, fertig: false };
  laufend = u;
  umzugMelden(true, null);
  const mit = mitnehmen();
  const ende = Date.now() + FRIST_MS;
  const gescheitert = (grund: string) =>
    tr('Die Konferenz kam nicht zustande – ihr telefoniert weiter wie bisher. {grund}', {
      grund,
    }).trim();

  // Wer während des Umzugs stummschaltet, ist es auch im Raum.
  const nachziehen = useAnruf.subscribe((jetzt, vorher) => {
    if (jetzt.stumm === vorher.stumm && jetzt.kameraAus === vorher.kameraAus) return;
    void angleichen(jetzt.stumm, jetzt.kameraAus);
  });
  try {
    const ergebnis = await Promise.race([
      imHintergrundVerbinden(konferenzId, a.conversationId, a.video, mit),
      warten(FRIST_MS).then(() => ({ ok: false as const, grund: '' })),
    ]);
    if (!ergebnis.ok) {
      // Hat die Konferenz schon übernommen (das Gegenüber ist weg), zeigt sie
      // ihren Fehler selbst. Ist sie einfach vorbei – niemand hat abgehoben –,
      // gibt es nichts zu melden.
      if (!u.fertig) wegwerfen(mit);
      abbrechen(u, gescheitert(ergebnis.grund));
      return;
    }
    const { stumm, kameraAus } = useAnruf.getState();
    if (!u.fertig) await angleichen(stumm, kameraAus);
    while (!u.fertig) {
      if (istImRaum(gegenueber)) return abschliessen(u, true);
      // Der Raum ist vorbei (alle haben abgelehnt): Es bleibt beim alten Anruf.
      if (!useGruppenanruf.getState().hintergrund) return abbrechen(u, null);
      if (Date.now() > ende) {
        return abbrechen(u, gescheitert(tr('Das Gegenüber kam nicht hinein.')));
      }
      await warten(150);
    }
  } finally {
    nachziehen();
  }
}

/** Einmal beim Start der App. */
export function umzugVerdrahten(): () => void {
  setzeUmzugHaken({
    // Ich lege auf: auch den halb aufgebauten Raum verlassen.
    aufgelegt: () => {
      if (laufend) laufend.fertig = true;
      laufend = null;
      void hintergrundVerlassen();
    },
    // Der alte Anruf ist vorbei, ich habe nicht aufgelegt: Das Gegenüber ist
    // schon umgezogen oder gegangen – die Dazugeholten warten im neuen Raum.
    beendet: () => {
      if (!laufend || !imGruppenanruf()) return false;
      abschliessen(laufend, false);
      return true;
    },
  });
  const weg = realtime.on('anruf.konferenz', (p) => void umziehen(p.anrufId, p.konferenzId));
  return () => {
    weg();
    setzeUmzugHaken(null);
  };
}
