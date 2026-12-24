import {
  LIMITS,
  erinnerungenBisBeginn,
  type ErinnernDto,
  type RsvpStatus,
} from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

/**
 * Erinnern an ausstehende Antworten – alles, was die Oberfläche dazu rechnet
 * und formuliert, ohne React: Die Vorgaben, die Sätze, die Prüfung, was beim
 * Speichern gesendet wird.
 *
 * Die Grenzen stehen im Server (`services/erinnern.rs`) und im gemeinsamen
 * Paket; hier werden sie nur vorab gezeigt, entschieden wird dort.
 */

/** Die Fristen zur Auswahl, in Stunden. Andere Werte gehen über „Eigene Dauer“. */
export const FRIST_VORGABEN = [24, 48, 72, 168] as const;
/** Wie oft insgesamt zur Auswahl; `null` heisst „bis zum Termin“. */
export const ANZAHL_VORGABEN: readonly (number | null)[] = [1, 2, 3, 5, null];

/** Was beim Einschalten gilt: nach zwei Tagen, dreimal. */
export const ERINNERN_STANDARD: ErinnernDto = { nachStunden: 48, anzahl: 3 };

function pluralisiert(zahl: number, eins: string, viele: string): string {
  return `${zahl} ${zahl === 1 ? eins : viele}`;
}

/** „nach …“: 24 → „1 Tag“, 48 → „2 Tagen“ (Dativ), 168 → „1 Woche“, 36 → „36 Stunden“. */
export function fristText(stunden: number): string {
  if (stunden % 168 === 0) {
    const wochen = stunden / 168;
    return pluralisiert(wochen, tr('Woche'), tr('Wochen'));
  }
  if (stunden % 24 === 0) {
    const tage = stunden / 24;
    return tage === 1 ? tr('1 Tag') : tr('{tage} Tagen', { tage });
  }
  return tr('{stunden} Stunden', { stunden });
}

/** Dieselbe Frist als Auswahltext ohne Dativ: „2 Tage“. */
export function fristKurz(stunden: number): string {
  if (stunden % 168 === 0) return pluralisiert(stunden / 168, tr('Woche'), tr('Wochen'));
  if (stunden % 24 === 0) return pluralisiert(stunden / 24, tr('Tag'), tr('Tage'));
  return tr('{stunden} Stunden', { stunden });
}

export function anzahlText(anzahl: number | null): string {
  if (anzahl === null)
    return tr('bis zum Termin (höchstens {erinnernAnzahlMax}-mal)', {
      erinnernAnzahlMax: LIMITS.erinnernAnzahlMax,
    });
  return anzahl === 1 ? tr('einmal') : tr('bis zu {anzahl}-mal', { anzahl });
}

/** „nach 2 Tagen, bis zu 3-mal“ */
export function erinnernText(erinnern: ErinnernDto): string {
  return tr('nach {fristText}, {anzahlText}', {
    fristText: fristText(erinnern.nachStunden),
    anzahlText: anzahlText(erinnern.anzahl),
  });
}

/** Der Fehlertext zur Eingabe – dieselben Grenzen wie der Server; `null`: in Ordnung. */
export function erinnernPruefen(nachStunden: number, anzahl: number | null): string | null {
  if (!Number.isInteger(nachStunden)) return tr('Bitte eine ganze Zahl von Stunden.');
  if (nachStunden < LIMITS.erinnernNachStdMin) {
    return tr('Mindestens {erinnernNachStdMin} Stunden.', {
      erinnernNachStdMin: LIMITS.erinnernNachStdMin,
    });
  }
  if (nachStunden > LIMITS.erinnernNachStdMax) {
    return tr('Höchstens {erinnernNachStdMax} Stunden ({erinnernNachStdMax2} Tage).', {
      erinnernNachStdMax: LIMITS.erinnernNachStdMax,
      erinnernNachStdMax2: LIMITS.erinnernNachStdMax / 24,
    });
  }
  if (anzahl !== null && (!Number.isInteger(anzahl) || anzahl < 1))
    return tr('Mindestens eine Erinnerung.');
  if (anzahl !== null && anzahl > LIMITS.erinnernAnzahlMax) {
    return tr('Höchstens {erinnernAnzahlMax} Erinnerungen.', {
      erinnernAnzahlMax: LIMITS.erinnernAnzahlMax,
    });
  }
  return null;
}

function gleich(a: ErinnernDto | null, b: ErinnernDto | null): boolean {
  if (a === null || b === null) return a === b;
  return a.nachStunden === b.nachStunden && a.anzahl === b.anzahl;
}

/**
 * Was beim Speichern gesendet wird – nur bei einem Unterschied.
 *
 * Ein Termin, an dem nur der Titel geändert wird, schickt die Einstellung nicht
 * mit: Der Server startet die Uhr bei jedem Unterschied neu, und eine
 * unveränderte Einstellung soll sie nicht anfassen. `undefined` heisst: Feld
 * weglassen; `null`: ausschalten.
 */
