import { useCallback, useMemo, useState } from 'react';
import type { AufgabeDto } from '@initiative/shared';
import { Spinner } from '../../components/Feedback.js';
import { useMyId } from '../../state/session.js';
import { AufgabeKarte } from './AufgabeKarte.js';
import { filtern, type StatusFilter } from './helpers.js';
import { tr } from '../../lib/sprache.js';

interface Props {
  liste: AufgabeDto[];
  laedt: boolean;
  fehler: boolean;
  setzen: (a: AufgabeDto) => void;
  neuLaden: () => void;
  /** Filter „Meine“ anbieten (nicht unter „Meine Aufgaben“). */
  meineFilter?: boolean;
  chatNamen?: Record<string, string>;
  leer: string;
}

/** Offen / erledigt / alle, optional „nur meine“ – gefiltert im Gerät. */
export function AufgabenListe({
  liste,
  laedt,
  fehler,
  setzen,
  neuLaden,
  meineFilter = true,
  chatNamen,
  leer,
}: Props) {
  const myId = useMyId();
  const [status, setStatus] = useState<StatusFilter>('offen');
  const [nurMeine, setNurMeine] = useState(false);
  const sichtbar = useMemo(
    () => filtern(liste, status, nurMeine, myId),
    [liste, status, nurMeine, myId],
  );
  const offen = liste.filter((a) => !a.erledigtAt).length;
  const entfernen = useCallback(() => neuLaden(), [neuLaden]);

  return (
    <div className="stack">
      <div className="aufgabe-filter" role="group" aria-label={tr('Filter')}>
        {(['offen', 'erledigt', 'alle'] as const).map((s) => (
          <button
            key={s}
            type="button"
            className={`btn btn-sm${status === s ? ' btn-primary' : ''}`}
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
          >
            {s === 'offen'
              ? tr('Offen ({offen})', { offen })
              : s === 'erledigt'
                ? tr('Erledigt')
                : tr('Alle')}
          </button>
        ))}
        {meineFilter && (
          <label className="aufgabe-option">
            <input
              type="checkbox"
              checked={nurMeine}
              onChange={(e) => setNurMeine(e.target.checked)}
            />
            <span>{tr('Nur meine')}</span>
          </label>
        )}
      </div>
      {laedt && liste.length === 0 ? (
        <Spinner label={tr('Aufgaben werden geladen')} />
      ) : fehler ? (
        <p className="muted">
          {tr('Die Aufgaben konnten nicht geladen werden.')}{' '}
          <button type="button" className="btn btn-sm" onClick={neuLaden}>
            {tr('Erneut versuchen')}
          </button>
        </p>
      ) : sichtbar.length === 0 ? (
        <p className="muted">{leer}</p>
      ) : (
        <ul className="aufgabe-liste">
          {sichtbar.map((a) => (
            <li key={a.id}>
              <AufgabeKarte
                aufgabe={a}
                kompakt
                chatName={chatNamen?.[a.conversationId]}
                onAenderung={setzen}
                onGeloescht={entfernen}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
