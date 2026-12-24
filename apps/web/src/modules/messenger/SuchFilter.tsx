import type { SuchArt, SuchSortierung } from '@initiative/shared';
import { SORTIERUNGEN, SUCH_ARTEN, ZEITRAEUME, type ZeitraumWahl } from './nachrichtenSuche.js';
import { tr } from '../../lib/sprache.js';

export interface Auswahl {
  wert: string;
  label: string;
}

/**
 * Sortierung, Art, Zeitraum – und wo es passt Chat und Absender. Dieselbe
 * Leiste in der Chatliste und in der Suche im Chat.
 */
export function SuchFilter({
  art,
  onArt,
  sortierung,
  onSortierung,
  zeitraum,
  onZeitraum,
  chats,
  chat,
  onChat,
  absender,
  absenderId,
  onAbsender,
}: {
  art: SuchArt | null;
  onArt: (art: SuchArt | null) => void;
  sortierung: SuchSortierung;
  onSortierung: (wert: SuchSortierung) => void;
  zeitraum: ZeitraumWahl;
  onZeitraum: (wert: ZeitraumWahl) => void;
  chats?: Auswahl[];
  chat?: string;
  onChat?: (id: string) => void;
  absender?: Auswahl[];
  absenderId?: string;
  onAbsender?: (id: string) => void;
}) {
  return (
    <>
      <div className="msg-suche-filter" role="group" aria-label={tr('Art der Nachricht')}>
        {SUCH_ARTEN.map((eintrag) => (
          <button
            key={eintrag.label}
            type="button"
            className={`chip ${art === eintrag.art ? 'is-aktiv' : ''}`}
            aria-pressed={art === eintrag.art}
            onClick={() => onArt(eintrag.art)}
          >
            {eintrag.label}
          </button>
        ))}
      </div>
      <div className="msg-suche-filter" role="group" aria-label={tr('Weitere Filter')}>
        <select
          className="input msg-suche-absender"
          aria-label={tr('Sortierung')}
          value={sortierung}
          onChange={(event) => onSortierung(event.target.value as SuchSortierung)}
        >
          {SORTIERUNGEN.map((s) => (
            <option key={s.wert} value={s.wert}>
              {s.label}
            </option>
          ))}
        </select>
        <select
          className="input msg-suche-absender"
          aria-label={tr('Zeitraum')}
          value={zeitraum.art}
          onChange={(event) =>
            onZeitraum({ ...zeitraum, art: event.target.value as ZeitraumWahl['art'] })
          }
        >
          {ZEITRAEUME.map((z) => (
            <option key={z.wert} value={z.wert}>
              {z.label}
            </option>
          ))}
        </select>
        {chats && onChat && (
          <select
            className="input msg-suche-absender"
            aria-label={tr('Chat')}
            value={chat ?? ''}
            onChange={(event) => onChat(event.target.value)}
          >
            <option value="">{tr('Alle Chats')}</option>
            {chats.map((c) => (
              <option key={c.wert} value={c.wert}>
                {c.label}
              </option>
            ))}
          </select>
        )}
        {absender && onAbsender && absender.length >= 2 && (
          <select
            className="input msg-suche-absender"
            aria-label={tr('Absender')}
            value={absenderId ?? ''}
            onChange={(event) => onAbsender(event.target.value)}
          >
            <option value="">{tr('Alle Absender')}</option>
            {absender.map((a) => (
              <option key={a.wert} value={a.wert}>
                {a.label}
              </option>
            ))}
          </select>
        )}
      </div>
      {zeitraum.art === 'eigen' && (
        <div className="msg-suche-filter" role="group" aria-label={tr('Eigener Zeitraum')}>
          <label className="faint" style={{ fontSize: '0.8rem' }}>
            {tr('von')}{' '}
            <input
              type="date"
              className="input msg-suche-absender"
              value={zeitraum.von}
              onChange={(event) => onZeitraum({ ...zeitraum, von: event.target.value })}
            />
          </label>
          <label className="faint" style={{ fontSize: '0.8rem' }}>
            {tr('bis')}{' '}
            <input
              type="date"
              className="input msg-suche-absender"
              value={zeitraum.bis}
              onChange={(event) => onZeitraum({ ...zeitraum, bis: event.target.value })}
            />
          </label>
        </div>
      )}
    </>
  );
}
