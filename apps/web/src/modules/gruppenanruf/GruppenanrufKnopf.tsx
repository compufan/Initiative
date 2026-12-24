import { useEffect, useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { useAnruf } from '../anruf/anruf.js';
import { istBelegt } from '../anruf/klingelZustand.js';
import {
  beitreten,
  binDabei,
  kannAnrufen,
  standLaden,
  useGruppenanruf,
  verkleinern,
} from './gruppenanruf.js';
import { tr } from '../../lib/sprache.js';

/**
 * Die Knöpfe im Kopf einer Gruppe: „Gruppenanruf“ und „Gruppen-Videoanruf“,
 * oder – wenn schon einer läuft – „Beitreten“.
 *
 * Ohne Medienserver auf dem Server bleiben die Knöpfe da und sagen beim
 * Tippen, was fehlt: Sonst sucht jemand die Funktion, die es laut Liste gibt.
 */
export function GruppenanrufKnopf({ conversation }: { conversation: ConversationDto }) {
  const laufend = useGruppenanruf((s) => s.laufend[conversation.id] ?? null);
  const eingerichtet = useGruppenanruf((s) => s.eingerichtet);
  const hinweis = useGruppenanruf((s) => s.einrichtungsHinweis);
  const dabei = useGruppenanruf(() => binDabei(conversation.id));
  const eigenerAnrufLaeuft = useGruppenanruf((s) => s.phase !== 'ruhe' && s.phase !== 'vorbei');
  const einzelBelegt = useAnruf((zustand) => istBelegt(zustand));
  const [hinweisOffen, setHinweisOffen] = useState(false);

  useEffect(() => {
    void standLaden(conversation.id);
  }, [conversation.id]);

  if (!kannAnrufen()) return null;

  function starten(video: boolean) {
    if (eingerichtet === false) {
      setHinweisOffen(true);
      return;
    }
    if (dabei) {
      verkleinern(false);
      return;
    }
    void beitreten(conversation.id, laufend ? laufend.video : video);
  }

  const belegt = einzelBelegt || (eigenerAnrufLaeuft && !dabei);
  return (
    <>
      {laufend ? (
        <button
          type="button"
          className="icon-btn ganruf-kopfknopf-laeuft"
          aria-label={dabei ? tr('Zum Gruppenanruf') : tr('Gruppenanruf beitreten')}
          data-tipp={dabei ? tr('Zum Gruppenanruf') : tr('Gruppenanruf beitreten')}
          title={dabei ? tr('Zum Gruppenanruf') : tr('Gruppenanruf beitreten')}
          disabled={belegt}
          onClick={() => starten(laufend.video)}
        >
          <span aria-hidden="true">{laufend.video ? '🎥' : '📞'}</span>
          <span className="ganruf-kopfknopf-text">{dabei ? tr('Zurück') : tr('Beitreten')}</span>
        </button>
      ) : (
        <>
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Gruppenanruf')}
            data-tipp={tr('Gruppenanruf')}
            title={tr('Gruppenanruf')}
            disabled={belegt}
            onClick={() => starten(false)}
          >
            <span aria-hidden="true">📞</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Gruppen-Videoanruf')}
            data-tipp={tr('Gruppen-Videoanruf')}
            title={tr('Gruppen-Videoanruf')}
            disabled={belegt}
            onClick={() => starten(true)}
          >
            <span aria-hidden="true">🎥</span>
          </button>
        </>
      )}
      <Sheet
        open={hinweisOffen}
        onClose={() => setHinweisOffen(false)}
        title={tr('Gruppenanrufe noch nicht eingerichtet')}
      >
        <p data-testid="gruppenanruf-nicht-eingerichtet">
          {hinweis ??
            tr(
              'Gruppenanrufe sind auf diesem Server noch nicht eingerichtet. Ein Admin muss dafür den Medienserver (LiveKit) einschalten.',
            )}
        </p>
        <p className="muted">
          {tr('Anrufe zu zweit im Einzelchat gehen trotzdem – die brauchen keinen Medienserver.')}
        </p>
      </Sheet>
    </>
  );
}
