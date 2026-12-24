import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { LIMITS, type CalendarEventDto, type ConversationDto } from '@initiative/shared';
import { OrtFeld } from '../../components/OrtFeld.js';
import { Sheet } from '../../components/Sheet.js';
import { api } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { useChat } from '../../state/chat.js';
import { toast } from '../../state/ui.js';
import { conversationLabel, toLocalInput } from './helpers.js';
import { tr } from '../../lib/sprache.js';

interface PlanningSheetProps {
  open: boolean;
  onClose: () => void;
  initialDate?: Date;
  onSaved?: (event: CalendarEventDto) => void;
}

interface Slot {
  key: string;
  startsAt: string;
  endsAt: string;
}

let laufendeNummer = 0;
function neuerSlot(start: Date): Slot {
  laufendeNummer += 1;
  const ende = new Date(start.getTime() + 60 * 60 * 1000);
  return {
    key: `slot-${laufendeNummer}`,
    startsAt: toLocalInput(start),
    endsAt: toLocalInput(ende),
  };
}

/**
 * „Termin abstimmen“ – ein Termin, dessen Zeitpunkt noch offen ist.
 *
 * Das Besondere steht unten: Die Abstimmung kann zusätzlich in Einzelchats
 * gestellt werden, und bleibt trotzdem **eine** Abstimmung. Wer in seinem
 * Einzelchat antwortet, hat damit auch für die Gruppe geantwortet.
 */
