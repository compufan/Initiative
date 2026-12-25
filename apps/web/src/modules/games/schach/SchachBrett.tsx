import { useMemo, useState } from 'react';
import type { SchachState } from '@initiative/shared';
import { tr } from '../../../lib/sprache.js';
import { useMyId } from '../../../state/session.js';
import { Toggle } from '../../profile/Toggle.js';
import { BoardStatus } from '../boards/BoardStatus.js';
import type { GameBoardProps } from '../boards/registry.js';
import { nameFrom, useUserLookup } from '../helpers.js';
import { Analyse } from './Analyse.js';
import type { ZugUrteil } from './auswertung.js';
import { brettZeigen, grundText, Hinweise, PartieAnsicht } from './Ansicht.js';
import type { Farbe } from './Figur.js';
import { useHilfe, useMaschine } from './hilfe.js';

/** Schach gegen einen Menschen. */
export function SchachBrett({ session, mySeat, onMove, busy }: GameBoardProps) {
  const s = session.state as SchachState;
  const myId = useMyId();
  const ids = useMemo(() => session.players.map((p) => p.userId), [session.players]);
  const users = useUserLookup(ids);
  const [stelle, setStelle] = useState<number | null>(null);
  const [gezeigt, setGezeigt] = useState<ZugUrteil | null>(null);
  const maschine = useMaschine();

  const laeuft = session.status === 'active';
  const farbeVon = (sitz: number): Farbe => (sitz === s.weiss ? 'w' : 'b');
  const farbe = mySeat == null ? null : farbeVon(mySeat);
  const beideWachsam = s.wachsam[0] && s.wachsam[1];
  const hilfe = useHilfe({
    zuege: s.zuege,
    farbe,
    wachsam: beideWachsam,
    hinweise: mySeat != null && s.hinweise[mySeat] === true,
    laeuft,
    maschine,
  });
  const nameVon = (sitz: number) => {
    const id = session.players.find((p) => p.seat === sitz)?.userId;
    if (!id) return tr('Freier Platz');
    return id === myId ? tr('Du') : nameFrom(users, id);
  };
  const er = mySeat == null ? null : 1 - mySeat;
  const zeigen = (zu: number | null) => {
    setGezeigt(null);
    setStelle(zu);
  };

  return (
    <div className="game-board-wrap">
      <Hinweise {...hilfe} />
      <PartieAnsicht
        zuege={s.zuege}
        unten={farbe ?? 'w'}
        onZug={
          laeuft && !busy && mySeat != null && s.turn === mySeat
            ? (zug) => onMove({ zug })
            : undefined
        }
        besser={hilfe.besser}
        stelle={stelle}
        onStelle={zeigen}
        pfeil={gezeigt?.bester}
      >
        <BoardStatus session={session} />
        {s.grund && <p className="game-hint">{grundText(s.grund)}</p>}
        <p className="game-hint">
          {tr('Weiß: {weiss} · Schwarz: {schwarz}', {
            weiss: nameVon(s.weiss),
            schwarz: nameVon(1 - s.weiss),
          })}
        </p>
      </PartieAnsicht>

      {laeuft && mySeat != null && er != null && (
        <section className="card stack sch-hilfe" aria-label={tr('Hilfe und Remis')}>
          {s.remis === er ? (
            <div className="stack" data-testid="schach-remis">
              <strong>{tr('{name} bietet Remis an.', { name: nameVon(er) })}</strong>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => onMove({ remis: true })}
                >
                  {tr('Annehmen')}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => onMove({ remis: false })}
                >
                  {tr('Ablehnen')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => onMove({ remis: s.remis !== mySeat })}
            >
              {s.remis === mySeat ? tr('Remisangebot zurückziehen') : tr('🤝 Remis anbieten')}
            </button>
          )}
          <Toggle
            label={tr('Auf heikle Züge hinweisen')}
            description={
              beideWachsam
                ? tr('An für euch beide. Der Hinweis verrät nicht, welcher Zug gut ist.')
                : s.wachsam[er]
                  ? tr('{name} möchte das. Es gilt, sobald auch du zustimmst.', {
                      name: nameVon(er),
                    })
                  : s.wachsam[mySeat]
                    ? tr('Wartet auf die Zustimmung von {name}.', { name: nameVon(er) })
                    : tr('Gilt nur, wenn ihr beide zustimmt.')
            }
            checked={s.wachsam[mySeat] === true}
            disabled={busy}
            onChange={(an) => onMove({ wachsam: an })}
          />
          <Toggle
            label={tr('Nach meinen Fehlern zeigen, was besser war')}
            description={
              s.hinweise[er]
                ? tr('Nur für dich; der Zug bleibt bestehen. {name} nutzt das gerade.', {
                    name: nameVon(er),
                  })
                : tr('Nur für dich; der Zug bleibt bestehen. {name} sieht, dass du es nutzt.', {
                    name: nameVon(er),
                  })
            }
            checked={s.hinweise[mySeat] === true}
            disabled={busy}
            onChange={(an) => onMove({ hinweise: an })}
          />
        </section>
      )}
      {!laeuft && session.status !== 'open' && s.zuege.length > 1 && (
        <Analyse
          zuege={s.zuege}
          seiten={(mySeat === 1 ? [1, 0] : [0, 1]).map((sitz) => ({
            farbe: farbeVon(sitz),
            name: nameVon(sitz),
          }))}
          maschine={maschine}
          stelle={stelle}
          onZeigen={(z) => {
            setStelle(z.nr);
            brettZeigen();
            setGezeigt(z);
          }}
        />
      )}
    </div>
  );
}
