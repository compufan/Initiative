import { useState } from 'react';
import { LangText } from '../../components/LangText.js';
import { api, type PushEintrag } from '../../lib/api.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { useChat } from '../../state/chat.js';
import { geraetName } from './geraet.js';
import { errorMessage } from './helpers.js';

/** Was mit einer Mitteilung geschah – für „Es kam keine“. */
export function ausgang(e: PushEintrag, jetzt = Date.now()): string {
  if (e.gezeigt === true) return tr('Angezeigt');
  if (e.gezeigt === false) return tr('Angekommen, aber schon gelesen – nicht angezeigt');
  if (e.angenommen === false) {
    return e.grund === 'abgemeldet'
      ? tr('Dieses Gerät war abgemeldet')
      : tr('Vom Push-Dienst abgelehnt ({grund})', { grund: e.grund ?? '?' });
  }
  if (e.art !== 'message') return tr('Verschickt');
  return jetzt - Date.parse(e.gesendetAt) < 60_000
    ? tr('Unterwegs')
    : tr('Verschickt, vom Gerät keine Bestätigung');
}

/** Die letzten Mitteilungen an mich, je Gerät. Geladen erst beim Aufklappen. */
export function MitteilungsProtokoll() {
  const [liste, setListe] = useState<PushEintrag[] | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const chats = useChat((s) => s.conversations);

  function laden() {
    setFehler(null);
    api.push
      .protokoll()
      .then(setListe)
      .catch((e: unknown) => setFehler(errorMessage(e, tr('Das ließ sich nicht laden.'))));
  }

  return (
    <details onToggle={(e) => e.currentTarget.open && laden()}>
      <summary>{tr('Kam eine Mitteilung nicht an?')}</summary>
      <LangText>
        {tr(
          'Hier steht, was aus den letzten Mitteilungen wurde. Fehlt die Bestätigung öfter, hält meist der Akkusparmodus sie auf. Android: Einstellungen → Apps → Chrome → Akku → „Nicht eingeschränkt“. Samsung zusätzlich: Akku → Grenzen der Hintergrundnutzung → Chrome und diese App nicht schlafen legen. iPhone: Einstellungen → Mitteilungen → diese App, und den Fokus prüfen.',
        )}
      </LangText>
      {fehler && <p role="alert">{fehler}</p>}
      {liste?.length === 0 && <p className="prf-hint">{tr('Noch keine Mitteilungen.')}</p>}
      {liste && liste.length > 0 && (
        <ul className="prf-mitteilungen">
          {liste.map((e, i) => (
            <li key={`${e.gesendetAt}-${i}`}>
              <strong>{chats.find((c) => c.id === e.chat)?.title ?? tr('Mitteilung')}</strong>{' '}
              <time dateTime={e.gesendetAt}>
                {new Date(e.gesendetAt).toLocaleString(gebiet(), {
                  day: 'numeric',
                  month: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>
              <span className="prf-hint">
                {geraetName(e.geraet)}: {ausgang(e)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
