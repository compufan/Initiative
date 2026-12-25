import { useMemo, useState, type PointerEvent } from 'react';
import { tr } from '../../../lib/sprache.js';
import { Figur, type Farbe } from './Figur.js';
import { erlaubt, feldName, stellung, uci, type Square } from './partie.js';

const FIGUREN: Record<string, string> = {
  p: tr('Bauer'),
  r: tr('Turm'),
  n: tr('Springer'),
  b: tr('Läufer'),
  q: tr('Dame'),
  k: tr('König'),
};

interface Props {
  fen: string;
  /** Diese Farbe steht unten. */
  unten: Farbe;
  /** Zug in UCI; fehlt er, ist das Brett nur zum Ansehen. */
  onZug?: (zug: string) => void;
  letzter?: string | null;
  /** Ein besserer Zug, als Pfeil. */
  pfeil?: string | null;
}

/** Brett zum Antippen (Figur, dann Feld) oder Ziehen. */
export function Brett({ fen, unten, onZug, letzter, pfeil }: Props) {
  const [wahl, setWahl] = useState<{ feld: Square; fen: string } | null>(null);
  const [umwandeln, setUmwandeln] = useState<{ zug: string; fen: string } | null>(null);
  const [zug, setZug] = useState<{
    feld: Square;
    x: number;
    y: number;
    dx: number;
    dy: number;
  } | null>(null);

  const brett = useMemo(() => stellung(fen), [fen]);
  const felder = useMemo(() => brett.board(), [brett]);
  const moeglich = useMemo(() => (onZug ? erlaubt(fen) : []), [fen, onZug != null]);
  // Eine Wahl gilt nur für die Stellung, in der sie getroffen wurde.
  const gewaehlt = wahl?.fen === fen && onZug ? wahl.feld : null;
  const wandelt = umwandeln?.fen === fen ? umwandeln.zug : null;
  const ziele = new Map(moeglich.filter((m) => m.from === gewaehlt).map((m) => [m.to, m] as const));
  const schach = brett.inCheck() ? brett.findPiece({ type: 'k', color: brett.turn() })[0] : null;

  function ziehen(nach: Square, von = gewaehlt): boolean {
    const passende = moeglich.filter((m) => m.from === von && m.to === nach);
    if (passende.length === 0) return false;
    setWahl(null);
    if (passende.length > 1) setUmwandeln({ zug: `${von}${nach}`, fen });
    else onZug?.(uci(passende[0]!));
    return true;
  }

  function tippen(feld: Square) {
    if (!onZug || ziehen(feld)) return;
    const eigene = moeglich.some((m) => m.from === feld);
    setWahl(eigene && feld !== gewaehlt ? { feld, fen } : null);
  }

  const greifen = (e: PointerEvent<HTMLButtonElement>, feld: Square) => {
    if (!moeglich.some((m) => m.from === feld)) return;
    setZug({ feld, x: e.clientX, y: e.clientY, dx: 0, dy: 0 });
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const bewegen = (e: PointerEvent) => {
    if (zug) setZug({ ...zug, dx: e.clientX - zug.x, dy: e.clientY - zug.y });
  };
  const loslassen = (e: PointerEvent) => {
    if (!zug) return;
    setZug(null);
    if (Math.hypot(zug.dx, zug.dy) < 12) return;
    const ziel = document
      .elementsFromPoint(e.clientX, e.clientY)
      .find((el) => el instanceof HTMLElement && el.dataset.feld) as HTMLElement | undefined;
    if (ziel) ziehen(ziel.dataset.feld as Square, zug.feld);
  };

  const reihen = unten === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const mitte = (feld: string) => {
    const s = 'abcdefgh'.indexOf(feld[0]!);
    const r = 8 - Number(feld[1]);
    return unten === 'w' ? [s + 0.5, r + 0.5] : [7.5 - s, 7.5 - r];
  };

  return (
    <div className="sch-rahmen">
      <div className="sch-brett" role="grid" aria-label={tr('Schachbrett')}>
        {reihen.map((r, zeile) => (
          <div className="sch-reihe" role="row" key={r}>
            {reihen.map((s, spalte) => {
              const feld = feldName(r, s);
              const figur = felder[r]![s];
              const ziel = ziele.get(feld);
              const gezogen = zug?.feld === feld && Math.hypot(zug.dx, zug.dy) >= 6;
              const klassen = [
                'sch-feld',
                (r + s) % 2 ? 'ist-dunkel' : '',
                letzter && (letzter.startsWith(feld) || letzter.slice(2, 4) === feld)
                  ? 'ist-letzter'
                  : '',
                gewaehlt === feld ? 'ist-wahl' : '',
                schach === feld ? 'ist-schach' : '',
                ziel ? (figur ? 'ist-schlag' : 'ist-ziel') : '',
              ];
              const name = figur
                ? figur.color === 'w'
                  ? tr('{feld}, {figur} weiß', { feld, figur: FIGUREN[figur.type]! })
                  : tr('{feld}, {figur} schwarz', { feld, figur: FIGUREN[figur.type]! })
                : tr('{feld}, leer', { feld });
              return (
                <button
                  key={s}
                  type="button"
                  role="gridcell"
                  data-feld={feld}
                  className={klassen.filter(Boolean).join(' ')}
                  aria-label={ziel ? tr('{name}, erreichbar', { name }) : name}
                  aria-selected={gewaehlt === feld}
                  aria-disabled={!onZug}
                  onClick={() => tippen(feld)}
                  onPointerDown={(e) => greifen(e, feld)}
                  onPointerMove={bewegen}
                  onPointerUp={loslassen}
                  onPointerCancel={() => setZug(null)}
                >
                  {spalte === 0 && <span className="sch-zahl">{8 - r}</span>}
                  {zeile === 7 && <span className="sch-buchstabe">{'abcdefgh'[s]}</span>}
                  {figur && (
                    <span
                      className={gezogen ? 'sch-stein ist-gezogen' : 'sch-stein'}
                      style={
                        gezogen
                          ? { transform: `translate(${zug.dx}px, ${zug.dy}px) scale(1.2)` }
                          : undefined
                      }
                    >
                      <Figur art={figur.type} farbe={figur.color} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {pfeil && <Pfeil von={mitte(pfeil.slice(0, 2))} nach={mitte(pfeil.slice(2, 4))} />}
      {wandelt && (
        <div className="sch-umwandeln" role="group" aria-label={tr('Umwandeln in')}>
          {['q', 'r', 'b', 'n'].map((art) => (
            <button
              key={art}
              type="button"
              className="btn"
              aria-label={FIGUREN[art]}
              onClick={() => {
                setUmwandeln(null);
                onZug?.(wandelt + art);
              }}
            >
              <Figur art={art} farbe={brett.turn()} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Pfeil({ von, nach }: { von: number[]; nach: number[] }) {
  const [x1, y1] = von as [number, number];
  const [x2, y2] = nach as [number, number];
  const l = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [ex, ey] = [(x2 - x1) / l, (y2 - y1) / l];
  // Die Spitze endet kurz vor der Feldmitte, der Strich dort, wo sie beginnt.
  const [sx, sy] = [x2 - ex * 0.45, y2 - ey * 0.45];
  const [px, py] = [x2 - ex * 0.05, y2 - ey * 0.05];
  return (
    <svg className="sch-pfeil" viewBox="0 0 8 8" aria-hidden="true">
      <line x1={x1} y1={y1} x2={sx} y2={sy} />
      <polygon
        points={`${px},${py} ${sx - ey * 0.24},${sy + ex * 0.24} ${sx + ey * 0.24},${sy - ex * 0.24}`}
      />
    </svg>
  );
}
