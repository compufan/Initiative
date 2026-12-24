import { useEffect, useMemo, useState } from 'react';
import {
  messagePreview,
  ohneFormatierung,
  suchAnfrage,
  trefferStellen,
  type ConversationDto,
  type MessageDto,
  type SuchArt,
  type SuchSortierung,
} from '@initiative/shared';
import { Spinner } from '../../components/Feedback.js';
import { conversationTitle, formatListStamp, memberName, senderName } from './helpers.js';
import { SuchFilter } from './SuchFilter.js';
import { mitTreffern } from './treffer.js';
import { auszug, JEDERZEIT, useNachrichtenSuche, type ZeitraumWahl } from './nachrichtenSuche.js';
import { tr } from '../../lib/sprache.js';

/** Was in der Trefferzeile steht: Text um den Treffer, sonst Dateinamen. */
function trefferText(hit: MessageDto, begriff: string): string {
  const text = hit.body ? ohneFormatierung(hit.body) : '';
  const namen = (hit.attachments ?? [])
    .map((a) => a.fileName)
    .filter((n): n is string => Boolean(n))
    .join(', ');
  if (text && (!namen || trefferStellen(text, suchAnfrage(begriff)).length > 0)) {
    return auszug(text, begriff);
  }
  if (namen) return text ? `${auszug(text, begriff, 50)} · ${namen}` : namen;
  return messagePreview(hit);
}

/**
 * Nachrichtentreffer der Suche in der Chatliste – mit Sortierung, Filtern
 * (Art, Chat, Absender, Zeitraum), markierten Wortteilen und „Weitere
 * Treffer“.
 */
export function NachrichtenTreffer({
  begriff,
  conversations,
  myId,
  onOeffnen,
  onStand,
}: {
  begriff: string;
  conversations: ConversationDto[];
  myId: string;
  onOeffnen: (hit: MessageDto) => void;
  /** Anzahl der Treffer, `null` solange gesucht wird. */
  onStand?: (anzahl: number | null) => void;
}) {
  const [art, setArt] = useState<SuchArt | null>(null);
  const [sortierung, setSortierung] = useState<SuchSortierung>('relevanz');
  const [zeitraum, setZeitraum] = useState<ZeitraumWahl>(JEDERZEIT);
  const [chatId, setChatId] = useState('');
  const [absenderId, setAbsenderId] = useState('');

  const chat = conversations.find((c) => c.id === chatId) ?? null;
  const suche = useNachrichtenSuche(
    {
      begriff,
      conversationId: chatId || undefined,
      art,
      senderId: absenderId || undefined,
      sortierung,
      zeitraum,
    },
    begriff.trim().length >= 2,
  );

  useEffect(() => {
    onStand?.(suche.laeuft ? null : suche.treffer.length);
  }, [onStand, suche.laeuft, suche.treffer.length]);

  const chats = useMemo(
    () =>
      conversations
        .map((c) => ({ wert: c.id, label: conversationTitle(c, myId) }))
        .sort((a, b) => a.label.localeCompare(b.label, 'de')),
    [conversations, myId],
  );
  const absender = chat
    ? chat.members.map((m) => ({
        wert: m.userId,
        label: m.userId === myId ? tr('Ich') : memberName(m),
      }))
    : undefined;

  return (
    <div className="chat-hits" role="region" aria-label={tr('Nachrichtentreffer')}>
      <div className="msg-info-label" style={{ padding: '0 var(--space-4)' }}>
        {tr('Nachrichten')}
      </div>
      <div className="msg-suche" style={{ borderBottom: 'none', background: 'transparent' }}>
        <SuchFilter
          art={art}
          onArt={setArt}
          sortierung={sortierung}
          onSortierung={setSortierung}
          zeitraum={zeitraum}
          onZeitraum={setZeitraum}
          chats={chats}
          chat={chatId}
          onChat={(id) => {
            setChatId(id);
            setAbsenderId('');
          }}
          absender={absender}
          absenderId={absenderId}
          onAbsender={setAbsenderId}
        />
      </div>
      {suche.laeuft && suche.treffer.length === 0 && (
        <div style={{ padding: 'var(--space-3) var(--space-4)' }}>
          <Spinner label={tr('Suche läuft')} />
        </div>
      )}
      {!suche.laeuft && suche.treffer.length === 0 && (
        <p className="muted" style={{ padding: '0 var(--space-4)', fontSize: '0.88rem' }}>
          {suche.fehler
            ? tr('Nachrichtensuche fehlgeschlagen.')
            : tr('Keine passenden Nachrichten.')}
        </p>
      )}
      <div className="list" aria-busy={suche.laeuft}>
        {suche.treffer.map((hit) => {
          const conversation = conversations.find((item) => item.id === hit.conversationId) ?? null;
          return (
            <button
              key={hit.id}
              type="button"
              className="list-row"
              data-testid="nachrichtentreffer"
              onClick={() => onOeffnen(hit)}
            >
              <span aria-hidden="true" style={{ fontSize: '1.2rem' }}>
                💬
              </span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span className="truncate" style={{ display: 'block', fontWeight: 600 }}>
                  {conversation ? conversationTitle(conversation, myId) : tr('Chat')}
                </span>
                <span className="muted" style={{ display: 'block', fontSize: '0.84rem' }}>
                  {senderName(conversation, hit.senderId)}:{' '}
                  {mitTreffern(trefferText(hit, begriff), begriff, hit.id)}
                </span>
              </span>
              <span className="faint" style={{ fontSize: '0.75rem' }}>
                {formatListStamp(hit.createdAt)}
              </span>
            </button>
          );
        })}
      </div>
      {suche.hatMehr && (
        <div style={{ padding: 'var(--space-3) var(--space-4)' }}>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={suche.laeuft}
            onClick={() => void suche.mehr()}
          >
            {suche.laeuft ? tr('Lädt …') : tr('Weitere Treffer')}
          </button>
        </div>
      )}
    </div>
  );
}
