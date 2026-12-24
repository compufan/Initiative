import { useState } from 'react';
// Nachgeladen: Der Knopf steht sofort in der Kachel, der Editor kommt erst
// beim Tippen – siehe werkstaetten.ts.
import { BildEditor } from '../werkstaetten.js';
import type { Anpassung } from './ton.js';
import { tr } from '../../lib/sprache.js';

interface BildBearbeitenProps {
  /** Was bearbeitet werden soll. Liegt schon im Gerät – nichts wird geladen. */
  blob: Blob;
  name?: string | null;
  /** Bekommt die bearbeitete Fassung. Das Original bleibt unangetastet. */
  /** `false`: nicht gesendet – der Editor bleibt offen (siehe `BildEditor`). */
  onFertig: (blob: Blob, name: string) => Promise<void | boolean> | void | boolean;
  /**
   * Bekommt statt dessen das unberührte Bild UND die Bearbeitung als Rezept.
   *
   * Fehlt es, gibt es den Knopf im Editor nicht. Die Auswahlblätter reichen es
   * nur durch, solange genau EIN Bild in der Auswahl liegt: Ein Rezept gehört
   * zu einem Bild, und eine Nachricht mit drei Bildern und einer Anweisung
   * liesse offen, zu welchem.
   */
  alsRezept?: (
    original: Blob,
    rezept: Blob,
    name: string,
  ) => Promise<void | boolean> | void | boolean;
  /** Beschriftung des Knopfes. Nur ein Symbol, wenn leer. */
  label?: string;
  /** Was auf dem Speichern-Knopf im Editor steht. */
  zielName?: string;
  /** Rastet den Zuschnitt sofort auf diese Form ein, z. B. 1 für quadratisch. */
  startVerhaeltnis?: number;
  /** Zusätzliche Klassen für den Knopf, damit er sich einfügt. */
  className?: string;
  /** Der Tooltip. Sagt, was passiert – nicht, wie der Knopf heisst. */
  tipp?: string;
  /**
   * Meldet, ob der Editor gerade offen ist.
   *
   * Wer diesen Knopf in ein Blatt setzt, MUSS darauf hören: Ein Blatt liegt
   * über der Werkstatt, der Editor ginge sonst dahinter auf. Siehe
   * `.is-beiseite` in `global.css`.
   */
  onOffen?: (offen: boolean) => void;
  /** Wieviele weitere Bilder danebenliegen – für „auf alle übertragen“. */
  stapelAnzahl?: number;
  /** Überträgt Licht und Farbe auf die anderen Bilder der Auswahl. */
  onStapel?: (anpassung: Anpassung) => Promise<void> | void;
}

/**
 * Der Weg in den Fotoeditor für ein Bild, das noch **nicht** hochgeladen ist.
 *
 * `FotoWerkstatt` kann das nicht: Sie beginnt bei einem `AttachmentDto` und
 * holt die Bytes vom Server. Vor dem Senden gibt es aber weder Anhang noch
 * Server – nur eine Datei im Gerät. Genau dieser Fall fehlte, und deshalb war
 * der Editor bisher erst erreichbar, NACHDEM ein Bild verschickt war: Wer ein
 * schiefes Foto gerade rücken wollte, musste es erst allen zeigen.
 */
export function BildBearbeiten({
  blob,
  name,
  onFertig,
  alsRezept,
  label,
  zielName,
  startVerhaeltnis,
  className,
  tipp,
  onOffen,
  stapelAnzahl,
  onStapel,
}: BildBearbeitenProps) {
  /*
   * Das Bild, mit dem der Editor AUFGEGANGEN ist – festgehalten.
   *
   * `blob` kann sich unter dem offenen Editor ändern: „Auf alle übertragen"
   * rechnet jedes Bild der Auswahl neu und tauscht es aus, auch das gerade
   * bearbeitete. Der Editor lädt bei einer neuen Quelle neu und setzt ein
   * frisches Dokument – die Arbeit von eben wäre fort, und zwar ausgelöst von
   * einer Aktion, die mit diesem einen Bild gar nichts zu tun hatte.
   *
   * Wer den Editor aufmacht, macht ihn für DIESES Bild auf. Was danach im
   * Blatt passiert, geht ihn nichts an.
   */
  const [offenesBild, setOffenesBild] = useState<Blob | null>(null);
  const [offen, setOffen] = useState(false);

  // Den Melder an EINER Stelle bedienen, nicht an jedem der vier Wege hinaus.
  const setzen = (wert: boolean) => {
    if (wert) setOffenesBild(blob);
    setOffen(wert);
    onOffen?.(wert);
  };

  return (
    <>
      <button
        type="button"
        className={className ?? 'btn btn-sm'}
        onClick={() => setzen(true)}
        aria-label={label ? undefined : tr('Bild bearbeiten')}
        data-tipp={tipp ?? tr('Zuschneiden, geraderichten, Licht und Farbe – bevor du es sendest')}
      >
        {label ? `✏️ ${label}` : '✏️'}
      </button>
      {offen && offenesBild && (
        <BildEditor
          quelle={offenesBild}
          name={name}
          onClose={() => setzen(false)}
          onFertig={async (fertig, fertigName) => {
            if ((await onFertig(fertig, fertigName)) === false) return false;
            setzen(false);
          }}
          onRezept={
            alsRezept
              ? async (original, rezept, rezeptName) => {
                  if ((await alsRezept(original, rezept, rezeptName)) === false) return false;
                  setzen(false);
                }
              : undefined
          }
          stapelAnzahl={stapelAnzahl}
          onStapel={onStapel}
          zielName={zielName ?? tr('Übernehmen##anwenden')}
          startVerhaeltnis={startVerhaeltnis}
        />
      )}
    </>
  );
}
