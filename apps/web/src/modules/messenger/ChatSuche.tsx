import { useEffect, useRef, useState } from 'react';
import {
  suchAnfrage,
  type ConversationDto,
  type SuchArt,
  type SuchSortierung,
} from '@initiative/shared';
import { useMyId } from '../../state/session.js';
import { memberName } from './helpers.js';
import { suchbegriffSetzen } from './suchbegriff.js';
import { SuchFilter } from './SuchFilter.js';
import { JEDERZEIT, useNachrichtenSuche, type ZeitraumWahl } from './nachrichtenSuche.js';

/**
 * Suche im Chat: Treffer hervorheben (auch Wortteile: „geh“ in „Ausgehen“),
 * mit ↑/↓ (oder Enter / Umschalt+Enter) von Treffer zu Treffer springen –
 * auch zu älteren, die erst nachgeladen werden (`jumpTo` holt sie in einem
 * Zug). Sortierung nach Zeit oder Relevanz; Filter nach Art, Absender und
 * Zeitraum fragen den Server, mit Filter darf der Suchbegriff fehlen.
 */
/** Der Strang eines Treffers, der nur dort steht (sonst springt der Verlauf). */
function strangVon(treffer: { nurImStrang?: boolean; strangId?: string }): string | undefined {
  return treffer.nurImStrang ? treffer.strangId : undefined;
}

export function ChatSuche({
  conversationId,
  conversation,
  onSprung,
  onSchliessen,
}: {
  conversationId: string;
  conversation: ConversationDto | null;
  /** `strangId`: Der Treffer steht nur in diesem Strang (dann öffnet der ihn). */
  onSprung: (messageId: string, strangId?: string) => Promise<void> | void;
  onSchliessen: () => void;
}) {
  const myId = useMyId();
  const [begriff, setBegriff] = useState('');
  const [art, setArt] = useState<SuchArt | null>(null);
  const [absender, setAbsender] = useState<string>('');
  const [sortierung, setSortierung] = useState<SuchSortierung>('neu');
  const [zeitraum, setZeitraum] = useState<ZeitraumWahl>(JEDERZEIT);
  const [index, setIndex] = useState(0);
  const eingabe = useRef<HTMLInputElement>(null);

  const suche = useNachrichtenSuche({
    begriff,
    conversationId,
    art,
    senderId: absender || undefined,
    sortierung,
    zeitraum,
    limit: 50,
  });
  const treffer = suche.treffer;
  const laeuft = suche.laeuft;
  suche.beiErsterSeite((items) => {
    setIndex(0);
    if (items[0]) void onSprung(items[0].id, strangVon(items[0]));
  });

  useEffect(() => {
    eingabe.current?.focus();
  }, []);

  useEffect(() => {
    const sauber = begriff.trim();
    suchbegriffSetzen(conversationId, suchAnfrage(sauber).length > 0 ? sauber : null);
  }, [begriff, conversationId]);

  async function gehe(schritt: number) {
    if (treffer.length === 0) return;
    let neu = index + schritt;
    if (neu >= treffer.length && suche.hatMehr) {
      const mehr = await suche.mehr();
      if (mehr && mehr.length > 0) {
        setIndex(neu);
        void onSprung(mehr[0].id, strangVon(mehr[0]));
        return;
      }
    }
    neu = (neu + treffer.length) % treffer.length;
    setIndex(neu);
    void onSprung(treffer[neu].id, strangVon(treffer[neu]));
  }

  const zeitlich = sortierung !== 'relevanz';
  // „Weiter“ in der Liste heisst bei „neueste zuerst“ älter.
  const weiterText =
    sortierung === 'neu'
      ? 'Älterer Treffer'
      : sortierung === 'alt'
        ? 'Neuerer Treffer'
        : 'Nächster Treffer';
  const zurueckText =
    sortierung === 'neu'
      ? 'Neuerer Treffer'
      : sortierung === 'alt'
        ? 'Älterer Treffer'
        : 'Vorheriger Treffer';
  const status =
    treffer.length > 0
      ? `${index + 1} von ${treffer.length}${suche.hatMehr ? '+' : ''}`
      : laeuft
        ? 'Suche …'
        : begriff.trim().length >= 2 || art || absender || zeitraum.art !== 'immer'
          ? 'Keine Treffer'
          : '';

  return (
    <div className="msg-suche" role="search" aria-label="Im Chat suchen">
      <div className="msg-suche-zeile">
        <input
          ref={eingabe}
          type="search"
          className="input"
          placeholder="Im Chat suchen"
          aria-label="Suchbegriff"
          value={begriff}
          onChange={(event) => setBegriff(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void gehe(event.shiftKey ? -1 : 1);
            } else if (event.key === 'Escape') {
              onSchliessen();
            }
          }}
        />
        <span className="msg-suche-stand faint" aria-live="polite">
          {status}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label={weiterText}
          data-tipp={weiterText}
          disabled={treffer.length === 0}
          onClick={() => void gehe(1)}
        >
          {zeitlich && sortierung === 'alt' ? '↓' : '↑'}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={zurueckText}
          data-tipp={zurueckText}
          disabled={treffer.length === 0}
          onClick={() => void gehe(-1)}
        >
          {zeitlich && sortierung === 'alt' ? '↑' : '↓'}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Suche schliessen"
          onClick={onSchliessen}
        >
          ✕
        </button>
      </div>
      <SuchFilter
        art={art}
        onArt={setArt}
        sortierung={sortierung}
        onSortierung={setSortierung}
        zeitraum={zeitraum}
        onZeitraum={setZeitraum}
        absender={conversation?.members.map((member) => ({
          wert: member.userId,
          label: member.userId === myId ? 'Ich' : memberName(member),
        }))}
        absenderId={absender}
        onAbsender={setAbsender}
      />
    </div>
  );
}
