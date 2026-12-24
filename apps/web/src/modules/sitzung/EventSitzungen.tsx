import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { CalendarEventDto } from '@initiative/shared';
import { realtime } from '../../lib/realtime.js';
import { useChat } from '../../state/chat.js';
import { SitzungAnlegenSheet } from './SitzungAnlegenSheet.js';
import { STATUS_TEXT } from './SitzungBubble.js';
import { sitzungApi, type SitzungKurzDto } from './sitzungApi.js';
import { tr } from '../../lib/sprache.js';

/**
 * Sitzungen am Termin: die schon angelegten und „Sitzung zu diesem Termin“.
 *
 * Eine Sitzung gehört zu einem Chat – nur am Termin mit Chat, in dem man ist,
 * lässt sie sich anlegen. Der Termin selbst öffnet keine Sitzung.
 */
export function EventSitzungen({ event }: { event: CalendarEventDto }) {
  const imChat = useChat((s) => s.conversations.some((c) => c.id === event.conversationId));
  const [liste, setListe] = useState<SitzungKurzDto[]>([]);
  const [neu, setNeu] = useState(false);
  const [stand, setStand] = useState(0);

  useEffect(
    () =>
      realtime.on('meeting.updated', (p) => {
        if (p.conversationId === event.conversationId) setStand((x) => x + 1);
      }),
    [event.conversationId],
  );
  useEffect(() => realtime.nachVerbindung(() => setStand((x) => x + 1)), []);
  useEffect(() => {
    let aus = false;
    void sitzungApi
      .amTermin(event.id)
      .then((r) => !aus && setListe(r.items))
      .catch(() => undefined);
    return () => {
      aus = true;
    };
  }, [event.id, stand]);

  if (!event.conversationId || (!imChat && liste.length === 0)) return null;
  return (
    <section className="card cal-block" aria-label={tr('Sitzungen')}>
      <h2 className="cal-block-title">{tr('Sitzung')}</h2>
      {liste.map((s) => (
        <Link key={s.id} className="list-row" to={`/sitzung/${s.id}`}>
          <span aria-hidden="true">📋</span>
          <span>
            {s.titel} <span className="faint">· {STATUS_TEXT[s.status]}</span>
          </span>
        </Link>
      ))}
      {imChat && (
        <button type="button" className="btn btn-sm" onClick={() => setNeu(true)}>
          {tr('＋ Sitzung zu diesem Termin')}
        </button>
      )}
      {neu && (
        <SitzungAnlegenSheet
          conversationId={event.conversationId}
          onClose={() => setNeu(false)}
          termin={{ id: event.id, titel: event.title, beginn: event.startsAt, ort: event.location }}
        />
      )}
    </section>
  );
}
