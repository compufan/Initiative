import { useEffect, useState } from 'react';
import { useVerbindung } from '../lib/verbindung.js';
import { useSession } from '../state/session.js';
import { tr } from '../lib/sprache.js';
import { trx } from '../lib/trx.js';

/**
 * Der Hinweis oben, solange der Server nicht erreichbar ist.
 *
 * Die App bleibt dabei bedienbar: Gespeicherte Chats, Termine, Sammlungen
 * und Aufgaben stehen da, Geschriebenes und Geändertes wartet auf dem Gerät.
 * Der Websocket zählt erst nach ein paar Sekunden – ein kurzes Wiederverbinden
 * soll nicht jedes Mal einen Banner aufblitzen lassen.
 */
export function OfflineBanner() {
  const { netzWeg, serverWeg, wartend } = useVerbindung();
  const leitung = useSession((s) => s.connection);
  const [leitungLangeWeg, setLeitungLangeWeg] = useState(false);

  useEffect(() => {
    if (leitung !== 'offline') {
      setLeitungLangeWeg(false);
      // Die Leitung steht: Der Server ist da, auch wenn eine Anfrage vorhin scheiterte.
      if (leitung === 'online' && useVerbindung.getState().serverWeg) {
        useVerbindung.setState({ serverWeg: false });
      }
      return undefined;
    }
    const t = setTimeout(() => setLeitungLangeWeg(true), 4000);
    return () => clearTimeout(t);
  }, [leitung]);

  if (!netzWeg && !serverWeg && !leitungLangeWeg) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="offline-banner"
      style={{
        padding: 'calc(var(--safe-top) + 6px) 16px 6px',
        background: 'var(--accent-soft)',
        borderBottom: '2px solid var(--warning)',
        fontSize: '0.85rem',
        lineHeight: 1.35,
      }}
    >
      {wartend > 0
        ? trx(
            '<b>{wert}</b> – gespeicherte Daten werden angezeigt. Nachrichten und Änderungen werden gesendet, sobald die Verbindung wieder da ist ({wartend} wartend).',
            {
              b: (x) => <strong>{x}</strong>,
              wert: netzWeg ? tr('Offline') : tr('Server nicht erreichbar'),
              wartend,
            },
          )
        : trx(
            '<b>{wert}</b> – gespeicherte Daten werden angezeigt. Nachrichten und Änderungen werden gesendet, sobald die Verbindung wieder da ist.',
            {
              b: (x) => <strong>{x}</strong>,
              wert: netzWeg ? tr('Offline') : tr('Server nicht erreichbar'),
            },
          )}
    </div>
  );
}
