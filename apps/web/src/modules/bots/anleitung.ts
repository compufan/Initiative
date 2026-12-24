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
import { tr } from '../../lib/sprache.js';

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

export const ANLEITUNG_TITEL = tr('Bots – Anleitung');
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
  { name: '{monat}', erklaerung: tr('aktueller Monat, z. B. 12.2026') },
  { name: '{bot}', erklaerung: tr('Name des Bots') },
  { name: '{text}', erklaerung: tr('der Text der auslösenden Nachricht') },
  { name: '{arg1} … {arg9}', erklaerung: tr('einzelne Wörter nach dem Befehl') },
  { name: '{liste:name}', erklaerung: tr('eine bestimmte Anmeldeliste, z. B. {liste:teilnehmer}') },
  {
    name: tr('{termin.titel} / {termin.beginn}'),
    erklaerung: tr('bei „Termin angelegt“ und „Termin naht“'),
  },
];

export const ANLEITUNG: AnleitungsAbschnitt[] = [
  {
    id: 'zugriff',
    titel: tr('Zugriff: Wo finde ich die Bots?'),
    bloecke: [
      absatz(
        tr(
          'Bots gehören immer zu **einem Chat**. Es gibt keine Bots „für die ganze App“ – jede Gruppe und jeder Einzelchat hat seine eigenen.',
        ),
      ),
      schritte(
        tr('Öffne den Chat (unten **Chats**, dann den gewünschten Chat antippen).'),
        tr('Tippe oben auf den **Namen des Chats** (das öffnet die **Chat-Info**).'),
        tr('Scrolle nach unten und tippe auf **🤖 Bots**.'),
        tr(
          'Es öffnet sich die Liste der Bots dieses Chats. Oben steht der Knopf **❓ Anleitung** – er führt zu dieser Seite.',
        ),
      ),
      absatz(
        tr(
          'Schneller: In der Eingabezeile des Chats auf **＋** tippen (dort, wo auch Kamera, Umfrage und Termin stehen) und **🤖 Bots** wählen – das öffnet dasselbe Fenster für diesen Chat.',
        ),
      ),
      unter(
        tr('Wer darf was?'),
        tabelle(
          [tr('Wer'), tr('Bots sehen'), tr('Bots anlegen, ändern, pausieren, löschen')],
          [
            [tr('Mitglied einer Gruppe'), tr('ja (Name und Status)'), tr('nein')],
            [tr('Admin oder Besitzer einer Gruppe'), tr('ja, mit allen Regeln'), tr('ja')],
            [tr('Beide Personen im Einzelchat'), tr('ja, mit allen Regeln'), tr('ja')],
          ],
        ),
        absatz(
          tr(
            'Nur wer verwalten darf, sieht die Regeln, das Protokoll und die geheime Webhook-Adresse. Normale Mitglieder sehen, **dass** es einen Bot gibt – ein Bot liest und schreibt mit, das soll niemandem verborgen bleiben.',
          ),
        ),
        absatz(
          tr(
            'Die Verwaltung der App (Server-Admin) hat in fremden Gruppen **keine** Sonderrechte bei Bots. Wer Bots in einer Gruppe einrichten möchte, bittet einen Admin oder den Besitzer: In der Chat-Info das Mitglied antippen → **⭐ Zum Admin machen**.',
          ),
        ),
      ),
      unter(
        tr('Die Anleitung öffnen'),
        liste(
          tr('Im Bots-Fenster oben auf **❓ Anleitung** tippen.'),
          tr('Oder: unten **Profil** → **❓ Hilfe: Bots**.'),
          tr('Oder direkt die Adresse `{ANLEITUNG_PFAD}` aufrufen (z. B. als Lesezeichen).', {
            ANLEITUNG_PFAD,
          }),
        ),
      ),
    ],
  },
  {
    id: 'begriffe',
    titel: tr('Grundbegriffe'),
    bloecke: [
      absatz(
        tr(
          'Ein Bot ist ein kleiner Helfer, der nach festen Regeln im Chat etwas tut. Er läuft auf eurem eigenen Server, führt **keinen fremden Code** aus und kann nur das, was die Bausteine hier anbieten.',
        ),
      ),
      tabelle(
        [tr('Begriff'), tr('Bedeutung')],
        [
          [
            tr('Bot'),
            tr('Ein Helfer mit Namen, z. B. „Begrüßung“. Er enthält eine oder mehrere Regeln.'),
          ],
          [
            tr('Regel'),
            tr(
              'Ein Satz der Form **Wenn … / Und … / Dann …**, z. B. „Wenn jemand neu in die Gruppe kommt, sendet der Bot: Willkommen!“',
            ),
          ],
          [
            tr('Auslöser (Wenn …)'),
            tr(
              'Was die Regel startet: eine Uhrzeit, ein Befehl wie `/würfeln`, ein neues Mitglied …',
            ),
          ],
          [
            tr('Bedingung (Und …)'),
            tr('Optionale Einschränkung: nur abends, nur für Admins, nur montags …'),
          ],
          [
            tr('Aktion / Schritt (Dann …)'),
            tr('Was der Bot tut: Nachricht senden, Umfrage anlegen, würfeln, E-Mail schicken …'),
          ],
          [tr('Platzhalter'), tr('Lücken im Text wie `{name}`, die der Bot beim Senden füllt.')],
          [
            tr('Wortfilter'),
            tr(
              'Prüft jede Nachricht **vor dem Speichern** und ersetzt, markiert, blendet aus oder blockiert Wörter.',
            ),
          ],
          [tr('Vorlage'), tr('Ein fertiger Bot zum Anpassen – der schnellste Weg zum ersten Bot.')],
          [
            tr('Assistent'),
            tr('Die einfache Ansicht: Wenn / Und / Dann als Formular, oben der Satz in Klartext.'),
          ],
          [
            tr('Knoten-Editor'),
            tr(
              'Die Ansicht für Fortgeschrittene: Schritte als Kästchen, die man verbindet und verzweigt.',
            ),
          ],
          [tr('Probelauf'), tr('Zeigt, was der Bot schreiben würde – **ohne** etwas zu senden.')],
          [tr('Protokoll'), tr('Die letzten 50 Läufe des Bots mit Ergebnis und Fehlermeldung.')],
        ],
      ),
    ],
  },
  {
    id: 'erster-bot',
    titel: tr('Schritt für Schritt: dein erster Bot'),
    bloecke: [
      absatz(tr('Beispiel: ein Bot, der neue Mitglieder begrüßt.')),
      schritte(
        tr('Chat öffnen → oben auf den Chatnamen tippen → **🤖 Bots**.'),
        tr('Auf **＋ Bot hinzufügen** tippen. Es erscheinen die Vorlagen.'),
        tr('Die Vorlage **Begrüßung neuer Mitglieder** antippen.'),
        tr('Oben steht der Name des Bots („Begrüßung“) – du kannst ihn ändern.'),
        tr(
          'Darunter steht die Regel als Satz, z. B. „Wenn jemand neu in die Gruppe kommt sendet der Bot: …“. Ändere den Text im Feld unter **Dann …** nach deinem Geschmack. Platzhalter wie `{name}` darfst du verwenden.',
        ),
        tr(
          'Tippe auf **▶ Probelauf**. Unten erscheint eine Vorschau mit „🤖 Begrüßung“ – so würde die Nachricht aussehen. Es wird **nichts** gesendet.',
        ),
        tr('Tippe auf **Bot anlegen**. Fertig – der Bot ist sofort aktiv.'),
      ),
      absatz(
        tr(
          'Zurück in der Liste kannst du den Bot jederzeit **Bearbeiten**, **Pausieren** / **Fortsetzen**, sein **Protokoll** ansehen oder ihn **Löschen**. Beim Löschen verschwinden Regeln, gemerkte Werte und Protokoll; die Nachrichten des Bots bleiben im Chat.',
        ),
      ),
      hinweis(
        tr(
          'Tipp: Mit **＋ Weitere Regel** bekommt ein Bot mehrere Regeln, z. B. `/würfeln` und `/münze` in einem Bot.',
        ),
      ),
    ],
  },
  {
    id: 'vorlagen',
    titel: tr('Die Vorlagen'),
    bloecke: [
      absatz(
        tr('Jede Vorlage ist ein fertiger Bot, den du vor dem Anlegen beliebig ändern kannst.'),
      ),
      tabelle(
        [tr('Vorlage'), tr('Was sie tut')],
        BOT_VORLAGEN.map((v) => [`${v.symbol} ${v.titel}`, v.beschreibung]),
      ),
    ],
  },
  {
    id: 'ausloeser',
    titel: tr('Auslöser (Wenn …)'),
    bloecke: [
      absatz(
        tr(
          'Jede Regel hat einen Auslöser; im Knoten-Editor kannst du bis zu {ausloeser} Auslöser an denselben Start hängen (Start lange drücken → **＋ Weiterer Auslöser**). Jeder davon startet die Regel – z. B. „Befehl /stand“ **oder** „Zu einer Uhrzeit“. Höchstens ein Auslöser je Regel darf zeitgesteuert sein. Die Namen stehen so im Auswahlfeld unter **Wenn …**.',
          { ausloeser: G.ausloeser },
        ),
      ),
      tabelle(
        [tr('Auslöser'), tr('Wann die Regel läuft'), tr('Einstellungen')],
        [
          [
            tr('Befehl wie /würfeln'),
            tr('Jemand schreibt eine Nachricht, die mit dem Befehl beginnt, z. B. `/würfeln 20`.'),
            tr(
              'Name des Befehls (1–32 Zeichen: Buchstaben, Ziffern, - und _). Groß/klein und Umlaute egal: `/Würfeln` = `/wuerfeln`. Was danach steht, landet in `{args}`.',
            ),
          ],
          [
            tr('Nachricht enthält …'),
            tr('Eine Nachricht passt auf ein Muster.'),
            tr(
              'Muster mit `*` (beliebig viel) und `?` (ein Zeichen); Art: enthält, als ganzes Wort, beginnt mit, genau; Groß/Klein beachten ja/nein.',
            ),
          ],
          [
            tr('Zu einer Uhrzeit'),
            tr(
              'Täglich, wöchentlich (an gewählten Wochentagen), monatlich (an Tag 1–31) oder einmalig (an einem Datum).',
            ),
            tr('Uhrzeit `HH:MM`, Zeitzone (Standard Europe/Berlin).'),
          ],
          [tr('Neues Mitglied'), tr('Jemand kommt in die Gruppe.'), '–'],
          [tr('Mitglied verlässt'), tr('Jemand verlässt die Gruppe.'), '–'],
          [tr('Termin angelegt'), tr('Im Chat wird ein Termin angelegt.'), '–'],
          [
            tr('Termin naht'),
            tr('Eine gewählte Zeit vor Beginn eines Termins.'),
            tr('5 Minuten bis 7 Tage vorher.'),
          ],
          [tr('Umfrage beendet'), tr('Eine Umfrage im Chat endet.'), '–'],
          [tr('Ausgabe eingetragen'), tr('Jemand trägt eine Ausgabe ein.'), '–'],
          [tr('Spiel beendet'), tr('Eine Partie eines Mini-Spiels endet.'), '–'],
          [
            tr('Beitrag fällig'),
            tr(
              'Ein Mitgliedsbeitrag der Kasse wird fällig (einmal je Zeitraum). Werte: `{beitrag.name}`, `{beitrag.zeitraum}`, `{beitrag.betrag}`, `{beitrag.faellig}`.',
            ),
            '–',
          ],
          [
            tr('Beitrag überfällig'),
            tr(
              'Ein Zeitraum ist so viele Tage über der Fälligkeit, wie die Kasse zum Erinnern eingestellt hat (sonst einen Tag), und jemand hat noch nicht bezahlt. `{offene_beitraege}` nennt Namen nur, wenn die Gruppe zeigt, wer bezahlt hat – sonst nur Anzahl und Summe.',
            ),
            '–',
          ],
          [
            tr('Aufgabe angelegt'),
            tr(
              'Jemand legt im Chat eine Aufgabe an. Werte: `{aufgabe.titel}`, `{aufgabe.frist}`, `{aufgabe.zustaendig}`.',
            ),
            '–',
          ],
          [
            tr('Aufgabe erledigt'),
            tr('Eine Aufgabe wird abgehakt. Zusätzlich `{aufgabe.erledigt_von}`.'),
            '–',
          ],
          [
            tr('Aufgabe überfällig'),
            tr('Die Frist einer offenen Aufgabe ist verstrichen (einmal je Frist).'),
            '–',
          ],
          [
            tr('Ausleihe überfällig'),
            tr(
              'Ein ausgeliehener Gegenstand aus dem Inventar ist über sein Rückgabedatum (einmal je Datum). Werte: `{ausleihe.gegenstand}`, `{ausleihe.menge}`, `{ausleihe.bis}`, `{ausleihe.entleiher}`.',
            ),
            '–',
          ],
          [tr('Monatsende'), tr('Am letzten Tag jedes Monats.'), tr('Uhrzeit, Zeitzone.')],
          [
            tr('Geburtstag'),
            tr(
              'An Tagen, an denen ein Mitglied Geburtstag hat (nur wer ihn im Profil eingetragen hat).',
            ),
            tr('Uhrzeit, Zeitzone.'),
          ],
          [
            tr('Webhook (von außen)'),
            tr(
              'Ein anderer Dienst ruft die geheime Webhook-Adresse des Bots auf (siehe Abschnitt „Webhook“).',
            ),
            '–',
          ],
          [
            tr('Spam erkannt'),
            tr('Jemand schreibt sehr viele Nachrichten in kurzer Zeit.'),
            tr('2–100 Nachrichten in 5–600 Sekunden.'),
          ],
          [
            tr('Knopf gedrückt'),
            tr(
              'Jemand tippt auf einen Knopf unter einer Nachricht dieses Bots (siehe „Nachricht mit Knöpfen“).',
            ),
            tr(
              'Beschriftung des Knopfs (leer = jeder Knopf; Groß/klein egal). Die Beschriftung steht in `{knopf}`, die Person in `{name}`.',
            ),
          ],
        ],
      ),
      hinweis(
        tr(
          'Nachrichten von Bots lösen **keine** Befehle oder Nachrichten-Auslöser aus. So können sich zwei Bots nicht gegenseitig endlos antworten.',
        ),
      ),
      absatz(
        tr(
          'Zeitgesteuerte Auslöser (Uhrzeit, Monatsende, Geburtstag) und „Termin naht“ prüft der Server etwa alle 20 Sekunden – die Nachricht kommt also pünktlich, aber nicht auf die Sekunde.',
        ),
      ),
    ],
  },
  {
    id: 'bedingungen',
    titel: tr('Bedingungen (Und …)'),
    bloecke: [
      absatz(
        tr(
          'Bedingungen sind freiwillig. Eine Regel läuft nur, wenn **alle** ihre Bedingungen zutreffen. Höchstens {bedingungen} je Regel.',
          { bedingungen: G.bedingungen },
        ),
      ),
      tabelle(
        [tr('Bedingung'), tr('Bedeutung')],
        [
          [
            tr('Nachricht enthält …'),
            tr(
              'Der Text der Nachricht (oder der Antwort nach „Fragen und warten“) passt auf ein Muster.',
            ),
          ],
          [
            tr('nur wenn Admin'),
            tr('Die auslösende Person ist Admin – oder umgekehrt ausdrücklich **kein** Admin.'),
          ],
          [
            tr('nur zu bestimmten Uhrzeiten'),
            tr('Zwischen „von“ und „bis“. Über Mitternacht geht auch (z. B. 22:00 bis 07:00).'),
          ],
          [tr('nur an bestimmten Tagen'), tr('Nur an den gewählten Wochentagen.')],
          [
            tr('nur wenn Wert gleich …'),
            tr(
              'Eine gemerkte Variable hat einen bestimmten Wert (für den Chat oder für die Person).',
            ),
          ],
          [
            tr('nur mit Wahrscheinlichkeit …'),
            tr(
              'Läuft nur mit der angegebenen Wahrscheinlichkeit (0–100 %), z. B. für gelegentliche Sprüche.',
            ),
          ],
          [
            tr('Zähler je Zeitraum (≥ / ≤ n)'),
            tr(
              'Prüft, wie oft der Schritt „Zähler je Zeitraum“ mit diesem Namen in der aktuellen Stunde, am Tag, in der Woche oder im Monat gezählt hat – mindestens, höchstens oder genau n-mal (für den Chat oder je Person).',
            ),
          ],
          [
            tr('Wert vergleichen'),
            tr(
              'Vergleicht den Nachrichtentext, den Text nach dem Befehl, ein einzelnes Argument, eine Variable, die Antwort aus „Fragen und warten“ oder einen eigenen Text mit Platzhaltern – siehe Tabelle unten.',
            ),
          ],
        ],
      ),
      unter(
        tr('Vergleiche bei „Wert vergleichen“'),
        tabelle(
          [tr('Vergleich'), tr('Trifft zu, wenn …')],
          [
            [tr('gleich / ungleich'), tr('der Wert genau so lautet (bzw. nicht).')],
            [
              tr('enthält / enthält nicht'),
              tr('der Vergleichswert irgendwo vorkommt (bzw. nicht).'),
            ],
            [tr('beginnt mit / endet mit'), tr('der Wert so anfängt bzw. aufhört.')],
            [tr('ist leer / ist nicht leer'), tr('nichts (bzw. etwas) drinsteht.')],
            [tr('ist eine Zahl'), tr('der Wert eine Zahl ist, z. B. `3`, `-2,5`, `1.75`.')],
            [
              tr('grösser / kleiner / grösser oder gleich / kleiner oder gleich'),
              tr('beide Seiten Zahlen sind und der Vergleich stimmt.'),
            ],
            ['zwischen', tr('die Zahl zwischen „von“ und „bis“ liegt (beide eingeschlossen).')],
            [
              tr('passt auf das Muster'),
              tr('der ganze Wert auf ein Muster mit `*` und `?` passt.'),
            ],
          ],
        ),
        absatz(
          tr(
            'Gross- und Kleinschreibung zählt nur, wenn **Gross-/Kleinschreibung beachten** an ist; Leerzeichen vorn und hinten werden ignoriert. Im Vergleichswert gehen Platzhalter, z. B. `{wert:limit}`. Im Knoten-Editor lässt sich jede Bedingung mit **Umdrehen (NICHT)** umkehren.',
          ),
        ),
      ),
    ],
  },
  {
    id: 'aktionen',
    titel: tr('Aktionen (Dann …)'),
    bloecke: [
      absatz(
        tr(
          'Die Schritte laufen von oben nach unten. Höchstens {aktionen} Schritte je Regel; mit den Pfeilen änderst du die Reihenfolge.',
          { aktionen: G.aktionen },
        ),
      ),
      tabelle(
        [tr('Aktion'), tr('Was passiert')],
        [
          [
            tr('Nachricht senden'),
            tr(
              'Der Bot schreibt eine neue Nachricht in den Chat (bis 2000 Zeichen, mit Platzhaltern).',
            ),
          ],
          [
            tr('Antworten'),
            tr('Wie „Nachricht senden“, aber als Antwort auf die auslösende Nachricht.'),
          ],
          [tr('Reagieren'), tr('Der Bot setzt ein Emoji unter die auslösende Nachricht.')],
          [
            tr('Umfrage anlegen'),
            tr(
              'Frage mit 2–10 Antworten, auf Wunsch mit Mehrfachauswahl und Ende nach 1 Stunde bis 30 Tagen.',
            ),
          ],
          [
            tr('Termin anlegen'),
            tr('Ein Termin in 0–365 Tagen zu einer Uhrzeit, 5–1440 Minuten lang.'),
          ],
          [tr('Später erinnern'), tr('Schickt den Text nach 1 Minute bis 1 Jahr.')],
          [
            tr('Fragen und auf Antwort warten'),
            tr(
              'Der Bot stellt eine Frage und wartet (10 Sekunden bis 1 Tag) auf die Antwort **derselben Person**. Die Antwort steht danach als `{wert:variable}` bereit.',
            ),
          ],
          [
            tr('Wert merken'),
            tr(
              'Speichert einen Text unter einem Namen – für den ganzen Chat oder nur für die Person.',
            ),
          ],
          [
            tr('Zählen'),
            tr('Zählt eine Zahl hoch oder herunter. Der neue Stand steht in `{ergebnis}`.'),
          ],
          [
            tr('Anmeldeliste'),
            tr(
              'Person eintragen, austragen, Liste zeigen oder leeren. Danach gibt es `{liste}` und `{anzahl}`.',
            ),
          ],
          [tr('Würfeln'), tr('Würfel mit 2–1000 Seiten; das Ergebnis steht in `{ergebnis}`.')],
          [
            tr('Zufallsauswahl'),
            tr(
              'Wählt eine der Möglichkeiten – oder, wenn keine eingetragen ist, ein zufälliges Mitglied.',
            ),
          ],
          [
            tr('Ausgaben zusammenfassen'),
            tr('Fasst die Ausgaben des Monats zusammen (`{summe}`, `{anzahl}`).'),
          ],
          [
            tr('Nachricht markieren'),
            tr('Kennzeichnet die auslösende Nachricht (z. B. „bitte prüfen“).'),
          ],
          [tr('Nachricht ausblenden'), tr('Blendet die auslösende Nachricht aus.')],
          [
            tr('Langsamer Modus'),
            tr(
              'Für 1–1440 Minuten darf jede Person nur alle 5–3600 Sekunden schreiben. Gut gegen Spam.',
            ),
          ],
          [
            tr('E-Mail senden'),
            tr(
              'Schickt eine E-Mail an Mitglieder des Chats (siehe Abschnitt „E-Mails durch Bots“).',
            ),
          ],
          [
            tr('Webhook aufrufen'),
            tr(
              'Schickt eine Meldung an einen anderen Dienst – nur an Adressen, die der Betreiber freigegeben hat.',
            ),
          ],
          [
            tr('Verzögerung (später weiter)'),
            tr(
              'Wartet 10 Sekunden bis 30 Tage, dann laufen die folgenden Schritte – mit denselben Angaben wie beim Auslösen (Person, Text, Argumente). Im Probelauf wird nicht gewartet.',
            ),
          ],
          [
            tr('Bedingung als Kästchen'),
            tr(
              'Nur im Knoten-Editor: prüft eine Bedingung mitten im Ablauf und geht je nach Ergebnis über **ja** oder **nein** weiter.',
            ),
          ],
          [
            tr('Nachricht mit Knöpfen'),
            tr(
              'Der Bot schreibt eine Nachricht mit 2–{knoepfe} Knöpfen darunter (je bis {knopfText} Zeichen). Ein Tipp startet Regeln mit dem Auslöser **Knopf gedrückt** und beantwortet ein offenes „Fragen und auf Antwort warten“ derselben Person. Mit **nur einmal je Person** zählt nur der erste Tipp.',
              { knoepfe: G.knoepfe, knopfText: G.knopfText },
            ),
          ],
          [
            tr('Rechnen'),
            tr(
              'Rechnet mit zwei Werten: + − × ÷, Rest (%), runden (0–6 Stellen), Minimum, Maximum, Betrag. Werte dürfen Zahlen (Komma oder Punkt), Variablen oder Platzhalter wie `{wert:punkte}` sein; ein leerer Wert zählt als 0. Ergebnis in `{ergebnis}` und auf Wunsch in einer Variable. Teilen durch 0 bricht mit klarer Fehlermeldung ab.',
            ),
          ],
          [
            tr('Text bearbeiten'),
            tr(
              'Teilen (an einem Trennzeichen, ergibt eine Liste), ersetzen, Länge, GROSS, klein, Wortanfang groß, Leerzeichen am Rand weg, Teilstück (von/bis), Zahl herausziehen, anhängen (an eine Variable, mit Trennzeichen). Ergebnis in `{ergebnis}` und auf Wunsch in einer Variable.',
            ),
          ],
          [
            tr('Zähler je Zeitraum'),
            tr(
              'Zählt um 1 hoch – getrennt nach Stunde, Tag, Woche oder Monat (für den Chat oder je Person). Mit dem neuen Zeitraum beginnt er wieder bei 0. Stand in `{ergebnis}`; prüfen mit der Bedingung „Zähler je Zeitraum (≥ / ≤ n)“.',
            ),
          ],
          [
            tr('Daten abrufen'),
            tr(
              'Holt eine Adresse per GET – nur von Hosts, die der Betreiber freigegeben hat. Platzhalter in der Adresse werden kodiert eingesetzt. Aus JSON wird ein Feld wie `a.b[0].c` übernommen, sonst der Text (höchstens 2000 Zeichen). Der HTTP-Status steht in `{ergebnis}`. 5 Sekunden, höchstens 256 KB.',
            ),
          ],
          [
            tr('Zufallsweiche'),
            tr(
              'Nur im Knoten-Editor: geht zufällig über einen von 2–{weichen} Ausgängen weiter; jeder Ausgang hat ein Gewicht (z. B. 3 : 1 = 75 % : 25 %).',
              { weichen: G.weichen },
            ),
          ],
          [
            tr('Für jeden Eintrag'),
            tr(
              'Geht eine Anmeldeliste, eine Variable (Liste, z. B. aus „Daten abrufen“ oder „Text bearbeiten → teilen“, oder Text mit Trennzeichen) oder alle Mitglieder durch – höchstens {durchgaenge} Einträge. Für jeden laufen die Kästchen am Ausgang **je Eintrag** oder ein Teilablauf; danach geht es über **fertig** weiter. Eintrag in `{eintrag}` (bei Mitgliedern `{eintrag.name}`), Nummer in `{nr}`, Anzahl in `{anzahl}`.',
              { durchgaenge: G.durchgaenge },
            ),
          ],
          [
            tr('Teilablauf ausführen'),
            tr(
              'Führt einen benannten Teilablauf des Bots aus und macht danach weiter. Teilabläufe dürfen andere aufrufen, höchstens {teilTiefe} Ebenen tief und nie sich selbst (auch nicht über Umwege).',
              { teilTiefe: G.teilTiefe },
            ),
          ],
        ],
      ),
      absatz(
        tr(
          '**Wert merken** kann auf Wunsch **ablaufen** (nach Minuten, Stunden oder Tagen) – danach ist der Wert wieder leer. Als Bereich gibt es neben **Chat** und **Person** auch **nur in diesem Lauf**: Solche Werte werden nicht gespeichert und sind ideal für Zwischenergebnisse.',
        ),
      ),
    ],
  },
  {
    id: 'teilablaeufe',
    titel: tr('Teilabläufe'),
    bloecke: [
      absatz(
        tr(
          'Ein Teilablauf ist ein benannter Ablauf ohne Auslöser, den mehrere Regeln benutzen können – z. B. „Punkte vergeben“. Du legst ihn in den Bot-Einstellungen unter **Teilabläufe** an (höchstens {teilablaeufe} je Bot) und baust ihn im Knoten-Editor wie eine Regel.',
          { teilablaeufe: G.teilablaeufe },
        ),
      ),
      liste(
        tr(
          'Aufrufen: Schritt **Teilablauf ausführen** oder bei **Für jeden Eintrag** als Rumpf wählen.',
        ),
        tr(
          'Der Teilablauf sieht dieselben Platzhalter und Werte wie der Aufrufer; was er merkt oder rechnet, ist danach auch beim Aufrufer da.',
        ),
        tr(
          'Kein Warten und keine Verzögerung in Teilabläufen. Schritte und Nachrichten zählen zum Budget des Laufs, der ihn aufruft.',
        ),
        tr(
          'Teilabläufe dürfen einander aufrufen – höchstens {teilTiefe} Ebenen tief. Kreise (A ruft B, B ruft A) lehnt die Prüfung beim Speichern ab.',
          { teilTiefe: G.teilTiefe },
        ),
      ),
    ],
  },
  {
    id: 'export',
    titel: tr('Export und Import als Datei'),
    bloecke: [
      schritte(
        tr(
          'In der Bot-Liste beim Bot **Als Datei exportieren** tippen – es entsteht `Name.bot.json`.',
        ),
        tr(
          'Im Ziel-Chat (oder in einer anderen Installation) **Bot aus Datei importieren** wählen und die Datei aussuchen.',
        ),
        tr(
          'Die Vorschau zeigt Name, Regeln und Fehler. Ziel-Chat wählen → **Importieren**. Der Bot entsteht neu und aktiv.',
        ),
      ),
      liste(
        tr(
          'In der Datei stehen Name, Regeln, Teilabläufe und Wortfilter (Format `initiative-bot`, Version 1) – **keine** gemerkten Werte, Listen, Protokolle und **kein** Webhook-Geheimnis.',
        ),
        tr(
          'Beim Import wird genauso streng geprüft wie beim Anlegen; „Daten abrufen“ und Webhooks gehen nur, wenn die Adressen in dieser Installation freigegeben sind.',
        ),
        tr(
          'Du kannst nur in Chats importieren, in denen du Bots verwalten darfst. Dateien bis 512 KB.',
        ),
      ),
    ],
  },
  {
    id: 'platzhalter',
    titel: tr('Platzhalter'),
    bloecke: [
      absatz(
        tr(
          'Platzhalter stehen in geschweiften Klammern und werden beim Senden ersetzt. Unbekannte Platzhalter bleiben einfach stehen – so merkst du Tippfehler im Probelauf.',
        ),
      ),
      tabelle(
        [tr('Platzhalter'), tr('Wird ersetzt durch')],
        [...PLATZHALTER, ...WEITERE_PLATZHALTER].map((p) => [`\`${p.name}\``, p.erklaerung]),
      ),
      absatz(
        tr(
          'Beispiel: `Hallo {name}, heute ist {wochentag}. {zufall:Viel Spaß!|Schön, dass du da bist!}` ergibt etwa „Hallo Anna, heute ist Montag. Schön, dass du da bist!“.',
        ),
      ),
    ],
  },
  {
    id: 'wortfilter',
    titel: tr('Wortfilter und Schimpfwörter'),
    bloecke: [
      absatz(
        tr(
          'Den Wortfilter findest du im Bot-Editor ganz unten unter **Wortfilter** (aufklappen). Er greift, **bevor** eine Nachricht gespeichert wird: Ersetzte Wörter stehen nie im Verlauf, blockierte Nachrichten werden gar nicht erst gesendet.',
        ),
      ),
      tabelle(
        [tr('Wirkung'), tr('Was passiert')],
        [
          ['ersetzen', tr('Das Wort wird durch Sternchen (`*****`) oder ein Ersatzwort ersetzt.')],
          ['markieren', tr('Die Nachricht wird gesendet, aber an der Blase gekennzeichnet.')],
          [
            'ausblenden',
            tr(
              'Die Nachricht kommt an, ihr Text wird durch „🚫 Vom Bot-Filter … ausgeblendet.“ ersetzt.',
            ),
          ],
          [
            'blockieren',
            tr('Die Nachricht wird nicht gesendet; der Absender bekommt einen Hinweis.'),
          ],
        ],
      ),
      liste(
        tr(
          '**Eingebaute Schimpfwortliste (Deutsch/Englisch):** Haken setzen und wählen, was mit Treffern passiert.',
        ),
        tr(
          '**Eigene Wörter:** mit **＋ Wort hinzufügen** (bis zu {wortfilter} Einträge). Je Eintrag: Wirkung, Ersatzwort, „nur ganze Wörter“ und „Groß/Klein beachten“. `*` und `?` funktionieren als Platzhalter, z. B. `doof*`.',
          { wortfilter: G.wortfilter },
        ),
        tr(
          '**Probetext:** Gib einen Satz ein und sieh sofort, was der Filter daraus machen würde.',
        ),
        tr(
          'Treffen mehrere Einträge, gilt die stärkste Wirkung (blockieren vor ausblenden vor markieren vor ersetzen).',
        ),
        tr('Gefilterte Nachrichten zeigen an der Blase „bearbeitet durch Bot-Filter“.'),
      ),
    ],
  },
  {
    id: 'knoten',
    titel: tr('Der Knoten-Editor (für Fortgeschrittene)'),
    bloecke: [
      absatz(
        tr(
          'Jede Regel lässt sich in zwei Ansichten bearbeiten: **Assistent** und **Knoten-Editor** (Umschalter oben in der Regel). Beide bearbeiten dieselbe Regel, solange sie eine einfache Kette ist.',
        ),
      ),
      liste(
        tr(
          'Oben steht der Auslöser (⚡), darunter Bedingungen (farbig, abgeschrägte Ecken) und Schritte als **Kästchen**.',
        ),
        tr(
          '**Antippen** wählt ein Kästchen. **Lange drücken** (am Computer: **Doppelklick**, mit der Tastatur **Enter**) öffnet seine Felder zum Bearbeiten – dort lässt sich auch die **Art des Kästchens** ändern.',
        ),
        tr(
          '**＋** legt ein leeres Kästchen an – direkt hinter dem gewählten und schon verbunden. Die Art (Bedingung oder Schritt) wählst du danach. Alternativ: **Kästchen nach Art …** wählt die Art gleich mit.',
        ),
        tr(
          'Verbinden: vom Punkt an der Unterkante eines Kästchens eine Linie zu einem anderen Kästchen ziehen. Jeder Ausgang darf zu **mehreren** Kästchen führen, jedes Kästchen **mehrere Eingänge** haben.',
        ),
        tr(
          'Eine Bedingung hat zwei Ausgänge: **ja** (links) und **nein** (rechts). Ohne „nein“-Linie endet dieser Weg einfach.',
        ),
        tr('Eine Linie antippen und **Verbindung löschen** trennt sie wieder.'),
        tr(
          '**↶ / ↷** = Rückgängig / Wiederholen (auch Strg+Z / Strg+Y), **Anordnen** sortiert alles von oben nach unten, **− / ＋** zoomen, **Einpassen** zeigt alles, **Vollbild** gibt mehr Platz. Auf dem Handy geht Zoomen auch mit zwei Fingern.',
        ),
        tr(
          'Unter der Fläche steht **So läuft die Regel** in Klartext und **Kästchen als Liste (Tastatur)** – dort lässt sich alles auch ohne Ziehen bearbeiten.',
        ),
        tr('Beim Probelauf wird der Weg, den der Bot gegangen ist, auf der Fläche hervorgehoben.'),
      ),
      unter(
        tr('So läuft ein Ablauf mit Verbindungen'),
        liste(
          tr(
            '**Parallel:** Gehen vom Auslöser (oder einem Schritt) mehrere Linien aus, laufen alle Wege.',
          ),
          tr(
            '**Seriell:** Hängt eine Bedingung hinter einer anderen (an deren „ja“), wird die zweite erst geprüft, wenn die erste zutrifft.',
          ),
          tr(
            '**Zusammenfluss:** Kommen bei einem Kästchen mehrere Linien an, zeigt es **UND** oder **ODER**. **UND** (Standard, „alle“) läuft nur, wenn in diesem Lauf **alle** Wege angekommen sind – ein Weg, dessen Bedingung „nein“ ergab oder der gar nicht erreicht wurde, zählt als nicht angekommen. **ODER** („mindestens eine“) läuft einmal, sobald ein Weg ankommt. Umschalten in den Feldern des Kästchens unter **Zusammenfluss**.',
          ),
          tr(
            '**Warten und Verzögerung** beenden ihren Weg für diesen Lauf; was dahinter hängt, läuft später in einem neuen Lauf. Darum darf ein **UND**-Zusammenfluss nur Eingänge haben, die alle hinter **demselben** Warten (bzw. alle direkt hinter dem Auslöser) liegen – sonst zeigt der Editor einen Fehler; dann auf **mindestens eine** stellen.',
          ),
          tr(
            'Jedes Kästchen läuft je Lauf höchstens einmal; die Grenzen ({aktionen} Kästchen je Regel, 30 Schritte und 5 Nachrichten je Lauf, 15 Sekunden) gelten auch mit vielen Verbindungen.',
            { aktionen: G.aktionen },
          ),
        ),
      ),
      hinweis(
        tr(
          'Kreise sind nur erlaubt, wenn sie an einem **Fragen und auf Antwort warten** anhalten (z. B. „Bitte gib eine Zahl ein“ → falsche Eingabe → noch einmal fragen). Ein Kreis ohne Warten wäre eine Endlosschleife – der Bot lässt sich dann nicht speichern.',
        ),
      ),
      absatz(
        tr(
          'Sobald eine Regel verzweigt ist (Bedingung mitten im Ablauf, mehrere Wege, Zusammenfluss), kann sie nur noch im Knoten-Editor bearbeitet werden; der Assistent ist dann ausgegraut. Ältere Regeln mit „Verzweigen“ werden beim Öffnen automatisch umgewandelt und laufen unverändert weiter.',
        ),
      ),
    ],
  },
  {
    id: 'webhook',
    titel: tr('Webhook: Meldungen von außen'),
    bloecke: [
      absatz(
        tr(
          'Mit einem Webhook kann ein anderes Programm (ein Server-Skript, ein Smart-Home, ein Spielstand-Dienst) eine Nachricht in den Chat schicken.',
        ),
      ),
      schritte(
        tr(
          'Bot anlegen oder bearbeiten und einer Regel den Auslöser **Webhook (von außen)** geben, z. B. mit der Aktion „Nachricht senden“ und dem Text `📣 {webhook.titel}: {webhook.text}`.',
        ),
        tr('Bot speichern. Danach erscheint im Editor der Kasten **Webhook-Adresse**.'),
        tr('Mit **Kopieren** die geheime Adresse übernehmen und im anderen Programm eintragen.'),
        tr(
          'Das andere Programm schickt per `POST` ein JSON-Objekt an die Adresse. Jedes Feld steht im Text als `{webhook.feldname}` bereit, verschachtelte Felder mit Punkt: `{webhook.spiel.stand}`.',
        ),
      ),
      absatz(tr('Ausprobieren im Terminal (die Adresse durch deine kopierte ersetzen):')),
      code(
        tr(
          'curl -X POST \'HIER-DIE-KOPIERTE-WEBHOOK-ADRESSE\' \\\n  -H \'Content-Type: application/json\' \\\n  --data \'{"titel":"Server","text":"ist wieder erreichbar"}\'',
        ),
      ),
      absatz(
        tr(
          'Antwort bei Erfolg: `{"ausgefuehrt":1}` – die Zahl der Regeln, die gelaufen sind. Im Chat erscheint „📣 Server: ist wieder erreichbar“.',
        ),
      ),
      tabelle(
        [tr('Antwort'), tr('Bedeutung')],
        [
          [tr('202 `{"ausgefuehrt":1}`'), tr('Angekommen, so viele Regeln sind gelaufen.')],
          [tr('404 Unbekannter Webhook'), tr('Adresse falsch oder neu erzeugt.')],
          [tr('409 Der Bot ist pausiert'), tr('Bot in der Liste **Fortsetzen**.')],
          ['400', tr('Kein JSON-Objekt oder größer als 16 KB.')],
          ['429', tr('Mehr als 30 Aufrufe pro Minute für diesen Bot.')],
        ],
      ),
      hinweis(
        tr(
          'Wer die Adresse kennt, kann in den Chat schreiben. Gib sie nur dem Dienst, der sie braucht. Ist sie in falsche Hände geraten: **Neu erzeugen** – die alte Adresse funktioniert dann sofort nicht mehr.',
        ),
      ),
      unter(
        tr('Umgekehrt: „Webhook aufrufen“'),
        absatz(
          tr(
            'Die Aktion **Webhook aufrufen** schickt eine Meldung **vom** Bot an einen anderen Dienst (z. B. ntfy oder Slack). Gesendet wird ein JSON wie `{"bot":"Name","chat":"…","text":"…"}`. Das klappt nur mit Adressen, deren Server der Betreiber in `BOT_HTTP_FREIGABE` eingetragen hat (siehe „Für Betreiber“). Interne Adressen im eigenen Netz sind immer gesperrt. Der Rückgabe-Code steht danach in `{ergebnis}`.',
          ),
        ),
      ),
    ],
  },
  {
    id: 'email',
    titel: tr('E-Mails durch Bots'),
    bloecke: [
      absatz(
        tr(
          'Die Aktion **E-Mail senden** schickt Betreff und Text (mit Platzhaltern) per E-Mail. Empfänger wählst du aus: **die Person, die ausgelöst hat**, **alle Mitglieder** oder **ausgewählte Mitglieder** (bis 50).',
        ),
      ),
      liste(
        tr(
          'Mails gehen **nur an Mitglieder des Chats** mit **bestätigter** E-Mail-Adresse – nie an frei eingetippte Adressen.',
        ),
        tr(
          'Jeder kann Bot-Mails für sich abschalten: **Profil → Einstellungen → E-Mail-Adresse → E-Mails von Bots** (oder in der Karte „E-Mails“ → **Mails von Bots**).',
        ),
        tr(
          'Höchstens 10 Bot-Mails je Bot und Tag und höchstens 3 Bot-Mails je Empfänger und Tag (über alle Bots).',
        ),
        tr('Wer den Chat verlässt, bekommt ab sofort keine Bot-Mails mehr aus diesem Chat.'),
        tr(
          'Im Probelauf wird nichts verschickt; er zeigt nur, an wie viele Personen die Mail ginge.',
        ),
        tr(
          'Damit überhaupt Mails rausgehen, muss auf dem Server der Mailversand eingerichtet sein (z. B. Brevo).',
        ),
      ),
    ],
  },
  {
    id: 'kennzeichnung',
    titel: tr('Bot-Kennzeichnung und eigene Einstellungen'),
    bloecke: [
      absatz(
        tr(
          'Jede Nachricht eines Bots ist mit **🤖 Bot: Name** gekennzeichnet, damit niemand Bot und Mensch verwechselt.',
        ),
      ),
      tabelle(
        [tr('Einstellung'), tr('Wo'), tr('Wirkung')],
        [
          [
            tr('Bot-Nachrichten kennzeichnen'),
            tr('Profil → Einstellungen → Darstellung'),
            tr(
              'Blendet „🤖 Bot: Name“ nur für **dich** aus oder ein. Die anderen sehen weiter die Kennzeichnung.',
            ),
          ],
          [
            tr('E-Mails von Bots'),
            tr('Profil → Einstellungen → E-Mail-Adresse'),
            tr('Erlaubt oder verbietet Bots, dir E-Mails zu schicken.'),
          ],
          [
            tr('Geburtstag'),
            tr('Profil → Geburtstag'),
            tr('Nur wer hier etwas einträgt, bekommt Glückwünsche vom Geburtstags-Bot.'),
          ],
        ],
      ),
    ],
  },
  {
    id: 'grenzen',
    titel: tr('Grenzen und Schutz'),
    bloecke: [
      tabelle(
        [tr('Grenze'), tr('Wert')],
        [
          [tr('Bots je Chat'), String(G.botsJeChat)],
          [tr('Regeln je Bot'), String(G.regeln)],
          [tr('Kästchen je Regel (Schritte und Bedingungen)'), String(G.aktionen)],
          [tr('Verbindungen je Regel (Knoten-Editor)'), String(G.kanten)],
          [tr('Verzögerung'), tr('10 Sekunden bis 30 Tage')],
          [tr('Bedingungen je Regel'), String(G.bedingungen)],
          [tr('Einträge im Wortfilter'), String(G.wortfilter)],
          [tr('Länge eines Textes'), tr('{text} Zeichen', { text: G.text })],
          [tr('Länge eines Musters'), tr('{muster} Zeichen', { muster: G.muster })],
          [tr('Name eines Bots'), tr('{name} Zeichen', { name: G.name })],
          [
            tr('Schritte je Lauf (alle Kästchen, auch in Schleifen und Teilabläufen)'),
            String(G.operationen),
          ],
          [tr('Einträge bei „Für jeden Eintrag“'), String(G.durchgaenge)],
          [tr('Auslöser je Regel'), String(G.ausloeser)],
          [tr('Teilabläufe je Bot / Tiefe'), `${G.teilablaeufe} / ${G.teilTiefe}`],
          [
            tr('Knöpfe je Nachricht'),
            tr('2–{knoepfe}, je {knopfText} Zeichen', {
              knoepfe: G.knoepfe,
              knopfText: G.knopfText,
            }),
          ],
          [tr('Ausgänge einer Zufallsweiche'), `2–${G.weichen}`],
          [tr('Daten abrufen, Webhooks, Termine, Erinnerungen, Mails je Lauf'), tr('10 zusammen')],
          [tr('Daten abrufen'), tr('5 Sekunden, 256 KB, nur freigegebene Hosts')],
          [tr('Knopf-Tipps je Person und Minute'), '30'],
          [tr('Nachrichten je Lauf'), '5'],
          [tr('Nachrichten je Bot und Minute'), '20'],
          [tr('Laufzeit je Lauf'), tr('15 Sekunden')],
          [tr('Webhook-Aufrufe je Bot und Minute'), '30'],
          [tr('Probeläufe je Person und Minute'), '30'],
          [tr('Bot-Mails'), tr('10 je Bot und Tag, 3 je Empfänger und Tag')],
        ],
      ),
      liste(
        tr(
          '**Fehler:** Scheitert eine Regel, wird alles, was sie in diesem Lauf getan hätte, zurückgenommen und der Fehler im **Protokoll** vermerkt. Nach **5 Fehlern in Folge** pausiert sich der Bot selbst; der Grund steht rot in der Liste. Nach dem Beheben auf **Fortsetzen** tippen – das setzt den Fehlerzähler zurück.',
        ),
        tr(
          '**Keine Kettenreaktion:** Bot-Nachrichten lösen keine Befehle und keine Nachrichten-Auslöser aus.',
        ),
        tr(
          '**Keine Endlosschleifen:** Kreise im Knoten-Editor müssen an „Fragen und auf Antwort warten“ anhalten.',
        ),
        tr(
          '**Schleifen ohne Spam:** Auch in „Für jeden Eintrag“ bleibt es bei 5 Nachrichten je Lauf und {operationen} Schritten insgesamt. Im Rumpf einer Schleife gibt es kein Warten und keine Verzögerung. Wer für jeden Eintrag etwas ausgeben will, sammelt mit **Text bearbeiten → anhängen** in einer Variable (Bereich „nur in diesem Lauf“) und sendet nach **fertig** eine einzige Nachricht.',
          { operationen: G.operationen },
        ),
        tr(
          '**Rechte des Erstellers:** Ein Bot schreibt nur, solange die Person, die ihn angelegt hat, im Chat schreiben dürfte (noch Mitglied, nicht durch „Nur Admins senden“ oder eine Sperre gehindert).',
        ),
        tr(
          '**Keine regulären Ausdrücke:** Muster kennen nur `*` und `?`. Das ist Absicht – so kann kein Muster den Server lahmlegen.',
        ),
      ),
    ],
  },
  {
    id: 'rezepte',
    titel: tr('Rezepte zum Nachbauen'),
    bloecke: [
      absatz(
        tr(
          'Jedes Rezept: Bot hinzufügen → Vorlage wählen (oder „Eigener Bot“) → so einstellen → Probelauf → Bot anlegen.',
        ),
      ),
      unter(
        tr('1. Begrüßung neuer Mitglieder'),
        liste(
          tr('Vorlage: **Begrüßung neuer Mitglieder**.'),
          tr('Wenn: **Neues Mitglied**.'),
          tr(
            'Dann: **Nachricht senden** – `👋 Willkommen in {chat}, {name}! Bitte lies kurz die Regeln in der Gruppenbeschreibung.`',
          ),
        ),
      ),
      unter(
        tr('2. Wöchentliche Trainings-Umfrage'),
        liste(
          tr('Vorlage: **Wiederkehrende Nachricht** oder **Abstimmung mit Ergebnis**.'),
          tr('Wenn: **Zu einer Uhrzeit** → wöchentlich, Montag, `18:00`.'),
          tr(
            'Dann: **Umfrage anlegen** – Frage `Wer ist am Donnerstag beim Training?`, Antworten `Ja`, `Nein`, `Vielleicht`, endet nach 48 Stunden.',
          ),
          tr(
            'Zweite Regel: Wenn **Umfrage beendet** → Nachricht `📊 {umfrage.frage} – {umfrage.ergebnis}`.',
          ),
        ),
      ),
      unter(
        tr('3. Geburtstagsgrüße'),
        liste(
          tr('Vorlage: **Geburtstage** (nur diese eine Regel).'),
          tr('Wenn: **Geburtstag**, `09:00`.'),
          tr('Dann: **Nachricht senden** – `🎉 Alles Gute zum Geburtstag, {geburtstagskinder}!`'),
          tr(
            'Wichtig: Jedes Mitglied trägt seinen Geburtstag selbst unter **Profil → Geburtstag** ein. Wer nichts einträgt, bekommt keine Glückwünsche.',
          ),
        ),
      ),
      unter(
        tr('4. Terminerinnerung'),
        liste(
          tr('Vorlage: **Terminerinnerung** (zwei Regeln: neuer Termin und „Termin naht“).'),
          tr('Wenn: **Termin naht**, 60 Minuten vorher.'),
          tr(
            'Gemeint sind Termine, die **in diesem Chat** angelegt wurden – private Kalender sieht der Bot nie.',
          ),
          tr(
            'Dann: **Nachricht senden** – `⏰ In einer Stunde: {termin.titel} ({termin.beginn})`.',
          ),
        ),
      ),
      unter(
        tr('5. /würfeln und /wer-zahlt'),
        liste(
          tr('Vorlage: **Würfeln, Wer zahlt?, Essen**.'),
          tr(
            'Regel 1 – Wenn: **Befehl** `würfeln` → Dann: **Würfeln**, 6 Seiten, Text `🎲 {name} würfelt eine {ergebnis}.`',
          ),
          tr(
            'Regel 2 – Wenn: **Befehl** `wer-zahlt` → Dann: **Zufallsauswahl** ohne Möglichkeiten (= zufälliges Mitglied), Text `💸 Heute zahlt {ergebnis}!`',
          ),
          tr('Probelauf: ins Feld „Probenachricht“ `/würfeln` tippen und **▶ Probelauf**.'),
        ),
      ),
      unter(
        tr('6. Schimpfwortfilter und Spam-Bremse'),
        liste(
          tr('Vorlage: **Moderation**.'),
          tr(
            'Unten **Wortfilter** aufklappen → **Eingebaute Schimpfwortliste** an, Wirkung „ersetzen“.',
          ),
          tr(
            'Eigene Wörter mit **＋ Wort hinzufügen**, z. B. `Spoiler*` mit Wirkung „ausblenden“.',
          ),
          tr(
            'Regel: Wenn **Spam erkannt** (6 Nachrichten in 15 Sekunden) → **Langsamer Modus** 30 Sekunden für 10 Minuten → **Nachricht senden** `🐢 Kurz durchatmen – für 10 Minuten nur eine Nachricht alle 30 Sekunden.`',
          ),
        ),
      ),
      unter(
        tr('7. Monatsabrechnung'),
        liste(
          tr('Vorlage: **Ausgaben am Monatsende**.'),
          tr('Wenn: **Monatsende**, `20:00`.'),
          tr(
            'Dann: **Ausgaben zusammenfassen** – zeigt, wer im Monat wie viel bezahlt hat (Summe in `{summe}`).',
          ),
        ),
      ),
      unter(
        tr('8. Benachrichtigung per Webhook'),
        liste(
          tr('Vorlage: **Benachrichtigung von außen**.'),
          tr('Wenn: **Webhook (von außen)**.'),
          tr('Dann: **Nachricht senden** – `📣 {webhook.titel}: {webhook.text}`.'),
          tr(
            'Speichern, Adresse kopieren und z. B. am Ende eines Sicherungs-Skripts aufrufen (siehe Abschnitt „Webhook“).',
          ),
        ),
      ),
      unter(
        tr('9. Anmeldeliste mit /dabei'),
        liste(
          tr('Vorlage: **Anmeldeliste**.'),
          tr(
            'Regel 1 – Befehl `dabei` → **Anmeldeliste** „eintragen“ → **Antworten** `✅ {name} ist dabei ({anzahl} insgesamt).`',
          ),
          tr('Regel 2 – Befehl `raus` → **Anmeldeliste** „austragen“.'),
          tr(
            'Regel 3 – Befehl `liste` → **Anmeldeliste** „zeigen“ → **Nachricht senden** `📋 Dabei sind: {liste}`.',
          ),
        ),
      ),
      unter(
        tr('10. Nachts anders antworten (Knoten-Editor)'),
        liste(
          tr('Eigener Bot, Wenn: **Befehl** `hilfe`.'),
          tr(
            'Umschalten auf **Knoten-Editor** → **Kästchen nach Art …** → Bedingung **nur zu bestimmten Uhrzeiten** `22:00` bis `07:00`, Auslöser mit ihr verbinden.',
          ),
          tr(
            'Ausgang **ja** → Kästchen „Nachricht senden“ `🌙 Es ist spät – morgen früh kümmert sich jemand.`',
          ),
          tr(
            'Ausgang **nein** → Kästchen „Nachricht senden“ `👋 Schreib deine Frage, ein Admin meldet sich.`',
          ),
        ),
      ),
      unter(
        tr('11. Mehrere Bedingungen, mehrere Folgen (Knoten-Editor)'),
        absatz(
          tr(
            'Ziel: „Wenn Bedingung A **und** B, dann Folge A und B; wenn nur B, dann nur Folge B; wenn Folge B lief **und** Bedingung C zutrifft, dann Folge C und D.“',
          ),
        ),
        schritte(
          tr('Eigener Bot, Wenn: **Befehl** `x`, umschalten auf **Knoten-Editor**.'),
          tr(
            'Zwei Bedingungen anlegen (A und B, z. B. **Wert vergleichen** → „Text nach dem Befehl“ enthält `a` bzw. `b`) und **beide** vom Auslöser aus verbinden – sie laufen parallel.',
          ),
          tr(
            'Kästchen **Folge A** anlegen und mit dem **ja** von A **und** dem **ja** von B verbinden. Es zeigt **UND**: es läuft nur, wenn beide zutreffen.',
          ),
          tr('Kästchen **Folge B** anlegen und mit dem **ja** von B verbinden.'),
          tr(
            'Bedingung C anlegen und von **Folge B** aus verbinden – sie wird nur geprüft, wenn Folge B lief (seriell).',
          ),
          tr(
            'Zwei Kästchen **Folge C** und **Folge D** anlegen und beide mit dem **ja** von C verbinden.',
          ),
          tr('Probelauf mit `/x a b c`, `/x b`, `/x a` – der gegangene Weg leuchtet auf.'),
        ),
        absatz(
          tr(
            'Soll Folge A schon laufen, wenn **eine** der beiden Bedingungen zutrifft: Folge A lange drücken → **Zusammenfluss: mindestens eine (ODER)**.',
          ),
        ),
      ),
      unter(
        tr('12. Später nachfassen (Verzögerung)'),
        liste(
          tr(
            'Wenn: **Befehl** `erinnere` → **Antworten** `Mach ich, {name}!` → **Verzögerung** 2 Stunden → **Nachricht senden** `⏰ {name}: {args}`.',
          ),
          tr('Die Verzögerung merkt sich Person, Text und Argumente vom Auslösen.'),
        ),
      ),
      unter(
        tr('13. Bot in einen anderen Chat übernehmen'),
        liste(
          tr('In der Bot-Liste bei dem Bot **In anderen Chat kopieren** → Ziel-Chat wählen.'),
          tr(
            'Angeboten werden nur Chats, in denen du Bots verwalten darfst. Kopiert werden Name, Regeln und Wortfilter – nicht die gemerkten Werte, Listen und das Protokoll; die Webhook-Adresse ist neu.',
          ),
        ),
      ),
      unter(
        tr('14. Quiz mit Knöpfen'),
        liste(
          tr(
            'Vorlage **Quiz mit Knöpfen**: **Befehl** `quiz` → **Nachricht mit Knöpfen** „Wie viele Beine hat eine Spinne?“ mit 6, 8, 10 und **nur einmal je Person**.',
          ),
          tr(
            'Zweite Regel: **Knopf gedrückt** `8` → **Rechnen** `{wert:punkte}` + 1 in `punkte` (je Person) → **Nachricht senden** `✅ {name} hat {ergebnis} Punkte`.',
          ),
          tr(
            'Dritte Regel mit zwei Auslösern: **Knopf gedrückt** `6` **und** `10` → `❌ {knopf} stimmt leider nicht`.',
          ),
        ),
      ),
      unter(
        tr('15. Alle Einträge in einer Nachricht (Schleife sammeln)'),
        liste(
          tr('**Befehl** `runde` → **Für jeden Eintrag** (Anmeldeliste `training`).'),
          tr(
            'Am Ausgang **je Eintrag**: **Text bearbeiten → anhängen** Text `{nr}. {eintrag}` an Variable `ausgabe` (Bereich „nur in diesem Lauf“, Trennzeichen Zeilenumbruch).',
          ),
          tr(
            'Am Ausgang **fertig**: **Nachricht senden** `Dabei sind:\n{wert:ausgabe}`. So entsteht genau **eine** Nachricht, egal wie viele Einträge.',
          ),
        ),
      ),
      unter(
        tr('16. Höchstens dreimal am Tag (Zähler je Zeitraum)'),
        liste(
          tr(
            '**Befehl** `witz` → Bedingung **Zähler je Zeitraum** `witz` je Person am Tag **höchstens 2** → **Zähler je Zeitraum** `witz` → **Zufallsauswahl** mit Witzen.',
          ),
          tr(
            'Im **nein**-Zweig: **Antworten** `Für heute ist Schluss mit Witzen 😄`. Morgen beginnt der Zähler wieder bei 0.',
          ),
        ),
      ),
      unter(
        tr('17. Wetter oder andere Daten abrufen'),
        liste(
          tr(
            'Vorlage **Wetter abrufen**: **Befehl** `wetter` → **Daten abrufen** `https://wetter.example.org/aktuell?ort={args}`, Feld `aktuell.temperatur`, Variable `temp` → **Nachricht senden** `🌡️ {wert:temp} °C`.',
          ),
          tr(
            'Die Adresse ist ein Platzhalter. Trag deinen Dienst ein – der Betreiber muss dessen Host in `BOT_HTTP_FREIGABE` freigeben, sonst lässt sich der Bot nicht speichern.',
          ),
          tr(
            'Ist der Status in `{ergebnis}` nicht 200, kannst du mit **Wert vergleichen** auf `{ergebnis}` eine Fehlermeldung schicken.',
          ),
        ),
      ),
      unter(
        tr('18. Mal so, mal so (Zufallsweiche)'),
        liste(
          tr(
            '**Befehl** `hallo` → **Zufallsweiche** mit Gewichten 3 und 1 → Ausgang 1: **Antworten** `Hallo {name}!`, Ausgang 2: **Reagieren** 👋.',
          ),
          tr('Im Schnitt antwortet der Bot dreimal mit Text und einmal mit einem Emoji.'),
        ),
      ),
    ],
  },
  {
    id: 'server',
    titel: tr('Für Betreiber: Einstellungen auf dem Server'),
    bloecke: [
      absatz(
        tr(
          'Für die meisten Bots muss auf dem Server **nichts** eingestellt werden. Nur zwei Dinge hängen vom Server ab:',
        ),
      ),
      tabelle(
        [tr('Einstellung'), tr('Wofür')],
        [
          [
            '`BOT_HTTP_FREIGABE`',
            tr(
              'Liste der Server, die die Aktion „Webhook aufrufen“ erreichen darf – genaue Namen, mit Komma getrennt, ohne `*`. Leer (Standard): Bots rufen nichts nach außen auf. Eingehende Webhooks brauchen **keine** Freigabe.',
            ),
          ],
          [
            '`PUBLIC_API_URL`',
            tr(
              'Bestimmt, wie die Webhook-Adresse beginnt. Ist normalerweise schon richtig gesetzt.',
            ),
          ],
          [
            tr('Mailversand (z. B. `BREVO_API_KEY`, `MAIL_ABSENDER`)'),
            tr('Nötig für die Aktion „E-Mail senden“.'),
          ],
        ],
      ),
      absatz(tr('Freigabe setzen (im Terminal auf dem Server, Zeile für Zeile):')),
      code(
        `cd /opt/initiative
setze BOT_HTTP_FREIGABE ntfy.sh,hooks.slack.com
docker compose up -d --force-recreate api`,
      ),
      absatz(tr('Nachsehen, was eingetragen ist:')),
      code(`cd /opt/initiative
sudo grep -E '^(BOT_HTTP_FREIGABE|PUBLIC_API_URL)=' .env`),
      absatz(tr('Freigabe wieder abschalten:')),
      code(`cd /opt/initiative
setze BOT_HTTP_FREIGABE ''
docker compose up -d --force-recreate api`),
      hinweis(
        tr(
          'Meldet das Terminal `setze: command not found`, fehlt die kleine Hilfsfunktion in diesem Terminal. Einmal diese Zeile einfügen, danach funktioniert `setze` bis zum Abmelden: `setze() { sudo sed -i "/^$1=/d" /opt/initiative/.env; echo "$1=$2" | sudo tee -a /opt/initiative/.env >/dev/null; }`',
        ),
      ),
      absatz(tr('Prüfen, ob der Bot-Dienst läuft (zeigt Fehlermeldungen der letzten Minuten):')),
      code(`cd /opt/initiative
docker compose logs --since 10m api | grep -i bot`),
    ],
  },
  {
    id: 'faq',
    titel: tr('Häufige Fragen und Fehlerbehebung'),
    bloecke: [
      tabelle(
        [tr('Problem'), tr('Lösung')],
        [
          [
            tr('Ich sehe keinen Knopf „＋ Bot hinzufügen“.'),
            tr(
              'In Gruppen dürfen nur Admins und Besitzer Bots einrichten. Bitte einen Admin, dich zum Admin zu machen.',
            ),
          ],
          [
            tr('„＋ Bot hinzufügen“ ist ausgegraut.'),
            tr('Der Chat hat schon {botsJeChat} Bots. Lösche oder kombiniere einen.', {
              botsJeChat: G.botsJeChat,
            }),
          ],
          [
            tr('Der Bot reagiert nicht auf meinen Befehl.'),
            tr(
              'Ist der Bot **aktiv** (nicht pausiert)? Beginnt die Nachricht mit `/` und dem genauen Befehl? Ist die Regel eingeschaltet? Erfüllt sie alle Bedingungen? Im **Protokoll** steht, ob und wie er gelaufen ist.',
            ),
          ],
          [
            tr('Der Bot reagiert nicht auf einen anderen Bot.'),
            tr('Das ist Absicht: Bot-Nachrichten lösen keine Auslöser aus.'),
          ],
          [
            tr('Der Bot ist „pausiert“ und rot beschriftet.'),
            tr(
              'Er hatte 5 Fehler in Folge. Im **Protokoll** steht der Grund. Regel korrigieren, dann **Fortsetzen**.',
            ),
          ],
          [
            tr('„Endlosschleife: Ein Kreis von Schritten muss …“'),
            tr(
              'Im Knoten-Editor führt eine Linie im Kreis zurück, ohne „Fragen und auf Antwort warten“ dazwischen. Verbindung löschen oder ein Warten einbauen.',
            ),
          ],
          [
            tr('„Dieses Ziel ist nicht freigegeben …“'),
            tr(
              'Die Adresse bei „Webhook aufrufen“ ist nicht in `BOT_HTTP_FREIGABE`. Der Betreiber muss sie eintragen (siehe „Für Betreiber“).',
            ),
          ],
          [tr('„Zeitzone … unbekannt“'), tr('Schreibweise wie `Europe/Berlin` verwenden.')],
          [
            tr('Die Geburtstagsnachricht kommt nicht.'),
            tr(
              'Hat das Mitglied seinen Geburtstag unter **Profil → Geburtstag** eingetragen? Ist die Uhrzeit heute schon vorbei, kommt die Nachricht erst nächstes Mal.',
            ),
          ],
          [
            tr('Die Bot-Mail kommt nicht an.'),
            tr(
              'Adresse bestätigt? „E-Mails von Bots“ eingeschaltet? Tagesgrenze erreicht (10 je Bot, 3 je Empfänger)? Ist der Mailversand auf dem Server eingerichtet? Spam-Ordner prüfen.',
            ),
          ],
          [
            tr('Der Webhook antwortet mit 404.'),
            tr(
              'Die Adresse ist falsch kopiert oder wurde mit **Neu erzeugen** ersetzt. Neue Adresse kopieren.',
            ),
          ],
          [
            tr('Platzhalter erscheinen wörtlich, z. B. `{termin.titel}`.'),
            tr(
              'Den Platzhalter gibt es bei diesem Auslöser nicht oder er ist falsch geschrieben. `{termin.…}` gibt es nur bei Termin-Auslösern, `{webhook.…}` nur beim Webhook.',
            ),
          ],
          [
            tr('„Alle“-Zusammenfluss nach Warten oder Verzögerung …'),
            tr(
              'Ein Kästchen mit **UND** hat Eingänge, die nicht im selben Lauf ankommen können (einer liegt hinter einem Warten oder einer Verzögerung). Alle Eingänge hinter dasselbe Warten legen – oder das Kästchen auf **mindestens eine** stellen.',
            ),
          ],
          [
            tr('Holt der Bot Termine aus meinem privaten Kalender?'),
            tr(
              'Nein. Termin-Auslöser sehen nur Termine, die **in diesem Chat** angelegt wurden. Private Kalender werden nie in die App geholt – die Kalender-Verbindung ist nur eine Ausgabe (ICS-Abo) von der App auf dein Handy, nicht umgekehrt.',
            ),
          ],
          [
            tr('Die Vorlage „Geburtstage“ soll nicht auch an Termine erinnern.'),
            tr(
              'Tut sie nicht mehr: **Geburtstage** enthält nur die Geburtstagsregel. Für Termine gibt es die eigene Vorlage **Terminerinnerung**.',
            ),
          ],
          [
            tr('Ich will die 🤖-Kennzeichnung nicht sehen.'),
            tr(
              'Profil → Einstellungen → Darstellung → **Bot-Nachrichten kennzeichnen** ausschalten. Gilt nur für dich.',
            ),
          ],
        ],
      ),
    ],
  },
  {
    id: 'datenschutz',
    titel: tr('Datenschutz'),
    bloecke: [
      liste(
        tr(
          'Bots laufen vollständig auf eurem eigenen Server. Es werden **keine** Daten an Dritte geschickt – außer bei „Webhook aufrufen“ an die vom Betreiber freigegebenen Adressen und bei E-Mails an den Mailversand-Dienst.',
        ),
        tr(
          'Alle Mitglieder sehen, welche Bots es im Chat gibt. Regeln, Protokoll und Webhook-Adresse sehen nur die, die verwalten dürfen.',
        ),
        tr(
          'Ein Bot speichert nur, was seine Regeln ausdrücklich merken (Variablen, Anmeldelisten, Antworten aus „Fragen und warten“), dazu die letzten 50 Läufe im Protokoll.',
        ),
        tr(
          'Wird ein Bot gelöscht, verschwinden seine Regeln, gemerkten Werte und das Protokoll. Die Nachrichten, die er gesendet hat, bleiben im Chat wie andere Nachrichten.',
        ),
        tr(
          'Der Wortfilter prüft Nachrichten auf dem Server vor dem Speichern; ersetzte Wörter werden nicht gespeichert.',
        ),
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
    tr(
      'Diese Anleitung steht auch in der App: im Chat → Chatname → **🤖 Bots** → **❓ Anleitung**, unter **Profil → ❓ Hilfe: Bots** oder direkt unter `{ANLEITUNG_PFAD}`.',
      { ANLEITUNG_PFAD },
    ),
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
