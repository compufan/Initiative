import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ClientMessageMetadata, StickerDto, StickerPackDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { api } from '../../lib/api.js';
import { useChat, type Draft } from '../../state/chat.js';
import { standImSpeicher } from '../../lib/e2e/chats.js';
import { toast } from '../../state/ui.js';
import type { ComposerActionProps } from '../types.js';
import { errorMessage, readRecentStickers, rememberSticker, stickerSrc } from './helpers.js';
// Nachgeladen: Das Studio ist allein gut 100 kB, die Tastatur braucht es erst beim Tippen auf „Neu".
import { StickerStudio } from '../werkstaetten.js';
import { tr } from '../../lib/sprache.js';

const RECENT_TAB = 'recent';

/** Sticker keyboard: recents first, then every installed pack. */
/**
 * Was ein Sticker beim Senden ist. In einem verschlüsselten Chat soll der
 * Server nicht erfahren, welcher es war: Das Bild reist als (verschlüsselte)
 * Datei mit, Paket und Emoji im Geheimtext (`metadata.sticker`). Der Ton
 * bleibt dort weg – er läge sonst beim Server offen.
 */
async function stickerEntwurf(conversationId: string, sticker: StickerDto): Promise<Draft> {
  if (!standImSpeicher(conversationId)?.an) {
    return { type: 'sticker', metadata: { stickerId: sticker.id } };
  }
  const antwort = await fetch(stickerSrc(sticker.url), { credentials: 'include' });
  if (!antwort.ok) throw new Error(tr('Sticker konnte nicht geladen werden'));
  const blob = await antwort.blob();
  const { url: _url, tonUrl: _ton, tonDauerMs: _dauer, ...angaben } = sticker;
  return {
    type: 'sticker',
    metadata: { sticker: angaben } as unknown as ClientMessageMetadata,
    attachments: [
      {
        kind: 'image',
        mime: blob.type || 'image/webp',
        fileName: 'sticker',
        blob,
        width: sticker.width,
        height: sticker.height,
      },
    ],
  };
}

