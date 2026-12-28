import { gebiet, tr } from '../../lib/sprache.js';

/**
 * „Was ist neu“ – die Änderungen, wie sie Mitglieder lesen.
 *
 * Die Liste wird mit der App ausgeliefert (kein Server, keine Datenbank). Nach
 * einem Tipp auf „Aktualisieren“ zeigt die frisch geladene App einmal die
 * Einträge, die dieses Gerät noch nicht gesehen hat; jederzeit nachzulesen
 * oben in den Einstellungen; ein Band oben in der Chatliste weist zwei Wochen
 * lang auf den neuesten Eintrag hin.
 *
 * # So kommt ein Eintrag dazu
 *
 * 1. Oben in {@link NEUIGKEITEN} einen neuen Block einfügen – der neueste
 *    steht immer zuerst.
 * 2. `nr` ist die nächsthöhere ganze Zahl. Sie entscheidet, was „neu“ ist –
 *    nie ändern, nie wiederverwenden.
 * 3. `datum` als `JJJJ-MM-TT` – der Tag, an dem die Änderung auf dem Server
 *    ankam (Datum des Commits, nicht geschätzt) –, `titel` kurz, `punkte` in einfachen Sätzen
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
    nr: 24,
    datum: '2026-12-28',
    titel: tr('Angemeldet bleiben auf dem iPhone'),
    punkte: [
      tr(
        'Die App fragt nicht mehr bei jedem Start nach dem Passwort. Nach dem Aktualisieren musst du dich höchstens noch einmal anmelden.',
      ),
    ],
  },
  {
    nr: 23,
    datum: '2026-12-28',
    titel: tr('Diktieren statt tippen'),
    punkte: [
      tr(
        'Unter dem Nachrichtenfeld ist ein neuer Knopf 🗣️: Du sprichst, und jeder fertige Satz steht in deiner Nachricht. Deine Stimme bleibt auf deinem Gerät.',
      ),
      tr(
        'Mitteilungen zu Nachrichten, die du woanders gelesen hast, verschwinden, sobald du die App öffnest oder die nächste ankommt.',
      ),
      tr(
        'Kam eine Mitteilung nicht an? Unter „Einstellungen“ → „Benachrichtigungen“ steht jetzt, was aus ihr wurde und was hilft.',
      ),
      tr('Die Eingabezeile im Chat bleibt unten.'),
    ],
  },
  {
    nr: 22,
    datum: '2026-12-27',
    titel: tr('Google, iCloud und Outlook im Kalender'),
    punkte: [
      tr(
        'Du kannst deine anderen Kalender jetzt hier anzeigen lassen: im Kalender oben auf „＋ Google, iCloud, Outlook …“ tippen. Nur du siehst diese Termine.',
      ),
      tr('Schach gegen den Computer, Hinweise und Analyse starten wieder, auch ohne Netz.'),
    ],
  },
  {
    nr: 21,
    datum: '2026-12-26',
    titel: tr('Masken im Video rutschen seltener weg'),
    punkte: [
      tr(
        'Im Videoschnitt kannst du jetzt ein Modell laden, das sich den Gegenstand einer Maske merkt und ihm genauer folgt – auch bei schnellen Bewegungen und nach kurzem Verdecken. Der Knopf erscheint über der Zeitleiste und unter „Einstellungen“. Gerechnet wird nur auf deinem Gerät.',
      ),
    ],
  },
  {
    nr: 20,
    datum: '2026-12-26',
    titel: tr('Zettel werden besser gefunden'),
    punkte: [
      tr(
        'Quer oder kopfüber fotografierte Zettel richtet die Suche jetzt selbst auf. Und sie verzeiht kleine Lesefehler: „Düsseldorf“ findet auch, was als „Disseldorf“ erkannt wurde. Ältere Fotos und Scans werden in den nächsten Nächten noch einmal gelesen.',
      ),
    ],
  },
  {
    nr: 19,
    datum: '2026-12-26',
    titel: tr('Klingeln wie ein echter Anruf (Android)'),
    punkte: [
      tr(
        'Auf Android gibt es jetzt eine kleine Klingel-App. Mit ihr klingelt dein Telefon bei Anrufen auch, wenn diese App geschlossen ist. Du findest sie in den Einstellungen unter „Anrufe“: erst laden und installieren, dann koppeln.',
      ),
    ],
  },
  {
    nr: 18,
    datum: '2026-12-26',
    titel: tr('Handschrift in Fotos finden'),
    punkte: [
      tr(
        'Die Suche nach Inhalt liest jetzt auch deutsche Handschrift in Fotos, PDFs und Bildern in Word-, Excel- und PowerPoint-Dateien, etwa Einkaufszettel oder Notizen. Gelesen wird auf unserem Server. Ältere Dateien kommen in den nächsten Nächten dran.',
      ),
    ],
  },
  {
    nr: 17,
    datum: '2026-12-25',
    titel: tr('Rauschfilter, Schach gegen den Computer und neue Stimmen'),
    punkte: [
      tr(
        'Rauschfilter in Anrufen: Lüfter, Brummen und andere gleichmäßige Geräusche aus deinem Mikrofon kommen bei den anderen kaum noch an. Gerechnet wird auf deinem Gerät. Im Anruf schaltest du ihn mit 🌬️ um, dauerhaft unter Einstellungen → „Anrufe“.',
      ),
      tr(
        'Schach gegen den Computer startest du jetzt auch über „Spiel starten“. Stärke, Farbe und Hinweise stellst du gleich dort ein.',
      ),
      tr(
        'Älteren Verlauf beantragen: Es genügt, wenn ein Admin des Chats zustimmt. Bisher mussten alle einverstanden sein.',
      ),
      tr(
        'Die „Ersten Schritte“ erscheinen auf jedem Gerät bei jedem Start, bis du „Nicht mehr von allein zeigen“ einschaltest.',
      ),
      tr('Drei neue Stimmen zum Vorlesen: Französisch, Isländisch und britisches Englisch.'),
    ],
  },
  {
    nr: 16,
    datum: '2026-12-25',
    titel: tr('Vorlesen, Schach, Office-Dateien und Suche auf jeder Seite'),
    punkte: [
      tr(
        'Vorlesen: Drück lange auf eine Nachricht und wähle unter ⋯ „Vorlesen“ oder „Ab hier alles vorlesen“. Jede andere Seite liest 🔊 oben vor, ist etwas markiert, nur das. Dein Handy spricht selbst, der Text verlässt es nicht; einmal lädst du dafür eine Stimme.',
      ),
      tr(
        'Schach: gegen andere aus deinen Chats oder allein gegen den Computer. Wer mag, bekommt nach einem eigenen Fehler gezeigt, was besser war. Stimmt ihr beide zu, meldet sich die App auch vor heiklen Zügen. Danach gibt es eine Analyse je Spieler. Ein Admin schaltet das Spiel in der Verwaltung ein.',
      ),
      tr(
        'Word, Excel und PowerPoint: Hat euer Admin den Office-Editor eingeschaltet, öffnest und bearbeitest du solche Dateien direkt in der App, auch mehrere zugleich. Neue legst du im Chat über ＋ oder in einer Sammlung an. Frühere Stände holst du unter ⋯ zurück. In verschlüsselten Chats geht das nicht.',
      ),
      tr(
        'Mit 🔎 oben auf jeder Seite findest du jeden Text darauf, auch in den Einstellungen. Eingeklappte Bereiche mit einem Treffer klappen auf und sind beim nächsten Besuch wieder zu.',
      ),
      tr(
        'Kommen auf deinem Gerät keine Mitteilungen an, steht der Grund jetzt sofort im Hinweis, zusammen mit dem Weg zur Lösung.',
      ),
      tr(
        'Behoben: Kam eine Nachricht, kurz nachdem du den Chat verlassen hattest, blieb die Mitteilung manchmal ganz aus. Jetzt kommt sie nach, solange du die Nachricht nicht gelesen hast.',
      ),
    ],
  },
  {
    nr: 15,
    datum: '2026-12-25',
    titel: tr('Bessere Untertitel und Protokolle'),
    punkte: [
      tr(
        'Untertitel im Anruf erscheinen jetzt schon beim Sprechen, Wort für Wort, und machen viel weniger Fehler. Dafür bietet die App dir im nächsten Anruf eine kleine neue Spracherkennung zum Herunterladen an. Der Ton bleibt auf deinem Gerät.',
      ),
      tr(
        'Protokolle können noch genauer werden: mit Hilfe eures eigenen Servers. Dafür muss jeder im Anruf ausdrücklich zustimmen. Der Server verwirft den Ton sofort. Wer das nicht möchte, wählt „nur auf den Geräten“.',
      ),
      tr(
        'Zum Testen: Ist der Dienst auf eurem Server eingeschaltet, kannst du ein fertiges Protokoll zusammenfassen lassen. Prüfe das Ergebnis, es macht Fehler.',
      ),
    ],
  },
  {
    nr: 14,
    datum: '2026-12-25',
    titel: tr('Untertitel und Protokoll im Anruf'),
    punkte: [
      tr(
        'Im Anruf gibt es jetzt „Untertitel“. Dein Gerät schreibt deine eigene Stimme mit, sobald du es einschaltest, und die anderen lesen mit. Du kannst sie auch darum bitten.',
      ),
      tr(
        'Fremdsprachige Untertitel übersetzt dein Gerät auf Wunsch. Fehlt ein Sprachpaket, bietet die App es zum Herunterladen an.',
      ),
      tr(
        'Ein Protokoll startet erst, wenn alle im Anruf zugestimmt haben. Kommt jemand dazu, ruht es bis zu dessen Zustimmung. Den Entwurf kannst du bearbeiten, bevor du ihn in den Chat stellst.',
      ),
      tr(
        'Die Erkennung macht Fehler, auf Deutsch deutlich mehr als auf Englisch. Lies ein Protokoll deshalb durch, bevor du es teilst.',
      ),
    ],
  },
  {
    nr: 13,
    datum: '2026-12-25',
    titel: tr('Mehr Leute im Anruf und deutlicheres Klingeln'),
    punkte: [
      tr(
        'Bei Anrufen zu zweit und in Gruppen holst du mit „Person hinzufügen“ weitere dazu, auch Leute, die nicht im Chat sind. Sie kommen nur in diesen Anruf und sehen den Chat nicht.',
      ),
      tr('Legt bei mehr als zwei Personen jemand auf, geht das Gespräch für die anderen weiter.'),
      tr(
        'Gruppenanrufe klingeln jetzt wie andere Anrufe. Ist die App zu, kommt die Mitteilung bis zu 45 Sekunden lang immer wieder, und du kannst direkt dort annehmen oder ablehnen.',
      ),
      tr(
        'Klingelton, Lautstärke und Vibration stellst du unter Einstellungen → Anrufe ein, auch mit einem eigenen Ton. Bei geschlossener App gilt der Mitteilungston deines Telefons.',
      ),
    ],
  },
  {
    nr: 12,
    datum: '2026-12-25',
    titel: tr('Fotos von dir bestätigen – direkt im Profil'),
    punkte: [
      tr(
        'Hat dich jemand auf einem Foto zugeordnet oder die App dich erkannt, fragt dich jetzt eine Karte oben in deinem Profil: „Bist du das?“ Eine Zahl am Profil-Symbol weist darauf hin.',
      ),
      tr(
        'Auch bei Fotos, die du im Chat öffnest, tippst du auf 👤 und siehst oder markierst, wer darauf ist.',
      ),
      tr(
        'Einen Passkey hinzufügen, die Schlüssel für verschlüsselte Chats ersetzen oder eine E-Mail-Adresse eintragen geht nur noch mit deinem Passwort.',
      ),
    ],
  },
  {
    nr: 11,
    datum: '2026-12-25',
    titel: tr('Nach Inhalt suchen – jetzt auch im Chat'),
    punkte: [
      tr(
        'Öffne im Chat die Suche 🔍 und tippe auf „Nach Inhalt“: Dann findest du auch, was auf Fotos und Videos zu sehen, in Sprachnachrichten zu hören oder in Dokumenten zu lesen ist, und springst von dort zur Nachricht.',
      ),
      tr(
        'Suchst du nach einem Namen, stehen die Fotos mit dieser Person vorn. Was sie hochgeladen hat, zeigt der neue Filter „Hochgeladen von“.',
      ),
      tr(
        'Hohe Bilder sind im Chat wieder ganz zu sehen; der Hinweis zum Wischen verschwindet nach ein paar Sekunden.',
      ),
    ],
  },
  {
    nr: 10,
    datum: '2026-12-25',
    titel: tr('Die Suche zeigt, wo es passt'),
    punkte: [
      tr('Schon die Vorschaubilder der Dateisuche zeigen mit einem Rahmen, wo etwas passt.'),
      tr(
        'Beim Zeitraum wählst du, welches Datum zählt: Aufnahme, Hochladen oder eines von beiden.',
      ),
      tr('Lange Erklärungen sind eingeklappt. Mit „Mehr“ liest du den ganzen Text.'),
      tr(
        'Hat jemand, dessen Sicherheitsnummer du geprüft hast, einen neuen Schlüssel, fragt die App nach, bevor du weiter verschlüsselt schreibst.',
      ),
    ],
  },
  {
    nr: 9,
    datum: '2026-12-25',
    titel: tr('Mitteilungen, Smileys und mehr Übersicht'),
    punkte: [
      tr(
        'Mitteilungen kommen wieder an, auch wenn du die App neu installiert hast. Sind sie auf einem Gerät aus, sagt es dir die App oben in der Chatliste.',
      ),
      tr('Mit 😊 unter dem Textfeld fügst du Smileys direkt in deine Nachricht ein.'),
      tr(
        'Videos und Sprachnachrichten in Sammlungen laden vollständig, und du kannst darin spulen.',
      ),
      tr('Die Einstellungen sind jetzt einklappbar. Die App merkt sich, was du offen hattest.'),
      tr(
        '„Wo ist diese Datei?“ passt jetzt aufs Handy und zeigt, ob die Datei auf dem Server oder in der Storage Box liegt.',
      ),
      tr('Löschst du eine Datei überall, verschwindet sie sofort aus allen Ansichten.'),
    ],
  },
  {
    nr: 8,
    datum: '2026-12-25',
    titel: tr('Sehen, wo der Treffer steckt'),
    punkte: [
      tr(
        '„Nach Inhalt suchen“ findet jetzt auch kleinere Dinge auf Fotos, zum Beispiel ein rotes T-Shirt im Hintergrund. Ältere Fotos werden dafür in den nächsten Nächten noch einmal erfasst.',
      ),
      tr(
        'Öffnest du ein Bild aus der Suche, zeigt ein Rahmen, wo das Gesuchte ungefähr zu sehen ist. Bei Videos und Aufnahmen springst du zu den passenden Stellen.',
      ),
      tr(
        'Bei PDFs und Dokumenten siehst du die Textstellen. Tippe bei einer PDF darauf, dann öffnet sich die Seite mit dem markierten Wort.',
      ),
    ],
  },
  {
    nr: 7,
    datum: '2026-12-25',
    titel: tr('Bilder schneller finden und ansehen'),
    punkte: [
      tr('In Sammlungen blätterst du jetzt mit einem Wisch durch Bilder und Videos.'),
      tr('Der Foto-Editor zeigt das Bild in jedem Reiter gleich groß.'),
      tr(
        'Suche in einer geöffneten Sammlung: Mit „Nach Inhalt suchen“ findest du auch dort Personen, Orte und was auf Bildern zu sehen ist.',
      ),
      tr(
        'Vermutet die App jemanden auf einem Foto, kannst du über 👤 zustimmen oder widersprechen. Das verbessert die Suche.',
      ),
    ],
  },
  {
    nr: 6,
    datum: '2026-12-24',
    titel: tr('Telefonieren und weiterarbeiten'),
    punkte: [
      tr(
        'Während eines Anrufs kommst du mit „Zur App“ oder der Zurück-Taste in die App. Der Anruf läuft in einer Leiste oben weiter.',
      ),
      tr(
        'Bleibt ein Anruf still, sagt dir die App, ob es an deinem Mikrofon oder an der anderen Seite liegt.',
      ),
      tr(
        'Neue Gruppe oder neuer Chat: Du siehst sofort alle Mitglieder und kannst alle auf einmal auswählen, ohne nach Namen zu suchen.',
      ),
      tr(
        'Ausgaben melden sich mit einer Mitteilung: wenn du einen Anteil trägst, wenn jemand bezahlt hat und wenn eine Zahlung bestätigt wurde.',
      ),
    ],
  },
  {
    nr: 5,
    datum: '2026-12-23',
    titel: tr('Mehr Platz für Gruppen'),
    punkte: [
      tr(
        'Gruppenanrufe mit Video: Tipp in einer Gruppe auf 📞 oder 🎥 – das Bild passt sich deinem Netz an und ruckelt nicht.',
      ),
      tr(
        'Antworten im Strang: Halte Nebengespräche aus dem Hauptverlauf heraus, über „Im Strang antworten“ im Menü einer Nachricht.',
      ),
      tr(
        'Ausleihe: Wer hat den Beamer, die Bierbänke, den Schlüssel? Mit Rückgabedatum und Erinnerung.',
      ),
      tr(
        'Ämter wie Kassenwart oder Schriftführer und abonnierte Kalender (etwa Feiertage oder Schulferien) für Gruppen.',
      ),
      tr(
        'Mit einem Einladungscode trittst du einer weiteren Gemeinschaft bei – mit demselben Konto.',
      ),
      tr(
        'Sprachnachricht als Text ist genauer geworden, und du wählst beim Umwandeln, welches Sprachmodell es macht.',
      ),
    ],
  },
  {
    nr: 4,
    datum: '2026-12-22',
    titel: tr('Hilfe, wenn es klemmt'),
    punkte: [
      tr(
        '„Fehler melden“: Beschreib kurz, was passiert ist, häng auf Wunsch ein Bildschirmfoto an – die Admins bekommen es direkt. Du siehst vorher genau, was mitgeschickt wird.',
      ),
      tr(
        '„Erste Schritte“ führt neue Mitglieder durch Installation, Mitteilungen, Profilbild und E-Mail – mit einer Schritt-für-Schritt-Hilfe fürs iPhone.',
      ),
      tr(
        '„Was ist neu“ – genau das hier: Nach einem Update siehst du kurz, was sich geändert hat.',
      ),
    ],
  },
  {
    nr: 3,
    datum: '2026-12-22',
    titel: tr('Gruppen organisieren'),
    punkte: [
      tr(
        'Aufgaben, Sitzungen mit Protokoll, Dienstpläne und eine Gruppenkasse – alles direkt im Gruppenchat.',
      ),
      tr(
        'Mitfahrgelegenheiten direkt am Termin: „Ich fahre, 3 Plätze frei“ oder „Suche Mitfahrt“.',
      ),
      tr('Dokumente gemeinsam und gleichzeitig bearbeiten.'),
      tr(
        'WhatsApp-Chats importieren: Die Nachrichten landen zeitlich richtig, und jedes Mitglied aus dem alten Chat lässt sich einer Person in der Gruppe zuordnen – auch später noch.',
      ),
    ],
  },
  {
    nr: 2,
    datum: '2026-12-22',
    titel: tr('Deine Dateien gehören dir'),
    punkte: [
      tr(
        'Dateischutz: Du bestimmst, wer deine Fotos und Dateien weitergeben darf, und kannst eine Freigabe zurücknehmen.',
      ),
      tr(
        '„Wo ist diese Datei?“ zeigt dir, in welchen Chats und Sammlungen eine Datei liegt und wer sie sieht.',
      ),
      tr(
        'Auf Wunsch Ende-zu-Ende-Verschlüsselung – freiwillig, je Chat, je Sammlung oder für einzelne Dateien.',
      ),
    ],
  },
  {
    nr: 1,
    datum: '2026-12-22',
    titel: tr('Schneller schreiben und zeigen'),
    punkte: [
      tr(
        'Sprachnachricht als Text: Lass dir Sprachnachrichten als Text anzeigen – umgewandelt direkt auf deinem Gerät.',
      ),
      tr(
        'Unter dem Eingabefeld gibt es jetzt eine Fußleiste mit ＋, Mikrofon, Stickern und GIFs – oben bleiben nur Text und Senden.',
      ),
      tr('Bildschirm teilen im Anruf zu zweit.'),
      tr(
        'Abwesenheit: „Im Urlaub bis …“ steht an deinem Profil, auf Wunsch mit automatischer Antwort.',
      ),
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

const BAND_KEY = 'initiative.neuigkeiten.band';

/** So lange weist das Band oben in der Chatliste auf den neuesten Eintrag hin. */
export const BAND_TAGE = 14;

