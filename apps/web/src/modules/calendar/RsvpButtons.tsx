import { useState } from 'react';
import type { CalendarEventDto, RsvpStatus } from '@initiative/shared';
import { sofortOderSpaeter } from '../../lib/warteschlange.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { myRsvp } from './helpers.js';
import { tr } from '../../lib/sprache.js';

const CHOICES: { status: RsvpStatus; label: string; short: string; icon: string }[] = [
  { status: 'yes', label: tr('Zusagen'), short: tr('Ja'), icon: '✓' },
  { status: 'maybe', label: tr('Vielleicht'), short: tr('Vielleicht'), icon: '?' },
  { status: 'no', label: tr('Absagen##rsvp'), short: tr('Nein'), icon: '✕' },
];

interface RsvpButtonsProps {
  event: CalendarEventDto;
  /** The updated event coming back from the API. */
  onChanged: (event: CalendarEventDto) => void;
  compact?: boolean;
  /** Der Termin ist abgesagt: Zu- und Absagen sind gesperrt (der Server antwortet sonst mit 409). */
  gesperrt?: boolean;
}

/** Zu-/Absagen with an optimistic state that snaps back when the call fails. */
export function RsvpButtons({ event, onChanged, compact, gesperrt }: RsvpButtonsProps) {
  const myId = useMyId();
  const [pending, setPending] = useState<RsvpStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const active = pending ?? myRsvp(event, myId);

  async function choose(status: RsvpStatus) {
    if (busy || gesperrt) return;
    setBusy(true);
    setPending(status);
    try {
      // Offline wartet die Antwort auf dem Gerät (lib/warteschlange.ts).
      onChanged(
        await sofortOderSpaeter<CalendarEventDto>(
          {
            schluessel: `termin:${event.id}:rsvp`,
            art: 'rsvp',
            methode: 'POST',
            pfad: `/calendar/events/${event.id}/rsvp`,
            body: { status },
            bezeichnung: tr('Deine Antwort zu „{title}“', { title: event.title }),
          },
          {
            ...event,
            attendees: event.attendees.map((a) => (a.userId === myId ? { ...a, status } : a)),
          },
        ),
      );
    } catch {
      toast(tr('Deine Antwort konnte nicht gespeichert werden'), 'error');
    } finally {
      setPending(null);
      setBusy(false);
    }
  }

  return (
    <div
      className={`cal-rsvp ${compact ? 'is-compact' : ''}`}
      role="group"
      aria-label={tr('Deine Antwort')}
    >
      {CHOICES.map((choice) => (
        <button
          key={choice.status}
          type="button"
          className={`cal-rsvp-btn cal-rsvp-${choice.status} ${active === choice.status ? 'is-active' : ''}`}
          aria-pressed={active === choice.status}
          // Der Name beginnt mit dem, was zu sehen ist (WCAG 2.5.3): Wer per
          // Sprache „Ja“ sagt, trifft den Knopf; vorgelesen wird beides.
          aria-label={compact ? `${choice.short} (${choice.label})` : undefined}
          disabled={busy || gesperrt}
          onClick={() => void choose(choice.status)}
        >
          <span className="cal-rsvp-icon" aria-hidden="true">
            {choice.icon}
          </span>
          <span>{compact ? choice.short : choice.label}</span>
        </button>
      ))}
    </div>
  );
}
