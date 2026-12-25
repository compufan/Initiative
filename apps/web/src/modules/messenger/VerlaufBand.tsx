/**
 * Die beiden Streifen zur Verlaufsgrenze.
 *
 * `VerlaufsGrenze` steht oben im Verlauf, dort wo er aufhört – das ist die
 * Stelle, an der die Frage entsteht. `VerlaufsAntraege` steht unter der
 * Kopfzeile, weil es eine Handlung von mir verlangt und nicht darauf warten
 * darf, dass ich nach oben scrolle.
 */
import { useEffect } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { toast } from '../../state/ui.js';
import { antraegeVon, useVerlauf } from '../../state/verlauf.js';
import { memberName } from './helpers.js';
import { eigeneLage, fremdeAntraege } from './verlaufBand.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

function seitWann(iso: string): string {
  const datum = new Date(iso);
  if (Number.isNaN(datum.getTime())) return tr('deinem Beitritt');
  return datum.toLocaleDateString(gebiet(), { day: 'numeric', month: 'long', year: 'numeric' });
}

function melden(fehler: unknown): void {
  toast(fehler instanceof Error ? fehler.message : tr('Das hat gerade nicht geklappt'), 'error');
}

/** Lädt die offenen Anträge, sobald ein Gespräch geöffnet wird. */
export function useVerlaufsantraege(conversationId: string): void {
  const laden = useVerlauf((state) => state.laden);
  useEffect(() => {
    if (!conversationId) return;
    void laden(conversationId).catch(() => {
      /* Ein fehlender Streifen ist kein Grund für eine Fehlermeldung. */
    });
  }, [conversationId, laden]);
}

interface Props {
  conversation: ConversationDto | null;
  myId: string;
}

export function VerlaufsGrenze({ conversation, myId }: Props) {
  const antraege = useVerlauf((state) => antraegeVon(state, conversation?.id ?? ''));
  const laeuft = useVerlauf((state) => state.laeuft[conversation?.id ?? ''] ?? false);
  const stellen = useVerlauf((state) => state.stellen);
  const zurueckziehen = useVerlauf((state) => state.zurueckziehen);

  const lage = eigeneLage(conversation, antraege, myId);
  if (!conversation || lage.art === 'sieht-alles') return null;

  if (lage.art === 'niemand-da') {
    return (
      <div className="verlauf-grenze">
        <p className="verlauf-grenze-text">
          {tr(
            'Hier beginnt, was du sehen kannst – seit {seitWann}. Was davor geschrieben wurde, gehört denen, die damals dabei waren; von ihnen ist niemand mehr im Chat.',
            { seitWann: seitWann(lage.seit) },
          )}
        </p>
      </div>
    );
  }

  if (lage.art === 'beantragt') {
    return (
      <div className="verlauf-grenze">
        <p className="verlauf-grenze-text">
          {lage.fragt === 'admin'
            ? tr('Du hast den älteren Verlauf beantragt. Es genügt, wenn ein Admin zustimmt.')
            : tr('Du hast den älteren Verlauf beantragt. Es genügt, wenn eine Person zustimmt.')}
        </p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={laeuft}
          onClick={() => {
            void zurueckziehen(conversation.id, lage.antrag.id).catch(melden);
          }}
        >
          {tr('Antrag zurückziehen')}
        </button>
      </div>
    );
  }

  return (
    <div className="verlauf-grenze">
      <p className="verlauf-grenze-text">
        {lage.fragt === 'admin'
          ? tr(
              'Hier beginnt, was du sehen kannst – seit {seitWann}. Den Verlauf davor bekommst du, wenn ein Admin des Chats zustimmt.',
              { seitWann: seitWann(lage.seit) },
            )
          : tr(
              'Hier beginnt, was du sehen kannst – seit {seitWann}. Den Verlauf davor bekommst du, wenn jemand aus dem Chat zustimmt.',
              { seitWann: seitWann(lage.seit) },
            )}
      </p>
      <button
        type="button"
        className="btn btn-sm"
        disabled={laeuft}
        onClick={() => {
          void stellen(conversation.id)
            .then(() =>
              toast(
                lage.fragt === 'admin'
                  ? tr('Antrag gestellt – die Admins werden gefragt')
                  : tr('Antrag gestellt – die anderen werden gefragt'),
                'info',
              ),
            )
            .catch(melden);
        }}
      >
        {tr('Älteren Verlauf beantragen')}
      </button>
    </div>
  );
}

export function VerlaufsAntraege({ conversation, myId }: Props) {
  const antraege = useVerlauf((state) => antraegeVon(state, conversation?.id ?? ''));
  const laeuft = useVerlauf((state) => state.laeuft[conversation?.id ?? ''] ?? false);
  const abstimmen = useVerlauf((state) => state.abstimmen);

  if (!conversation) return null;
  const offen = fremdeAntraege(antraege, myId);
  if (offen.length === 0) return null;

  return (
    <div className="verlauf-antraege">
      {offen.map((antrag) => {
        const mitglied = conversation.members.find((m) => m.userId === antrag.antragsteller);
        const name = mitglied ? memberName(mitglied) : tr('Jemand');
        return (
          <div
            key={antrag.id}
            className="verlauf-antrag"
            role="group"
            aria-label={tr('Antrag von {name}', { name })}
          >
            <p className="verlauf-antrag-text">
              {trx(
                '{name} möchte auch lesen, was vor dem Beitritt geschrieben wurde. Deine Antwort entscheidet.',
                { name: <strong>{name}</strong> },
              )}
            </p>
            {/* Beide Knöpfe wiegen gleich schwer: Ein hervorgehobenes
                „Zustimmen“ wäre ein Schubs. */}
            <div className="verlauf-antrag-knoepfe">
              {[true, false].map((ja) => (
                <button
                  key={String(ja)}
                  type="button"
                  className="btn btn-sm"
                  disabled={laeuft}
                  onClick={() => {
                    void abstimmen(conversation.id, antrag.id, ja).catch(melden);
                  }}
                >
                  {ja ? tr('Zustimmen') : tr('Ablehnen')}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
