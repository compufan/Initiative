import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  suchAnfrage,
  type ConversationDto,
  type SuchArt,
  type SuchSortierung,
} from '@initiative/shared';
import { api } from '../../lib/api.js';
import { useMyId } from '../../state/session.js';
import { memberName } from './helpers.js';
import { suchbegriffSetzen } from './suchbegriff.js';
import { SuchFilter } from './SuchFilter.js';
import { JEDERZEIT, useNachrichtenSuche, type ZeitraumWahl } from './nachrichtenSuche.js';
import { tr } from '../../lib/sprache.js';

const InhaltsTreffer = lazy(() => import('./InhaltsTreffer.js'));

/**
 * Suche im Chat: Treffer hervorheben (auch Wortteile: „geh“ in „Ausgehen“),
 * mit ↑/↓ (oder Enter / Umschalt+Enter) von Treffer zu Treffer springen –
 * auch zu älteren, die erst nachgeladen werden (`jumpTo` holt sie in einem
 * Zug). Sortierung nach Zeit oder Relevanz; Filter nach Art, Absender und
 * Zeitraum fragen den Server, mit Filter darf der Suchbegriff fehlen.
 *
 * „Nach Inhalt“ (abschaltbar, zu Beginn aus) zeigt darunter dazu, was auf
 * Fotos und Videos zu sehen, in Aufnahmen zu hören oder in Dokumenten zu
 * lesen ist – die Dateisuche in der Sammlung dieses Chats.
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
  const [nachInhalt, setNachInhalt] = useState(false);
  const [sammlung, setSammlung] = useState<string | null>(null);
  const [sammlungFehlt, setSammlungFehlt] = useState(false);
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

  useEffect(() => {
    if (!nachInhalt) return undefined;
    let da = true;
    setSammlung(null);
    setSammlungFehlt(false);
    api.collections
      .vonChat(conversationId)
      .then(({ id }) => da && setSammlung(id))
      .catch(() => da && setSammlungFehlt(true));
    return () => {
      da = false;
    };
  }, [nachInhalt, conversationId]);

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
      ? tr('Älterer Treffer')
      : sortierung === 'alt'
        ? tr('Neuerer Treffer')
        : tr('Nächster Treffer');
  const zurueckText =
    sortierung === 'neu'
      ? tr('Neuerer Treffer')
      : sortierung === 'alt'
        ? tr('Älterer Treffer')
        : tr('Vorheriger Treffer');
  const status =
    treffer.length > 0
      ? tr('{index} von {anzahl}{wert}', {
          index: index + 1,
          anzahl: treffer.length,
          wert: suche.hatMehr ? '+' : '',
        })
      : laeuft
        ? tr('Suche …')
        : begriff.trim().length >= 2 || art || absender || zeitraum.art !== 'immer'
          ? tr('Keine Treffer')
          : '';

  return (
    <div className="msg-suche" role="search" aria-label={tr('Im Chat suchen')}>
      <div className="msg-suche-zeile">
        <input
          ref={eingabe}
          type="search"
          className="input"
          placeholder={tr('Im Chat suchen')}
          aria-label={tr('Suchbegriff')}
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
          aria-label={tr('Suche schliessen')}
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
          label: member.userId === myId ? tr('Ich') : memberName(member),
        }))}
        absenderId={absender}
        onAbsender={setAbsender}
      />
      <div className="msg-suche-filter">
        <button
          type="button"
          className={`chip ${nachInhalt ? 'is-aktiv' : ''}`}
          aria-pressed={nachInhalt}
          data-testid="chat-suche-inhalt"
          data-tipp={tr('Findet auch, was auf Fotos zu sehen oder in Aufnahmen zu hören ist')}
          onClick={() => setNachInhalt(!nachInhalt)}
        >
          {tr('🖼️ Nach Inhalt')}
        </button>
        {nachInhalt && begriff.trim().length < 2 && (
          <span className="faint" style={{ fontSize: '0.8rem' }}>
            {tr('Gib ein, was zu sehen oder zu hören ist, etwa „grüner Hut“.')}
          </span>
        )}
      </div>
      {nachInhalt && sammlungFehlt && (
        <p className="faint" role="alert" style={{ margin: 0, fontSize: '0.8rem' }}>
          {tr('Die Suche nach Inhalt ist gerade nicht erreichbar.')}
        </p>
      )}
      {nachInhalt && sammlung && begriff.trim().length >= 2 && (
        <div className="msg-suche-inhalt">
          <Suspense fallback={null}>
            <InhaltsTreffer
              begriff={begriff}
              sammlung={sammlung}
              onSprung={(id, strangId) => {
                // Den Verlauf freigeben, sonst verdeckt die Liste die Nachricht.
                setNachInhalt(false);
                void onSprung(id, strangId);
              }}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
