import { useEffect, useMemo, useState } from 'react';
import type { CalendarEventDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { api, ApiError } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { isoNachLokal, lokalNachIso } from '../aufgaben/helpers.js';
import { memberName, useMembers } from '../polls/usePoll.js';
import { ausleiheApi } from './ausleiheApi.js';
import { TEXT_MAX, freiImZeitraum } from './logik.js';
import type { GegenstandDto } from './typen.js';
import { gebiet, tr } from '../../lib/sprache.js';

interface Props {
  gegenstand: GegenstandDto;
  onClose: () => void;
  onFertig?: (g: GegenstandDto) => void;
}

/**
 * Ausleihen, reservieren oder (wer verwaltet) direkt verleihen. Ohne Beginn
 * gilt „ab jetzt“; ein Beginn in der Zukunft wird zur Reservierung.
 */
export function AusleihenFormular({ gegenstand: g, onClose, onFertig }: Props) {
  const myId = useMyId();
  const members = useMembers(g.conversationId);
  const verwalten = g.rechte.verwalten;
  const [menge, setMenge] = useState('1');
  const [von, setVon] = useState('');
  const [bis, setBis] = useState(isoNachLokal(new Date(Date.now() + 7 * 86_400_000).toISOString()));
  const [notiz, setNotiz] = useState('');
  const [fuer, setFuer] = useState(g.besitzerId === myId ? '' : myId);
  const [termin, setTermin] = useState('');
  const [termine, setTermine] = useState<CalendarEventDto[]>([]);
  const [busy, setBusy] = useState(false);

  // Anstehende Termine dieses Chats – zum Verknüpfen (optional).
  useEffect(() => {
    let weg = false;
    const ab = new Date();
    const bisT = new Date(ab.getTime() + 120 * 86_400_000);
    api.calendar
      .events({ from: ab.toISOString(), to: bisT.toISOString(), conversationId: g.conversationId })
      .then(({ items }) => {
        if (!weg) setTermine(items.slice(0, 30));
      })
      .catch(() => {});
    return () => {
      weg = true;
    };
  }, [g.conversationId]);

  const personen = useMemo(
    () =>
      Object.keys(members)
        .filter((id) => id !== g.besitzerId)
        .sort((a, b) => memberName(members, a, myId).localeCompare(memberName(members, b, myId))),
    [members, myId, g.besitzerId],
  );

  const vonIso = lokalNachIso(von);
  const bisIso = lokalNachIso(bis);
  const beginn = vonIso ? new Date(vonIso) : new Date();
  const zukunft = beginn.getTime() > Date.now() + 5 * 60_000;
  const frei = freiImZeitraum(g, beginn, bisIso ? new Date(bisIso) : null);

  async function absenden() {
    const m = Number(menge);
    if (!Number.isInteger(m) || m < 1 || m > g.menge) {
      toast(tr('Zwischen 1 und {menge} Stück', { menge: g.menge }), 'error');
      return;
    }
    if (zukunft && !bisIso) {
      toast(tr('Eine Reservierung braucht ein Rückgabedatum'), 'error');
      return;
    }
    if (bisIso && new Date(bisIso) <= beginn) {
      toast(tr('Das Rückgabedatum muss nach dem Beginn liegen'), 'error');
      return;
    }
    if (!fuer) {
      toast(tr('Für wen?'), 'error');
      return;
    }
    setBusy(true);
    try {
      const neu = await ausleiheApi.ausleihen(g.id, {
        menge: m,
        von: vonIso,
        bis: bisIso,
        notiz: notiz.trim() || null,
        eventId: termin || null,
        entleiherId: fuer === myId ? null : fuer,
      });
      toast(
        verwalten
          ? zukunft
            ? tr('Reserviert')
            : tr('Verliehen')
          : tr('Angefragt – der Besitzer bestätigt'),
        'success',
      );
      onFertig?.(neu);
      onClose();
    } catch (fehler) {
      toast(fehler instanceof ApiError ? fehler.message : tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const knopf = verwalten
    ? zukunft
      ? tr('Reservieren')
      : tr('Verleihen')
    : zukunft
      ? tr('Reservierung anfragen')
      : tr('Ausleihen anfragen');

  return (
    <Sheet open onClose={onClose} title={tr('„{name}“ ausleihen', { name: g.name })}>
      {verwalten && (
        <div className="field">
          <label htmlFor="inv-fuer">{tr('Für')}</label>
          <select
            id="inv-fuer"
            className="input"
            value={fuer}
            onChange={(e) => setFuer(e.target.value)}
          >
            {!personen.includes(fuer) && <option value="">{tr('Bitte wählen')}</option>}
            {personen.map((id) => (
              <option key={id} value={id}>
                {memberName(members, id, myId)}
              </option>
            ))}
          </select>
        </div>
      )}
      {g.menge > 1 && (
        <div className="field">
          <label htmlFor="inv-a-menge">{tr('Wie viele? (von {menge})', { menge: g.menge })}</label>
          <input
            id="inv-a-menge"
            className="input"
            type="number"
            inputMode="numeric"
            min={1}
            max={g.menge}
            value={menge}
            onChange={(e) => setMenge(e.target.value)}
          />
        </div>
      )}
      <div className="row inv-zwei">
        <div className="field">
          <label htmlFor="inv-von">{tr('Ab (leer: jetzt)')}</label>
          <input
            id="inv-von"
            type="datetime-local"
            className="input"
            value={von}
            onChange={(e) => setVon(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="inv-bis">{tr('Zurück bis')}</label>
          <input
            id="inv-bis"
            type="datetime-local"
            className="input"
            value={bis}
            onChange={(e) => setBis(e.target.value)}
          />
        </div>
      </div>
      <p className={`inv-hinweis ${frei < Number(menge || 1) ? 'inv-warnung' : 'muted'}`}>
        {frei <= 0
          ? tr('In diesem Zeitraum ist nichts frei.')
          : tr('In diesem Zeitraum frei: {frei} von {menge}', { frei, menge: g.menge })}
        {zukunft && tr(' · wird eine Reservierung')}
      </p>
      {termine.length > 0 && (
        <div className="field">
          <label htmlFor="inv-termin">{tr('Für einen Termin (optional)')}</label>
          <select
            id="inv-termin"
            className="input"
            value={termin}
            onChange={(e) => setTermin(e.target.value)}
          >
            <option value="">{tr('Kein Termin')}</option>
            {termine.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} – {new Date(t.startsAt).toLocaleDateString(gebiet())}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor="inv-notiz">{tr('Notiz zur Übergabe (optional)')}</label>
        <textarea
          id="inv-notiz"
          className="textarea"
          rows={2}
          value={notiz}
          maxLength={TEXT_MAX}
          placeholder={tr('z. B. Abholung Samstag am Vereinsheim')}
          onChange={(e) => setNotiz(e.target.value)}
        />
      </div>
      <div className="row inv-knoepfe">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          {tr('Abbrechen')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void absenden()}
        >
          {knopf}
        </button>
      </div>
    </Sheet>
  );
}
