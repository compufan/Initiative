import { useFiles } from '../modules/files/state.js';
import { chatModulVergessen, useChat } from './chat.js';
import { useChatZusatz } from './angeheftet.js';
import { entwuerfeVergessen } from './entwuerfe.js';
import { hochladeAbbruch, useHochladen } from './hochladen.js';
import { sterneVergessen } from './sterne.js';
import { zustellungVergessen } from './zustellung.js';
import { useLeute } from './leute.js';
import { useVerlauf } from './verlauf.js';
import { useUebersetzen } from '../lib/uebersetzen.js';
import { transkripteVergessen } from '../lib/spracheZuText.js';

/**
 * Den Arbeitsspeicher des abgemeldeten Kontos leeren.
 *
 * `logout` räumt IndexedDB und den Medienspeicher – die Zustände im
 * Arbeitsspeicher blieben aber stehen, denn die Seite wird beim Abmelden nicht
 * neu geladen. Meldete sich danach im selben Tab jemand anderes an, sah er die
 * Chatliste des Vorgängers, bis die eigene vom Server kam; ohne Netz blieb sie
 * ganz stehen. Ebenso dessen Nachrichten, Sammlungen und Verlaufsanträge.
 *
 * `getInitialState` ist der Zustand von `create` – mit den Aktionen, also
 * dasselbe wie nach einem frischen Laden der Seite.
 */
export function sitzungsZustandLeeren(): void {
  useChat.setState(useChat.getInitialState(), true);
  useVerlauf.setState(useVerlauf.getInitialState(), true);
  useFiles.setState(useFiles.getInitialState(), true);
  useLeute.setState(useLeute.getInitialState(), true);
  // Übersetzungen sind Nachrichtentexte des vorigen Kontos.
  useUebersetzen.setState(useUebersetzen.getInitialState(), true);
  // Ebenso die auf dem Gerät erkannten Texte von Sprachnachrichten.
  transkripteVergessen();
  /*
   * Und was ausserhalb dieser Stores lag. Besonders die Chat-Entwürfe: Sie
   * blieben stehen, und beim nächsten Konto lud `entwuerfeAbgleichen` die
   * ungesendeten Texte des Vorgängers in DESSEN Namen hoch – in jedem
   * gemeinsamen Gruppenchat stand dann fremder Text im Eingabefeld. Ebenso
   * die Lesemarken (`gemeldet`): Was der Vorgänger gelesen hatte, meldete der
   * Nächste in gemeinsamen Chats nie als gelesen.
   */
  for (const abbruch of hochladeAbbruch.values()) abbruch.abort();
  hochladeAbbruch.clear();
  useHochladen.setState({ stand: {} });
  useChatZusatz.setState(useChatZusatz.getInitialState(), true);
  entwuerfeVergessen();
  sterneVergessen();
  zustellungVergessen();
  chatModulVergessen();
}
