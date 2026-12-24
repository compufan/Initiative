import { useCallback, useEffect, useState } from 'react';
import type { CalendarEventDto, FahrtenDto } from '@initiative/shared';
import { ApiError } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { isoNachLokal, lokalNachIso } from '../aufgaben/helpers.js';
import { kannAnfragen, meinStand, plaetzeText } from './fahrten.js';
import { fahrtenApi } from './fahrtenApi.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

interface Props {
  event: CalendarEventDto;
  name: (userId: string) => string;
}

function zeit(iso: string): string {
  return new Date(iso).toLocaleString(gebiet(), {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Mitfahrgelegenheiten: „Ich fahre“ und „Suche Mitfahrt“ am Termin. Nur für
 * Eingeladene (der Server liefert sonst 404); live über `fahrten.updated`.
 */
export function EventFahrten({ event, name }: Props) {
  const myId = useMyId();
  const [fahrten, setFahrten] = useState<FahrtenDto | null>(null);
  const [form, setForm] = useState<'angebot' | 'gesuch' | null>(null);
  const [ort, setOrt] = useState('');
  const [abfahrt, setAbfahrt] = useState('');
  const [plaetze, setPlaetze] = useState(3);
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const abgesagt = event.status === 'cancelled';

  const laden = useCallback(() => {
    fahrtenApi
      .liste(event.id)
      .then(setFahrten)
      .catch(() => setFahrten(null));
  }, [event.id]);

  useEffect(() => {
    laden();
    return realtime.on('fahrten.updated', ({ eventId }) => {
      if (eventId === event.id) laden();
    });
  }, [event.id, laden]);

  useEffect(() => realtime.nachVerbindung(laden), [laden]);

  async function tun(aktion: () => Promise<FahrtenDto | void>, fehlerText: string) {
    if (busy) return;
    setBusy(true);
    try {
      const neu = await aktion();
      if (neu) setFahrten(neu);
      else laden();
    } catch (fehler) {
      toast(fehler instanceof ApiError ? fehler.message : fehlerText, 'error');
    } finally {
      setBusy(false);
    }
  }

  function oeffnen(art: 'angebot' | 'gesuch') {
    setForm(art);
    setOrt('');
    // Vorschlag: eine halbe Stunde vor Beginn.
    setAbfahrt(
      isoNachLokal(new Date(new Date(event.startsAt).getTime() - 30 * 60_000).toISOString()),
    );
    setPlaetze(3);
    setAuto(false);
  }

  async function eintragen() {
    if (!form) return;
    await tun(
      () =>
        fahrtenApi.eintragen(event.id, {
          art: form,
          ort: ort.trim() || null,
          ...(form === 'angebot'
            ? { abfahrt: lokalNachIso(abfahrt), plaetze, autoBestaetigen: auto }
            : {}),
        }),
      tr('Nicht eingetragen'),
    );
    setForm(null);
  }

  if (!fahrten) return null;
  const stand = meinStand(fahrten, myId);
  const leer = fahrten.angebote.length === 0 && fahrten.gesuche.length === 0;

  return (
    <section className="card stack" aria-labelledby="cal-fahrten-titel">
      <h2 id="cal-fahrten-titel" className="cal-block-title">
        {tr('Mitfahrgelegenheiten')}
      </h2>
      {leer && (
        <p className="cal-hint">{tr('Noch niemand hat eine Fahrt angeboten oder gesucht.')}</p>
      )}
      {fahrten.angebote.length > 0 && (
        <ul className="fahrt-liste">
          {fahrten.angebote.map((a) => {
            const meins = a.userId === myId;
            const bestaetigt = a.anfragen.filter((x) => x.status === 'bestaetigt');
            const offen = a.anfragen.filter((x) => x.status === 'offen');
            const meineAnfrage = a.anfragen.find((x) => x.userId === myId);
            return (
              <li
                key={a.id}
                className="fahrt"
                aria-label={tr('Fahrt von {name}', { name: name(a.userId) })}
              >
                <p className="fahrt-kopf">
                  {trx('🚗 {name} fährt', { name: <strong>{name(a.userId)}</strong> })}
                  {a.ort && <> {tr('ab {ort}', { ort: a.ort })}</>}
                  {a.abfahrt && <> · {zeit(a.abfahrt)}</>}
                </p>
                <p className="muted fahrt-plaetze">
                  {plaetzeText(a)}
                  {a.autoBestaetigen && tr(' · ohne Rückfrage')}
                </p>
                {bestaetigt.length > 0 && (
                  <p className="fahrt-mit">
                    {tr('Mit dabei: {map}', {
                      map: bestaetigt.map((x) => name(x.userId)).join(', '),
                    })}
                  </p>
                )}
                {meins && offen.length > 0 && (
                  <ul className="fahrt-anfragen">
                    {offen.map((x) => (
                      <li key={x.id}>
                        <span>{tr('{name} möchte mit', { name: name(x.userId) })}</span>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={busy || a.frei === 0}
                          onClick={() =>
                            void tun(() => fahrtenApi.bestaetigen(x.id), tr('Nicht bestätigt'))
                          }
                        >
                          {tr('Mitnehmen')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={busy}
                          onClick={() =>
                            void tun(() => fahrtenApi.ablehnen(x.id), tr('Nicht abgelehnt'))
                          }
                        >
                          {tr('Ablehnen')}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {!meins && meineAnfrage?.status === 'offen' && (
                  <p className="muted">{tr('Angefragt – wartet auf Bestätigung.')}</p>
                )}
                {!meins && meineAnfrage?.status === 'bestaetigt' && (
                  <p className="fahrt-mit">{tr('✓ Du fährst hier mit.')}</p>
                )}
                <div className="fahrt-aktionen">
                  {!abgesagt && kannAnfragen(a, myId, stand) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void tun(() => fahrtenApi.anfragen(a.id), tr('Nicht angefragt'))
                      }
                    >
                      {tr('Platz anfragen')}
                    </button>
                  )}
                  {meineAnfrage && meineAnfrage.status !== 'abgelehnt' && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={busy}
                      onClick={() =>
                        void tun(
                          () => fahrtenApi.zurueckziehen(meineAnfrage.id),
                          tr('Nicht abgesagt'),
                        )
                      }
                    >
                      {meineAnfrage.status === 'bestaetigt'
                        ? tr('Doch nicht mitfahren')
                        : tr('Anfrage zurückziehen')}
                    </button>
                  )}
                  {meins && (
                    <>
                      <label className="aufgabe-option">
                        <input
                          type="checkbox"
                          checked={a.autoBestaetigen}
                          disabled={busy || abgesagt}
                          onChange={(e) =>
                            void tun(
                              () => fahrtenApi.aendern(a.id, { autoBestaetigen: e.target.checked }),
                              tr('Nicht gespeichert'),
                            )
                          }
                        />
                        <span>{tr('Ohne Rückfrage mitnehmen')}</span>
                      </label>
                      {bestaetigt.map((x) => (
                        <button
                          key={x.id}
                          type="button"
                          className="btn btn-sm btn-ghost"
                          disabled={busy}
                          onClick={() =>
                            void tun(() => fahrtenApi.zurueckziehen(x.id), tr('Nicht ausgetragen'))
                          }
                        >
                          {tr('{name} austragen', { name: name(x.userId) })}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={busy}
                        onClick={() => {
                          if (
                            !window.confirm(tr('Fahrt absagen? Mitfahrende werden benachrichtigt.'))
                          )
                            return;
                          void tun(() => fahrtenApi.austragen(a.id), tr('Nicht abgesagt'));
                        }}
                      >
                        {tr('Fahrt absagen')}
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {fahrten.gesuche.length > 0 && (
        <ul className="fahrt-liste">
          {fahrten.gesuche.map((g) => (
            <li key={g.id} className="fahrt">
              <span>
                {trx('🙋 {name} sucht eine Mitfahrt', { name: <strong>{name(g.userId)}</strong> })}
                {g.ort && <> {tr('ab {ort}', { ort: g.ort })}</>}
              </span>
              {g.userId === myId && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={busy}
                  onClick={() => void tun(() => fahrtenApi.austragen(g.id), tr('Nicht entfernt'))}
                >
                  {tr('Nicht mehr suchen')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!abgesagt && form === null && (
        <div className="fahrt-aktionen">
          {!stand.angebot && (
            <button type="button" className="btn btn-sm" onClick={() => oeffnen('angebot')}>
              {tr('🚗 Ich fahre')}
            </button>
          )}
          {!stand.gesuchId && !stand.anfrage && !stand.angebot && (
            <button type="button" className="btn btn-sm" onClick={() => oeffnen('gesuch')}>
              {tr('🙋 Suche Mitfahrt')}
            </button>
          )}
        </div>
      )}
      {form && (
        <div className="stack fahrt-form">
          <div className="field">
            <label htmlFor="fahrt-ort">
              {form === 'angebot' ? tr('Abfahrtsort (optional)') : tr('Von wo? (optional)')}
            </label>
            <input
              id="fahrt-ort"
              className="input"
              value={ort}
              maxLength={200}
              onChange={(e) => setOrt(e.target.value)}
            />
          </div>
          {form === 'angebot' && (
            <>
              <div className="field">
                <label htmlFor="fahrt-abfahrt">{tr('Abfahrtszeit')}</label>
                <input
                  id="fahrt-abfahrt"
                  type="datetime-local"
                  className="input"
                  value={abfahrt}
                  onChange={(e) => setAbfahrt(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="fahrt-plaetze">{tr('Freie Plätze')}</label>
                <input
                  id="fahrt-plaetze"
                  type="number"
                  min={1}
                  max={50}
                  className="input"
                  value={plaetze}
                  onChange={(e) =>
                    setPlaetze(Math.max(1, Math.min(50, Number(e.target.value) || 1)))
                  }
                />
              </div>
              <label className="aufgabe-option">
                <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                <span>{tr('Ohne Rückfrage mitnehmen')}</span>
              </label>
            </>
          )}
          <div className="fahrt-aktionen">
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setForm(null)}>
              {tr('Abbrechen')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => void eintragen()}
            >
              {form === 'angebot' ? tr('Fahrt anbieten') : tr('Gesuch eintragen')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
