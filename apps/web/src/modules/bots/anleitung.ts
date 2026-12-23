/**
 * „Bots – Anleitung“: der ganze Hilfetext an EINER Stelle.
 *
 * WARUM als Daten statt als JSX: Dieselbe Anleitung steht in der App
 * (`BotsAnleitung.tsx`, erreichbar aus dem Bots-Blatt und unter
 * `/hilfe/bots`) und als `docs/BOTS.md` im Repository. Beide entstehen aus
 * diesem Modul – `anleitungAlsMarkdown()` schreibt die Datei, ein Test
 * (`anleitung.test.ts`) passt auf, dass sie nicht auseinanderlaufen.
 * Neu schreiben: `BOTS_MD_SCHREIBEN=1 pnpm --filter @initiative/web exec vitest run anleitung`.
 *
 * Vorlagen, Platzhalter und Grenzen kommen direkt aus `@initiative/shared`,
 * damit die Anleitung nicht veraltet, wenn sich dort etwas ändert.
 *
 * Im Text gelten zwei Auszeichnungen: `Code` in Backticks und **fett**.
 */
import { BOT_GRENZEN, BOT_VORLAGEN, PLATZHALTER } from '@initiative/shared';

export type AnleitungsBlock =
  | { art: 'absatz'; text: string }
  | { art: 'liste'; punkte: string[]; nummeriert?: boolean }
  | { art: 'tabelle'; kopf: string[]; zeilen: string[][] }
  | { art: 'code'; text: string }
  | { art: 'hinweis'; text: string }
  | { art: 'unter'; titel: string; bloecke: AnleitungsBlock[] };

export interface AnleitungsAbschnitt {
  id: string;
  titel: string;
  bloecke: AnleitungsBlock[];
}

export const ANLEITUNG_TITEL = 'Bots – Anleitung';
export const ANLEITUNG_PFAD = '/hilfe/bots';

const G = BOT_GRENZEN;

const absatz = (text: string): AnleitungsBlock => ({ art: 'absatz', text });
const liste = (...punkte: string[]): AnleitungsBlock => ({ art: 'liste', punkte });
const schritte = (...punkte: string[]): AnleitungsBlock => ({
  art: 'liste',
  punkte,
  nummeriert: true,
});
const hinweis = (text: string): AnleitungsBlock => ({ art: 'hinweis', text });
const code = (text: string): AnleitungsBlock => ({ art: 'code', text });
const tabelle = (kopf: string[], zeilen: string[][]): AnleitungsBlock => ({
  art: 'tabelle',
  kopf,
  zeilen,
});
const unter = (titel: string, ...bloecke: AnleitungsBlock[]): AnleitungsBlock => ({
  art: 'unter',
  titel,
  bloecke,
});

/** Platzhalter, die der Server kennt, im Auswahlmenü aber nicht stehen. */
const WEITERE_PLATZHALTER: { name: string; erklaerung: string }[] = [
  { name: '{monat}', erklaerung: 'aktueller Monat, z. B. 12.2026' },
  { name: '{bot}', erklaerung: 'Name des Bots' },
  { name: '{text}', erklaerung: 'der Text der auslösenden Nachricht' },
  { name: '{arg1} … {arg9}', erklaerung: 'einzelne Wörter nach dem Befehl' },
  { name: '{liste:name}', erklaerung: 'eine bestimmte Anmeldeliste, z. B. {liste:teilnehmer}' },
  {
    name: '{termin.titel} / {termin.beginn}',
    erklaerung: 'bei „Termin angelegt“ und „Termin naht“',
  },
];

