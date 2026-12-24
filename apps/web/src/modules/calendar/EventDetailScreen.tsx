import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { googleCalendarUrl, type RsvpStatus } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { OrtZeile } from '../../components/OrtZeile.js';
import { Screen } from '../../components/Screen.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { EventDocuments } from './EventDocuments.js';
import { EventSitzungen } from '../sitzung/EventSitzungen.js';
import { EventEditor } from './EventEditor.js';
import { EventNotes } from './EventNotes.js';
import { EventPollCard } from './EventPollCard.js';
import { EventAufgaben } from '../aufgaben/EventAufgaben.js';
import { EventFahrten } from './EventFahrten.js';
import { EventExpenses } from './EventExpenses.js';
import { EventCollection } from './EventCollection.js';
import { EinladungsWahl } from './EinladungsWahl.js';
import { LEERE_AUSWAHL, terminOhneZustellung, type Auswahl } from './einladung.js';
import { RsvpButtons } from './RsvpButtons.js';
import { ErinnernStand } from './ErinnernStand.js';
import { erinnernText } from './erinnern.js';
import { ZustellungHinweis } from './ZustellungHinweis.js';
import { useLiveEvent } from './useCalendarEvents.js';
import { useAmtsrecht } from '../aemter/useAemter.js';
import {
  absoluteUrl,
  conversationLabel,
  eventColor,
  formatFullDate,
  formatMonthShort,
  formatOccurrenceTime,
  myRsvp,
  nextOccurrence,
  recurrenceHint,
  reminderLabel,
  rsvpMeta,
  useUserLookup,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

const STATUS_ORDER: Record<RsvpStatus, number> = { yes: 0, maybe: 1, pending: 2, no: 3 };

/** Full view of a single event: facts, RSVP, participants and export. */
export function EventDetailScreen() {
  const params = useParams();
  const navigate = useNavigate();
  const myId = useMyId();
  const eventId = params.eventId ?? '';
  const { event, setEvent, loading, failed, deleted, grund } = useLiveEvent(eventId || null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [absagenOpen, setAbsagenOpen] = useState(false);
  const [absagend, setAbsagend] = useState(false);
  const [austragenOpen, setAustragenOpen] = useState(false);
  const [austragend, setAustragend] = useState(false);
  /** Wen der Ersteller gerade ausladen will und der schon zugesagt hatte – die Rückfrage. */
  const [ausladenFrage, setAusladenFrage] = useState<string | null>(null);

  const attendeeIds = useMemo(
    () => (event ? event.attendees.map((attendee) => attendee.userId) : []),
    [event],
  );
  const users = useUserLookup(attendeeIds);
  const conversation = useChat(
    (state) => state.conversations.find((item) => item.id === event?.conversationId) ?? null,
  );
  // Terminverwaltung (Amt): bearbeiten, absagen, Abstimmung festlegen – nicht löschen.
  const termineAmt = useAmtsrecht(event?.conversationId ?? null, 'termine');

  /*
   * Wer neu eingeladen werden soll. Die Liste kommt aus den Kontakten (alle, mit
   * denen man einen Chat teilt), nicht mehr aus dem einen Chat des Termins: Ein
   * Termin hat nicht mehr „seinen“ Chat, und wer schon dabei ist, steht nicht
   * zur Wahl.
   */
  const bisher = useMemo(() => {
    const antworten: Record<string, RsvpStatus> = {};
    for (const teilnehmer of event?.attendees ?? []) {
      if (teilnehmer.userId !== event?.createdBy) antworten[teilnehmer.userId] = teilnehmer.status;
    }
    return antworten;
  }, [event]);

  const [einladenAuswahl, setEinladenAuswahl] = useState<Auswahl>(LEERE_AUSWAHL);
  const [laedtEin, setLaedtEin] = useState(false);
  const [icsLaedt, setIcsLaedt] = useState(false);
  /**
   * Was der Server zuletzt über die Zustellung gesagt hat (Einladen, Ausladen).
   * Das Hinweisfeld „Einladungen nicht zugestellt“ richtet sich danach, statt bis
   * zum erneuten Öffnen der Seite zu warten.
   */
  const [zustellAntwort, setZustellAntwort] = useState<{ ausstehend: number } | null>(null);

  async function einladen(neue: string[]) {
    if (!event || neue.length === 0) return;
    setLaedtEin(true);
    try {
      const antwort = await api.calendar.invite(
        event.id,
        event.attendees.map((teilnehmer) => teilnehmer.userId),
        neue,
        event.createdBy,
      );
      setEvent(terminOhneZustellung(antwort));
      setEinladenAuswahl(LEERE_AUSWAHL);
      const ausstehend = antwort.zustellung?.ausstehend ?? 0;
      if (antwort.zustellung) setZustellAntwort({ ausstehend });
      const eingeladen =
        neue.length === 1 ? tr('Eingeladen.') : tr('{anzahl} eingeladen.', { anzahl: neue.length });
      // Fehlt eine Karte, meldet es der Ton – wie im Editor. Ein grünes
      // „Eingeladen“ ließe den Ersteller glauben, es sei alles angekommen.
      toast(
        ausstehend > 0
          ? ausstehend === 1
            ? tr(
                '{eingeladen} Eine Einladung konnte nicht zugestellt werden – unten lässt sich das erneut versuchen.',
                { eingeladen },
              )
            : tr(
                '{eingeladen} {ausstehend} Einladungen konnten nicht zugestellt werden – unten lässt sich das erneut versuchen.',
                { eingeladen, ausstehend },
              )
          : eingeladen,
        ausstehend > 0 ? 'error' : 'success',
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Einladen fehlgeschlagen'), 'error');
    } finally {
      setLaedtEin(false);
    }
  }

  async function ausladen(userId: string) {
    if (!event) return;
    try {
      const antwort = await api.calendar.uninvite(event.id, userId);
      setEvent(terminOhneZustellung(antwort));
      if (antwort.zustellung) setZustellAntwort({ ausstehend: antwort.zustellung.ausstehend });
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Ausladen fehlgeschlagen'), 'error');
    }
  }

  /**
   * Sich selbst austragen. Wer eingeladen wurde, ohne gefragt zu werden, hat
   * sonst keine Möglichkeit, den Termin wieder loszuwerden: Er bliebe im Kalender
   * und in den Chats, bis der Ersteller ihn entfernt. Der Zugang endet sofort.
   */
  async function austragen() {
    if (!event || austragend) return;
    setAustragend(true);
    try {
      await api.calendar.uninvite(event.id, myId);
      toast(tr('Du bist nicht mehr zu diesem Termin eingeladen.'), 'success');
      setAustragenOpen(false);
      navigate('/kalender');
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Austragen fehlgeschlagen'), 'error');
      setAustragend(false);
    }
  }

  /**
   * Absagen lässt den Termin und seine Karten stehen („Abgesagt“) und
   * benachrichtigt alle; Löschen räumt auf. `wiederaufnehmen` nimmt es zurück.
   */
  async function absagen(wiederaufnehmen: boolean) {
    if (!event || absagend) return;
    setAbsagend(true);
    try {
      const antwort = wiederaufnehmen
        ? await api.calendar.wiederaufnehmen(event.id)
        : await api.calendar.absagen(event.id);
      setEvent(terminOhneZustellung(antwort));
      if (antwort.zustellung) setZustellAntwort({ ausstehend: antwort.zustellung.ausstehend });
      toast(wiederaufnehmen ? tr('Termin findet wieder statt') : tr('Termin abgesagt'), 'success');
      setAbsagenOpen(false);
    } catch (error) {
      toast(
        error instanceof Error && error.message
          ? error.message
          : wiederaufnehmen
            ? tr('Termin konnte nicht wieder aufgenommen werden')
            : tr('Termin konnte nicht abgesagt werden'),
        'error',
      );
    } finally {
      setAbsagend(false);
    }
  }

  const attendees = useMemo(() => {
    if (!event) return [];
    return event.attendees.slice().sort((a, b) => {
      const order = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      if (order !== 0) return order;
      return (users[a.userId]?.displayName ?? '').localeCompare(
        users[b.userId]?.displayName ?? '',
        'de',
      );
    });
  }, [event, users]);

  async function remove() {
    if (!event || deleting) return;
    setDeleting(true);
    try {
      await api.calendar.remove(event.id);
      toast(tr('Termin gelöscht'), 'success');
      setConfirmOpen(false);
      navigate('/kalender');
    } catch {
      toast(tr('Termin konnte nicht gelöscht werden'), 'error');
      setDeleting(false);
    }
  }

  if (loading && !event) {
    return (
      <Screen title={tr('Termin')} back="/kalender">
        <Spinner label={tr('Termin wird geladen')} />
      </Screen>
    );
  }

  if (deleted) {
    // Der Grund kommt aus dem Rundruf. Ohne ihn (ein Nachladen, das mit 403 oder
    // 404 endete) weiss man nur, dass der Termin nicht mehr erreichbar ist.
    const ausgeladen = grund === 'ausgeladen';
    const unbekannt = grund === undefined;
    return (
      <Screen title={tr('Termin')} back="/kalender">
        <EmptyState
          emoji={ausgeladen || unbekannt ? '📅' : '🗑️'}
          title={
            ausgeladen
              ? tr('Nicht mehr eingeladen')
              : unbekannt
                ? tr('Termin nicht mehr verfügbar')
                : tr('Termin gelöscht')
          }
          description={
            ausgeladen
              ? tr('Du bist nicht mehr zu diesem Termin eingeladen.')
              : unbekannt
                ? tr('Dieser Termin ist für dich nicht mehr sichtbar.')
                : tr('Dieser Termin existiert nicht mehr.')
          }
          action={
            <Link className="btn btn-primary" to="/kalender">
              {tr('Zum Kalender')}
            </Link>
          }
        />
      </Screen>
    );
  }

  if (!event) {
    return (
      <Screen title={tr('Termin')} back="/kalender">
        <EmptyState
          emoji="📅"
          title={tr('Termin nicht gefunden')}
          description={
            failed
              ? tr('Der Termin konnte nicht geladen werden. Vielleicht fehlt dir der Zugriff.')
              : tr('Dieser Termin ist nicht mehr verfügbar.')
          }
          action={
            <Link className="btn btn-primary" to="/kalender">
              {tr('Zum Kalender')}
            </Link>
          }
        />
      </Screen>
    );
  }

  const occurrence = nextOccurrence(event);
  const repeat = recurrenceHint(event.rrule);
  const isCreator = event.createdBy === myId;
  const gruppenRolle = conversation?.members.find((m) => m.userId === myId)?.role;
  const gruppenAdmin =
    conversation?.type === 'group' && (gruppenRolle === 'admin' || gruppenRolle === 'owner');
  const darfPlanen = isCreator || gruppenAdmin || (conversation?.type === 'group' && termineAmt);
  const chatLabel = conversationLabel(conversation, myId);
  /*
   * Die `.ics`-Datei braucht eine Anmeldung. Ein einfacher Link schickt aber
   * keinen Anmeldekopf mit – also holt die App zuerst eine unterschriebene,
   * ablaufende Adresse und öffnet dann diese. So kann Safari die Datei auch
   * direkt an den Kalender weiterreichen.
   */
  const icsLaden = async () => {
    if (icsLaedt) return;
    setIcsLaedt(true);
    try {
      const { token } = await api.calendar.eventIcsLink(event.id);
      window.location.assign(absoluteUrl(api.calendar.eventIcsUrl(event.id, token)));
    } catch {
      toast(tr('Die Kalenderdatei konnte nicht geladen werden.'), 'error');
    } finally {
      setIcsLaedt(false);
    }
  };
  const googleUrl = googleCalendarUrl({
    id: event.id,
    title: event.title,
    description: event.description,
    location: event.location,
    startsAt: occurrence.start,
    endsAt: occurrence.end,
  });
  const mine = myRsvp(event, myId);

  return (
    <Screen
      title={event.title}
      subtitle={formatFullDate(occurrence.start)}
      back="/kalender"
      actions={
        darfPlanen ? (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Termin bearbeiten')}
            data-tipp={tr('Termin bearbeiten')}
            onClick={() => setEditorOpen(true)}
          >
            ✎
          </button>
        ) : undefined
      }
    >
      <section className="card cal-detail-head" style={{ borderLeftColor: eventColor(event) }}>
        <span className="cal-date-block cal-date-block-lg">
          <span className="cal-date-day">{occurrence.start.getDate()}</span>
          <span className="cal-date-month">{formatMonthShort(occurrence.start)}</span>
        </span>
        <div className="cal-detail-facts">
          <h2 className="cal-detail-title">{event.title}</h2>
          <p className="cal-detail-line">🕒 {formatOccurrenceTime(occurrence)}</p>
          {event.location && <OrtZeile ort={event.location} variante="zeile" />}
          {repeat && <p className="cal-detail-line">🔁 {repeat}</p>}
          {chatLabel && event.conversationId && (
            <p className="cal-detail-line">
              💬{' '}
              <Link to={`/chats/${event.conversationId}`} className="cal-detail-link">
                {chatLabel}
              </Link>
            </p>
          )}
        </div>
      </section>
      {event.sourcePollId && (
        <p className="cal-note">{tr('📊 Dieser Termin ist aus einer Terminumfrage entstanden.')}</p>
      )}
      {event.description && <p className="cal-detail-description">{event.description}</p>}
      {event.reminderMinutes.length > 0 && (
        <p className="cal-detail-line">
          🔔 {event.reminderMinutes.map((minutes) => reminderLabel(minutes)).join(' · ')}
        </p>
      )}
      {event.erinnern && (
        <p className="cal-detail-line">
          {tr('🔔 Erinnerungen an Ausstehende: {erinnernText}', {
            erinnernText: erinnernText(event.erinnern),
          })}
        </p>
      )}
      {event.status === 'cancelled' && (
        <p className="cal-note" role="status">
          {tr('⛔ Dieser Termin ist abgesagt. Zu- und Absagen sind gesperrt.')}
        </p>
      )}
      {event.status === 'planning' && (
        <EventPollCard event={event} canManage={darfPlanen} onConfirmed={setEvent} />
      )}
      {isCreator && (
        <ZustellungHinweis eventId={event.id} antwort={zustellAntwort} stand={event.stand} />
      )}
      {isCreator && <ErinnernStand event={event} />}
      <section className="card cal-block" aria-label={tr('Deine Antwort')}>
        <h2 className="cal-block-title">
          {/* Solange der Zeitpunkt offen ist, waere "Bist du dabei?" die
              falsche Frage - beantwortet wird sie in der Abstimmung. */}
          {event.status === 'planning' ? tr('Grundsätzlich dabei?') : tr('Bist du dabei?')}
        </h2>
        <RsvpButtons event={event} onChanged={setEvent} gesperrt={event.status === 'cancelled'} />
        <p className="cal-hint">
          {mine && mine !== 'pending'
            ? tr('Du hast {toLowerCase}.', { toLowerCase: rsvpMeta(mine).label.toLowerCase() })
            : tr('Du hast noch nicht geantwortet.')}
        </p>
        {/* Wer nicht dabei sein will, trägt sich aus: Mit „Nein“ bliebe der
            Termin in Kalender und Chats stehen. */}
        {!isCreator && (
          <button type="button" className="btn btn-sm" onClick={() => setAustragenOpen(true)}>
            {tr('Aus dem Termin austragen')}
          </button>
        )}
      </section>
      <section className="card cal-block" aria-label={tr('Teilnehmende')}>
        <h2 className="cal-block-title">
          {tr('Teilnehmende')}
          <span className="muted">({attendees.length})</span>
        </h2>
        {attendees.length === 0 ? (
          <p className="cal-empty-line">{tr('Noch niemand eingeladen.')}</p>
        ) : (
          <ul className="cal-attendees">
            {attendees.map((attendee) => {
              const user = users[attendee.userId];
              const name =
                attendee.userId === myId ? tr('Du') : (user?.displayName ?? tr('Unbekannt'));
              const status = rsvpMeta(attendee.status);
              return (
                <li key={attendee.userId} className="cal-attendee">
                  <Avatar
                    name={name}
                    id={attendee.userId}
                    url={user?.avatarUrl ?? null}
                    size={34}
                  />
                  <span className="cal-attendee-name truncate">{name}</span>
                  <span className="cal-attendee-status" style={{ color: status.color }}>
                    <span aria-hidden="true">{status.symbol}</span>
                    {status.label}
                  </span>
                  {/* Ausladen. Eine Einladung, die sich nicht zuruecknehmen
                      laesst, ist keine Einladung, sondern eine Falle. */}
                  {isCreator && attendee.userId !== event.createdBy && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={tr('{name} ausladen', { name })}
                      data-tipp={`${name} ausladen`}
                      title={tr('Ausladen')}
                      onClick={() =>
                        attendee.status === 'yes' || attendee.status === 'maybe'
                          ? setAusladenFrage(attendee.userId)
                          : void ausladen(attendee.userId)
                      }
                    >
                      ✕
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {/* Nachtraeglich einladen. Ging vorher gar nicht – die Runde stand mit
            dem Anlegen fest. */}
        {/* Nicht, solange über den Zeitpunkt abgestimmt wird: Wer jetzt dazukäme,
            bekäme eine Karte, könnte aber nicht abstimmen. */}
        {isCreator && event.status !== 'planning' && (
          <details className="cal-invite">
            <summary>{tr('Jemanden einladen')}</summary>
            {/*
                Auswählen und Einladen sind zwei Schritte.

                Vorher stand `gewaehlt={[]}` da, und `onChange` lud sofort ein.
                „Alle auswählen“ – ein Knopf, der nach Vorbereiten klingt –
                verschickte damit in einem Zug Einladungen an jeden
                Vorgeschlagenen. Zurücknehmen liess sich das nur einzeln über
                „Ausladen“. Die Häkchen blieben danach leer und der Zähler
                stand weiter auf „0 Personen“ – man sah nicht einmal, was man
                gerade getan hatte.
            */}
            <EinladungsWahl
              myId={myId}
              auswahl={einladenAuswahl}
              onChange={setEinladenAuswahl}
              senden
              onSenden={() => {}}
              einzelchats
              onEinzelchats={() => {}}
              bisher={bisher}
              nurNeue
            />
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={einladenAuswahl.personen.length === 0 || laedtEin}
              onClick={() => void einladen(einladenAuswahl.personen)}
            >
              {einladenAuswahl.personen.length <= 1
                ? tr('Einladen')
                : tr('{anzahl} Personen einladen', { anzahl: einladenAuswahl.personen.length })}
            </button>
          </details>
        )}
      </section>
      <EventNotes
        eventId={event.id}
        canManage={isCreator}
        people={attendees.map((attendee) => ({
          id: attendee.userId,
          displayName:
            attendee.userId === myId
              ? tr('Du')
              : (users[attendee.userId]?.displayName ?? tr('Unbekannt')),
        }))}
      />
      <EventDocuments eventId={event.id} canManage={isCreator} />
      <EventSitzungen event={event} />
      <EventExpenses eventId={event.id} conversationId={event.conversationId} />
      <EventAufgaben event={event} />
      <EventFahrten
        event={event}
        name={(id) => (id === myId ? tr('Du') : (users[id]?.displayName ?? tr('Unbekannt')))}
      />
      <EventCollection event={event} canManage={darfPlanen} onChanged={setEvent} />
      <section className="card cal-block" aria-label={tr('Zum Kalender hinzufügen')}>
        <h2 className="cal-block-title">{tr('Zum Kalender hinzufügen')}</h2>
        <button
          type="button"
          className="btn btn-block"
          disabled={icsLaedt}
          onClick={() => void icsLaden()}
        >
          {tr('📥 ICS-Datei laden (iPhone, Outlook)')}
        </button>
        <a className="btn btn-block" href={googleUrl} target="_blank" rel="noreferrer noopener">
          {tr('🗓️ In Google Kalender öffnen')}
        </a>
      </section>
      {darfPlanen && (
        <section className="card cal-block" aria-label={tr('Termin verwalten')}>
          <h2 className="cal-block-title">{tr('Verwalten')}</h2>
          <button type="button" className="btn btn-block" onClick={() => setEditorOpen(true)}>
            {tr('✎ Termin bearbeiten')}
          </button>
          {/* Absagen ist der freundliche Weg, Löschen der Aufräumweg: Beides
              steht nebeneinander, damit klar ist, was welches tut. */}
          {event.status === 'cancelled' ? (
            <button
              type="button"
              className="btn btn-block"
              disabled={absagend}
              onClick={() => void absagen(true)}
            >
              {tr('↩ Termin findet doch statt')}
            </button>
          ) : (
            event.status === 'confirmed' && (
              <button type="button" className="btn btn-block" onClick={() => setAbsagenOpen(true)}>
                {tr('⛔ Termin absagen')}
              </button>
            )
          )}
          {(isCreator || gruppenAdmin) && (
            <button
              type="button"
              className="btn btn-danger btn-block"
              onClick={() => setConfirmOpen(true)}
            >
              {tr('🗑️ Termin löschen')}
            </button>
          )}
        </section>
      )}
      <EventEditor
        open={editorOpen}
        event={event}
        onClose={() => setEditorOpen(false)}
        onSaved={setEvent}
      />
      <Sheet
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        variant="modal"
        title={tr('Termin löschen?')}
      >
        <p className="muted">
          {tr(
            '„{title}“ wird für alle Teilnehmenden entfernt, auch die Karten in den Chats. Das lässt sich nicht rückgängig machen. Findet der Termin nur nicht statt, nimm „Absagen“: Dann bleibt er sichtbar.',
            { title: event.title },
          )}
        </p>
        <div className="cal-confirm-actions">
          <button type="button" className="btn" onClick={() => setConfirmOpen(false)}>
            {tr('Abbrechen')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={deleting}
            onClick={() => void remove()}
          >
            {deleting ? tr('Wird gelöscht …') : tr('Löschen')}
          </button>
        </div>
      </Sheet>
      <Sheet
        open={absagenOpen}
        onClose={() => setAbsagenOpen(false)}
        variant="modal"
        title={tr('Termin absagen?')}
      >
        <p className="muted">
          {tr(
            '„{title}“ bleibt in den Chats und im Kalender stehen, als abgesagt gekennzeichnet. Alle Eingeladenen werden benachrichtigt und können nicht mehr zu- oder absagen. Du kannst den Termin später wieder aufnehmen.',
            { title: event.title },
          )}
        </p>
        <div className="cal-confirm-actions">
          <button type="button" className="btn" onClick={() => setAbsagenOpen(false)}>
            {tr('Abbrechen')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={absagend}
            onClick={() => void absagen(false)}
          >
            {absagend ? tr('Wird abgesagt …') : tr('Absagen')}
          </button>
        </div>
      </Sheet>
      <Sheet
        open={austragenOpen}
        onClose={() => setAustragenOpen(false)}
        variant="modal"
        title={tr('Aus dem Termin austragen?')}
      >
        <p className="muted">
          {tr(
            '„{title}“ verschwindet aus deinem Kalender und deinen Chats, und du siehst weder Notizen noch Unterlagen mehr. Nur wer den Termin angelegt hat, kann dich wieder einladen.',
            { title: event.title },
          )}
        </p>
        <div className="cal-confirm-actions">
          <button type="button" className="btn" onClick={() => setAustragenOpen(false)}>
            {tr('Abbrechen')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={austragend}
            onClick={() => void austragen()}
          >
            {austragend ? tr('Wird ausgetragen …') : tr('Austragen')}
          </button>
        </div>
      </Sheet>
      <Sheet
        open={ausladenFrage != null}
        onClose={() => setAusladenFrage(null)}
        variant="modal"
        title={tr('Wirklich ausladen?')}
      >
        <p className="muted">
          {tr(
            '{wert} hatte zugesagt. Der Zugang endet sofort, die Karte im Einzelchat wird gelöscht.',
            {
              wert: ausladenFrage ? (users[ausladenFrage]?.displayName ?? tr('Diese Person')) : '',
            },
          )}
        </p>
        <div className="cal-confirm-actions">
          <button type="button" className="btn" onClick={() => setAusladenFrage(null)}>
            {tr('Abbrechen')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              const wen = ausladenFrage;
              setAusladenFrage(null);
              if (wen) void ausladen(wen);
            }}
          >
            {tr('Ausladen')}
          </button>
        </div>
      </Sheet>
    </Screen>
  );
}
