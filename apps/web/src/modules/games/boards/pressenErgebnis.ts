import { istVerborgen, type PressenAnsicht, type PressenErgebnis } from '@initiative/shared';
import { komma, tr } from '../../../lib/sprache.js';

/**
 * Wie das Ergebnis einer Runde gesagt wird – aus Sicht dessen, der zuschaut.
 *
 *  - `sieg`        „Du hast gewonnen“
 *  - `niederlage`  „Du wurdest abgeschluckt“
 *  - `atempo`      „Atempo“: der Unterschied lag innerhalb der Toleranz, es geht
 *                  noch einmal los (im Spiegel IMMER)
 *  - `neutral`     ohne Sitz („X hat gewonnen“) oder als Ampel, die nicht gewertet wird
 *
 * Reine Funktion ohne Oberfläche, damit sich die Sprache testen lässt.
 *
 * WARUM die Sichtbarkeitsregel hier nicht noch einmal geprüft wird: Der Server
 * liefert fremde Zeiten erst, wenn die Runde entschieden ist (`fuer_betrachter`).
 * Solange etwas „verborgen“ ist, erscheint hier schlicht keine Zeile – es gibt
 * nichts, das man versehentlich zeigen könnte.
 */
export type ErgebnisArt = 'sieg' | 'niederlage' | 'atempo' | 'neutral';

export interface ErgebnisZeile {
  sitz: number;
  name: string;
  /** Die eigene Zeile wird hervorgehoben. */
  ich: boolean;
  sieger: boolean;
  /** „Ampel“, „Team A“ … – leer, wenn es keine Rolle gibt. */
  rolle: string | null;
  nichtGewertet: boolean;
  dauerMs: number;
  verschuettetDezi: number;
  /** Der Score: Zeit plus Strafe fürs Verschütten (kleiner ist besser). */
  wertungMs: number;
  getruemmert: boolean;
}

export interface ErgebnisAnzeige {
  art: ErgebnisArt;
  titel: string;
  untertitel: string | null;
  zeilen: ErgebnisZeile[];
  /** Überschrift der Liste: „Endwertung“ oder „Runde 3“. */
  listenTitel: string;
}

const sekunden = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', komma())} s`;

function offen(
  e: PressenErgebnis | { verborgen: true } | null | undefined,
): PressenErgebnis | null {
  return e && !istVerborgen(e) ? e : null;
}

function rolleVon(state: PressenAnsicht, sitz: number): string | null {
  if (state.ampel === sitz) return tr('Ampel');
  if (state.modus === 'staffette') {
    const team = state.teams.findIndex((t) => t.includes(sitz));
    return team >= 0 ? tr('Team {wert}', { wert: 'AB'[team] }) : null;
  }
  return null;
}

/** „Anna“, „Anna und Bodo“, „Anna, Bodo und Cleo“. */
export function aufzaehlung(namen: string[]): string {
  if (namen.length <= 1) return namen[0] ?? '';
  return tr('{namen} und {namen2}', {
    namen: namen.slice(0, -1).join(', '),
    namen2: namen[namen.length - 1],
  });
}

/**
 * Das Ergebnis, das der Betrachter jetzt sehen soll – oder `null`, wenn es
 * (noch) keines gibt: mitten in der Runde, oder ganz zu Beginn.
 *
 * Zwei Fälle haben ein Ergebnis:
 *  1. Die Partie ist entschieden (`fertig`): Sieg oder Niederlage.
 *  2. Die letzte Runde ging unentschieden aus (Atempo) und die neue läuft noch
 *     nicht: Dann steht die Vorrunde in `vorrunde`.
 */
