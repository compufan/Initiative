import { useState, type ReactNode } from 'react';
import type { SchachGrund } from '@initiative/shared';
import { tr } from '../../../lib/sprache.js';
import { Brett } from './Brett.js';
import type { Farbe } from './Figur.js';
import type { Besser } from './hilfe.js';
import { anzeige, verlauf } from './partie.js';

export function grundText(grund: SchachGrund | null): string {
  switch (grund) {
    case 'matt':
      return tr('Schachmatt');
    case 'patt':
      return tr('Patt – unentschieden');
    case 'stellung':
      return tr('Dreimal dieselbe Stellung – unentschieden');
    case 'fuenfzig':
      return tr('50 Züge ohne Schlagen oder Bauernzug – unentschieden');
    case 'material':
      return tr('Zu wenig Figuren zum Mattsetzen – unentschieden');
    case 'vereinbart':
      return tr('Remis vereinbart');
    default:
      return '';
  }
}

/** Aus der Analyse heraus: Das Brett liegt auf dem Handy oberhalb des Bildes. */
export const brettZeigen = () =>
  document.querySelector('.sch-rahmen')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

/** Was Stockfish gerade zu sagen hat – vor und nach dem eigenen Zug. */
export function Hinweise({
  achtung,
  besser,
  fehler,
}: {
  achtung: boolean;
  besser: Besser | null;
  fehler: boolean;
}) {
  return (
    <div role="status" className="sch-hinweise">
      {achtung && (
        <p className="sch-hinweis ist-achtung" data-testid="schach-achtung">
          {tr('⚠️ Dieser Zug verdient besondere Aufmerksamkeit. Nimm dir Zeit.')}
        </p>
      )}
      {besser && (
        <p className="sch-hinweis" data-testid="schach-besser">
          {besser.urteil === 'patzer'
            ? tr('❗ {gespielt} war ein grober Fehler. Besser war {besser}.', { ...besser })
            : tr('💡 {gespielt} war ein Fehler. Besser war {besser}.', { ...besser })}
        </p>
      )}
      {fehler && (
        <p className="sch-hinweis">
          {tr(
            'Hinweise gehen gerade nicht: Stockfish ließ sich nicht starten. Prüfe die Verbindung und öffne die Partie neu.',
          )}
        </p>
      )}
    </div>
  );
}

/**
 * Brett samt Zugliste und Blättern. Wer zurückblättert, sieht eine alte
 * Stellung und kann dort nicht ziehen – „Zur Partie“ führt zurück.
 */
export function PartieAnsicht({
  zuege,
  unten,
  onZug,
  besser,
  stelle,
  onStelle,
  pfeil,
  children,
}: {
  zuege: string[];
  unten: Farbe;
  onZug?: (zug: string) => void;
  besser?: Besser | null;
  /** Angezeigte Stellung (0 = Anfang), `null` = die aktuelle. */
  stelle: number | null;
  onStelle: (stelle: number | null) => void;
  /** Pfeil beim Blättern, aus der Analyse. */
  pfeil?: string | null;
  children?: ReactNode;
}) {
  const { fens, san } = verlauf(zuege);
  const [gedreht, setGedreht] = useState(false);
  const letzte = fens.length - 1;
  const jetzt = Math.min(stelle ?? letzte, letzte);
  const aktuell = jetzt === letzte;
  const gehen = (zu: number) => onStelle(zu >= letzte ? null : Math.max(0, zu));
  // Der bessere Zug gehört in die Stellung davor; dort steht auch der Pfeil.
  const zeigtBesser = besser && jetzt === besser.nr;

  return (
    <>
      <Brett
        fen={fens[jetzt]!}
        unten={gedreht ? (unten === 'w' ? 'b' : 'w') : unten}
        onZug={aktuell ? onZug : undefined}
        letzter={jetzt > 0 ? zuege[jetzt - 1] : null}
        pfeil={zeigtBesser ? besser.zug : pfeil}
      />
      <div className="sch-leiste" role="group" aria-label={tr('Züge durchblättern')}>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Zum Anfang')}
          disabled={jetzt === 0}
          onClick={() => gehen(0)}
        >
          ⏮
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Einen Zug zurück')}
          disabled={jetzt === 0}
          onClick={() => gehen(jetzt - 1)}
        >
          ◀
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Einen Zug vor')}
          disabled={aktuell}
          onClick={() => gehen(jetzt + 1)}
        >
          ▶
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Zur aktuellen Stellung')}
          disabled={aktuell}
          onClick={() => gehen(letzte)}
        >
          ⏭
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Brett drehen')}
          data-tipp={tr('Brett drehen')}
          onClick={() => setGedreht((g) => !g)}
        >
          ⇅
        </button>
      </div>
      {!aktuell && (
        <p className="game-hint">
          {tr('Du siehst eine frühere Stellung.')}{' '}
          <button type="button" className="btn btn-sm" onClick={() => onStelle(null)}>
            {tr('Zur Partie')}
          </button>
        </p>
      )}
      {besser && !zeigtBesser && (
        <button type="button" className="btn btn-sm" onClick={() => onStelle(besser.nr)}>
          {tr('Besseren Zug auf dem Brett zeigen')}
        </button>
      )}
      {children}
      {san.length > 0 && (
        <ol className="sch-zuege" aria-label={tr('Züge')}>
          {Array.from({ length: Math.ceil(san.length / 2) }, (_, i) => (
            <li key={i}>
              {[2 * i, 2 * i + 1].map(
                (nr) =>
                  san[nr] && (
                    <button
                      key={nr}
                      type="button"
                      className={jetzt === nr + 1 ? 'ist-hier' : undefined}
                      aria-current={jetzt === nr + 1 ? 'step' : undefined}
                      onClick={() => gehen(nr + 1)}
                    >
                      {anzeige(san[nr]!)}
                    </button>
                  ),
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
