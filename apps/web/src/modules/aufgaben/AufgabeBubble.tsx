import type { MessageRendererProps } from '../types.js';
import { AufgabeKarte } from './AufgabeKarte.js';
import { useAufgabe } from './useAufgaben.js';
import { tr } from '../../lib/sprache.js';

/** Die Karte einer Aufgabe im Chat – live über `aufgabe.updated`. */
export function AufgabeBubble({ message, isMine }: MessageRendererProps) {
  const id = typeof message.metadata?.aufgabeId === 'string' ? message.metadata.aufgabeId : null;
  const { aufgabe, laedt, weg, setzen } = useAufgabe(id);
  const ton = isMine ? ' is-mine' : '';

  if (message.deletedAt || weg || !id) {
    return (
      <div className={`aufgabe-bubble${ton}`}>
        <p className="muted">
          <em>{tr('Diese Aufgabe wurde gelöscht.')}</em>
        </p>
      </div>
    );
  }
  if (!aufgabe) {
    return (
      <div className={`aufgabe-bubble${ton}`}>
        <p className="muted">
          {laedt ? tr('Aufgabe wird geladen …') : tr('Aufgabe nicht verfügbar.')}
        </p>
      </div>
    );
  }
  return (
    <div className={`aufgabe-bubble${ton}`}>
      <span className="aufgabe-art">{tr('☑️ Aufgabe')}</span>
      <AufgabeKarte aufgabe={aufgabe} onAenderung={setzen} />
    </div>
  );
}