const TAG_MS = 24 * 60 * 60 * 1000;

/**
 * Der Eintrag für das Band oben in der Chatliste – oder nichts.
 *
 * Gezeigt wird der neueste Eintrag, solange er höchstens {@link BAND_TAGE}
 * alt ist und auf diesem Gerät weder gelesen noch weggetippt wurde. Anders als
 * das Blatt nach einem Update sieht man das Band auch auf einem Gerät, das die
 * neue Fassung zum ersten Mal lädt.
 */
export function bandEintrag(
  liste: readonly Neuigkeit[] = NEUIGKEITEN,
  speicher: Ablage | null = ablage(),
  jetzt: number = Date.now(),
): Neuigkeit | null {
  const neueste = alleNeuigkeiten(liste)[0];
  if (!neueste) return null;
  const weg = Number.parseInt(speicher?.getItem(BAND_KEY) ?? '', 10);
  if (Number.isFinite(weg) && weg >= neueste.nr) return null;
  const [jahr, monat, tag] = neueste.datum.split('-').map((teil) => Number.parseInt(teil, 10));
  if (!jahr || !monat || !tag) return null;
  const alter = jetzt - Date.UTC(jahr, monat - 1, tag);
  return alter <= BAND_TAGE * TAG_MS ? neueste : null;
}

/** Band ausblenden – nach dem Lesen oder per ✕ –, bis ein neuerer Eintrag kommt. */
export function bandAusblenden(nr = NEUESTE_NR, speicher: Ablage | null = ablage()): void {
  speicher?.setItem(BAND_KEY, String(nr));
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
  return new Date(Date.UTC(jahr, monat - 1, tag)).toLocaleDateString(gebiet(), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
