import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationDto } from '@initiative/shared';

import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { antwortenIm, strangApi, strangZielSetzen, type StrangSeite } from '../../lib/straenge.js';
import { useChat, type ChatMessage } from '../../state/chat.js';
import { toast } from '../../state/ui.js';
import { Composer } from './Composer.js';
import { MessageActionsSheet, type NachrichtenHandlungen } from './MessageActionsSheet.js';
import { MessageBubble } from './MessageBubble.js';
import { useStrangStaende } from './strangStand.js';
import './strang.css';
import { tr } from '../../lib/sprache.js';

const KEINE: ChatMessage[] = [];

/** Was der Chat an das Nachrichtenmenü im Strang weiterreicht (Weiterleiten, Info …). */
export type StrangHandlungen = Pick<
  NachrichtenHandlungen,
  'onForward' | 'onInfo' | 'onReaktionen' | 'onEmojiWahl'
>;

/**
 * Ein Antwortstrang als Blatt über dem Chat: oben die Nachricht, mit der er
 * beginnt, darunter die Antworten, unten eine eigene Eingabezeile (Anhänge,
 * Erwähnungen, „＋“ – alles geht in den Strang, siehe `strangZielSetzen`).
 */
export function StrangSheet({
  conversationId,
  conversation,
  wurzelId,
  markiert,
  onClose,
  onImChatZeigen,
  handlungen,
}: {
  conversationId: string;
  conversation: ConversationDto | null;
  /** `null`: geschlossen. */
  wurzelId: string | null;
  /** Diese Antwort hervorheben (aus der Suche oder einer Mitteilung). */
  markiert?: string | null;
  onClose: () => void;
  onImChatZeigen: (messageId: string) => void;
  handlungen: StrangHandlungen;
}) {
  return (
    <Sheet open={wurzelId != null} onClose={onClose} title={tr('Strang')}>
      {wurzelId && (
        <StrangInhalt
          key={wurzelId}
          conversationId={conversationId}
          conversation={conversation}
          anfangsId={wurzelId}
          markiert={markiert ?? null}
          onImChatZeigen={onImChatZeigen}
          handlungen={handlungen}
        />
      )}
    </Sheet>
  );
}