export const ANLEITUNG: AnleitungsAbschnitt[] = [
  {
    id: 'zugriff',
    titel: 'Zugriff: Wo finde ich die Bots?',
    bloecke: [
      absatz(
        'Bots gehören immer zu **einem Chat**. Es gibt keine Bots „für die ganze App“ – jede Gruppe und jeder Einzelchat hat seine eigenen.',
      ),
      schritte(
        'Öffne den Chat (unten **Chats**, dann den gewünschten Chat antippen).',
        'Tippe oben auf den **Namen des Chats** (das öffnet die **Chat-Info**).',
        'Scrolle nach unten und tippe auf **🤖 Bots**.',
        'Es öffnet sich die Liste der Bots dieses Chats. Oben steht der Knopf **❓ Anleitung** – er führt zu dieser Seite.',
      ),
      absatz(
        'Schneller: In der Eingabezeile des Chats auf **＋** tippen (dort, wo auch Kamera, Umfrage und Termin stehen) und **🤖 Bots** wählen – das öffnet dasselbe Fenster für diesen Chat.',
      ),
      unter(
        'Wer darf was?',
        tabelle(
          ['Wer', 'Bots sehen', 'Bots anlegen, ändern, pausieren, löschen'],
          [
            ['Mitglied einer Gruppe', 'ja (Name und Status)', 'nein'],
            ['Admin oder Besitzer einer Gruppe', 'ja, mit allen Regeln', 'ja'],
            ['Beide Personen im Einzelchat', 'ja, mit allen Regeln', 'ja'],
          ],
        ),
        absatz(
          'Nur wer verwalten darf, sieht die Regeln, das Protokoll und die geheime Webhook-Adresse. Normale Mitglieder sehen, **dass** es einen Bot gibt – ein Bot liest und schreibt mit, das soll niemandem verborgen bleiben.',
        ),
        absatz(
          'Die Verwaltung der App (Server-Admin) hat in fremden Gruppen **keine** Sonderrechte bei Bots. Wer Bots in einer Gruppe einrichten möchte, bittet einen Admin oder den Besitzer: In der Chat-Info das Mitglied antippen → **⭐ Zum Admin machen**.',
        ),
      ),
      unter(
        'Die Anleitung öffnen',
        liste(
          'Im Bots-Fenster oben auf **❓ Anleitung** tippen.',
          'Oder: unten **Profil** → **❓ Hilfe: Bots**.',
          `Oder direkt die Adresse \`${ANLEITUNG_PFAD}\` aufrufen (z. B. als Lesezeichen).`,
        ),
      ),
    ],
  },
  {
    id: 'begriffe',
    titel: 'Grundbegriffe',
    bloecke: [
      absatz(
        'Ein Bot ist ein kleiner Helfer, der nach festen Regeln im Chat etwas tut. Er läuft auf eurem eigenen Server, führt **keinen fremden Code** aus und kann nur das, was die Bausteine hier anbieten.',
      ),
      tabelle(
        ['Begriff', 'Bedeutung'],
        [
          ['Bot', 'Ein Helfer mit Namen, z. B. „Begrüßung“. Er enthält eine oder mehrere Regeln.'],
          [
            'Regel',
            'Ein Satz der Form **Wenn … / Und … / Dann …**, z. B. „Wenn jemand neu in die Gruppe kommt, sendet der Bot: Willkommen!“',
          ],
          [
            'Auslöser (Wenn …)',
            'Was die Regel startet: eine Uhrzeit, ein Befehl wie `/würfeln`, ein neues Mitglied …',
          ],
          [
            'Bedingung (Und …)',
            'Optionale Einschränkung: nur abends, nur für Admins, nur montags …',
          ],
          [
            'Aktion / Schritt (Dann …)',
            'Was der Bot tut: Nachricht senden, Umfrage anlegen, würfeln, E-Mail schicken …',
          ],
          ['Platzhalter', 'Lücken im Text wie `{name}`, die der Bot beim Senden füllt.'],
          [
            'Wortfilter',
            'Prüft jede Nachricht **vor dem Speichern** und ersetzt, markiert, blendet aus oder blockiert Wörter.',
          ],
          ['Vorlage', 'Ein fertiger Bot zum Anpassen – der schnellste Weg zum ersten Bot.'],
          [
            'Assistent',
            'Die einfache Ansicht: Wenn / Und / Dann als Formular, oben der Satz in Klartext.',
          ],
          [
            'Knoten-Editor',
            'Die Ansicht für Fortgeschrittene: Schritte als Kästchen, die man verbindet und verzweigt.',
          ],
          ['Probelauf', 'Zeigt, was der Bot schreiben würde – **ohne** etwas zu senden.'],
          ['Protokoll', `Die letzten 50 Läufe des Bots mit Ergebnis und Fehlermeldung.`],
        ],
      ),
    ],
  },
  {
    id: 'erster-bot',
    titel: 'Schritt für Schritt: dein erster Bot',
    bloecke: [
      absatz('Beispiel: ein Bot, der neue Mitglieder begrüßt.'),
      schritte(
        'Chat öffnen → oben auf den Chatnamen tippen → **🤖 Bots**.',
        'Auf **＋ Bot hinzufügen** tippen. Es erscheinen die Vorlagen.',
        'Die Vorlage **Begrüßung neuer Mitglieder** antippen.',
        'Oben steht der Name des Bots („Begrüßung“) – du kannst ihn ändern.',
        'Darunter steht die Regel als Satz, z. B. „Wenn jemand neu in die Gruppe kommt sendet der Bot: …“. Ändere den Text im Feld unter **Dann …** nach deinem Geschmack. Platzhalter wie `{name}` darfst du verwenden.',
        'Tippe auf **▶ Probelauf**. Unten erscheint eine Vorschau mit „🤖 Begrüßung“ – so würde die Nachricht aussehen. Es wird **nichts** gesendet.',
        'Tippe auf **Bot anlegen**. Fertig – der Bot ist sofort aktiv.',
      ),
      absatz(
        'Zurück in der Liste kannst du den Bot jederzeit **Bearbeiten**, **Pausieren** / **Fortsetzen**, sein **Protokoll** ansehen oder ihn **Löschen**. Beim Löschen verschwinden Regeln, gemerkte Werte und Protokoll; die Nachrichten des Bots bleiben im Chat.',
      ),
      hinweis(
        'Tipp: Mit **＋ Weitere Regel** bekommt ein Bot mehrere Regeln, z. B. `/würfeln` und `/münze` in einem Bot.',
      ),
    ],
  },
  {
    id: 'vorlagen',
    titel: 'Die Vorlagen',
    bloecke: [
      absatz('Jede Vorlage ist ein fertiger Bot, den du vor dem Anlegen beliebig ändern kannst.'),
      tabelle(
        ['Vorlage', 'Was sie tut'],
        BOT_VORLAGEN.map((v) => [`${v.symbol} ${v.titel}`, v.beschreibung]),
      ),
    ],
  },
  {
    id: 'ausloeser',
    titel: 'Auslöser (Wenn …)',
    bloecke: [
      absatz(
        `Jede Regel hat einen Auslöser; im Knoten-Editor kannst du bis zu ${G.ausloeser} Auslöser an denselben Start hängen (Start lange drücken → **＋ Weiterer Auslöser**). Jeder davon startet die Regel – z. B. „Befehl /stand“ **oder** „Zu einer Uhrzeit“. Höchstens ein Auslöser je Regel darf zeitgesteuert sein. Die Namen stehen so im Auswahlfeld unter **Wenn …**.`,
      ),
      tabelle(
        ['Auslöser', 'Wann die Regel läuft', 'Einstellungen'],
        [
          [
            'Befehl wie /würfeln',
            'Jemand schreibt eine Nachricht, die mit dem Befehl beginnt, z. B. `/würfeln 20`.',
            'Name des Befehls (1–32 Zeichen: Buchstaben, Ziffern, - und _). Groß/klein und Umlaute egal: `/Würfeln` = `/wuerfeln`. Was danach steht, landet in `{args}`.',
          ],
          [
            'Nachricht enthält …',
            'Eine Nachricht passt auf ein Muster.',
            'Muster mit `*` (beliebig viel) und `?` (ein Zeichen); Art: enthält, als ganzes Wort, beginnt mit, genau; Groß/Klein beachten ja/nein.',
          ],
          [
            'Zu einer Uhrzeit',
            'Täglich, wöchentlich (an gewählten Wochentagen), monatlich (an Tag 1–31) oder einmalig (an einem Datum).',
            'Uhrzeit `HH:MM`, Zeitzone (Standard Europe/Berlin).',
          ],
          ['Neues Mitglied', 'Jemand kommt in die Gruppe.', '–'],
          ['Mitglied verlässt', 'Jemand verlässt die Gruppe.', '–'],
          ['Termin angelegt', 'Im Chat wird ein Termin angelegt.', '–'],
          [
            'Termin naht',
            'Eine gewählte Zeit vor Beginn eines Termins.',
            '5 Minuten bis 7 Tage vorher.',
          ],
          ['Umfrage beendet', 'Eine Umfrage im Chat endet.', '–'],
          ['Ausgabe eingetragen', 'Jemand trägt eine Ausgabe ein.', '–'],
          ['Spiel beendet', 'Eine Partie eines Mini-Spiels endet.', '–'],
          [
            'Beitrag fällig',
            'Ein Mitgliedsbeitrag der Kasse wird fällig (einmal je Zeitraum). Werte: `{beitrag.name}`, `{beitrag.zeitraum}`, `{beitrag.betrag}`, `{beitrag.faellig}`.',
            '–',
          ],
          [
            'Beitrag überfällig',
            'Ein Zeitraum ist so viele Tage über der Fälligkeit, wie die Kasse zum Erinnern eingestellt hat (sonst einen Tag), und jemand hat noch nicht bezahlt. `{offene_beitraege}` nennt Namen nur, wenn die Gruppe zeigt, wer bezahlt hat – sonst nur Anzahl und Summe.',
            '–',
          ],
          [
            'Aufgabe angelegt',
            'Jemand legt im Chat eine Aufgabe an. Werte: `{aufgabe.titel}`, `{aufgabe.frist}`, `{aufgabe.zustaendig}`.',
            '–',
          ],
          [
            'Aufgabe erledigt',
            'Eine Aufgabe wird abgehakt. Zusätzlich `{aufgabe.erledigt_von}`.',
            '–',
          ],
          [
            'Aufgabe überfällig',
            'Die Frist einer offenen Aufgabe ist verstrichen (einmal je Frist).',
            '–',
          ],
          [
            'Ausleihe überfällig',
            'Ein ausgeliehener Gegenstand aus dem Inventar ist über sein Rückgabedatum (einmal je Datum). Werte: `{ausleihe.gegenstand}`, `{ausleihe.menge}`, `{ausleihe.bis}`, `{ausleihe.entleiher}`.',
            '–',
          ],
          ['Monatsende', 'Am letzten Tag jedes Monats.', 'Uhrzeit, Zeitzone.'],
          [
            'Geburtstag',
            'An Tagen, an denen ein Mitglied Geburtstag hat (nur wer ihn im Profil eingetragen hat).',
            'Uhrzeit, Zeitzone.',
          ],
          [
            'Webhook (von außen)',
            'Ein anderer Dienst ruft die geheime Webhook-Adresse des Bots auf (siehe Abschnitt „Webhook“).',
            '–',
          ],
          [
            'Spam erkannt',
            'Jemand schreibt sehr viele Nachrichten in kurzer Zeit.',
            '2–100 Nachrichten in 5–600 Sekunden.',
          ],
          [
            'Knopf gedrückt',
            'Jemand tippt auf einen Knopf unter einer Nachricht dieses Bots (siehe „Nachricht mit Knöpfen“).',
            'Beschriftung des Knopfs (leer = jeder Knopf; Groß/klein egal). Die Beschriftung steht in `{knopf}`, die Person in `{name}`.',
          ],
        ],
      ),
      hinweis(
        'Nachrichten von Bots lösen **keine** Befehle oder Nachrichten-Auslöser aus. So können sich zwei Bots nicht gegenseitig endlos antworten.',
      ),
      absatz(
        'Zeitgesteuerte Auslöser (Uhrzeit, Monatsende, Geburtstag) und „Termin naht“ prüft der Server etwa alle 20 Sekunden – die Nachricht kommt also pünktlich, aber nicht auf die Sekunde.',
      ),
    ],
  },
  {
    id: 'bedingungen',
    titel: 'Bedingungen (Und …)',
    bloecke: [
      absatz(
        `Bedingungen sind freiwillig. Eine Regel läuft nur, wenn **alle** ihre Bedingungen zutreffen. Höchstens ${G.bedingungen} je Regel.`,
      ),
      tabelle(
        ['Bedingung', 'Bedeutung'],
        [
          [
            'Nachricht enthält …',
            'Der Text der Nachricht (oder der Antwort nach „Fragen und warten“) passt auf ein Muster.',
          ],
          [
            'nur wenn Admin',
            'Die auslösende Person ist Admin – oder umgekehrt ausdrücklich **kein** Admin.',
          ],
          [
            'nur zu bestimmten Uhrzeiten',
            'Zwischen „von“ und „bis“. Über Mitternacht geht auch (z. B. 22:00 bis 07:00).',
          ],
          ['nur an bestimmten Tagen', 'Nur an den gewählten Wochentagen.'],
          [
            'nur wenn Wert gleich …',
            'Eine gemerkte Variable hat einen bestimmten Wert (für den Chat oder für die Person).',
          ],
          [
            'nur mit Wahrscheinlichkeit …',
            'Läuft nur mit der angegebenen Wahrscheinlichkeit (0–100 %), z. B. für gelegentliche Sprüche.',
          ],
          [
            'Zähler je Zeitraum (≥ / ≤ n)',
            'Prüft, wie oft der Schritt „Zähler je Zeitraum“ mit diesem Namen in der aktuellen Stunde, am Tag, in der Woche oder im Monat gezählt hat – mindestens, höchstens oder genau n-mal (für den Chat oder je Person).',
          ],
          [
            'Wert vergleichen',
            'Vergleicht den Nachrichtentext, den Text nach dem Befehl, ein einzelnes Argument, eine Variable, die Antwort aus „Fragen und warten“ oder einen eigenen Text mit Platzhaltern – siehe Tabelle unten.',
          ],
        ],
      ),
      unter(
        'Vergleiche bei „Wert vergleichen“',
        tabelle(
          ['Vergleich', 'Trifft zu, wenn …'],
          [
            ['gleich / ungleich', 'der Wert genau so lautet (bzw. nicht).'],
            ['enthält / enthält nicht', 'der Vergleichswert irgendwo vorkommt (bzw. nicht).'],
            ['beginnt mit / endet mit', 'der Wert so anfängt bzw. aufhört.'],
            ['ist leer / ist nicht leer', 'nichts (bzw. etwas) drinsteht.'],
            ['ist eine Zahl', 'der Wert eine Zahl ist, z. B. `3`, `-2,5`, `1.75`.'],
            [
              'grösser / kleiner / grösser oder gleich / kleiner oder gleich',
              'beide Seiten Zahlen sind und der Vergleich stimmt.',
            ],
            ['zwischen', 'die Zahl zwischen „von“ und „bis“ liegt (beide eingeschlossen).'],
            ['passt auf das Muster', 'der ganze Wert auf ein Muster mit `*` und `?` passt.'],
          ],
        ),
        absatz(
          'Gross- und Kleinschreibung zählt nur, wenn **Gross-/Kleinschreibung beachten** an ist; Leerzeichen vorn und hinten werden ignoriert. Im Vergleichswert gehen Platzhalter, z. B. `{wert:limit}`. Im Knoten-Editor lässt sich jede Bedingung mit **Umdrehen (NICHT)** umkehren.',
        ),
      ),
    ],
  },
  {
    id: 'aktionen',
    titel: 'Aktionen (Dann …)',
    bloecke: [
      absatz(
        `Die Schritte laufen von oben nach unten. Höchstens ${G.aktionen} Schritte je Regel; mit den Pfeilen änderst du die Reihenfolge.`,
      ),
      tabelle(
        ['Aktion', 'Was passiert'],
        [
          [
            'Nachricht senden',
            'Der Bot schreibt eine neue Nachricht in den Chat (bis 2000 Zeichen, mit Platzhaltern).',
          ],
          ['Antworten', 'Wie „Nachricht senden“, aber als Antwort auf die auslösende Nachricht.'],
          ['Reagieren', 'Der Bot setzt ein Emoji unter die auslösende Nachricht.'],
          [
            'Umfrage anlegen',
            'Frage mit 2–10 Antworten, auf Wunsch mit Mehrfachauswahl und Ende nach 1 Stunde bis 30 Tagen.',
          ],
          ['Termin anlegen', 'Ein Termin in 0–365 Tagen zu einer Uhrzeit, 5–1440 Minuten lang.'],
          ['Später erinnern', 'Schickt den Text nach 1 Minute bis 1 Jahr.'],
          [
            'Fragen und auf Antwort warten',
            'Der Bot stellt eine Frage und wartet (10 Sekunden bis 1 Tag) auf die Antwort **derselben Person**. Die Antwort steht danach als `{wert:variable}` bereit.',
          ],
          [
            'Wert merken',
            'Speichert einen Text unter einem Namen – für den ganzen Chat oder nur für die Person.',
          ],
          ['Zählen', 'Zählt eine Zahl hoch oder herunter. Der neue Stand steht in `{ergebnis}`.'],
          [
            'Anmeldeliste',
            'Person eintragen, austragen, Liste zeigen oder leeren. Danach gibt es `{liste}` und `{anzahl}`.',
          ],
          ['Würfeln', 'Würfel mit 2–1000 Seiten; das Ergebnis steht in `{ergebnis}`.'],
          [
            'Zufallsauswahl',
            'Wählt eine der Möglichkeiten – oder, wenn keine eingetragen ist, ein zufälliges Mitglied.',
          ],
          [
            'Ausgaben zusammenfassen',
            'Fasst die Ausgaben des Monats zusammen (`{summe}`, `{anzahl}`).',
          ],
          ['Nachricht markieren', 'Kennzeichnet die auslösende Nachricht (z. B. „bitte prüfen“).'],
          ['Nachricht ausblenden', 'Blendet die auslösende Nachricht aus.'],
          [
            'Langsamer Modus',
            'Für 1–1440 Minuten darf jede Person nur alle 5–3600 Sekunden schreiben. Gut gegen Spam.',
          ],
          [
            'E-Mail senden',
            'Schickt eine E-Mail an Mitglieder des Chats (siehe Abschnitt „E-Mails durch Bots“).',
          ],
          [
            'Webhook aufrufen',
            'Schickt eine Meldung an einen anderen Dienst – nur an Adressen, die der Betreiber freigegeben hat.',
          ],
          [
            'Verzögerung (später weiter)',
            'Wartet 10 Sekunden bis 30 Tage, dann laufen die folgenden Schritte – mit denselben Angaben wie beim Auslösen (Person, Text, Argumente). Im Probelauf wird nicht gewartet.',
          ],
          [
            'Bedingung als Kästchen',
            'Nur im Knoten-Editor: prüft eine Bedingung mitten im Ablauf und geht je nach Ergebnis über **ja** oder **nein** weiter.',
          ],
          [
            'Nachricht mit Knöpfen',
            `Der Bot schreibt eine Nachricht mit 2–${G.knoepfe} Knöpfen darunter (je bis ${G.knopfText} Zeichen). Ein Tipp startet Regeln mit dem Auslöser **Knopf gedrückt** und beantwortet ein offenes „Fragen und auf Antwort warten“ derselben Person. Mit **nur einmal je Person** zählt nur der erste Tipp.`,
          ],
          [
            'Rechnen',
            'Rechnet mit zwei Werten: + − × ÷, Rest (%), runden (0–6 Stellen), Minimum, Maximum, Betrag. Werte dürfen Zahlen (Komma oder Punkt), Variablen oder Platzhalter wie `{wert:punkte}` sein; ein leerer Wert zählt als 0. Ergebnis in `{ergebnis}` und auf Wunsch in einer Variable. Teilen durch 0 bricht mit klarer Fehlermeldung ab.',
          ],
          [
            'Text bearbeiten',
            'Teilen (an einem Trennzeichen, ergibt eine Liste), ersetzen, Länge, GROSS, klein, Wortanfang groß, Leerzeichen am Rand weg, Teilstück (von/bis), Zahl herausziehen, anhängen (an eine Variable, mit Trennzeichen). Ergebnis in `{ergebnis}` und auf Wunsch in einer Variable.',
          ],
          [
            'Zähler je Zeitraum',
            'Zählt um 1 hoch – getrennt nach Stunde, Tag, Woche oder Monat (für den Chat oder je Person). Mit dem neuen Zeitraum beginnt er wieder bei 0. Stand in `{ergebnis}`; prüfen mit der Bedingung „Zähler je Zeitraum (≥ / ≤ n)“.',
          ],
          [
            'Daten abrufen',
            'Holt eine Adresse per GET – nur von Hosts, die der Betreiber freigegeben hat. Platzhalter in der Adresse werden kodiert eingesetzt. Aus JSON wird ein Feld wie `a.b[0].c` übernommen, sonst der Text (höchstens 2000 Zeichen). Der HTTP-Status steht in `{ergebnis}`. 5 Sekunden, höchstens 256 KB.',
          ],
          [
            'Zufallsweiche',
            `Nur im Knoten-Editor: geht zufällig über einen von 2–${G.weichen} Ausgängen weiter; jeder Ausgang hat ein Gewicht (z. B. 3 : 1 = 75 % : 25 %).`,
          ],
          [
            'Für jeden Eintrag',
            `Geht eine Anmeldeliste, eine Variable (Liste, z. B. aus „Daten abrufen“ oder „Text bearbeiten → teilen“, oder Text mit Trennzeichen) oder alle Mitglieder durch – höchstens ${G.durchgaenge} Einträge. Für jeden laufen die Kästchen am Ausgang **je Eintrag** oder ein Teilablauf; danach geht es über **fertig** weiter. Eintrag in \`{eintrag}\` (bei Mitgliedern \`{eintrag.name}\`), Nummer in \`{nr}\`, Anzahl in \`{anzahl}\`.`,
          ],
          [
            'Teilablauf ausführen',
            `Führt einen benannten Teilablauf des Bots aus und macht danach weiter. Teilabläufe dürfen andere aufrufen, höchstens ${G.teilTiefe} Ebenen tief und nie sich selbst (auch nicht über Umwege).`,
          ],
        ],
      ),
      absatz(
        '**Wert merken** kann auf Wunsch **ablaufen** (nach Minuten, Stunden oder Tagen) – danach ist der Wert wieder leer. Als Bereich gibt es neben **Chat** und **Person** auch **nur in diesem Lauf**: Solche Werte werden nicht gespeichert und sind ideal für Zwischenergebnisse.',
      ),
    ],
  },
  {
    id: 'teilablaeufe',
    titel: 'Teilabläufe',
    bloecke: [
      absatz(
        `Ein Teilablauf ist ein benannter Ablauf ohne Auslöser, den mehrere Regeln benutzen können – z. B. „Punkte vergeben“. Du legst ihn in den Bot-Einstellungen unter **Teilabläufe** an (höchstens ${G.teilablaeufe} je Bot) und baust ihn im Knoten-Editor wie eine Regel.`,
      ),
      liste(
        'Aufrufen: Schritt **Teilablauf ausführen** oder bei **Für jeden Eintrag** als Rumpf wählen.',
        'Der Teilablauf sieht dieselben Platzhalter und Werte wie der Aufrufer; was er merkt oder rechnet, ist danach auch beim Aufrufer da.',
        'Kein Warten und keine Verzögerung in Teilabläufen. Schritte und Nachrichten zählen zum Budget des Laufs, der ihn aufruft.',
        `Teilabläufe dürfen einander aufrufen – höchstens ${G.teilTiefe} Ebenen tief. Kreise (A ruft B, B ruft A) lehnt die Prüfung beim Speichern ab.`,
      ),
    ],
  },
  {
    id: 'export',
    titel: 'Export und Import als Datei',
    bloecke: [
      schritte(
        'In der Bot-Liste beim Bot **Als Datei exportieren** tippen – es entsteht `Name.bot.json`.',
        'Im Ziel-Chat (oder in einer anderen Installation) **Bot aus Datei importieren** wählen und die Datei aussuchen.',
        'Die Vorschau zeigt Name, Regeln und Fehler. Ziel-Chat wählen → **Importieren**. Der Bot entsteht neu und aktiv.',
      ),
      liste(
        'In der Datei stehen Name, Regeln, Teilabläufe und Wortfilter (Format `initiative-bot`, Version 1) – **keine** gemerkten Werte, Listen, Protokolle und **kein** Webhook-Geheimnis.',
        'Beim Import wird genauso streng geprüft wie beim Anlegen; „Daten abrufen“ und Webhooks gehen nur, wenn die Adressen in dieser Installation freigegeben sind.',
        'Du kannst nur in Chats importieren, in denen du Bots verwalten darfst. Dateien bis 512 KB.',
      ),
    ],
  },
  {
    id: 'platzhalter',
    titel: 'Platzhalter',
    bloecke: [
      absatz(
        'Platzhalter stehen in geschweiften Klammern und werden beim Senden ersetzt. Unbekannte Platzhalter bleiben einfach stehen – so merkst du Tippfehler im Probelauf.',
      ),
      tabelle(
        ['Platzhalter', 'Wird ersetzt durch'],
        [...PLATZHALTER, ...WEITERE_PLATZHALTER].map((p) => [`\`${p.name}\``, p.erklaerung]),
      ),
      absatz(
        'Beispiel: `Hallo {name}, heute ist {wochentag}. {zufall:Viel Spaß!|Schön, dass du da bist!}` ergibt etwa „Hallo Anna, heute ist Montag. Schön, dass du da bist!“.',
      ),
    ],
  },
  {
    id: 'wortfilter',
    titel: 'Wortfilter und Schimpfwörter',
    bloecke: [
      absatz(
        'Den Wortfilter findest du im Bot-Editor ganz unten unter **Wortfilter** (aufklappen). Er greift, **bevor** eine Nachricht gespeichert wird: Ersetzte Wörter stehen nie im Verlauf, blockierte Nachrichten werden gar nicht erst gesendet.',
      ),
      tabelle(
        ['Wirkung', 'Was passiert'],
        [
          ['ersetzen', 'Das Wort wird durch Sternchen (`*****`) oder ein Ersatzwort ersetzt.'],
          ['markieren', 'Die Nachricht wird gesendet, aber an der Blase gekennzeichnet.'],
          [
            'ausblenden',
            'Die Nachricht kommt an, ihr Text wird durch „🚫 Vom Bot-Filter … ausgeblendet.“ ersetzt.',
          ],
          ['blockieren', 'Die Nachricht wird nicht gesendet; der Absender bekommt einen Hinweis.'],
        ],
      ),
      liste(
        '**Eingebaute Schimpfwortliste (Deutsch/Englisch):** Haken setzen und wählen, was mit Treffern passiert.',
        `**Eigene Wörter:** mit **＋ Wort hinzufügen** (bis zu ${G.wortfilter} Einträge). Je Eintrag: Wirkung, Ersatzwort, „nur ganze Wörter“ und „Groß/Klein beachten“. \`*\` und \`?\` funktionieren als Platzhalter, z. B. \`doof*\`.`,
        '**Probetext:** Gib einen Satz ein und sieh sofort, was der Filter daraus machen würde.',
        'Treffen mehrere Einträge, gilt die stärkste Wirkung (blockieren vor ausblenden vor markieren vor ersetzen).',
        'Gefilterte Nachrichten zeigen an der Blase „bearbeitet durch Bot-Filter“.',
      ),
    ],
  },
  {
    id: 'knoten',
    titel: 'Der Knoten-Editor (für Fortgeschrittene)',
    bloecke: [
      absatz(
        'Jede Regel lässt sich in zwei Ansichten bearbeiten: **Assistent** und **Knoten-Editor** (Umschalter oben in der Regel). Beide bearbeiten dieselbe Regel, solange sie eine einfache Kette ist.',
      ),
      liste(
        'Oben steht der Auslöser (⚡), darunter Bedingungen (farbig, abgeschrägte Ecken) und Schritte als **Kästchen**.',
        '**Antippen** wählt ein Kästchen. **Lange drücken** (am Computer: **Doppelklick**, mit der Tastatur **Enter**) öffnet seine Felder zum Bearbeiten – dort lässt sich auch die **Art des Kästchens** ändern.',
        '**＋** legt ein leeres Kästchen an – direkt hinter dem gewählten und schon verbunden. Die Art (Bedingung oder Schritt) wählst du danach. Alternativ: **Kästchen nach Art …** wählt die Art gleich mit.',
        'Verbinden: vom Punkt an der Unterkante eines Kästchens eine Linie zu einem anderen Kästchen ziehen. Jeder Ausgang darf zu **mehreren** Kästchen führen, jedes Kästchen **mehrere Eingänge** haben.',
        'Eine Bedingung hat zwei Ausgänge: **ja** (links) und **nein** (rechts). Ohne „nein“-Linie endet dieser Weg einfach.',
        'Eine Linie antippen und **Verbindung löschen** trennt sie wieder.',
        '**↶ / ↷** = Rückgängig / Wiederholen (auch Strg+Z / Strg+Y), **Anordnen** sortiert alles von oben nach unten, **− / ＋** zoomen, **Einpassen** zeigt alles, **Vollbild** gibt mehr Platz. Auf dem Handy geht Zoomen auch mit zwei Fingern.',
        'Unter der Fläche steht **So läuft die Regel** in Klartext und **Kästchen als Liste (Tastatur)** – dort lässt sich alles auch ohne Ziehen bearbeiten.',
        'Beim Probelauf wird der Weg, den der Bot gegangen ist, auf der Fläche hervorgehoben.',
      ),
      unter(
        'So läuft ein Ablauf mit Verbindungen',
        liste(
          '**Parallel:** Gehen vom Auslöser (oder einem Schritt) mehrere Linien aus, laufen alle Wege.',
          '**Seriell:** Hängt eine Bedingung hinter einer anderen (an deren „ja“), wird die zweite erst geprüft, wenn die erste zutrifft.',
          '**Zusammenfluss:** Kommen bei einem Kästchen mehrere Linien an, zeigt es **UND** oder **ODER**. **UND** (Standard, „alle“) läuft nur, wenn in diesem Lauf **alle** Wege angekommen sind – ein Weg, dessen Bedingung „nein“ ergab oder der gar nicht erreicht wurde, zählt als nicht angekommen. **ODER** („mindestens eine“) läuft einmal, sobald ein Weg ankommt. Umschalten in den Feldern des Kästchens unter **Zusammenfluss**.',
          '**Warten und Verzögerung** beenden ihren Weg für diesen Lauf; was dahinter hängt, läuft später in einem neuen Lauf. Darum darf ein **UND**-Zusammenfluss nur Eingänge haben, die alle hinter **demselben** Warten (bzw. alle direkt hinter dem Auslöser) liegen – sonst zeigt der Editor einen Fehler; dann auf **mindestens eine** stellen.',
          `Jedes Kästchen läuft je Lauf höchstens einmal; die Grenzen (${G.aktionen} Kästchen je Regel, 30 Schritte und 5 Nachrichten je Lauf, 15 Sekunden) gelten auch mit vielen Verbindungen.`,
        ),
      ),
      hinweis(
        'Kreise sind nur erlaubt, wenn sie an einem **Fragen und auf Antwort warten** anhalten (z. B. „Bitte gib eine Zahl ein“ → falsche Eingabe → noch einmal fragen). Ein Kreis ohne Warten wäre eine Endlosschleife – der Bot lässt sich dann nicht speichern.',
      ),
      absatz(
        'Sobald eine Regel verzweigt ist (Bedingung mitten im Ablauf, mehrere Wege, Zusammenfluss), kann sie nur noch im Knoten-Editor bearbeitet werden; der Assistent ist dann ausgegraut. Ältere Regeln mit „Verzweigen“ werden beim Öffnen automatisch umgewandelt und laufen unverändert weiter.',
      ),
    ],
  },
  {
    id: 'webhook',
    titel: 'Webhook: Meldungen von außen',
    bloecke: [
      absatz(
        'Mit einem Webhook kann ein anderes Programm (ein Server-Skript, ein Smart-Home, ein Spielstand-Dienst) eine Nachricht in den Chat schicken.',
      ),
      schritte(
        'Bot anlegen oder bearbeiten und einer Regel den Auslöser **Webhook (von außen)** geben, z. B. mit der Aktion „Nachricht senden“ und dem Text `📣 {webhook.titel}: {webhook.text}`.',
        'Bot speichern. Danach erscheint im Editor der Kasten **Webhook-Adresse**.',
        'Mit **Kopieren** die geheime Adresse übernehmen und im anderen Programm eintragen.',
        'Das andere Programm schickt per `POST` ein JSON-Objekt an die Adresse. Jedes Feld steht im Text als `{webhook.feldname}` bereit, verschachtelte Felder mit Punkt: `{webhook.spiel.stand}`.',
      ),
      absatz('Ausprobieren im Terminal (die Adresse durch deine kopierte ersetzen):'),
      code(
        `curl -X POST 'HIER-DIE-KOPIERTE-WEBHOOK-ADRESSE' \\
  -H 'Content-Type: application/json' \\
  --data '{"titel":"Server","text":"ist wieder erreichbar"}'`,
      ),
      absatz(
        'Antwort bei Erfolg: `{"ausgefuehrt":1}` – die Zahl der Regeln, die gelaufen sind. Im Chat erscheint „📣 Server: ist wieder erreichbar“.',
      ),
      tabelle(
        ['Antwort', 'Bedeutung'],
        [
          ['202 `{"ausgefuehrt":1}`', 'Angekommen, so viele Regeln sind gelaufen.'],
          ['404 Unbekannter Webhook', 'Adresse falsch oder neu erzeugt.'],
          ['409 Der Bot ist pausiert', 'Bot in der Liste **Fortsetzen**.'],
          ['400', 'Kein JSON-Objekt oder größer als 16 KB.'],
          ['429', 'Mehr als 30 Aufrufe pro Minute für diesen Bot.'],
        ],
      ),
      hinweis(
        'Wer die Adresse kennt, kann in den Chat schreiben. Gib sie nur dem Dienst, der sie braucht. Ist sie in falsche Hände geraten: **Neu erzeugen** – die alte Adresse funktioniert dann sofort nicht mehr.',
      ),
      unter(
        'Umgekehrt: „Webhook aufrufen“',
        absatz(
          'Die Aktion **Webhook aufrufen** schickt eine Meldung **vom** Bot an einen anderen Dienst (z. B. ntfy oder Slack). Gesendet wird ein JSON wie `{"bot":"Name","chat":"…","text":"…"}`. Das klappt nur mit Adressen, deren Server der Betreiber in `BOT_HTTP_FREIGABE` eingetragen hat (siehe „Für Betreiber“). Interne Adressen im eigenen Netz sind immer gesperrt. Der Rückgabe-Code steht danach in `{ergebnis}`.',
        ),
      ),
    ],
  },
  {
    id: 'email',
    titel: 'E-Mails durch Bots',
    bloecke: [
      absatz(
        'Die Aktion **E-Mail senden** schickt Betreff und Text (mit Platzhaltern) per E-Mail. Empfänger wählst du aus: **die Person, die ausgelöst hat**, **alle Mitglieder** oder **ausgewählte Mitglieder** (bis 50).',
      ),
      liste(
        'Mails gehen **nur an Mitglieder des Chats** mit **bestätigter** E-Mail-Adresse – nie an frei eingetippte Adressen.',
        'Jeder kann Bot-Mails für sich abschalten: **Profil → Einstellungen → E-Mail-Adresse → E-Mails von Bots** (oder in der Karte „E-Mails“ → **Mails von Bots**).',
        'Höchstens 10 Bot-Mails je Bot und Tag und höchstens 3 Bot-Mails je Empfänger und Tag (über alle Bots).',
        'Wer den Chat verlässt, bekommt ab sofort keine Bot-Mails mehr aus diesem Chat.',
        'Im Probelauf wird nichts verschickt; er zeigt nur, an wie viele Personen die Mail ginge.',
        'Damit überhaupt Mails rausgehen, muss auf dem Server der Mailversand eingerichtet sein (z. B. Brevo).',
      ),
    ],
  },
  {
    id: 'kennzeichnung',
    titel: 'Bot-Kennzeichnung und eigene Einstellungen',
    bloecke: [
      absatz(
        'Jede Nachricht eines Bots ist mit **🤖 Bot: Name** gekennzeichnet, damit niemand Bot und Mensch verwechselt.',
      ),
      tabelle(
        ['Einstellung', 'Wo', 'Wirkung'],
        [
          [
            'Bot-Nachrichten kennzeichnen',
            'Profil → Einstellungen → Darstellung',
            'Blendet „🤖 Bot: Name“ nur für **dich** aus oder ein. Die anderen sehen weiter die Kennzeichnung.',
          ],
          [
            'E-Mails von Bots',
            'Profil → Einstellungen → E-Mail-Adresse',
            'Erlaubt oder verbietet Bots, dir E-Mails zu schicken.',
          ],
          [
            'Geburtstag',
            'Profil → Geburtstag',
            'Nur wer hier etwas einträgt, bekommt Glückwünsche vom Geburtstags-Bot.',
          ],
        ],
      ),
    ],
  },
  {
    id: 'grenzen',
    titel: 'Grenzen und Schutz',
    bloecke: [
      tabelle(
        ['Grenze', 'Wert'],
        [
          ['Bots je Chat', String(G.botsJeChat)],
          ['Regeln je Bot', String(G.regeln)],
          ['Kästchen je Regel (Schritte und Bedingungen)', String(G.aktionen)],
          ['Verbindungen je Regel (Knoten-Editor)', String(G.kanten)],
          ['Verzögerung', '10 Sekunden bis 30 Tage'],
          ['Bedingungen je Regel', String(G.bedingungen)],
          ['Einträge im Wortfilter', String(G.wortfilter)],
          ['Länge eines Textes', `${G.text} Zeichen`],
          ['Länge eines Musters', `${G.muster} Zeichen`],
          ['Name eines Bots', `${G.name} Zeichen`],
          [
            'Schritte je Lauf (alle Kästchen, auch in Schleifen und Teilabläufen)',
            String(G.operationen),
          ],
          ['Einträge bei „Für jeden Eintrag“', String(G.durchgaenge)],
          ['Auslöser je Regel', String(G.ausloeser)],
          ['Teilabläufe je Bot / Tiefe', `${G.teilablaeufe} / ${G.teilTiefe}`],
          ['Knöpfe je Nachricht', `2–${G.knoepfe}, je ${G.knopfText} Zeichen`],
          ['Ausgänge einer Zufallsweiche', `2–${G.weichen}`],
          ['Daten abrufen, Webhooks, Termine, Erinnerungen, Mails je Lauf', '10 zusammen'],
          ['Daten abrufen', '5 Sekunden, 256 KB, nur freigegebene Hosts'],
          ['Knopf-Tipps je Person und Minute', '30'],
          ['Nachrichten je Lauf', '5'],
          ['Nachrichten je Bot und Minute', '20'],
          ['Laufzeit je Lauf', '15 Sekunden'],
          ['Webhook-Aufrufe je Bot und Minute', '30'],
          ['Probeläufe je Person und Minute', '30'],
          ['Bot-Mails', '10 je Bot und Tag, 3 je Empfänger und Tag'],
        ],
      ),
      liste(
        '**Fehler:** Scheitert eine Regel, wird alles, was sie in diesem Lauf getan hätte, zurückgenommen und der Fehler im **Protokoll** vermerkt. Nach **5 Fehlern in Folge** pausiert sich der Bot selbst; der Grund steht rot in der Liste. Nach dem Beheben auf **Fortsetzen** tippen – das setzt den Fehlerzähler zurück.',
        '**Keine Kettenreaktion:** Bot-Nachrichten lösen keine Befehle und keine Nachrichten-Auslöser aus.',
        '**Keine Endlosschleifen:** Kreise im Knoten-Editor müssen an „Fragen und auf Antwort warten“ anhalten.',
        `**Schleifen ohne Spam:** Auch in „Für jeden Eintrag“ bleibt es bei 5 Nachrichten je Lauf und ${G.operationen} Schritten insgesamt. Im Rumpf einer Schleife gibt es kein Warten und keine Verzögerung. Wer für jeden Eintrag etwas ausgeben will, sammelt mit **Text bearbeiten → anhängen** in einer Variable (Bereich „nur in diesem Lauf“) und sendet nach **fertig** eine einzige Nachricht.`,
        '**Rechte des Erstellers:** Ein Bot schreibt nur, solange die Person, die ihn angelegt hat, im Chat schreiben dürfte (noch Mitglied, nicht durch „Nur Admins senden“ oder eine Sperre gehindert).',
        '**Keine regulären Ausdrücke:** Muster kennen nur `*` und `?`. Das ist Absicht – so kann kein Muster den Server lahmlegen.',
      ),
    ],
  },
  {
    id: 'rezepte',
    titel: 'Rezepte zum Nachbauen',
    bloecke: [
      absatz(
        'Jedes Rezept: Bot hinzufügen → Vorlage wählen (oder „Eigener Bot“) → so einstellen → Probelauf → Bot anlegen.',
      ),
      unter(
        '1. Begrüßung neuer Mitglieder',
        liste(
          'Vorlage: **Begrüßung neuer Mitglieder**.',
          'Wenn: **Neues Mitglied**.',
          'Dann: **Nachricht senden** – `👋 Willkommen in {chat}, {name}! Bitte lies kurz die Regeln in der Gruppenbeschreibung.`',
        ),
      ),
      unter(
        '2. Wöchentliche Trainings-Umfrage',
        liste(
          'Vorlage: **Wiederkehrende Nachricht** oder **Abstimmung mit Ergebnis**.',
          'Wenn: **Zu einer Uhrzeit** → wöchentlich, Montag, `18:00`.',
          'Dann: **Umfrage anlegen** – Frage `Wer ist am Donnerstag beim Training?`, Antworten `Ja`, `Nein`, `Vielleicht`, endet nach 48 Stunden.',
          'Zweite Regel: Wenn **Umfrage beendet** → Nachricht `📊 {umfrage.frage} – {umfrage.ergebnis}`.',
        ),
      ),
      unter(
        '3. Geburtstagsgrüße',
        liste(
          'Vorlage: **Geburtstage** (nur diese eine Regel).',
          'Wenn: **Geburtstag**, `09:00`.',
          'Dann: **Nachricht senden** – `🎉 Alles Gute zum Geburtstag, {geburtstagskinder}!`',
          'Wichtig: Jedes Mitglied trägt seinen Geburtstag selbst unter **Profil → Geburtstag** ein. Wer nichts einträgt, bekommt keine Glückwünsche.',
        ),
      ),
      unter(
        '4. Terminerinnerung',
        liste(
          'Vorlage: **Terminerinnerung** (zwei Regeln: neuer Termin und „Termin naht“).',
          'Wenn: **Termin naht**, 60 Minuten vorher.',
          'Gemeint sind Termine, die **in diesem Chat** angelegt wurden – private Kalender sieht der Bot nie.',
          'Dann: **Nachricht senden** – `⏰ In einer Stunde: {termin.titel} ({termin.beginn})`.',
        ),
      ),
      unter(
        '5. /würfeln und /wer-zahlt',
        liste(
          'Vorlage: **Würfeln, Wer zahlt?, Essen**.',
          'Regel 1 – Wenn: **Befehl** `würfeln` → Dann: **Würfeln**, 6 Seiten, Text `🎲 {name} würfelt eine {ergebnis}.`',
          'Regel 2 – Wenn: **Befehl** `wer-zahlt` → Dann: **Zufallsauswahl** ohne Möglichkeiten (= zufälliges Mitglied), Text `💸 Heute zahlt {ergebnis}!`',
          'Probelauf: ins Feld „Probenachricht“ `/würfeln` tippen und **▶ Probelauf**.',
        ),
      ),
      unter(
        '6. Schimpfwortfilter und Spam-Bremse',
        liste(
          'Vorlage: **Moderation**.',
          'Unten **Wortfilter** aufklappen → **Eingebaute Schimpfwortliste** an, Wirkung „ersetzen“.',
          'Eigene Wörter mit **＋ Wort hinzufügen**, z. B. `Spoiler*` mit Wirkung „ausblenden“.',
          'Regel: Wenn **Spam erkannt** (6 Nachrichten in 15 Sekunden) → **Langsamer Modus** 30 Sekunden für 10 Minuten → **Nachricht senden** `🐢 Kurz durchatmen – für 10 Minuten nur eine Nachricht alle 30 Sekunden.`',
        ),
      ),
      unter(
        '7. Monatsabrechnung',
        liste(
          'Vorlage: **Ausgaben am Monatsende**.',
          'Wenn: **Monatsende**, `20:00`.',
          'Dann: **Ausgaben zusammenfassen** – zeigt, wer im Monat wie viel bezahlt hat (Summe in `{summe}`).',
        ),
      ),
      unter(
        '8. Benachrichtigung per Webhook',
        liste(
          'Vorlage: **Benachrichtigung von außen**.',
          'Wenn: **Webhook (von außen)**.',
          'Dann: **Nachricht senden** – `📣 {webhook.titel}: {webhook.text}`.',
          'Speichern, Adresse kopieren und z. B. am Ende eines Sicherungs-Skripts aufrufen (siehe Abschnitt „Webhook“).',
        ),
      ),
      unter(
        '9. Anmeldeliste mit /dabei',
        liste(
          'Vorlage: **Anmeldeliste**.',
          'Regel 1 – Befehl `dabei` → **Anmeldeliste** „eintragen“ → **Antworten** `✅ {name} ist dabei ({anzahl} insgesamt).`',
          'Regel 2 – Befehl `raus` → **Anmeldeliste** „austragen“.',
          'Regel 3 – Befehl `liste` → **Anmeldeliste** „zeigen“ → **Nachricht senden** `📋 Dabei sind: {liste}`.',
        ),
      ),
      unter(
        '10. Nachts anders antworten (Knoten-Editor)',
        liste(
          'Eigener Bot, Wenn: **Befehl** `hilfe`.',
          'Umschalten auf **Knoten-Editor** → **Kästchen nach Art …** → Bedingung **nur zu bestimmten Uhrzeiten** `22:00` bis `07:00`, Auslöser mit ihr verbinden.',
          'Ausgang **ja** → Kästchen „Nachricht senden“ `🌙 Es ist spät – morgen früh kümmert sich jemand.`',
          'Ausgang **nein** → Kästchen „Nachricht senden“ `👋 Schreib deine Frage, ein Admin meldet sich.`',
        ),
      ),
      unter(
        '11. Mehrere Bedingungen, mehrere Folgen (Knoten-Editor)',
        absatz(
          'Ziel: „Wenn Bedingung A **und** B, dann Folge A und B; wenn nur B, dann nur Folge B; wenn Folge B lief **und** Bedingung C zutrifft, dann Folge C und D.“',
        ),
        schritte(
          'Eigener Bot, Wenn: **Befehl** `x`, umschalten auf **Knoten-Editor**.',
          'Zwei Bedingungen anlegen (A und B, z. B. **Wert vergleichen** → „Text nach dem Befehl“ enthält `a` bzw. `b`) und **beide** vom Auslöser aus verbinden – sie laufen parallel.',
          'Kästchen **Folge A** anlegen und mit dem **ja** von A **und** dem **ja** von B verbinden. Es zeigt **UND**: es läuft nur, wenn beide zutreffen.',
          'Kästchen **Folge B** anlegen und mit dem **ja** von B verbinden.',
          'Bedingung C anlegen und von **Folge B** aus verbinden – sie wird nur geprüft, wenn Folge B lief (seriell).',
          'Zwei Kästchen **Folge C** und **Folge D** anlegen und beide mit dem **ja** von C verbinden.',
          'Probelauf mit `/x a b c`, `/x b`, `/x a` – der gegangene Weg leuchtet auf.',
        ),
        absatz(
          'Soll Folge A schon laufen, wenn **eine** der beiden Bedingungen zutrifft: Folge A lange drücken → **Zusammenfluss: mindestens eine (ODER)**.',
        ),
      ),
      unter(
        '12. Später nachfassen (Verzögerung)',
        liste(
          'Wenn: **Befehl** `erinnere` → **Antworten** `Mach ich, {name}!` → **Verzögerung** 2 Stunden → **Nachricht senden** `⏰ {name}: {args}`.',
          'Die Verzögerung merkt sich Person, Text und Argumente vom Auslösen.',
        ),
      ),
      unter(
        '13. Bot in einen anderen Chat übernehmen',
        liste(
          'In der Bot-Liste bei dem Bot **In anderen Chat kopieren** → Ziel-Chat wählen.',
          'Angeboten werden nur Chats, in denen du Bots verwalten darfst. Kopiert werden Name, Regeln und Wortfilter – nicht die gemerkten Werte, Listen und das Protokoll; die Webhook-Adresse ist neu.',
        ),
      ),
      unter(
        '14. Quiz mit Knöpfen',
        liste(
          'Vorlage **Quiz mit Knöpfen**: **Befehl** `quiz` → **Nachricht mit Knöpfen** „Wie viele Beine hat eine Spinne?“ mit 6, 8, 10 und **nur einmal je Person**.',
          'Zweite Regel: **Knopf gedrückt** `8` → **Rechnen** `{wert:punkte}` + 1 in `punkte` (je Person) → **Nachricht senden** `✅ {name} hat {ergebnis} Punkte`.',
          'Dritte Regel mit zwei Auslösern: **Knopf gedrückt** `6` **und** `10` → `❌ {knopf} stimmt leider nicht`.',
        ),
      ),
      unter(
        '15. Alle Einträge in einer Nachricht (Schleife sammeln)',
        liste(
          '**Befehl** `runde` → **Für jeden Eintrag** (Anmeldeliste `training`).',
          'Am Ausgang **je Eintrag**: **Text bearbeiten → anhängen** Text `{nr}. {eintrag}` an Variable `ausgabe` (Bereich „nur in diesem Lauf“, Trennzeichen Zeilenumbruch).',
          'Am Ausgang **fertig**: **Nachricht senden** `Dabei sind:\n{wert:ausgabe}`. So entsteht genau **eine** Nachricht, egal wie viele Einträge.',
        ),
      ),
      unter(
        '16. Höchstens dreimal am Tag (Zähler je Zeitraum)',
        liste(
          '**Befehl** `witz` → Bedingung **Zähler je Zeitraum** `witz` je Person am Tag **höchstens 2** → **Zähler je Zeitraum** `witz` → **Zufallsauswahl** mit Witzen.',
          'Im **nein**-Zweig: **Antworten** `Für heute ist Schluss mit Witzen 😄`. Morgen beginnt der Zähler wieder bei 0.',
        ),
      ),
      unter(
        '17. Wetter oder andere Daten abrufen',
        liste(
          'Vorlage **Wetter abrufen**: **Befehl** `wetter` → **Daten abrufen** `https://wetter.example.org/aktuell?ort={args}`, Feld `aktuell.temperatur`, Variable `temp` → **Nachricht senden** `🌡️ {wert:temp} °C`.',
          'Die Adresse ist ein Platzhalter. Trag deinen Dienst ein – der Betreiber muss dessen Host in `BOT_HTTP_FREIGABE` freigeben, sonst lässt sich der Bot nicht speichern.',
          'Ist der Status in `{ergebnis}` nicht 200, kannst du mit **Wert vergleichen** auf `{ergebnis}` eine Fehlermeldung schicken.',
        ),
      ),
      unter(
        '18. Mal so, mal so (Zufallsweiche)',
        liste(
          '**Befehl** `hallo` → **Zufallsweiche** mit Gewichten 3 und 1 → Ausgang 1: **Antworten** `Hallo {name}!`, Ausgang 2: **Reagieren** 👋.',
          'Im Schnitt antwortet der Bot dreimal mit Text und einmal mit einem Emoji.',
        ),
      ),
    ],
  },
  {
    id: 'server',
    titel: 'Für Betreiber: Einstellungen auf dem Server',
    bloecke: [
      absatz(
        'Für die meisten Bots muss auf dem Server **nichts** eingestellt werden. Nur zwei Dinge hängen vom Server ab:',
      ),
      tabelle(
        ['Einstellung', 'Wofür'],
        [
          [
            '`BOT_HTTP_FREIGABE`',
            'Liste der Server, die die Aktion „Webhook aufrufen“ erreichen darf – genaue Namen, mit Komma getrennt, ohne `*`. Leer (Standard): Bots rufen nichts nach außen auf. Eingehende Webhooks brauchen **keine** Freigabe.',
          ],
          [
            '`PUBLIC_API_URL`',
            'Bestimmt, wie die Webhook-Adresse beginnt. Ist normalerweise schon richtig gesetzt.',
          ],
          [
            'Mailversand (z. B. `BREVO_API_KEY`, `MAIL_ABSENDER`)',
            'Nötig für die Aktion „E-Mail senden“.',
          ],
        ],
      ),
      absatz('Freigabe setzen (im Terminal auf dem Server, Zeile für Zeile):'),
      code(
        `cd /opt/initiative
setze BOT_HTTP_FREIGABE ntfy.sh,hooks.slack.com
docker compose up -d --force-recreate api`,
      ),
      absatz('Nachsehen, was eingetragen ist:'),
      code(`cd /opt/initiative
sudo grep -E '^(BOT_HTTP_FREIGABE|PUBLIC_API_URL)=' .env`),
      absatz('Freigabe wieder abschalten:'),
      code(`cd /opt/initiative
setze BOT_HTTP_FREIGABE ''
docker compose up -d --force-recreate api`),
      hinweis(
        'Meldet das Terminal `setze: command not found`, fehlt die kleine Hilfsfunktion in diesem Terminal. Einmal diese Zeile einfügen, danach funktioniert `setze` bis zum Abmelden: ' +
          '`setze() { sudo sed -i "/^$1=/d" /opt/initiative/.env; echo "$1=$2" | sudo tee -a /opt/initiative/.env >/dev/null; }`',
      ),
      absatz('Prüfen, ob der Bot-Dienst läuft (zeigt Fehlermeldungen der letzten Minuten):'),
      code(`cd /opt/initiative
docker compose logs --since 10m api | grep -i bot`),
    ],
  },
  {
    id: 'faq',
    titel: 'Häufige Fragen und Fehlerbehebung',
    bloecke: [
      tabelle(
        ['Problem', 'Lösung'],
        [
          [
            'Ich sehe keinen Knopf „＋ Bot hinzufügen“.',
            'In Gruppen dürfen nur Admins und Besitzer Bots einrichten. Bitte einen Admin, dich zum Admin zu machen.',
          ],
          [
            '„＋ Bot hinzufügen“ ist ausgegraut.',
            `Der Chat hat schon ${G.botsJeChat} Bots. Lösche oder kombiniere einen.`,
          ],
          [
            'Der Bot reagiert nicht auf meinen Befehl.',
            'Ist der Bot **aktiv** (nicht pausiert)? Beginnt die Nachricht mit `/` und dem genauen Befehl? Ist die Regel eingeschaltet? Erfüllt sie alle Bedingungen? Im **Protokoll** steht, ob und wie er gelaufen ist.',
          ],
          [
            'Der Bot reagiert nicht auf einen anderen Bot.',
            'Das ist Absicht: Bot-Nachrichten lösen keine Auslöser aus.',
          ],
          [
            'Der Bot ist „pausiert“ und rot beschriftet.',
            'Er hatte 5 Fehler in Folge. Im **Protokoll** steht der Grund. Regel korrigieren, dann **Fortsetzen**.',
          ],
          [
            '„Endlosschleife: Ein Kreis von Schritten muss …“',
            'Im Knoten-Editor führt eine Linie im Kreis zurück, ohne „Fragen und auf Antwort warten“ dazwischen. Verbindung löschen oder ein Warten einbauen.',
          ],
          [
            '„Dieses Ziel ist nicht freigegeben …“',
            'Die Adresse bei „Webhook aufrufen“ ist nicht in `BOT_HTTP_FREIGABE`. Der Betreiber muss sie eintragen (siehe „Für Betreiber“).',
          ],
          ['„Zeitzone … unbekannt“', 'Schreibweise wie `Europe/Berlin` verwenden.'],
          [
            'Die Geburtstagsnachricht kommt nicht.',
            'Hat das Mitglied seinen Geburtstag unter **Profil → Geburtstag** eingetragen? Ist die Uhrzeit heute schon vorbei, kommt die Nachricht erst nächstes Mal.',
          ],
          [
            'Die Bot-Mail kommt nicht an.',
            'Adresse bestätigt? „E-Mails von Bots“ eingeschaltet? Tagesgrenze erreicht (10 je Bot, 3 je Empfänger)? Ist der Mailversand auf dem Server eingerichtet? Spam-Ordner prüfen.',
          ],
          [
            'Der Webhook antwortet mit 404.',
            'Die Adresse ist falsch kopiert oder wurde mit **Neu erzeugen** ersetzt. Neue Adresse kopieren.',
          ],
          [
            'Platzhalter erscheinen wörtlich, z. B. `{termin.titel}`.',
            'Den Platzhalter gibt es bei diesem Auslöser nicht oder er ist falsch geschrieben. `{termin.…}` gibt es nur bei Termin-Auslösern, `{webhook.…}` nur beim Webhook.',
          ],
          [
            '„Alle“-Zusammenfluss nach Warten oder Verzögerung …',
            'Ein Kästchen mit **UND** hat Eingänge, die nicht im selben Lauf ankommen können (einer liegt hinter einem Warten oder einer Verzögerung). Alle Eingänge hinter dasselbe Warten legen – oder das Kästchen auf **mindestens eine** stellen.',
          ],
          [
            'Holt der Bot Termine aus meinem privaten Kalender?',
            'Nein. Termin-Auslöser sehen nur Termine, die **in diesem Chat** angelegt wurden. Private Kalender werden nie in die App geholt – die Kalender-Verbindung ist nur eine Ausgabe (ICS-Abo) von der App auf dein Handy, nicht umgekehrt.',
          ],
          [
            'Die Vorlage „Geburtstage“ soll nicht auch an Termine erinnern.',
            'Tut sie nicht mehr: **Geburtstage** enthält nur die Geburtstagsregel. Für Termine gibt es die eigene Vorlage **Terminerinnerung**.',
          ],
          [
            'Ich will die 🤖-Kennzeichnung nicht sehen.',
            'Profil → Einstellungen → Darstellung → **Bot-Nachrichten kennzeichnen** ausschalten. Gilt nur für dich.',
          ],
        ],
      ),
    ],
  },
  {
    id: 'datenschutz',
    titel: 'Datenschutz',
    bloecke: [
      liste(
        'Bots laufen vollständig auf eurem eigenen Server. Es werden **keine** Daten an Dritte geschickt – außer bei „Webhook aufrufen“ an die vom Betreiber freigegebenen Adressen und bei E-Mails an den Mailversand-Dienst.',
        'Alle Mitglieder sehen, welche Bots es im Chat gibt. Regeln, Protokoll und Webhook-Adresse sehen nur die, die verwalten dürfen.',
        'Ein Bot speichert nur, was seine Regeln ausdrücklich merken (Variablen, Anmeldelisten, Antworten aus „Fragen und warten“), dazu die letzten 50 Läufe im Protokoll.',
        'Wird ein Bot gelöscht, verschwinden seine Regeln, gemerkten Werte und das Protokoll. Die Nachrichten, die er gesendet hat, bleiben im Chat wie andere Nachrichten.',
        'Der Wortfilter prüft Nachrichten auf dem Server vor dem Speichern; ersetzte Wörter werden nicht gespeichert.',
      ),
    ],
  },
];

