import { useCallback, useState } from 'react';
import type { AufgabeDto, CalendarEventDto } from '@initiative/shared';
import { useChat } from '../../state/chat.js';
import { AufgabeKarte } from './AufgabeKarte.js';
import { AufgabeSheet } from './AufgabeSheet.js';
import { aufgabenApi } from './aufgabenApi.js';
import { useAufgabenListe } from './useAufgaben.js';
import { tr } from '../../lib/sprache.js';

/** Aufgaben am Termin, und „Aufgabe zum Termin“ im Chat des Termins. */
export function EventAufgaben({ event }: { event: CalendarEventDto }) {
  const [neu, setNeu] = useState(false);
  const chatDabei = useChat((state) =>
    event.conversationId ? state.conversations.some((c) => c.id === event.conversationId) : false,
  );
  const laden = useCallback(() => aufgabenApi.amTermin(event.id), [event.id]);
  const passt = useCallback((a: AufgabeDto) => a.eventId === event.id, [event.id]);
  const { liste, setzen, neuLaden } = useAufgabenListe(laden, passt);

  return (
    <section className="card stack" aria-labelledby="cal-aufgaben-titel">
      <div className="row row-between">
        <h2 id="cal-aufgaben-titel" className="cal-block-title">
          {tr('Aufgaben')}
        </h2>
        {chatDabei && event.conversationId && (
          <button type="button" className="btn btn-sm" onClick={() => setNeu(true)}>
            {tr('Aufgabe zum Termin')}
          </button>
        )}
      </div>
      {liste.length === 0 ? (
        <p className="cal-hint">
          {chatDabei
            ? tr('Noch keine Aufgaben – wer bringt was mit, wer kümmert sich?')
            : tr(
                'Aufgaben gehören in einen Gruppenchat. Dieser Termin steht in keinem, in dem du bist. Wer ihn angelegt hat, kann unter „Bearbeiten“ eine Gruppe einladen – dann erscheint hier „Aufgabe zum Termin“.',
              )}
        </p>
      ) : (
        <ul className="aufgabe-liste">
          {liste.map((a) => (
            <li key={a.id}>
              <AufgabeKarte aufgabe={a} kompakt onAenderung={setzen} onGeloescht={neuLaden} />
            </li>
          ))}
        </ul>
      )}
      {neu && event.conversationId && (
        <AufgabeSheet
          conversationId={event.conversationId}
          termin={{ id: event.id, titel: event.title, beginn: event.startsAt }}
          onClose={() => setNeu(false)}
          onSaved={setzen}
        />
      )}
    </section>
  );
}
