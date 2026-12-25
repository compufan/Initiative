import type { SchachState } from '@initiative/shared';
import type { GameMiniBoardProps } from '../boards/registry.js';
import { Figur } from './Figur.js';

/** Die Stellung im Kleinen, für Karte und Liste – ohne chess.js. */
export function SchachMini({ session }: GameMiniBoardProps) {
  const fen = (session.state as Partial<SchachState> | null)?.fen;
  const reihen = (typeof fen === 'string' ? fen.split(' ')[0]! : '8/8/8/8/8/8/8/8').split('/');
  return (
    <div className="sch-mini" aria-hidden="true">
      {reihen.flatMap((reihe, r) =>
        [...reihe.replace(/\d/g, (z) => ' '.repeat(Number(z)))].slice(0, 8).map((z, s) => (
          <span key={`${r}${s}`} className={(r + s) % 2 ? 'ist-dunkel' : undefined}>
            {/[pnbrqk]/i.test(z) && (
              <Figur art={z.toLowerCase()} farbe={z === z.toLowerCase() ? 'b' : 'w'} />
            )}
          </span>
        )),
      )}
    </div>
  );
}