/* ---------- Markdown für docs/BOTS.md ---------------------------------------- */

function zelle(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function blockAlsMarkdown(block: AnleitungsBlock, ebene: number): string {
  switch (block.art) {
    case 'absatz':
      return block.text;
    case 'hinweis':
      return `> ${block.text}`;
    case 'code':
      return `\`\`\`bash\n${block.text}\n\`\`\``;
    case 'liste':
      return block.punkte.map((p, i) => `${block.nummeriert ? `${i + 1}.` : '-'} ${p}`).join('\n');
    case 'tabelle':
      return [
        `| ${block.kopf.map(zelle).join(' | ')} |`,
        `| ${block.kopf.map(() => '---').join(' | ')} |`,
        ...block.zeilen.map((z) => `| ${z.map(zelle).join(' | ')} |`),
      ].join('\n');
    case 'unter':
      return [
        `${'#'.repeat(ebene + 1)} ${block.titel}`,
        ...block.bloecke.map((b) => blockAlsMarkdown(b, ebene + 1)),
      ].join('\n\n');
  }
}

/** Die ganze Anleitung als Markdown – genau so steht sie in `docs/BOTS.md`. */
export function anleitungAlsMarkdown(): string {
  const teile = [
    `# ${ANLEITUNG_TITEL}`,
    '<!-- Erzeugt aus apps/web/src/modules/bots/anleitung.ts – dort ändern, nicht hier. -->',
    `Diese Anleitung steht auch in der App: im Chat → Chatname → **🤖 Bots** → **❓ Anleitung**, unter **Profil → ❓ Hilfe: Bots** oder direkt unter \`${ANLEITUNG_PFAD}\`.`,
    '## Inhalt',
    ANLEITUNG.map((a, i) => `${i + 1}. [${a.titel}](#${a.id})`).join('\n'),
    ...ANLEITUNG.map((a) =>
      [
        `<a id="${a.id}"></a>\n\n## ${a.titel}`,
        ...a.bloecke.map((b) => blockAlsMarkdown(b, 2)),
      ].join('\n\n'),
    ),
  ];
  return `${teile.join('\n\n')}\n`;
}