function StrangInhalt({
  conversationId,
  conversation,
  anfangsId,
  markiert,
  onImChatZeigen,
  handlungen,
}: {
  conversationId: string;
  conversation: ConversationDto | null;
  anfangsId: string;
  markiert: string | null;
  onImChatZeigen: (messageId: string) => void;
  handlungen: StrangHandlungen;
}) {
  const [seite, setSeite] = useState<StrangSeite | null>(null);
  const [fehler, setFehler] = useState(false);
  const [folgt, setFolgt] = useState<boolean | null>(null);
  const [auchImChat, setAuchImChat] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [bearbeiten, setBearbeiten] = useState<ChatMessage | null>(null);
  const [actionsFor, setActionsFor] = useState<ChatMessage | null>(null);
  const listeRef = useRef<HTMLDivElement>(null);
  // Über eine Antwort geöffnet: Die Wurzel kennt erst der Server.
  const wurzelId = seite?.wurzelId ?? anfangsId;

  const alle = useChat((state) => state.messages[conversationId] ?? KEINE);
  const antworten = useMemo(() => antwortenIm(alle, wurzelId), [alle, wurzelId]);
  const wurzel = alle.find((item) => item.id === wurzelId) ?? seite?.wurzel ?? null;

  // Solange der Strang offen ist, geht alles aus diesem Chat hierher.
  useEffect(() => {
    strangZielSetzen({ conversationId, wurzelId, auchImChat });
    return () => strangZielSetzen(null);
  }, [conversationId, wurzelId, auchImChat]);
  useEffect(() => {
    useStrangStaende.getState().oeffnen(wurzelId);
    return () => useStrangStaende.getState().oeffnen(null);
  }, [wurzelId]);

  useEffect(() => {
    let aktiv = true;
    strangApi
      .lesen(anfangsId, { limit: 200 })
      .then((geladen) => {
        if (!aktiv) return;
        const { applyMessage } = useChat.getState();
        for (const item of geladen.items) applyMessage(item);
        setSeite(geladen);
        setFolgt(geladen.folgt);
      })
      .catch(() => {
        if (aktiv) setFehler(true);
      });
    return () => {
      aktiv = false;
    };
  }, [anfangsId]);

  // Die neueste Antwort vom Server gilt als gelesen, sobald der Strang offen ist.
  const neueste = useMemo(() => {
    for (let i = antworten.length - 1; i >= 0; i -= 1) {
      const item = antworten[i];
      if (!item.pending && !item.id.startsWith('local:')) return item.id;
    }
    return null;
  }, [antworten]);
  useEffect(() => {
    if (!seite || !neueste || !folgt) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    void strangApi
      .gelesen(wurzelId, neueste)
      .then((stand) => useStrangStaende.getState().setzen(conversationId, stand))
      .catch(() => undefined);
  }, [seite, neueste, folgt, wurzelId, conversationId]);

  // Aus Suche oder Mitteilung: die Antwort zeigen und kurz aufleuchten lassen.
  useEffect(() => {
    if (!seite || !markiert) return;
    const ziel = listeRef.current?.querySelector(`[data-message-id="${markiert}"]`);
    if (!ziel) return;
    ziel.scrollIntoView({ block: 'center' });
    ziel.classList.add('msg-row-flash');
    window.setTimeout(() => ziel.classList.remove('msg-row-flash'), 1400);
  }, [seite, markiert]);

  // Neue Antworten: nach unten, wenn man ohnehin unten war.
  const anzahl = antworten.length;
  useEffect(() => {
    const ende = listeRef.current?.lastElementChild;
    if (ende && !markiert) ende.scrollIntoView({ block: 'end' });
  }, [anzahl, markiert]);

  const zuNachricht = useCallback((messageId: string) => {
    const ziel = listeRef.current?.querySelector(`[data-message-id="${messageId}"]`);
    if (ziel) {
      ziel.scrollIntoView({ block: 'center', behavior: 'smooth' });
      ziel.classList.add('msg-row-flash');
      window.setTimeout(() => ziel.classList.remove('msg-row-flash'), 1400);
    } else {
      toast(tr('Die Nachricht steht nicht in diesem Strang'), 'info');
    }
  }, []);
  const antwortenAuf = useCallback((message: ChatMessage) => {
    setBearbeiten(null);
    setReplyTo(message);
  }, []);

  async function folgenUmschalten() {
    const neu = !folgt;
    setFolgt(neu);
    try {
      const stand = await strangApi.folgen(wurzelId, neu);
      useStrangStaende.getState().setzen(conversationId, stand);
      toast(
        neu ? tr('Du folgst diesem Strang') : tr('Du folgst diesem Strang nicht mehr'),
        'success',
      );
    } catch {
      setFolgt(!neu);
      toast(tr('Das hat nicht geklappt'), 'error');
    }
  }

  return (
    <div className="strang" data-testid="strang">
      <div className="strang-kopf">
        <span className="muted">
          {antworten.length === 1
            ? tr('1 Antwort')
            : tr('{anzahl} Antworten', { anzahl: antworten.length })}
        </span>
        {folgt != null && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => void folgenUmschalten()}
            aria-pressed={folgt}
          >
            {folgt ? tr('🔕 Nicht mehr folgen') : tr('🔔 Strang folgen')}
          </button>
        )}
      </div>
      <div className="strang-liste" ref={listeRef}>
        {wurzel ? (
          <div className="strang-wurzel">
            <MessageBubble
              message={wurzel}
              conversation={conversation}
              showSender
              showAvatar
              onOpenActions={setActionsFor}
              onJumpTo={zuNachricht}
              onReply={antwortenAuf}
              onReaktionen={handlungen.onReaktionen}
            />
            {!wurzel.nurImStrang && (
              <button
                type="button"
                className="strang-knopf strang-knopf-klein"
                onClick={() => onImChatZeigen(wurzel.id)}
              >
                {tr('Im Chat zeigen')}
              </button>
            )}
          </div>
        ) : seite ? (
          <p className="muted strang-hinweis-text">
            {tr(
              'Die Nachricht, mit der dieser Strang beginnt, siehst du nicht (sie liegt vor deinem Beitritt oder du hast sie für dich gelöscht).',
            )}
          </p>
        ) : null}
        {!seite && !fehler && (
          <div className="msg-loader">
            <Spinner label={tr('Strang wird geladen')} />
          </div>
        )}
        {fehler && <p className="muted">{tr('Der Strang konnte nicht geladen werden.')}</p>}
        {antworten.map((message, index) => (
          <MessageBubble
            key={message.id}
            message={message}
            conversation={conversation}
            showSender={index === 0 || antworten[index - 1].senderId !== message.senderId}
            showAvatar={index === 0 || antworten[index - 1].senderId !== message.senderId}
            onOpenActions={setActionsFor}
            onJumpTo={zuNachricht}
            onReply={antwortenAuf}
            onReaktionen={handlungen.onReaktionen}
          />
        ))}
        {seite && antworten.length === 0 && (
          <p className="muted strang-hinweis-text">
            {tr(
              'Noch keine Antworten – schreib die erste. Sie steht nur hier, nicht im Chat (außer mit „Auch im Chat senden“).',
            )}
          </p>
        )}
      </div>
      <div className="strang-eingabe">
        <label className="strang-auch">
          <input
            type="checkbox"
            checked={auchImChat}
            onChange={(event) => setAuchImChat(event.target.checked)}
          />
          <span>{tr('Auch im Chat senden')}</span>
        </label>
        <Composer
          conversationId={conversationId}
          conversation={conversation}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onScrollToBottom={() => listeRef.current?.lastElementChild?.scrollIntoView()}
          bearbeiten={bearbeiten}
          onBearbeitenEnde={() => setBearbeiten(null)}
          imStrang
        />
      </div>
      <MessageActionsSheet
        message={actionsFor}
        conversation={conversation}
        onClose={() => setActionsFor(null)}
        onReply={antwortenAuf}
        onEdit={(message) => {
          setReplyTo(null);
          setBearbeiten(message);
        }}
        onForward={handlungen.onForward}
        onInfo={handlungen.onInfo}
        onReaktionen={handlungen.onReaktionen}
        onEmojiWahl={handlungen.onEmojiWahl}
        onAuswaehlen={() => toast(tr('Mehrere auswählen geht im Chat, nicht im Strang'), 'info')}
      />
    </div>
  );
}