export function erinnernBody(
  bisher: ErinnernDto | null,
  jetzt: ErinnernDto | null,
  neuerTermin: boolean,
): { erinnern: ErinnernDto | null } | Record<string, never> {
  if (neuerTermin) return jetzt ? { erinnern: jetzt } : {};
  return gleich(bisher, jetzt) ? {} : { erinnern: jetzt };
}

/**
 * Der Hinweis zur Wirkung, live aus Beginn und Einstellung. `ab` ist der
 * Zeitpunkt, ab dem gerechnet wird – für einen neuen Termin „jetzt“.
 */
export function wirkungsHinweis(eingabe: {
  erinnern: ErinnernDto;
  ab: Date;
  beginn: Date | null;
  ganztaegig: boolean;
  wiederholt: boolean;
}): string[] {
  const zeilen: string[] = [];
  if (eingabe.beginn) {
    const passen = erinnerungenBisBeginn({
      ab: eingabe.ab,
      beginn: eingabe.beginn,
      ganztaegig: eingabe.ganztaegig,
      nachStunden: eingabe.erinnern.nachStunden,
      anzahl: eingabe.erinnern.anzahl,
    });
    zeilen.push(
      passen === 0
        ? tr('Der Termin beginnt vor der ersten Erinnerung – es wird keine gesendet.')
        : passen === 1
          ? tr('Bis zum Beginn passt 1 Erinnerung.')
          : tr('Bis zum Beginn passen {passen} Erinnerungen.', { passen }),
    );
  }
  if (eingabe.wiederholt) zeilen.push(tr('Bei Wiederholungen gilt der erste Termin der Serie.'));
  if (eingabe.ganztaegig) {
    zeilen.push(
      tr(
        'Ganztägig: Die letzte Erinnerung kommt spätestens {erinnernReserveStd} Stunden vor Beginn des Tages.',
        { erinnernReserveStd: LIMITS.erinnernReserveStd },
      ),
    );
  }
  return zeilen;
}

const ANTWORT: Record<RsvpStatus, string> = {
  yes: tr('Zugesagt'),
  no: tr('Abgesagt'),
  maybe: tr('Vielleicht'),
  pending: tr('Offen'),
};

/** „in …“ für die Erinnerung vor dem Termin: 60 → „1 Stunde“, 2880 → „2 Tagen“ (wie der Server). */
export function vorlaufText(minuten: number): string {
  if (minuten > 0 && minuten % 1440 === 0) {
    const tage = minuten / 1440;
    return tage === 1 ? tr('1 Tag') : tr('{tage} Tagen', { tage });
  }
  if (minuten > 0 && minuten % 60 === 0) {
    const stunden = minuten / 60;
    return stunden === 1 ? tr('1 Stunde') : tr('{stunden} Stunden', { stunden });
  }
  return minuten === 1 ? tr('1 Minute') : tr('{minuten} Minuten', { minuten });
}

/**
 * Die Kopfzeile der Erinnerungskarte – je Betrachter und Zustand.
 *
 * Nicht gespeichert, sondern hier formuliert: Ein gespeichertes „Du hast noch
 * nicht geantwortet“ würde nach der Antwort lügen. Die Karte sagt in jedem
 * Zustand, dass sie automatisch kam – sie ist keine Nachricht des Erstellers.
 *
 * Die „Erinnerung vor dem Termin“ (`art: 'vorab'`) sagt nur, wann es losgeht –
 * unabhängig von der Antwort: „Erinnerung: Beginnt in 1 Stunde“.
 */
export function erinnerungsZeile(eingabe: {
  ichBinErsteller: boolean;
  /** Wem die Erinnerung galt – für den Ersteller. */
  partner: string;
  /** Meine Antwort (für den Empfänger). */
  status: RsvpStatus | null;
  titel: string;
  nummer: number;
  art?: 'vorab';
  /** Bei `art: 'vorab'`: wie viele Minuten vor dem Beginn. */
  minuten?: number;
}): { kopf: string; text: string | null } {
  if (eingabe.art === 'vorab' && eingabe.minuten) {
    const beginnt = tr('Beginnt in {vorlaufText}', { vorlaufText: vorlaufText(eingabe.minuten) });
    return {
      kopf: eingabe.ichBinErsteller
        ? tr('Automatische Erinnerung an {partner}: {beginnt}', {
            partner: eingabe.partner,
            beginnt,
          })
        : tr('Erinnerung: {beginnt}', { beginnt }),
      text: null,
    };
  }
  const zaehler = eingabe.nummer > 1 ? ` · ${eingabe.nummer}.` : '';
  if (eingabe.ichBinErsteller) {
    return {
      kopf: tr('Automatische Erinnerung an {partner}{zaehler}', {
        partner: eingabe.partner,
        zaehler,
      }),
      text: null,
    };
  }
  const offen = eingabe.status === null || eingabe.status === 'pending';
  return {
    kopf: tr('Automatische Erinnerung{zaehler}', { zaehler }),
    text: offen
      ? tr('Du hast noch nicht auf „{titel}“ geantwortet.', { titel: eingabe.titel })
      : tr('Deine Antwort: {ANTWORT}.', { ANTWORT: ANTWORT[eingabe.status!] }),
  };
}
