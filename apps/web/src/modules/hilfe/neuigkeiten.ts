/**
 * „Was ist neu“ – die Änderungen, wie sie Mitglieder lesen.
 *
 * Die Liste wird mit der App ausgeliefert (kein Server, keine Datenbank). Nach
 * einem Tipp auf „Aktualisieren“ zeigt die frisch geladene App einmal die
 * Einträge, die dieses Gerät noch nicht gesehen hat; jederzeit nachzulesen
 * unter Einstellungen → Über → „Was ist neu“.
 *
 * # So kommt ein Eintrag dazu
 *
 * 1. Oben in {@link NEUIGKEITEN} einen neuen Block einfügen – der neueste
 *    steht immer zuerst.
 * 2. `nr` ist die nächsthöhere ganze Zahl. Sie entscheidet, was „neu“ ist –
 *    nie ändern, nie wiederverwenden.
 * 3. `datum` als `JJJJ-MM-TT`, `titel` kurz, `punkte` in einfachen Sätzen
 *   aus Sicht der Mitglieder („Du kannst jetzt …“), ohne Technikwörter.
 * 4. Kleine Korrekturen brauchen keinen Eintrag. Ein Eintrag lohnt sich, wenn
 *    jemand etwas Neues ausprobieren kann oder etwas anders funktioniert.
 */

export interface Neuigkeit {
  /** Fortlaufend, eindeutig; die höchste ist die neueste. */
  nr: number;
  /** `JJJJ-MM-TT` */
  datum: string;
  titel: string;
  punkte: string[];
}

export const NEUIGKEITEN: Neuigkeit[] = [
  {
    nr: 4,
    datum: '2026-12-22',
    titel: 'Hilfe, wenn es klemmt',
    punkte: [
      '„Fehler melden“: Beschreib kurz, was passiert ist, häng auf Wunsch ein Bildschirmfoto an – die Admins bekommen es direkt. Du siehst vorher genau, was mitgeschickt wird.',
      '„Erste Schritte“ führt neue Mitglieder durch Installation, Mitteilungen, Profilbild und E-Mail – mit einer Schritt-für-Schritt-Hilfe fürs iPhone.',
      '„Was ist neu“ – genau das hier: Nach einem Update siehst du kurz, was sich geändert hat.',
    ],
  },
  {
    nr: 3,
    datum: '2026-12-15',
    titel: 'Gruppen organisieren',
    punkte: [
      'Aufgaben, Sitzungen mit Protokoll, Dienstpläne und eine Gruppenkasse – alles direkt im Gruppenchat.',
      'Dokumente gemeinsam ablegen und finden.',
      'WhatsApp-Chats importieren: Die Nachrichten landen zeitlich richtig, und jedes Mitglied aus dem alten Chat lässt sich einer Person in der Gruppe zuordnen – auch später noch.',
    ],
  },
  {
    nr: 2,
    datum: '2026-12-08',
    titel: 'Deine Dateien gehören dir',
    punkte: [
      'Dateischutz: Du bestimmst, wer deine Fotos und Dateien weitergeben darf, und kannst eine Freigabe zurücknehmen.',
      '„Wo ist diese Datei?“ zeigt dir, in welchen Chats und Sammlungen eine Datei liegt und wer sie sieht.',
      'Auf Wunsch Ende-zu-Ende-Verschlüsselung für Chats – freiwillig, je Chat.',
    ],
  },
  {
    nr: 1,
    datum: '2026-12-01',
    titel: 'Schneller schreiben und zeigen',
    punkte: [
      'Sprachnachricht als Text: Lass dir Sprachnachrichten als Text anzeigen – umgewandelt direkt auf deinem Gerät.',
      'Die Fußleiste sitzt jetzt in der Eingabezeile: Fotos, Umfragen und Termine sind einen Tipp entfernt.',
      'Bildschirm teilen im Videoanruf.',
    ],
  },
];

export const NEUESTE_NR = NEUIGKEITEN.reduce((hoechste, n) => Math.max(hoechste, n.nr), 0);

/** Die Einträge, die nach `zuletzt` kamen – neueste zuerst. */
export function neuSeit(liste: readonly Neuigkeit[], zuletzt: number | null): Neuigkeit[] {
  if (zuletzt == null) return [];
  return liste.filter((n) => n.nr > zuletzt).sort((a, b) => b.nr - a.nr);
}

/** Alles, neueste zuerst – für „Was ist neu“ aus den Einstellungen. */
export function alleNeuigkeiten(liste: readonly Neuigkeit[] = NEUIGKEITEN): Neuigkeit[] {
  return [...liste].sort((a, b) => b.nr - a.nr);
}

const GESEHEN_KEY = 'initiative.neuigkeiten.gesehen';

export interface Ablage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function ablage(): Ablage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function zuletztGesehen(speicher: Ablage | null = ablage()): number | null {
  const roh = speicher?.getItem(GESEHEN_KEY);
  if (roh == null) return null;
  const zahl = Number.parseInt(roh, 10);
  return Number.isFinite(zahl) ? zahl : null;
}

export function alsGesehenMerken(nr = NEUESTE_NR, speicher: Ablage | null = ablage()): void {
  speicher?.setItem(GESEHEN_KEY, String(nr));
}

/**
 * Beim Start: Was soll das Blatt zeigen – oder gar nichts?
 *
 * * Erster Start auf diesem Gerät (nichts gemerkt): nichts zeigen, nur den
 *   Stand merken. Wer neu ist, braucht „Erste Schritte“, keine Chronik.
 * * Sonst: die Einträge seit dem letzten gesehenen. Das ist der Fall nach
 *   einem Tipp auf „Aktualisieren“ – und ebenso, wenn die installierte App
 *   die neue Fassung beim nächsten Öffnen von selbst übernommen hat; sonst
 *   sähe man sie dort nie. Gemerkt wird erst beim Schliessen des Blattes.
 */
export function beimStart(
  liste: readonly Neuigkeit[] = NEUIGKEITEN,
  speicher: Ablage | null = ablage(),
): Neuigkeit[] {
  const neueste = liste.reduce((hoechste, n) => Math.max(hoechste, n.nr), 0);
  const zuletzt = zuletztGesehen(speicher);
  if (zuletzt == null) {
    alsGesehenMerken(neueste, speicher);
    return [];
  }
  return neuSeit(liste, zuletzt);
}

/** „22. Dezember 2026“ */
export function datumText(datum: string): string {
  const [jahr, monat, tag] = datum.split('-').map((teil) => Number.parseInt(teil, 10));
  if (!jahr || !monat || !tag) return datum;
  return new Date(Date.UTC(jahr, monat - 1, tag)).toLocaleDateString('de-DE', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
