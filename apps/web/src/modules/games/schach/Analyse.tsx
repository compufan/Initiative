import { useState } from 'react';
import type { Maschine } from '../../../lib/stockfish/engine.js';
import { tr } from '../../../lib/sprache.js';
import { auswerten, fuerSeite, type Auswertung, type ZugUrteil } from './auswertung.js';
import type { Farbe } from './Figur.js';
import { verlauf, zugName } from './partie.js';

/** Analyse nach der Partie: je Seite, auf Knopfdruck, auf dem eigenen Gerät. */
export function Analyse({
  zuege,
  seiten,
  maschine,
  stelle,
  onZeigen,
}: {
  zuege: string[];
  /** Die eigene Seite zuerst. */
  seiten: { farbe: Farbe; name: string }[];
  maschine: () => Maschine;
  stelle: number | null;
  onZeigen: (zug: ZugUrteil) => void;
}) {
  const [stand, setStand] = useState<Auswertung | null>(null);
  const [lauf, setLauf] = useState<[number, number] | null>(null);
  const [fehler, setFehler] = useState(false);
  const [seite, setSeite] = useState(0);

  async function starten() {
    setFehler(false);
    setLauf([0, zuege.length + 1]);
    try {
      setStand(await auswerten(zuege, maschine(), (a, b) => setLauf([a, b])));
    } catch {
      setFehler(true);
    } finally {
      setLauf(null);
    }
  }

  if (!stand) {
    return (
      <section className="card stack sch-analyse">
        <h2 className="game-section-title">{tr('Analyse')}</h2>
        <p className="game-note">
          {tr(
            'Stockfish sieht sich jeden Zug an und zeigt, wo etwas Besseres möglich war. Gerechnet wird auf diesem Gerät.',
          )}
        </p>
        {fehler && (
          <p className="sch-hinweis" role="alert">
            {tr(
              'Stockfish ließ sich nicht starten. Prüfe die Verbindung und versuch es noch einmal.',
            )}
          </p>
        )}
        {lauf ? (
          <>
            <progress className="sch-fortschritt" value={lauf[0]} max={lauf[1]} />
            <p className="game-note" role="status">
              {tr('Stellung {fertig} von {von} …', { fertig: lauf[0] + 1, von: lauf[1] })}
            </p>
          </>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => void starten()}>
            {tr('Partie analysieren')}
          </button>
        )}
      </section>
    );
  }

  const { farbe } = seiten[seite]!;
  const wer = fuerSeite(stand, farbe);
  const { fens } = verlauf(zuege);
  return (
    <section className="card stack sch-analyse" data-testid="schach-analyse">
      <h2 className="game-section-title">{tr('Analyse')}</h2>
      <div className="sch-seiten" role="group" aria-label={tr('Wessen Züge')}>
        {seiten.map((s, i) => (
          <button
            key={s.farbe}
            type="button"
            className={i === seite ? 'btn btn-primary btn-sm' : 'btn btn-sm'}
            aria-pressed={i === seite}
            onClick={() => setSeite(i)}
          >
            {s.name}
          </button>
        ))}
      </div>
      <p className="sch-genau">
        <strong>{wer.genauigkeit == null ? '–' : `${wer.genauigkeit} %`}</strong>{' '}
        {tr('Genauigkeit')}
      </p>
      <p className="game-note">
        {tr('Ungenau: {ungenau} · Fehler: {fehler} · Grobe Fehler: {patzer}', {
          ungenau: wer.ungenau,
          fehler: wer.fehler,
          patzer: wer.patzer,
        })}
      </p>
      <Kurve kurve={stand.kurve} stelle={stelle} />
      {wer.lehrreich.length === 0 ? (
        <p className="game-note">{tr('Keine großen Fehler – stark gespielt.')}</p>
      ) : (
        <ul className="sch-lehren">
          {wer.lehrreich.map((z) => (
            <li key={z.nr}>
              <button type="button" onClick={() => onZeigen(z)}>
                <span aria-hidden="true">{z.urteil === 'patzer' ? '❗' : '💡'}</span>{' '}
                {tr('Zug {nr}: {gespielt} – besser {besser}', {
                  nr: Math.floor(z.nr / 2) + 1,
                  gespielt: zugName(fens[z.nr]!, zuege[z.nr]!),
                  besser: z.bester ? zugName(fens[z.nr]!, z.bester) : '–',
                })}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Verlauf der Gewinnaussicht: hell gehört Weiss, dunkel Schwarz. */
function Kurve({ kurve, stelle }: { kurve: number[]; stelle: number | null }) {
  const b = Math.max(1, kurve.length - 1);
  const punkte = kurve.map((w, i) => `${i},${100 - w}`).join(' ');
  const hier = stelle ?? b;
  return (
    <figure className="sch-kurve">
      <svg viewBox={`0 0 ${b} 100`} preserveAspectRatio="none" aria-hidden="true">
        <rect width={b} height="100" className="ist-schwarz" />
        <polygon points={`0,100 ${punkte} ${b},100`} className="ist-weiss" />
        <line x1="0" y1="50" x2={b} y2="50" className="ist-mitte" />
        <line x1={hier} y1="0" x2={hier} y2="100" className="ist-hier" />
      </svg>
      <figcaption className="game-note">
        {tr('Gewinnaussicht im Verlauf: Hell steht für Weiß, Dunkel für Schwarz.')}
      </figcaption>
    </figure>
  );
}
