import { useMemo, useState } from 'react';
import type { AufgabeDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { memberName, useMembers } from '../polls/usePoll.js';
import { aufgabenApi, nurGeaendert } from './aufgabenApi.js';
import {
  BESCHREIBUNG_MAX,
  ERINNERN_WAHL,
  PRIORITAETEN,
  TITEL_MAX,
  isoNachLokal,
  lokalNachIso,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

interface Props {
  conversationId: string;
  /** Bearbeiten statt anlegen. */
  aufgabe?: AufgabeDto;
  /** „Aufgabe zum Termin“: gebunden, Frist ohne Angabe = Beginn. */
  termin?: { id: string; titel: string; beginn: string };
  onClose: () => void;
  onSaved?: (a: AufgabeDto) => void;
}

/** Anlegen und Bearbeiten einer Aufgabe – ein Blatt für beides. */
export function AufgabeSheet({ conversationId, aufgabe, termin, onClose, onSaved }: Props) {
  const myId = useMyId();
  const members = useMembers(conversationId);
  const personen = useMemo(
    () =>
      Object.keys(members).sort((a, b) =>
        memberName(members, a, myId).localeCompare(memberName(members, b, myId)),
      ),
    [members, myId],
  );
  const [titel, setTitel] = useState(aufgabe?.titel ?? '');
  const [beschreibung, setBeschreibung] = useState(aufgabe?.beschreibung ?? '');
  const [zustaendig, setZustaendig] = useState<string[]>(aufgabe?.zustaendig ?? []);
  const [werWill, setWerWill] = useState(aufgabe?.werWill ?? false);
  const [frist, setFrist] = useState(
    isoNachLokal(aufgabe?.frist ?? (termin ? termin.beginn : null)),
  );
  const [erinnern, setErinnern] = useState<number | null>(aufgabe?.erinnernMin ?? null);
  const [prioritaet, setPrioritaet] = useState<1 | 2 | 3 | null>(aufgabe?.prioritaet ?? null);
  const [terminBindung, setTerminBindung] = useState(
    aufgabe ? aufgabe.eventId : (termin?.id ?? null),
  );
  const [speichert, setSpeichert] = useState(false);
  const terminTitel = aufgabe?.eventTitel ?? termin?.titel;

  function umschalten(id: string) {
    setZustaendig((alt) => (alt.includes(id) ? alt.filter((x) => x !== id) : [...alt, id]));
    setWerWill(false);
  }

  async function speichern() {
    const t = titel.trim();
    if (!t) {
      toast(tr('Die Aufgabe braucht einen Titel'), 'error');
      return;
    }
    const fristIso = lokalNachIso(frist);
    if (erinnern && !fristIso) {
      toast(tr('Eine Erinnerung braucht eine Frist'), 'error');
      return;
    }
    const body = {
      titel: t,
      beschreibung: beschreibung.trim() || null,
      zustaendig,
      werWill: werWill && zustaendig.length === 0,
      frist: fristIso,
      eventId: terminBindung,
      erinnernMin: fristIso ? erinnern : null,
      prioritaet,
    };
    setSpeichert(true);
    try {
      const neu = aufgabe
        ? await aufgabenApi.aendern(aufgabe.id, nurGeaendert(aufgabe, body))
        : await aufgabenApi.anlegen({ ...body, conversationId });
      onSaved?.(neu);
      onClose();
    } catch (fehler) {
      toast(
        fehler instanceof ApiError ? fehler.message : tr('Die Aufgabe wurde nicht gespeichert'),
        'error',
      );
    } finally {
      setSpeichert(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={aufgabe ? tr('Aufgabe bearbeiten') : termin ? tr('Aufgabe zum Termin') : tr('Aufgabe')}
    >
      <div className="field">
        <label htmlFor="aufgabe-titel">{tr('Was ist zu tun?')}</label>
        <input
          id="aufgabe-titel"
          className="input"
          value={titel}
          maxLength={TITEL_MAX}
          placeholder={tr('z. B. Getränke besorgen')}
          onChange={(e) => setTitel(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="aufgabe-beschreibung">{tr('Beschreibung (optional)')}</label>
        <textarea
          id="aufgabe-beschreibung"
          className="textarea"
          rows={2}
          value={beschreibung}
          maxLength={BESCHREIBUNG_MAX}
          onChange={(e) => setBeschreibung(e.target.value)}
        />
      </div>
      <fieldset className="field aufgabe-wer">
        <legend>{tr('Zuständig')}</legend>
        <label className="aufgabe-option">
          <input
            type="checkbox"
            checked={werWill && zustaendig.length === 0}
            onChange={(e) => {
              setWerWill(e.target.checked);
              if (e.target.checked) setZustaendig([]);
            }}
          />
          <span>{tr('Wer will – jeder kann sie übernehmen')}</span>
        </label>
        <div className="aufgabe-personen">
          {personen.map((id) => (
            <label key={id} className="aufgabe-option">
              <input
                type="checkbox"
                checked={zustaendig.includes(id)}
                onChange={() => umschalten(id)}
              />
              <span>{memberName(members, id, myId)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="aufgabe-frist">{tr('Frist (optional)')}</label>
        <input
          id="aufgabe-frist"
          type="datetime-local"
          className="input"
          value={frist}
          onChange={(e) => setFrist(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="aufgabe-erinnern">{tr('Erinnerung')}</label>
        <select
          id="aufgabe-erinnern"
          className="input"
          value={erinnern ?? ''}
          disabled={!frist}
          onChange={(e) => setErinnern(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">{tr('Keine')}</option>
          {ERINNERN_WAHL.map((w) => (
            <option key={w.minuten} value={w.minuten}>
              {w.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="aufgabe-prio">{tr('Priorität')}</label>
        <select
          id="aufgabe-prio"
          className="input"
          value={prioritaet ?? ''}
          onChange={(e) =>
            setPrioritaet(e.target.value ? (Number(e.target.value) as 1 | 2 | 3) : null)
          }
        >
          <option value="">{tr('Ohne')}</option>
          {PRIORITAETEN.map((p) => (
            <option key={p.wert} value={p.wert}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      {terminBindung && terminTitel && (
        <div className="field">
          <span className="muted">
            {tr('📅 Gehört zum Termin „{terminTitel}“', { terminTitel })}
          </span>
          {aufgabe && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setTerminBindung(null)}
            >
              {tr('Vom Termin lösen')}
            </button>
          )}
        </div>
      )}
      <div className="row aufgabe-knoepfe">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          {tr('Abbrechen')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={speichert}
          onClick={() => void speichern()}
        >
          {aufgabe ? tr('Speichern') : tr('Aufgabe anlegen')}
        </button>
      </div>
    </Sheet>
  );
}