export function StickerPickerSheet({ conversationId, onClose }: ComposerActionProps) {
  const navigate = useNavigate();
  const [packs, setPacks] = useState<StickerPackDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState<string>(RECENT_TAB);
  const [recent, setRecent] = useState<string[]>(() => readRecentStickers());
  const [studioOpen, setStudioOpen] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const sendet = useRef(false);
  // Der Merker sperrt, der Zustand ZEIGT es: Eine Referenz löst kein neues
  // Bild aus, und auf einer langsamen Verbindung sah man bis zur Bestätigung
  // gar nichts.
  const [laeuft, setLaeuft] = useState<string | null>(null);
  const sentTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (sentTimer.current != null) window.clearTimeout(sentTimer.current);
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { items } = await api.stickers.packs();
        if (!alive) return;
        setPacks(items);
        setFailed(false);
      } catch (error) {
        if (!alive) return;
        setFailed(true);
        toast(errorMessage(error, tr('Sticker konnten nicht geladen werden')), 'error');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const byId = useMemo(() => {
    const map = new Map<string, StickerDto>();
    for (const pack of packs) for (const sticker of pack.stickers) map.set(sticker.id, sticker);
    return map;
  }, [packs]);

  const recentStickers = useMemo(
    () => recent.map((id) => byId.get(id)).filter((sticker): sticker is StickerDto => !!sticker),
    [recent, byId],
  );

  // Falls back to the first pack as soon as there is nothing recent to show.
  useEffect(() => {
    if (loading) return;
    if (active === RECENT_TAB && recentStickers.length === 0 && packs.length > 0) {
      setActive(packs[0].id);
    }
  }, [loading, active, recentStickers.length, packs]);

  const visible: StickerDto[] =
    active === RECENT_TAB
      ? recentStickers
      : (packs.find((pack) => pack.id === active)?.stickers ?? []);

  async function send(sticker: StickerDto) {
    /*
     * Ein zweiter Tipp waehrend des Sendens schickt sonst denselben Sticker
     * noch einmal.
     *
     * Die Bestaetigung erscheint erst NACH dem `await`, und die Kachel war
     * bis dahin nicht gesperrt. Auf einer langsamen Verbindung ist das kein
     * Sonderfall, sondern das, was jeder tut: Es passiert nichts, also tippt
     * man noch einmal.
     */
    if (sendet.current) return;
    sendet.current = true;
    setLaeuft(sticker.id);
    try {
      await useChat
        .getState()
        .sendMessage(conversationId, await stickerEntwurf(conversationId, sticker));
      setRecent(rememberSticker(sticker.id));
      setSent(sticker.id);
      // Kurz die Bestaetigung zeigen, dann zumachen.
      //
      // Das Blatt reicht bis zu 88 % der Schirmhoehe und verdeckt den
      // Verlauf: Wer einen Sticker antippt, sieht sonst nirgends, dass er
      // angekommen ist – die Blase entsteht hinter dem Blatt. Die 450 ms
      // reichen fuer die Bestaetigungs-Animation und sind kurz genug, dass
      // es sich nicht nach Warten anfuehlt.
      if (sentTimer.current != null) window.clearTimeout(sentTimer.current);
      sentTimer.current = window.setTimeout(() => {
        setSent(null);
        onClose();
      }, 450);
    } catch (error) {
      toast(errorMessage(error, tr('Sticker konnte nicht gesendet werden')), 'error');
    } finally {
      sendet.current = false;
      setLaeuft(null);
    }
  }

  function mergePack(pack: StickerPackDto) {
    setPacks((current) => {
      const index = current.findIndex((item) => item.id === pack.id);
      if (index < 0) return [...current, pack];
      const next = current.slice();
      next[index] = pack;
      return next;
    });
    setActive(pack.id);
  }

  if (studioOpen) {
    return (
      <StickerStudio
        onClose={() => setStudioOpen(false)}
        /*
            Nur übernehmen, nicht schliessen – siehe `StickerLibraryScreen`.
            Das Studio ruft `onClose` selbst, wenn seine Reihe durch ist.
        */
        onSaved={(pack) => mergePack(pack)}
      />
    );
  }

  return (
    <Sheet open onClose={onClose} title={tr('Sticker')}>
      {loading && <Spinner label={tr('Sticker werden geladen …')} />}
      {!loading && packs.length === 0 && (
        <EmptyState
          emoji="🌟"
          title={failed ? tr('Sticker nicht verfügbar') : tr('Noch keine Sticker')}
          description={
            failed
              ? tr('Die Pakete konnten nicht geladen werden. Prüfe deine Verbindung.')
              : tr(
                  'Erstelle deinen ersten eigenen Sticker oder installiere ein öffentliches Paket.',
                )
          }
        />
      )}
      {!loading && packs.length > 0 && (
        <>
          <div className="stk-packs" role="tablist" aria-label={tr('Sticker-Pakete')}>
            {recentStickers.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={active === RECENT_TAB}
                className={`stk-pack-tab ${active === RECENT_TAB ? 'is-active' : ''}`}
                onClick={() => setActive(RECENT_TAB)}
                title={tr('Zuletzt benutzt')}
              >
                <span aria-hidden="true">🕘</span>
                <span className="stk-pack-name truncate">{tr('Zuletzt')}</span>
              </button>
            )}
            {packs.map((pack) => (
              <button
                key={pack.id}
                type="button"
                role="tab"
                aria-selected={active === pack.id}
                className={`stk-pack-tab ${active === pack.id ? 'is-active' : ''}`}
                onClick={() => setActive(pack.id)}
                title={pack.name}
              >
                {pack.coverUrl ? (
                  <img
                    src={stickerSrc(pack.coverUrl)}
                    alt=""
                    width={28}
                    height={28}
                    loading="lazy"
                  />
                ) : (
                  <span aria-hidden="true">🌟</span>
                )}
                <span className="stk-pack-name truncate">{pack.name}</span>
              </button>
            ))}
          </div>
          {visible.length === 0 ? (
            <EmptyState
              emoji="✨"
              title={tr('Dieses Paket ist noch leer')}
              description={tr('Erstelle einen Sticker und lege ihn in diesem Paket ab.')}
            />
          ) : (
            <div className="stk-grid">
              {visible.map((sticker) => (
                <button
                  key={sticker.id}
                  type="button"
                  className={`stk-cell ${sent === sticker.id ? 'is-sent' : ''}`}
                  onClick={() => void send(sticker)}
                  disabled={laeuft !== null}
                  aria-busy={laeuft === sticker.id}
                  aria-label={
                    sticker.emoji
                      ? tr('Sticker {emoji} senden', { emoji: sticker.emoji })
                      : tr('Sticker senden')
                  }
                >
                  <img src={stickerSrc(sticker.url)} alt="" loading="lazy" decoding="async" />
                  {sticker.tonUrl && (
                    /* Nur das Abzeichen: Gehoert wird beim Antippen im Gespraech. Ein
                       Vorhoeren in der Tastatur hiesse, dass ein Wischen durch sechzig
                       Kacheln sechzig Toene anstoesst. */
                    <span className="stk-kachel-ton" aria-hidden="true">
                      🔊
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <div className="stk-btn-row">
        <button type="button" className="btn btn-primary" onClick={() => setStudioOpen(true)}>
          {tr('✏️ Sticker erstellen')}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            onClose();
            navigate('/sticker');
          }}
        >
          {tr('⚙️ Pakete verwalten')}
        </button>
      </div>
    </Sheet>
  );
}
