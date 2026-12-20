import type { ChatMessage } from '../../state/chat.js';
import {
  originalZeigen,
  sichtbareUebersetzung,
  sprachName,
  useUebersetzen,
} from '../../lib/uebersetzen.js';

/**
 * Die Übersetzung unter dem Original, in derselben Blase.
 *
 * Das Original bleibt immer stehen – eine maschinelle Übersetzung kann
 * danebenliegen, und wer beide Sprachen ein wenig kann, will vergleichen.
 * „Original zeigen“ blendet nur die Übersetzung aus; „Übersetzung zeigen“
 * holt sie ohne neue Anfrage zurück.
 */
export function UebersetzungsZeile({ message }: { message: ChatMessage }) {
  const fertig = useUebersetzen((state) => state.fertig[message.id]);
  const ausgeblendet = useUebersetzen((state) => Boolean(state.original[message.id]));
  const laeuft = useUebersetzen((state) => Boolean(state.laeuft[message.id]));
  const sprachen = useUebersetzen((state) => state.sprachen);
  const sichtbar = useUebersetzen((state) =>
    sichtbareUebersetzung(state, message.id, message.body),
  );

  if (message.deletedAt) return null;
  if (laeuft) {
    return (
      <div className="msg-uebersetzung" aria-live="polite">
        <span className="msg-uebersetzung-kopf">Wird übersetzt …</span>
      </div>
    );
  }
  if (!fertig || fertig.zuText !== (message.body ?? '')) return null;
  if (ausgeblendet) {
    return (
      <div className="msg-uebersetzung msg-uebersetzung-zu">
        <button
          type="button"
          className="msg-uebersetzung-knopf"
          onClick={(event) => {
            event.stopPropagation();
            originalZeigen(message.id, false);
          }}
        >
          Übersetzung zeigen
        </button>
      </div>
    );
  }
  if (!sichtbar) return null;
  const aus = sichtbar.quelle ? sprachName(sichtbar.quelle, sprachen ?? []) : null;
  return (
    <div className="msg-uebersetzung" lang={sichtbar.ziel}>
      <span className="msg-uebersetzung-kopf">
        {aus ? `Übersetzt aus ${aus}` : 'Übersetzt'} ·{' '}
        <button
          type="button"
          className="msg-uebersetzung-knopf"
          onClick={(event) => {
            event.stopPropagation();
            originalZeigen(message.id, true);
          }}
        >
          Original zeigen
        </button>
      </span>
      <span className="msg-uebersetzung-text">{sichtbar.text}</span>
    </div>
  );
}
