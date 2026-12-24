import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { AufgabeDto } from '@initiative/shared';
import { ApiError } from '../../lib/api.js';
import { sofortOderSpaeter } from '../../lib/warteschlange.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { memberName, useMembers } from '../polls/usePoll.js';
import { AufgabeSheet } from './AufgabeSheet.js';
import { aufgabenApi } from './aufgabenApi.js';
import { fristText, istUeberfaellig, prioritaetLabel, rechte } from './helpers.js';
import { useIchAdmin } from './useAufgaben.js';
import { tr } from '../../lib/sprache.js';

interface Props {
  aufgabe: AufgabeDto;
  /** Neuer Stand nach einer eigenen Aktion (bevor das Echtzeit-Ereignis kommt). */
  onAenderung: (a: AufgabeDto) => void;
  onGeloescht?: () => void;
  /** In Listen: ohne Beschreibung, mit Chat-Link statt Termin-Link. */
  kompakt?: boolean;
  chatName?: string;
}

/**
 * Eine Aufgabe als Karte – im Chat, in der Liste des Chats, am Termin und
 * unter „Meine Aufgaben“. Was man darf, rechnet `rechte` wie der Server.
 */
/**
 * Abhaken/Öffnen – offline wartet es (`lib/warteschlange.ts`). Der Stand, den
 * man sah, geht mit: Hat jemand die Aufgabe inzwischen geändert, lehnt der
 * Server ab (409), und es gilt sein Stand.
 */
function haken(aufgabe: AufgabeDto, erledigt: boolean, myId: string): Promise<AufgabeDto> {
  return sofortOderSpaeter<AufgabeDto>(
    {
      schluessel: `aufgabe:${aufgabe.id}:erledigt`,
      art: 'aufgabe',
      methode: 'POST',
      pfad: `/aufgaben/${aufgabe.id}/${erledigt ? 'erledigt' : 'oeffnen'}`,
      kopfzeilen: { 'x-initiative-stand': aufgabe.updatedAt },
      bezeichnung: `„${aufgabe.titel}“ ${erledigt ? 'abhaken' : tr('wieder öffnen')}`,
    },
    {
      ...aufgabe,
      erledigtAt: erledigt ? new Date().toISOString() : null,
      erledigtVon: erledigt ? myId : null,
    },
  );
}

export function AufgabeKarte({ aufgabe, onAenderung, onGeloescht, kompakt, chatName }: Props) {
  const myId = useMyId();
  const admin = useIchAdmin(aufgabe.conversationId);
  const members = useMembers(aufgabe.conversationId);
  const [bearbeiten, setBearbeiten] = useState(false);
  const [busy, setBusy] = useState(false);
  const r = rechte(aufgabe, myId, admin);
  const erledigt = Boolean(aufgabe.erledigtAt);
  const ueberfaellig = istUeberfaellig(aufgabe);
  const prio = prioritaetLabel(aufgabe.prioritaet);

  async function ausfuehren(aktion: () => Promise<AufgabeDto | void>, fehlerText: string) {
    if (busy) return;
    setBusy(true);
    try {
      const neu = await aktion();
      if (neu) onAenderung(neu);
    } catch (fehler) {
      toast(fehler instanceof ApiError ? fehler.message : fehlerText, 'error');
    } finally {
      setBusy(false);
    }
  }

  const wer =
    aufgabe.zustaendig.length > 0
      ? aufgabe.zustaendig.map((id) => memberName(members, id, myId)).join(', ')
      : tr('Wer will?');

  return (
    <article
      className={`aufgabe-karte${erledigt ? ' is-erledigt' : ''}${ueberfaellig ? ' is-ueberfaellig' : ''}`}
      aria-label={tr('Aufgabe: {titel}', { titel: aufgabe.titel })}
    >
      <div className="aufgabe-kopf">
        <button
          type="button"
          className="aufgabe-haken"
          role="checkbox"
          aria-checked={erledigt}
          aria-label={erledigt ? tr('Wieder öffnen') : tr('Abhaken')}
          disabled={!r.abhaken || busy}
          onClick={() =>
            void ausfuehren(() => haken(aufgabe, !erledigt, myId), tr('Nicht gespeichert'))
          }
        >
          {erledigt ? '✓' : ''}
        </button>
        <div className="aufgabe-text">
          <h3 className="aufgabe-titel">{aufgabe.titel}</h3>
          <p className="aufgabe-meta">
            <span>👤 {wer}</span>
            {aufgabe.frist && (
              <span className={ueberfaellig ? 'aufgabe-ueberfaellig' : undefined}>
                {ueberfaellig
                  ? tr('⚠️ überfällig seit {fristText}', { fristText: fristText(aufgabe.frist) })
                  : tr('⏰ bis {fristText}', { fristText: fristText(aufgabe.frist) })}
              </span>
            )}
            {prio && aufgabe.prioritaet === 3 && <span className="badge aufgabe-prio">{prio}</span>}
            {prio && aufgabe.prioritaet !== 3 && <span className="badge">{prio}</span>}
          </p>
          {!kompakt && aufgabe.beschreibung && (
            <p className="aufgabe-beschreibung">{aufgabe.beschreibung}</p>
          )}
          {aufgabe.eventId && aufgabe.eventTitel && (
            <p className="aufgabe-meta">
              <Link to={`/kalender/termin/${aufgabe.eventId}`}>📅 {aufgabe.eventTitel}</Link>
            </p>
          )}
          {kompakt && chatName && (
            <p className="aufgabe-meta">
              <Link to={`/chats/${aufgabe.conversationId}`}>💬 {chatName}</Link>
            </p>
          )}
          {erledigt && aufgabe.erledigtAt && (
            <p className="aufgabe-meta">
              {tr('Erledigt von {wert} · {fristText}', {
                wert: aufgabe.erledigtVon
                  ? memberName(members, aufgabe.erledigtVon, myId)
                  : tr('jemandem'),
                fristText: fristText(aufgabe.erledigtAt),
              })}
            </p>
          )}
        </div>
      </div>
      {(r.uebernehmen || r.bearbeiten || r.loeschen) && (
        <div className="aufgabe-aktionen">
          {r.uebernehmen && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() =>
                void ausfuehren(() => aufgabenApi.uebernehmen(aufgabe.id), tr('Nicht übernommen'))
              }
            >
              {tr('Übernehmen')}
            </button>
          )}
          {r.bearbeiten && (
            <button type="button" className="btn btn-sm" onClick={() => setBearbeiten(true)}>
              {tr('Bearbeiten')}
            </button>
          )}
          {r.loeschen && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(tr('Aufgabe „{titel}“ löschen?', { titel: aufgabe.titel })))
                  return;
                void ausfuehren(async () => {
                  await aufgabenApi.loeschen(aufgabe.id);
                  onGeloescht?.();
                }, tr('Nicht gelöscht'));
              }}
            >
              {tr('Löschen')}
            </button>
          )}
        </div>
      )}
      {bearbeiten && (
        <AufgabeSheet
          conversationId={aufgabe.conversationId}
          aufgabe={aufgabe}
          onClose={() => setBearbeiten(false)}
          onSaved={onAenderung}
        />
      )}
    </article>
  );
}