export function ergebnisAnzeige(
  state: PressenAnsicht,
  mySeat: number | null,
  nameVon: (sitz: number) => string,
): ErgebnisAnzeige | null {
  const entschieden = state.fertig;
  const atempoPause =
    !entschieden &&
    state.atempo > 0 &&
    state.vorrunde != null &&
    state.ergebnisse.every((e) => e == null);
  if (!entschieden && !atempoPause) return null;

  const liste = (entschieden ? state.ergebnisse : state.vorrunde) ?? [];
  const zeilen: ErgebnisZeile[] = [];
  liste.forEach((roh, sitz) => {
    const e = offen(roh);
    if (!e) return;
    zeilen.push({
      sitz,
      name: nameVon(sitz),
      ich: sitz === mySeat,
      sieger: entschieden && state.sieger.includes(sitz),
      rolle: rolleVon(state, sitz),
      nichtGewertet: state.ampel === sitz,
      dauerMs: e.dauerMs,
      verschuettetDezi: e.verschuettetDezi,
      wertungMs: e.wertungMs,
      getruemmert: e.getruemmert,
    });
  });
  const listenTitel = entschieden
    ? tr('Endwertung')
    : tr('Runde {runde}', { runde: state.runde - 1 });

  if (atempoPause) {
    const spiegel = state.modus === 'spiegel';
    return {
      art: 'atempo',
      titel: tr('Atempo'),
      untertitel: spiegel
        ? tr('Gegen den Spiegel gibt es immer Atempo – weiter mit Runde {runde}.', {
            runde: state.runde,
          })
        : tr('Nur {letzterAbstandMs} ms Unterschied – ihr tretet noch einmal an (Runde {runde}).', {
            letzterAbstandMs: state.letzterAbstandMs ?? 0,
            runde: state.runde,
          }),
      zeilen,
      listenTitel,
    };
  }

  const teamZeile =
    state.modus === 'staffette' && state.teamWertung && state.teamWertung.length >= 2
      ? tr('Team A {sekunden} : Team B {sekunden2}', {
          sekunden: sekunden(state.teamWertung[0]!),
          sekunden2: sekunden(state.teamWertung[1]!),
        })
      : null;

  const imTeam = mySeat != null && state.teams.some((team) => team.includes(mySeat));
  if (mySeat != null && imTeam) {
    const gewonnen = state.sieger.includes(mySeat);
    return {
      art: gewonnen ? 'sieg' : 'niederlage',
      titel: gewonnen ? tr('Du hast gewonnen') : tr('Du wurdest abgeschluckt'),
      untertitel: teamZeile,
      zeilen,
      listenTitel,
    };
  }

  // Zuschauer oder die Ampel, die nicht gewertet wird: sachlich sagen, wer gewonnen hat.
  const siegerTeam = state.teams.findIndex((team) => team.some((s) => state.sieger.includes(s)));
  const gewinner =
    state.modus === 'staffette' && siegerTeam >= 0
      ? [tr('Team {wert}', { wert: 'AB'[siegerTeam] })]
      : state.sieger.map(nameVon);
  return {
    art: 'neutral',
    titel:
      gewinner.length > 1
        ? tr('{aufzaehlung} haben gewonnen', { aufzaehlung: aufzaehlung(gewinner) })
        : tr('{aufzaehlung} hat gewonnen', { aufzaehlung: aufzaehlung(gewinner) }),
    untertitel: teamZeile,
    zeilen,
    listenTitel,
  };
}

/** Ein Satz für Vorlesehilfen: das Ergebnis samt der eigenen Zeile. */
export function ergebnisAnsage(anzeige: ErgebnisAnzeige): string {
  const ich = anzeige.zeilen.find((z) => z.ich);
  const eigene = ich
    ? tr(' Deine Zeit {sekunden}, {replace} Milliliter verschüttet, Wertung {sekunden2}.', {
        sekunden: sekunden(ich.dauerMs),
        replace: (ich.verschuettetDezi / 10).toFixed(1).replace('.', komma()),
        sekunden2: sekunden(ich.wertungMs),
      })
    : '';
  const untertitel = anzeige.untertitel
    ? ` ${anzeige.untertitel}${/[.!?]$/.test(anzeige.untertitel) ? '' : '.'}`
    : '';
  return `${anzeige.titel}.${untertitel}${eigene}`;
}
