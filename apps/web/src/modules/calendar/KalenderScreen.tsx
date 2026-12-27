import { useMemo, useState } from 'react';
import {
  EVENT_STATUSES,
  RSVP_STATUSES,
  type EventStatus,
  type RsvpStatus,
} from '@initiative/shared';
import { Link } from 'react-router-dom';
import { Screen } from '../../components/Screen.js';
import { Spinner } from '../../components/Feedback.js';
import { useListenfilter, type Facette } from '../../components/Listenfilter.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { AgendaView } from './AgendaView.js';
import { EventEditor } from './EventEditor.js';
import { PlanningSheet } from './PlanningSheet.js';
import { MonthView } from './MonthView.js';
import { SubscribeCard } from './SubscribeCard.js';
import { useCalendarEvents } from './useCalendarEvents.js';
import { AboEbenen } from '../kalenderAbos/AboEbenen.js';
import { aboNachTag } from '../kalenderAbos/logik.js';
import { useAboEbenen, useAboTermine } from '../kalenderAbos/useKalenderAbos.js';
import {
  AGENDA_DAYS,
  addDays,
  buildOccurrences,
  groupByDay,
  conversationLabel,
  monthGridDays,
  startOfDay,
  startOfMonth,
  type Occurrence,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

type View = 'month' | 'agenda';

const STATUS_TEXT: Record<EventStatus, string> = {
  planning: tr('In Abstimmung'),
  confirmed: tr('Steht fest'),
  cancelled: tr('Abgesagt'),
};

const RSVP_TEXT: Record<RsvpStatus, string> = {
  yes: tr('Zugesagt'),
  no: tr('Abgesagt'),
  maybe: tr('Vielleicht'),
  pending: tr('Noch offen'),
};

/** Calendar home: month grid, agenda, subscription card and the new-event FAB. */
export function KalenderScreen() {
  const myId = useMyId();
  const conversations = useChat((state) => state.conversations);
  const [view, setView] = useState<View>('month');
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [selectedDay, setSelectedDay] = useState(() => startOfDay(new Date()));
  const [editorOpen, setEditorOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);

  // One window covers both views, so switching between them never refetches.
  const range = useMemo(() => {
    const grid = monthGridDays(month);
    const today = startOfDay(new Date());
    const from = new Date(Math.min(grid[0].getTime(), today.getTime()));
    const to = new Date(
      Math.max(addDays(grid[41], 1).getTime(), addDays(today, AGENDA_DAYS + 1).getTime()),
    );
    return { from, to };
  }, [month]);

  const { events, loading, offline, failed, reload, apply } = useCalendarEvents(
    range.from,
    range.to,
  );

  const occurrences = useMemo(
    () => buildOccurrences(events, range.from, range.to),
    [events, range],
  );

  // Abonnierte Kalender der Gruppen: eigene Ebene, nur lesend, je Person ausblendbar.
  const { termine: aboTermine } = useAboTermine(range.from, range.to);
  const { ebenen } = useAboEbenen();
  const aboByDay = useMemo(() => aboNachTag(aboTermine), [aboTermine]);

  // Der Name eines Chats steht nicht am Termin, sondern nur seine Kennung.
  const chatNamen = useMemo(() => {
    // Denselben Namen wie die Terminzeile darunter: `conversationLabel`
    // bevorzugt den Spitznamen. Eine eigene Fassung nannte den Anzeigenamen –
    // und dann widersprach der Filterknopf dem, was in der Liste stand.
    const namen = new Map(
      conversations.map((chat) => [chat.id, conversationLabel(chat, myId) ?? tr('Chat')]),
    );
    return (id: string) => namen.get(id) ?? tr('Chat');
  }, [conversations, myId]);

  const facetten: Facette<Occurrence>[] = useMemo(
    () => [
      {
        key: 'status',
        label: tr('Zustand'),
        reihenfolge: [...EVENT_STATUSES],
        werte: (vorkommen) => [
          { id: vorkommen.event.status, label: STATUS_TEXT[vorkommen.event.status] },
        ],
      },
      {
        key: 'chat',
        label: tr('Chat'),
        werte: (vorkommen) => {
          const { conversationId, attendees } = vorkommen.event;
          if (conversationId) return [{ id: conversationId, label: chatNamen(conversationId) }];
          // Ohne Gruppenkarte hat ein Termin keinen Chat – auch nicht, wenn er
          // viele Eingeladene und Einzelkarten hat.
          return attendees.length > 1
            ? [{ id: 'ohne-gruppe', label: tr('Ohne Gruppenchat') }]
            : [{ id: 'ohne', label: tr('Nur für mich') }];
        },
      },
      {
        key: 'antwort',
        label: tr('Meine Antwort'),
        reihenfolge: [...RSVP_STATUSES, 'keine'],
        werte: (vorkommen) => {
          const eigene = vorkommen.event.attendees.find((gast) => gast.userId === myId);
          return [
            eigene
              ? { id: eigene.status, label: RSVP_TEXT[eigene.status] }
              : { id: 'keine', label: tr('Nicht eingeladen') },
          ];
        },
      },
    ],
    [chatNamen, myId],
  );

  const filter = useListenfilter(occurrences, {
    suchePlatzhalter: tr('Termin suchen …'),
    suchtext: (vorkommen) =>
      `${vorkommen.event.title} ${vorkommen.event.location ?? ''} ${vorkommen.event.description ?? ''}`,
    facetten,
  });

  const byDay = useMemo(() => groupByDay(filter.gefiltert), [filter.gefiltert]);

  function changeMonth(next: Date) {
    setMonth(next);
    const today = new Date();
    setSelectedDay(
      next.getFullYear() === today.getFullYear() && next.getMonth() === today.getMonth()
        ? startOfDay(today)
        : startOfMonth(next),
    );
  }

  function goToday() {
    const today = new Date();
    setMonth(startOfMonth(today));
    setSelectedDay(startOfDay(today));
    setView('month');
  }

  return (
    <Screen
      title={tr('Kalender')}
      actions={
        <button type="button" className="btn btn-sm" onClick={goToday}>
          {tr('Heute')}
        </button>
      }
    >
      <div className="cal-segment cal-segment-view" role="tablist" aria-label={tr('Ansicht')}>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'month'}
          className={view === 'month' ? 'is-active' : undefined}
          onClick={() => setView('month')}
        >
          {tr('Monat')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'agenda'}
          className={view === 'agenda' ? 'is-active' : undefined}
          onClick={() => setView('agenda')}
        >
          {tr('Agenda')}
        </button>
      </div>
      <div className="row" style={{ gap: '0.5rem' }}>
        <Link to="/aufgaben" className="btn btn-sm">
          {tr('☑️ Meine Aufgaben')}
        </Link>
        <Link to="/dienste" className="btn btn-sm">
          {tr('🔁 Meine Dienste')}
        </Link>
      </div>
      {/* Die Leiste gilt fuer beide Ansichten. Sonst zeigte das Monatsraster
          nach dem Umschalten wieder alles, obwohl ein Filter gesetzt ist. */}
      {events.length > 0 && filter.steuerung}
      <AboEbenen ebenen={ebenen} />
      {failed && (
        <div className="card cal-notice">
          <p>
            {offline
              ? tr('Keine Verbindung – die Termine sind gerade nicht abrufbar.')
              : tr('Die Termine konnten nicht geladen werden.')}
          </p>
          <button type="button" className="btn btn-sm" onClick={() => void reload()}>
            {tr('Erneut versuchen')}
          </button>
        </div>
      )}
      {loading && events.length === 0 ? (
        <Spinner label={tr('Termine werden geladen')} />
      ) : view === 'month' ? (
        <MonthView
          month={month}
          onMonthChange={changeMonth}
          selectedDay={selectedDay}
          onSelectDay={setSelectedDay}
          byDay={byDay}
          aboByDay={aboByDay}
        />
      ) : (
        <AgendaView
          byDay={byDay}
          aboByDay={aboByDay}
          gefiltert={filter.aktiv}
          onZuruecksetzen={filter.zuruecksetzen}
          onCreate={() => setEditorOpen(true)}
          onPlan={() => setPlanOpen(true)}
        />
      )}
      <SubscribeCard />
      <div className="cal-fab-spacer" aria-hidden="true" />
      {/* Zwei Wege zu einem Termin: Zeitpunkt steht fest, oder er wird
          abgestimmt. Beides gehoert hierher - der abgestimmte Termin steht
          von Anfang an im Kalender, nur eben als "in Abstimmung". */}
      <div className="cal-fab-group">
        <button type="button" className="cal-fab cal-fab-plan" onClick={() => setPlanOpen(true)}>
          <span aria-hidden="true">🗳️</span>
          <span>{tr('Abstimmen')}</span>
        </button>
        <button type="button" className="cal-fab" onClick={() => setEditorOpen(true)}>
          <span aria-hidden="true">＋</span>
          <span>{tr('Neuer Termin')}</span>
        </button>
      </div>
      <EventEditor
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        initialDate={selectedDay}
        onSaved={apply}
      />
      <PlanningSheet
        open={planOpen}
        onClose={() => setPlanOpen(false)}
        initialDate={selectedDay}
        onSaved={apply}
      />
    </Screen>
  );
}