export function PlanningSheet({ open, onClose, initialDate, onSaved }: PlanningSheetProps) {
  const navigate = useNavigate();
  const myId = useMyId();
  const conversations = useChat((state) => state.conversations);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [conversationId, setConversationId] = useState('');
  const [alsoIn, setAlsoIn] = useState<string[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [busy, setBusy] = useState(false);

  /*
   * Zurückgesetzt wird beim ÖFFNEN – nicht bei jeder Änderung der Chatliste.
   *
   * `conversations` bekommt aus dem Zustand bei jeder eintreffenden Nachricht
   * ein neues Array. Weil es im Abhängigkeitsfeld stand, lief dieser Effekt
   * dann erneut und leerte Titel, Ort, Beschreibung, die Zeitvorschläge und
   * „Auch in diesen Chats fragen" – mitten im Tippen. Wer eine Terminfindung
   * anlegte, während im Chat etwas los war, sah seine Eingaben verschwinden
   * und hatte keine Ahnung, warum.
   *
   * Der Merker sorgt dafür, dass genau einmal je Öffnen zurückgesetzt wird.
   * `conversations` darf trotzdem gelesen werden – nur eben ohne davon
   * abzuhängen.
   */
  const zurueckgesetzt = useRef(false);
  useEffect(() => {
    if (!open) {
      zurueckgesetzt.current = false;
      return;
    }
    if (zurueckgesetzt.current) return;
    zurueckgesetzt.current = true;
    const basis = new Date(initialDate ?? new Date());
    basis.setHours(19, 0, 0, 0);
    const naechste = new Date(basis.getTime() + 7 * 24 * 60 * 60 * 1000);
    setSlots([neuerSlot(basis), neuerSlot(naechste)]);
    setTitle('');
    setDescription('');
    setLocation('');
    setAlsoIn([]);
    setConversationId((wert) => wert || (chatsRef.current[0]?.id ?? ''));
  }, [open, initialDate]);

  // Die Liste nur zum Nachschlagen, ohne Abhängigkeit – siehe oben.
  const chatsRef = useRef(conversations);
  chatsRef.current = conversations;

  const gruppen = conversations.filter((chat) => chat.id !== conversationId);

  function setSlot(key: string, feld: 'startsAt' | 'endsAt', wert: string) {
    setSlots((liste) => liste.map((slot) => (slot.key === key ? { ...slot, [feld]: wert } : slot)));
  }

  async function speichern() {
    const sauber = title.trim();
    if (!sauber) {
      toast(tr('Der Termin braucht einen Namen.'));
      return;
    }
    if (!conversationId) {
      toast(tr('Wähle den Chat, in dem abgestimmt wird.'));
      return;
    }
    const gefuellt = slots.filter((slot) => slot.startsAt);
    if (gefuellt.length < 2) {
      toast(tr('Es braucht mindestens zwei Vorschläge – sonst gibt es nichts zu entscheiden.'));
      return;
    }

    const spiegel = alsoIn.filter((id) => id !== conversationId);
    setBusy(true);
    try {
      const event = await api.calendar.plan({
        conversationId,
        title: sauber,
        description: description.trim() || undefined,
        location: location.trim() || undefined,
        slots: gefuellt.map((slot) => ({
          startsAt: new Date(slot.startsAt).toISOString(),
          endsAt: slot.endsAt ? new Date(slot.endsAt).toISOString() : undefined,
        })),
        // Wurde der Ursprungschat erst nach dem Ankreuzen gewechselt, steht er
        // sonst zugleich als Spiegel in der Liste.
        alsoIn: spiegel.length > 0 ? spiegel : undefined,
      });
      onSaved?.(event);
      onClose();
      navigate(`/kalender/termin/${event.id}`);
    } catch (error) {
      toast(error instanceof Error ? error.message : tr('Anlegen fehlgeschlagen'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={tr('Termin abstimmen')}
      actions={
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void speichern()}
        >
          {busy ? tr('Legt an …') : tr('Abstimmen lassen')}
        </button>
      }
    >
      <div className="stack">
        <p className="cal-hint">
          {tr(
            'Der Termin steht schon im Kalender – mit dem frühesten Vorschlag und dem Vermerk „in Abstimmung“. Sobald entschieden ist, rückt er an seinen Platz.',
          )}
        </p>
        <div className="field">
          <label htmlFor="plan-title">{tr('Worum geht es?')}</label>
          <input
            id="plan-title"
            className="input"
            value={title}
            maxLength={LIMITS.eventTitleMax}
            placeholder={tr('Grillabend')}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="plan-chat">{tr('Abstimmen im Chat')}</label>
          <select
            id="plan-chat"
            className="select"
            value={conversationId}
            onChange={(event) => setConversationId(event.target.value)}
          >
            <option value="">{tr('Bitte wählen')}</option>
            {conversations.map((chat) => (
              <option key={chat.id} value={chat.id}>
                {chatName(chat, myId)}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="field">
          <legend>{tr('Vorschläge')}</legend>
          {slots.map((slot, index) => (
            <div key={slot.key} className="cal-slot">
              <span className="cal-slot-nr">{index + 1}.</span>
              <input
                type="datetime-local"
                className="input"
                aria-label={tr('Vorschlag {index}, Beginn', { index: index + 1 })}
                value={slot.startsAt}
                onChange={(event) => setSlot(slot.key, 'startsAt', event.target.value)}
              />
              <input
                type="datetime-local"
                className="input"
                aria-label={tr('Vorschlag {index}, Ende', { index: index + 1 })}
                value={slot.endsAt}
                onChange={(event) => setSlot(slot.key, 'endsAt', event.target.value)}
              />
              {slots.length > 2 && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={tr('Vorschlag {index} entfernen', { index: index + 1 })}
                  data-tipp={tr('Vorschlag {index} entfernen', { index: index + 1 })}
                  onClick={() => setSlots((liste) => liste.filter((s) => s.key !== slot.key))}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            className="btn btn-sm"
            disabled={slots.length >= LIMITS.pollOptionsMax}
            onClick={() => {
              const letzter = slots.at(-1);
              const basis = letzter?.startsAt ? new Date(letzter.startsAt) : new Date();
              basis.setDate(basis.getDate() + 7);
              setSlots((liste) => [...liste, neuerSlot(basis)]);
            }}
          >
            {tr('Vorschlag hinzufügen')}
          </button>
        </fieldset>
        {gruppen.length > 0 && (
          <fieldset className="field">
            <legend>{tr('Auch in diesen Chats fragen')}</legend>
            <p className="cal-hint">
              {tr(
                'Dieselbe Abstimmung, ein Ergebnis. Wer dort antwortet, hat damit auch hier geantwortet – niemand muss zweimal abstimmen.',
              )}
            </p>
            {gruppen.map((chat) => (
              <label key={chat.id} className="cal-check">
                <input
                  type="checkbox"
                  checked={alsoIn.includes(chat.id)}
                  onChange={(event) =>
                    setAlsoIn((liste) =>
                      event.target.checked
                        ? [...liste, chat.id]
                        : liste.filter((id) => id !== chat.id),
                    )
                  }
                />
                <span className="truncate">{chatName(chat, myId)}</span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="field">
          <label htmlFor="plan-location">{tr('Ort (freiwillig)')}</label>
          <OrtFeld
            id="plan-location"
            wert={location}
            onChange={setLocation}
            hinweisId="plan-location-hint"
            maxLaenge={200}
          />
        </div>
        <div className="field">
          <label htmlFor="plan-desc">{tr('Beschreibung (freiwillig)')}</label>
          <textarea
            id="plan-desc"
            className="textarea"
            rows={2}
            value={description}
            maxLength={LIMITS.eventDescriptionMax}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Der Name eines Chats – bei Direktchats der Name des Gegenübers.
 *
 * Vorher stand hier für alles, was keine Gruppe ist, wörtlich „Chat“. Genau
 * das Szenario der Anforderung – dieselbe Umfrage zusätzlich in drei
 * Einzelchats spiegeln – war damit unbedienbar: In der Liste standen
 * dreimal „Chat“, und niemand konnte wissen, welcher welcher ist.
 *
 * Der richtige Helfer lag daneben und wurde nur nicht benutzt.
 */
function chatName(chat: ConversationDto, myId: string): string {
  return conversationLabel(chat, myId) ?? tr('Chat');
}
