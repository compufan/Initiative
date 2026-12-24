import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { OrtZeile } from '../../components/OrtZeile.js';
import type { MessageRendererProps } from '../types.js';
import { erinnerungsZeile } from './erinnern.js';
import { RsvpButtons } from './RsvpButtons.js';
import { useLiveEvent } from './useCalendarEvents.js';
import {
  conversationLabel,
  eventColor,
  myRsvp,
  formatMonthShort,
  formatOccurrenceTime,
  nextOccurrence,
  recurrenceHint,
  rsvpCounts,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

/** Was eine Karte sagt, deren Termin nicht mehr zu sehen ist. */
function wegText(grund: 'geloescht' | 'ausgeladen' | undefined): string {
  if (grund === 'geloescht') return tr('Dieser Termin wurde gelöscht.');
  if (grund === 'ausgeladen') return tr('Du bist nicht mehr zu diesem Termin eingeladen.');
  return tr('Termin nicht verfügbar.');
}

/**
 * Chat bubble for an announced event: date block, facts and the RSVP row.
 *
 * Die Karte hält keinen eigenen Stand: Sie zeigt den Termin, den der
 * Chat-Speicher ihr gibt (`message.event`), und der wird bei jeder Änderung des
 * Termins in allen Chats nachgeführt – auch in nicht geöffneten. Eine Zusage in
 * einem anderen Chat steht damit hier schon, wenn man zurückkehrt.
 *
 * Fünf Zustände: gelöscht (die Nachricht selbst), Termin nicht (mehr) sichtbar
 * – ohne Kennung, wenn man nie eingeladen war –, abgesagt, geladen und der
 * Normalfall.
 */
export function EventBubble({ message, isMine }: MessageRendererProps) {
  // Ist der Termin schon als nicht mehr sichtbar bekannt, wird er nicht noch
  // einmal abgerufen: Es gäbe nur ein 404.
  const eventId = message.terminGrund
    ? null
    : (message.metadata.eventId ?? message.event?.id ?? null);
  const { event, setEvent, loading, deleted, grund } = useLiveEvent(
    eventId,
    message.terminGrund ? null : (message.event ?? null),
  );
  const tone = isMine ? 'is-mine' : '';
  const myId = useMyId();
  const chat = useChat((state) =>
    state.conversations.find((eintrag) => eintrag.id === message.conversationId),
  );
  const erinnerung = message.metadata.erinnerung;
  // Die Serie wird über zwei Jahre ausgefaltet – nicht bei jedem Rendern des
  // Chats, sondern nur, wenn sich der Termin ändert.
  const naechster = useMemo(() => (event ? nextOccurrence(event) : null), [event]);

  if (message.deletedAt) {
    return (
      <div
        className={`msg-bubble ${isMine ? 'msg-bubble-mine' : 'msg-bubble-theirs'} msg-bubble-deleted`}
      >
        <em>{tr('Diese Nachricht wurde gelöscht')}</em>
      </div>
    );
  }

  if (message.terminGrund || deleted) {
    return (
      <div className={`cal-bubble ${tone}`}>
        <p className="cal-bubble-note">{wegText(message.terminGrund ?? grund)}</p>
      </div>
    );
  }

  if (!event || !naechster) {
    return (
      <div className={`cal-bubble ${tone}`}>
        <p className="cal-bubble-note">
          {loading ? tr('Termin wird geladen …') : tr('Termin nicht verfügbar.')}
        </p>
      </div>
    );
  }

  const occurrence = naechster;
  const repeat = recurrenceHint(event.rrule);
  const counts = rsvpCounts(event);
  const abgesagt = event.status === 'cancelled';

  return (
    <div
      className={`cal-bubble ${tone} ${abgesagt ? 'is-abgesagt' : ''}`}
      style={{ borderLeftColor: eventColor(event) }}
    >
      <Link className="cal-bubble-head" to={`/kalender/termin/${event.id}`}>
        <span className="cal-date-block">
          <span className="cal-date-day">{occurrence.start.getDate()}</span>
          <span className="cal-date-month">{formatMonthShort(occurrence.start)}</span>
        </span>
        <span className="cal-bubble-main">
          <span className="cal-bubble-title">{event.title}</span>
          {abgesagt && <span className="cal-bubble-abgesagt">{tr('⛔ Abgesagt')}</span>}
          <span className="cal-bubble-line">🕒 {formatOccurrenceTime(occurrence)}</span>
          {repeat && <span className="cal-bubble-line">🔁 {repeat}</span>}
        </span>
      </Link>
      {/* Außerhalb des Kartenkopfes: Ein Link im Link gibt es nicht, und der
          Tipp auf den Kopf soll weiter zum Termin führen. */}
      {event.location?.trim() && (
        <div className="cal-bubble-ort">
          <OrtZeile ort={event.location} variante="inline" />
        </div>
      )}
      {/* Eine Erinnerung formuliert die Karte selbst, je Betrachter und Zustand:
          Der gespeicherte Text würde nach der Antwort lügen. */}
      {erinnerung &&
        (() => {
          const zeile = erinnerungsZeile({
            ichBinErsteller: message.senderId === myId,
            partner: conversationLabel(chat, myId) ?? tr('die Eingeladenen'),
            status: myRsvp(event, myId) ?? null,
            titel: event.title,
            nummer: erinnerung.nummer,
            art: erinnerung.art,
            minuten: erinnerung.minuten,
          });
          return (
            <p className="cal-bubble-erinnerung" role="note">
              <strong>
                <span aria-hidden="true">🔔 </span>
                {zeile.kopf}
              </strong>
              {zeile.text && <> – {zeile.text}</>}
            </p>
          );
        })()}
      {!erinnerung && message.body && message.body.trim().length > 0 && (
        <p className="cal-bubble-body">{message.body}</p>
      )}
      <p className="cal-bubble-counts">
        {tr('{yes} zugesagt · {maybe} vielleicht · {no} abgesagt', {
          yes: counts.yes,
          maybe: counts.maybe,
          no: counts.no,
        })}
      </p>
      {/* Bei einem abgesagten Termin gibt es nichts mehr zu beantworten. */}
      {!abgesagt && <RsvpButtons event={event} onChanged={setEvent} compact />}
    </div>
  );
}
