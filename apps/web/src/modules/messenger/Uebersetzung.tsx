import { formatBytes } from '@initiative/shared';
import type { ChatMessage } from '../../state/chat.js';
import {
  originalZeigen,
  paketLadenUndUebersetzen,
  sichtbareUebersetzung,
  sprachName,
  useUebersetzen,
} from '../../lib/uebersetzen.js';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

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
  const fehlt = useUebersetzen((state) => state.fehlt[message.id]);
  const laden = useUebersetzen((state) =>
    fehlt ? state.laden[fehlt.sprachen.join(',')] : undefined,
  );

  if (message.deletedAt) return null;
  if (laeuft) {
    const prozent = laden?.gesamt ? Math.round((laden.geladen / laden.gesamt) * 100) : null;
    return (
      <div className="msg-uebersetzung" aria-live="polite">
        <span className="msg-uebersetzung-kopf">
          {prozent !== null
            ? tr('Sprachpaket wird geladen … {prozent} %', { prozent })
            : tr('Wird übersetzt …')}
        </span>
      </div>
    );
  }
  if (fehlt && fehlt.zuText === (message.body ?? '') && !fertig) {
    // Das Gerät kann diese Sprachen, es fehlt nur das Paket. Der Text geht
    // dafür nicht an den Server – die Person entscheidet, ob sie lädt.
    const namen = fehlt.sprachen.map((code) => sprachName(code, sprachen ?? [])).join(tr(' und '));
    return (
      <div className="msg-uebersetzung">
        <span className="msg-uebersetzung-kopf">
          {tr('Zum Übersetzen auf diesem Gerät fehlt das Sprachpaket {namen} ({formatBytes}).', {
            namen,
            formatBytes: formatBytes(fehlt.groesse),
          })}{' '}
          <button
            type="button"
            className="msg-uebersetzung-knopf"
            onClick={(event) => {
              event.stopPropagation();
              paketLadenUndUebersetzen(message.id, message.body ?? '').catch((fehler: unknown) => {
                toast(
                  fehler instanceof Error ? fehler.message : tr('Laden hat nicht geklappt'),
                  'error',
                );
              });
            }}
          >
            {tr('Herunterladen und übersetzen')}
          </button>
        </span>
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
          {tr('Übersetzung zeigen')}
        </button>
      </div>
    );
  }
  if (!sichtbar) return null;
  const aus = sichtbar.quelle ? sprachName(sichtbar.quelle, sprachen ?? []) : null;
  return (
    <div className="msg-uebersetzung" lang={sichtbar.ziel}>
      <span className="msg-uebersetzung-kopf">
        {aus
          ? sichtbar.weg === 'geraet'
            ? tr('Übersetzt aus {aus} auf diesem Gerät ·', { aus })
            : tr('Übersetzt aus {aus} ·', { aus })
          : sichtbar.weg === 'geraet'
            ? tr('Übersetzt auf diesem Gerät ·')
            : tr('Übersetzt ·')}{' '}
        <button
          type="button"
          className="msg-uebersetzung-knopf"
          onClick={(event) => {
            event.stopPropagation();
            originalZeigen(message.id, true);
          }}
        >
          {tr('Original zeigen')}
        </button>
      </span>
      <span className="msg-uebersetzung-text">{sichtbar.text}</span>
    </div>
  );
}
