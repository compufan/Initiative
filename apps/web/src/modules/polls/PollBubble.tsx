import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { bestOption, type CalendarEventDto } from '@initiative/shared';
import { ApiError, api } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import type { MessageRendererProps } from '../types.js';
import { AddOptionSheet } from './AddOptionSheet.js';
import { ChoiceOptions } from './ChoiceOptions.js';
import { CreateEventSheet } from './CreateEventSheet.js';
import { DateMatrix } from './DateMatrix.js';
import { PollVoters } from './PollVoters.js';
import { closesInLabel, countLabel, isCreator, pollClosed } from './helpers.js';
import { useLivePoll, useMembers } from './usePoll.js';
import { useChat } from '../../state/chat.js';
import { canModerate } from '../messenger/helpers.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { tr } from '../../lib/sprache.js';

/**
 * Chat card of a poll and of a Terminfindung.
 *
 * Choice polls show bars, date polls a compact ✓ / ? / ✕ matrix. Votes are
 * applied optimistically and corrected by the `poll.updated` event, so every
 * participant sees the same counts within a moment.
 */
export function PollBubble({ message, isMine }: MessageRendererProps) {
  const myId = useMyId();
  // Gelöscht (samt Stimmen): nichts mehr nachladen, nur noch der Hinweis.
  const umfrageGeloescht = message.metadata.umfrageGeloescht === true;
  const pollId = umfrageGeloescht ? null : (message.metadata.pollId ?? message.poll?.id ?? null);
  const { poll, loading, failed, busy, apply, submit } = useLivePoll(
    pollId,
    umfrageGeloescht ? null : (message.poll ?? null),
  );
  const members = useMembers(message.conversationId);
  const [addOpen, setAddOpen] = useState(false);
  const [eventOpen, setEventOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [loeschFrage, setLoeschFrage] = useState(false);
  // Löschen darf der Ersteller – und die Verwaltung der Gruppe, in der die
  // Umfrage entstand (wie der Server; im Direktchat gibt es keine).
  const ursprung = useChat(
    (state) =>
      state.conversations.find(
        (chat) => chat.id === (poll?.conversationId ?? message.conversationId),
      ) ?? null,
  );

  const closesAt = poll?.closesAt ?? null;
  const closedAt = poll?.closedAt ?? null;

  // A pending deadline has to age on its own while the chat stays open.
  useEffect(() => {
    if (!closesAt || closedAt) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [closesAt, closedAt]);

  const tone = isMine ? ' is-mine' : '';

  if (message.deletedAt) {
    return (
      <div
        className={`msg-bubble ${isMine ? 'msg-bubble-mine' : 'msg-bubble-theirs'} msg-bubble-deleted`}
      >
        <em>{tr('Diese Nachricht wurde gelöscht')}</em>
      </div>
    );
  }

  if (umfrageGeloescht) {
    return (
      <div className={`poll-bubble${tone}`} data-testid="umfrage-geloescht">
        <p className="poll-note">
          <span aria-hidden="true">📊 </span>
          {tr('Umfrage gelöscht')}
        </p>
      </div>
    );
  }

  if (!poll) {
    return (
      <div className={`poll-bubble${tone}`}>
        <p className="poll-note">
          {loading
            ? tr('Umfrage wird geladen …')
            : failed
              ? tr('Die Umfrage konnte nicht geladen werden.')
              : tr('Umfrage nicht verfügbar.')}
        </p>
      </div>
    );
  }

  const isDate = poll.kind === 'date';
  const closed = pollClosed(poll);
  const mine = isCreator(poll, myId);
  const deadline = closesInLabel(poll, now);
  const best = isDate ? bestOption(poll.options, poll.tally) : null;
  const bestId = best && poll.voterCount > 0 && poll.tally[best.id]?.score > 0 ? best.id : null;
  const canAdd = !closed && (poll.allowAddOptions || mine);
  const darfLoeschen = mine || (ursprung?.type === 'group' && canModerate(ursprung, myId));

  async function loeschen(): Promise<void> {
    if (!poll || managing) return;
    setManaging(true);
    try {
      await api.polls.remove(poll.id);
      setLoeschFrage(false);
      toast(tr('Umfrage gelöscht'), 'success');
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Löschen hat nicht geklappt'), 'error');
    } finally {
      setManaging(false);
    }
  }

  async function toggleClosed(): Promise<void> {
    if (!poll || managing) return;
    setManaging(true);
    try {
      apply(closed ? await api.polls.reopen(poll.id) : await api.polls.close(poll.id));
      toast(closed ? tr('Umfrage wieder geöffnet') : tr('Umfrage beendet'), 'success');
    } catch (error) {
      toast(
        error instanceof ApiError && error.isOffline
          ? tr('Keine Verbindung – bitte später erneut versuchen')
          : error instanceof ApiError
            ? error.message
            : tr('Die Umfrage konnte nicht geändert werden'),
        'error',
      );
    } finally {
      setManaging(false);
    }
  }

  function eventCreated(event: CalendarEventDto, closedPoll: boolean): void {
    if (!poll) return;
    apply({
      ...poll,
      createdEventId: event.id,
      closedAt: closedPoll ? (poll.closedAt ?? new Date().toISOString()) : poll.closedAt,
    });
  }

  return (
    <div className={`poll-bubble${tone}`}>
      <div className="poll-head">
        <span className="poll-kind" aria-hidden="true">
          {isDate ? '🗓️' : '📊'}
        </span>
        <h3 className="poll-question">{poll.question}</h3>
      </div>
      {poll.description && <p className="poll-description">{poll.description}</p>}
      <div className="poll-badges">
        {isDate && <span className="badge">{tr('Terminfindung')}</span>}
        {!isDate && poll.multiple && <span className="badge">{tr('Mehrfachauswahl')}</span>}
        {poll.anonymous && <span className="badge">{tr('anonym')}</span>}
        {closed && <span className="badge poll-badge-closed">{tr('geschlossen')}</span>}
        {!closed && deadline && <span className="badge badge-accent">{deadline}</span>}
      </div>
      {isDate ? (
        <DateMatrix
          poll={poll}
          bestId={bestId}
          disabled={closed || busy}
          onVote={(votes) => void submit(votes)}
        />
      ) : (
        <ChoiceOptions
          poll={poll}
          disabled={closed || busy}
          onVote={(votes) => void submit(votes)}
        />
      )}
      <p className="poll-summary">
        {poll.voterCount === 0
          ? tr('Noch niemand hat abgestimmt')
          : countLabel(poll.voterCount, tr('Stimme'), tr('Stimmen'))}
        {closed && tr(' · beendet')}
      </p>
      <PollVoters poll={poll} members={members} myId={myId} />
      {poll.createdEventId && (
        <Link className="poll-event-link" to={`/kalender/termin/${poll.createdEventId}`}>
          <span aria-hidden="true">📅</span>
          <span>{tr('Termin erstellt – ansehen')}</span>
        </Link>
      )}
      {(canAdd || mine || darfLoeschen) && (
        <div className="poll-actions">
          {canAdd && (
            <button type="button" className="btn btn-sm" onClick={() => setAddOpen(true)}>
              {isDate ? tr('Vorschlag ergänzen') : tr('Option ergänzen')}
            </button>
          )}
          {mine && isDate && !poll.createdEventId && poll.options.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setEventOpen(true)}
            >
              {tr('Termin erstellen')}
            </button>
          )}
          {mine && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={managing}
              onClick={() => void toggleClosed()}
            >
              {closed ? tr('Wieder öffnen') : tr('Umfrage beenden')}
            </button>
          )}
          {darfLoeschen && (
            <button
              type="button"
              className="btn btn-sm btn-ghost poll-loeschen"
              disabled={managing}
              onClick={() => setLoeschFrage(true)}
            >
              {tr('Löschen')}
            </button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={loeschFrage}
        danger
        busy={managing}
        title={tr('Umfrage löschen?')}
        description={tr(
          'Die Umfrage verschwindet samt allen Stimmen – in jedem Chat, in dem sie steht. Das lässt sich nicht rückgängig machen.',
        )}
        confirmLabel={tr('Umfrage löschen')}
        onCancel={() => setLoeschFrage(false)}
        onConfirm={() => void loeschen()}
      />
      {addOpen && <AddOptionSheet poll={poll} onClose={() => setAddOpen(false)} onAdded={apply} />}
      {eventOpen && (
        <CreateEventSheet
          poll={poll}
          onClose={() => setEventOpen(false)}
          onCreated={eventCreated}
        />
      )}
    </div>
  );
}
