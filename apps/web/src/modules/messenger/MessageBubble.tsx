import {
  memo,
  useRef,
  useState,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  hakenText,
  messagePreview,
  ohneFormatierung,
  type BotMetadaten,
  type Haken,
} from '@initiative/shared';
import { messageRenderers } from '../registry.js';
import { FreigabeFehltBubble } from '../media/FreigabeFehlt.js';
import type { MessageRendererProps } from '../types.js';
import { Avatar } from '../../components/Avatar.js';
import { useChat } from '../../state/chat.js';
import { useMyId, useSession } from '../../state/session.js';
import '../bots/bots.css';
import { toast } from '../../state/ui.js';
import { TextBubble } from './TextBubble.js';
import { formatTime, senderName } from './helpers.js';
import { mitgliedIn, NamensZusatz } from './profilAnzeige.js';
import { profilOeffnen } from './ProfilSheet.js';
import { useLongPress } from './useLongPress.js';
import { blasenPropsGleich, type BlasenProps } from './praesenz.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { useSterne } from '../../state/sterne.js';
import { useWischenZumAntworten } from './wischen.js';
import { BotKnoepfe } from '../bots/BotKnoepfe.js';
import { EinmalBubble } from './EinmalBubble.js';
import { verlaufZeigen } from '../../state/angeheftet.js';
import { UebersetzungsZeile } from './Uebersetzung.js';
import './abwesenheit.css';
import { AbsenderMarke } from './AbsenderMarke.js';
import { FremdGeloeschtBubble } from './FremdGeloescht.js';
import { istGeloeschtesKonto, istLokal as lokal } from './loeschRechte.js';
import { gebiet, tr } from '../../lib/sprache.js';

let rendererCache: Record<string, ComponentType<MessageRendererProps>> | null = null;

/** Renderer lookup across all modules; unknown types fall back to plain text. */
function rendererFor(type: string): ComponentType<MessageRendererProps> {
  rendererCache ??= messageRenderers();
  return rendererCache[type] ?? TextBubble;
}

/*
 * Eine Blase zeichnet nur neu, wenn sich IHRE Daten ändern.
 *
 * Ohne `memo` lief bei jeder neuen Nachricht, jedem Tippen-Hinweis und jedem
 * Scrollen ans Ende (`showJump`) der ganze Verlauf durch React – bei einem
 * Chat mit ein paar hundert geladenen Nachrichten spürbar auf einem älteren
 * Telefon. Was „ihre Daten" heisst, steht in `blasenPropsGleich`.
 */
export const MessageBubble = memo(MessageBubbleInnen, blasenPropsGleich);

function MessageBubbleInnen({
  message,
  conversation,
  showSender,
  showAvatar,
  onOpenActions,
  onJumpTo,
  haken = null,
  auswahl = null,
  onAuswahl,
  onReply,
  onReaktionen,
}: BlasenProps) {
  const myId = useMyId();
  // Bot-Nachrichten haben keinen Absender – sie sind trotzdem nicht „meine“.
  const botMeta = message.metadata as BotMetadaten | undefined;
  const bot = botMeta?.bot;
  // Aus WhatsApp importiert: Ohne Absender ist der Name (noch) niemandem
  // zugeordnet und steht mit seinem WhatsApp-Namen da – auch nicht „meine“.
  // Zuordnen lässt er sich später (Chat-Info → WhatsApp-Import).
  const importiert = message.metadata?.importiert;
  // Ein gelöschtes Konto hat keinen Absender mehr – die Nachricht bleibt und
  // heisst „Gelöschtes Konto“. Ohne Absender „meine“ ist nur, was lokal ist.
  const gastName =
    importiert && message.type !== 'system' && message.senderId == null
      ? (importiert.name ?? tr('Gast'))
      : istGeloeschtesKonto(message)
        ? tr('Gelöschtes Konto')
        : null;
  const isMine =
    !bot &&
    (importiert
      ? message.senderId === myId
      : (message.senderId == null && lokal(message)) || message.senderId === myId);
  const absender = bot ? undefined : mitgliedIn(conversation, message.senderId);
  // „🤖 Bot: …“ an der Blase – Standard an, abschaltbar in den Einstellungen.
  const botHinweis = useSession((state) => state.user?.settings?.botHinweis !== false);
  // Einmal ansehbar: nie die gewöhnliche Medienblase (die zeigte Vorschau
  // und Bild) – eine eigene, die erst auf Tipp und genau einmal öffnet.
  const Renderer =
    message.deletedAt && message.metadata?.geloeschtVon
      ? FremdGeloeschtBubble
      : message.metadata?.einmalAnsehen && !message.deletedAt
        ? EinmalBubble
        : !message.deletedAt &&
            message.attachments.length > 0 &&
            message.attachments.every((anhang) => anhang.freigabeFehlt)
          ? FreigabeFehltBubble
          : rendererFor(message.type);
  const istLokal = Boolean(message.pending || message.failed) || message.id.startsWith('local:');
  /*
   * Langes Drücken beginnt die Auswahl (wie bei WhatsApp); in der Auswahl
   * schaltet es um. Das Menü einer einzelnen Nachricht bleibt über „⋯“
   * erreichbar – auch mit der Tastatur. Lokale (noch nicht gesendete)
   * Nachrichten lassen sich nicht auswählen; für sie gibt es das Menü.
   */
  /*
   * Der Klick nach dem langen Drücken.
   *
   * Auf dem Finger feuert der Browser beim Loslassen noch ein `click`. Hatte
   * das lange Drücken eben die Auswahl begonnen, traf dieser Klick die Zeile
   * schon im Auswahlmodus und wählte die Nachricht sofort wieder ab. Gesperrt
   * wird nur, wenn ein Zeiger unten war (nicht für die Kontextmenü-Taste), und
   * die Sperre wird vom nächsten Klick VERBRAUCHT oder beim nächsten Druck
   * zurückgesetzt – sie kann keinen späteren echten Tipp fressen.
   */
  const zeigerUnten = useRef(false);
  const klickSperre = useRef(false);
  const longPress = useLongPress(() => {
    if (zeigerUnten.current) klickSperre.current = true;
    if (onAuswahl && !istLokal) onAuswahl(message);
    else onOpenActions(message);
  });
  const wischen = useWischenZumAntworten(
    onReply && auswahl === null && !istLokal && !message.deletedAt ? () => onReply(message) : null,
  );
  const gespeichert = useSterne((state) => Boolean(state.ids[message.id]));
  // Vor der frühen Rückkehr für Systemnachrichten: Ein Haken darf nicht
  // manchmal laufen und manchmal nicht.
  const [verwerfenFrage, setVerwerfenFrage] = useState(false);

  if (message.type === 'system') {
    return <Renderer message={message} conversation={conversation} isMine={isMine} />;
  }

  const isGroup = conversation?.type === 'group';
  const showName = showSender && (isGroup || gastName != null) && !isMine;

  async function retry() {
    if (!message.clientId) return;
    try {
      await useChat.getState().retryFailed(message.conversationId, message.clientId);
    } catch {
      toast(tr('Erneutes Senden fehlgeschlagen'), 'error');
    }
  }

  async function unverschluesseltSenden() {
    if (!message.clientId) return;
    try {
      await useChat.getState().unverschluesseltSenden(message.conversationId, message.clientId);
    } catch {
      toast(tr('Senden fehlgeschlagen'), 'error');
    }
  }

  async function discard() {
    if (!message.clientId) return;
    try {
      await useChat.getState().discardFailed(message.conversationId, message.clientId);
      toast(tr('Nachricht verworfen'), 'success');
    } catch {
      toast(tr('Verwerfen fehlgeschlagen'), 'error');
    }
  }

  async function toggleReaction(emoji: string, mine: boolean) {
    try {
      // Album: Die eigene Reaktion kann an einer späteren Nachricht hängen.
      const quellen = mine ? message.metadata?.albumMeine?.[emoji] : undefined;
      if (quellen?.length) {
        for (const id of quellen) {
          await useChat.getState().toggleReaction({ ...message, id }, emoji, true);
        }
        return;
      }
      await useChat.getState().toggleReaction(message, emoji, mine);
    } catch {
      toast(tr('Reaktion konnte nicht gespeichert werden'), 'error');
    }
  }

  const imAuswahlModus = auswahl !== null;
  const weitergeleitet = message.metadata?.weitergeleitet;

  // Beide Gesten am selben Element: langes Drücken und Wischen.
  const gesten = {
    ...longPress,
    onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
      zeigerUnten.current = true;
      klickSperre.current = false;
      longPress.onPointerDown(event);
      wischen.onPointerDown(event);
    },
    onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      longPress.onPointerMove(event);
      wischen.onPointerMove(event);
    },
    onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
      zeigerUnten.current = false;
      longPress.onPointerUp();
      wischen.onPointerUp(event);
    },
    onPointerCancel(event: ReactPointerEvent<HTMLDivElement>) {
      zeigerUnten.current = false;
      longPress.onPointerCancel();
      wischen.onPointerCancel(event);
    },
  };

  return (
    <div
      className={`msg-row ${isMine ? 'msg-row-mine' : 'msg-row-theirs'}${showAvatar ? ' msg-row-start' : ''}${auswahl ? ' msg-row-ausgewaehlt' : ''}`}
      data-message-id={message.id}
      // In der Auswahl schaltet ein Tipp irgendwo auf die Zeile um.
      onClickCapture={(event) => {
        if (klickSperre.current) {
          klickSperre.current = false;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (imAuswahlModus && onAuswahl && !istLokal) {
          event.preventDefault();
          event.stopPropagation();
          onAuswahl(message);
        }
      }}
    >
      {imAuswahlModus && !istLokal && (
        <input
          type="checkbox"
          className="msg-auswahl"
          checked={auswahl}
          aria-label={tr('Nachricht auswählen: {ohneFormatierung}', {
            ohneFormatierung: ohneFormatierung(messagePreview(message)).slice(0, 60),
          })}
          onChange={() => onAuswahl?.(message)}
        />
      )}
      {!isMine && (
        <span className="msg-avatar-slot">
          {showAvatar && isGroup && bot && (
            <Avatar name={bot.name} id={bot.id} url={null} size={30} />
          )}
          {showAvatar && isGroup && !bot && (
            <button
              type="button"
              className="avatar-tipp"
              aria-label={tr('Profil von {gastName}', {
                gastName: gastName ?? senderName(conversation, message.senderId),
              })}
              data-testid="nachricht-avatar"
              disabled={!conversation || !message.senderId}
              onClick={(event) => {
                event.stopPropagation();
                if (conversation && message.senderId) {
                  profilOeffnen(conversation.id, message.senderId);
                }
              }}
            >
              <Avatar
                name={gastName ?? senderName(conversation, message.senderId)}
                id={message.senderId ?? message.id}
                url={absender?.user.avatarUrl ?? null}
                size={30}
              />
            </button>
          )}
        </span>
      )}
      <div className="msg-col" {...gesten}>
        {/*
          Vorlesereihenfolge: wer, wann, was, Zustand.
          Sichtbar steht der Name nur über der ersten Blase einer Folge und die
          Uhrzeit unten rechts – eine Vorlesehilfe hörte also bei jeder
          Folgenachricht nur Text und dann „14:02 gelesen“, ohne zu wissen,
          von wem. Der Kopf hier sagt beides vorab; Name und Uhrzeit darunter
          sind für sie ausgeblendet, damit nichts doppelt kommt.
        */}
        <span className="visually-hidden">
          {isMine
            ? tr('Du')
            : bot
              ? tr('Bot {name}', { name: bot.name })
              : (gastName ?? senderName(conversation, message.senderId))}
          , {formatTime(message.createdAt)}:
        </span>
        {bot ? (
          // Immer sichtbar, auch im Einzelchat: Man soll wissen, dass hier
          // ein Bot schreibt und kein Mensch.
          <span className="msg-sender msg-bot-kennung" aria-hidden="true">
            {botHinweis ? (
              <>
                <span aria-hidden="true">🤖 </span>
                {tr('Bot: {name}', { name: bot.name })}
              </>
            ) : (
              bot.name
            )}
          </span>
        ) : (
          showName && (
            <span className="msg-sender" aria-hidden="true">
              {gastName ?? senderName(conversation, message.senderId)}
              <NamensZusatz mitglied={absender} />
            </span>
          )
        )}
        {message.metadata?.abwesenheit === true && (
          <span className="msg-automatisch" data-testid="msg-automatisch">
            <span aria-hidden="true">🌴 </span>
            {tr('Automatische Antwort')}
          </span>
        )}
        {weitergeleitet && (
          <span className="msg-weitergeleitet">
            <span aria-hidden="true">↪ </span>
            {weitergeleitet.von
              ? tr('Weitergeleitet von {von}', { von: weitergeleitet.von })
              : tr('Weitergeleitet')}
          </span>
        )}
        {message.replyTo && (
          <button
            type="button"
            className="msg-quote"
            onClick={() => message.replyTo && onJumpTo(message.replyTo.id)}
          >
            <span className="msg-quote-name">
              {senderName(conversation, message.replyTo.senderId)}
            </span>
            <span className="msg-quote-text truncate">{messagePreview(message.replyTo)}</span>
          </button>
        )}
        <Renderer message={message} conversation={conversation} isMine={isMine} />
        {/* Bei Text steht die Übersetzung in der Blase selbst (TextBubble);
            bei Medien gehört sie zur Bildunterschrift darüber. */}
        {message.type !== 'text' && <UebersetzungsZeile message={message} />}
        <div className="msg-meta">
          {gespeichert && (
            <span className="msg-stern" aria-label={tr('gespeichert')} title={tr('gespeichert')}>
              ⭐
            </span>
          )}
          {message.expiresAt && (
            <span
              className="msg-ablauf"
              role="img"
              aria-label={tr('Verschwindet {expiresAt}', {
                expiresAt: new Date(message.expiresAt).toLocaleString(gebiet()),
              })}
              title={tr('Verschwindet {expiresAt}', {
                expiresAt: new Date(message.expiresAt).toLocaleString(gebiet()),
              })}
            >
              ⏱
            </span>
          )}
          {!message.deletedAt && (
            <AbsenderMarke metadata={message.metadata} conversation={conversation} />
          )}
          {botMeta?.botFilter && !message.deletedAt && (
            <span
              className="msg-bot-filter"
              title={tr('Wortfilter des Bots „{name}“', { name: botMeta.botFilter.name })}
            >
              {botMeta.botFilter.art === 'markiert'
                ? tr('markiert vom Bot-Filter')
                : botMeta.botFilter.art === 'ausgeblendet'
                  ? tr('ausgeblendet durch Bot-Filter')
                  : tr('bearbeitet durch Bot-Filter')}
            </span>
          )}
          {botMeta?.botMarkiert && !message.deletedAt && (
            <span className="msg-bot-markiert">
              {tr('⚠️ markiert von {name}{wert}', {
                name: botMeta.botMarkiert.name,
                wert: botMeta.botMarkiert.grund ? `: ${botMeta.botMarkiert.grund}` : '',
              })}
            </span>
          )}
          {importiert && (
            <span
              className="msg-importiert"
              data-testid="msg-importiert"
              title={
                importiert.name
                  ? gastName != null
                    ? tr(
                        'Aus WhatsApp importiert – dort „{name}“ – noch keinem Mitglied zugeordnet',
                        { name: importiert.name },
                      )
                    : tr('Aus WhatsApp importiert – dort „{name}“', { name: importiert.name })
                  : gastName != null
                    ? tr('Aus WhatsApp importiert – noch keinem Mitglied zugeordnet')
                    : tr('Aus WhatsApp importiert')
              }
            >
              {gastName != null
                ? importiert.bearbeitet
                  ? tr('aus WhatsApp importiert · nicht zugeordnet · bearbeitet')
                  : tr('aus WhatsApp importiert · nicht zugeordnet')
                : importiert.bearbeitet
                  ? tr('aus WhatsApp importiert · bearbeitet')
                  : tr('aus WhatsApp importiert')}
            </span>
          )}
          {message.editedAt && !message.deletedAt && (
            <button
              type="button"
              className="msg-bearbeitet"
              aria-label={tr('Bearbeitet – Bearbeitungsverlauf zeigen')}
              onClick={() => verlaufZeigen(message)}
            >
              {tr('bearbeitet')}
            </button>
          )}
          <span aria-hidden="true">{formatTime(message.createdAt)}</span>
          {isMine && message.pending && <span aria-label={tr('wird gesendet')}>⏳</span>}
          {isMine && message.failed && (
            <>
              {message.e2eAus ? (
                /*
                  Geschrieben für einen verschlüsselten Chat, der es nicht mehr
                  ist: Im Klartext geht sie nur auf ausdrücklichen Wunsch.
                */
                <>
                  <span className="msg-retry" role="status" data-testid="e2e-aus-hinweis">
                    {tr('🔓 Nicht gesendet – Verschlüsselung wurde ausgeschaltet')}
                  </span>
                  <button
                    type="button"
                    className="msg-retry"
                    data-tipp={tr(
                      'Schickt die Nachricht ohne Ende-zu-Ende-Verschlüsselung – der Server kann sie dann lesen',
                    )}
                    onClick={() => void unverschluesseltSenden()}
                  >
                    {tr('Unverschlüsselt senden')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="msg-retry"
                  data-tipp={tr('Schickt die Nachricht noch einmal – der Text bleibt erhalten')}
                  onClick={() => void retry()}
                >
                  {tr('⚠️ Erneut senden')}
                </button>
              )}
              {/*
                  Verwerfen fragt nach.

                  Ein Tipp löschte den Outbox-Eintrag sofort, und damit war der
                  getippte Text unwiederbringlich fort – bei einer Nachricht,
                  die man gerade deshalb noch sieht, weil sie NICHT abgeschickt
                  werden konnte. Der Knopf sass dabei sechs Pixel neben „Erneut
                  senden“, also genau da, wo man hin will. Für „Für alle
                  löschen“ gibt es diese Rückfrage längst.
              */}
              <button
                type="button"
                className="msg-retry msg-retry-verwerfen"
                data-tipp={tr('Wirft die nicht gesendete Nachricht weg – der Text ist danach fort')}
                onClick={() => setVerwerfenFrage(true)}
              >
                {tr('Verwerfen')}
              </button>
            </>
          )}
          {isMine && !message.pending && !message.failed && (
            <Haekchen haken={haken ?? 'gesendet'} />
          )}
        </div>
        {botMeta?.botKnoepfe && !message.deletedAt && (
          <BotKnoepfe
            nachricht={message.id}
            knoepfe={botMeta.botKnoepfe.knoepfe}
            einmal={botMeta.botKnoepfe.einmal}
          />
        )}
        {(botMeta?.botReaktionen?.length ?? 0) > 0 && !message.deletedAt && (
          <div className="msg-reactions" aria-label={tr('Reaktionen von Bots')}>
            {botMeta?.botReaktionen?.map((r, i) => (
              <span
                key={i}
                className="msg-bot-reaktion"
                title={tr('Reaktion des Bots „{name}“', { name: r.bot.name })}
              >
                🤖 {r.emoji}
              </span>
            ))}
          </div>
        )}
        {message.reactions.length > 0 && (
          <div className="msg-reactions">
            {message.reactions.map((reaction) => {
              const mine = reaction.userIds.includes(myId);
              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  className={`msg-reaction ${mine ? 'msg-reaction-mine' : ''}`}
                  onClick={() => void toggleReaction(reaction.emoji, mine)}
                  /*
                   * Das Emoji ist `aria-hidden`, sichtbar bleibt nur eine
                   * Zahl. Eine Vorlesehilfe las hier also „3" und sonst
                   * nichts – und ein Sehender wusste nicht, dass ein Tipp
                   * die eigene Reaktion setzt oder zurücknimmt.
                   */
                  aria-label={
                    mine
                      ? tr('Deine Reaktion {emoji} zurücknehmen ({anzahl})', {
                          emoji: reaction.emoji,
                          anzahl: reaction.userIds.length,
                        })
                      : tr('Mit {emoji} reagieren ({anzahl})', {
                          emoji: reaction.emoji,
                          anzahl: reaction.userIds.length,
                        })
                  }
                  aria-pressed={mine}
                  data-tipp={
                    mine
                      ? tr('Nimmt deine Reaktion wieder zurück')
                      : tr('Du reagierst mit diesem Emoji – noch einmal tippen nimmt es zurück')
                  }
                >
                  <span aria-hidden="true">{reaction.emoji}</span>
                  <span>{reaction.userIds.length}</span>
                </button>
              );
            })}
            {onReaktionen && (
              <button
                type="button"
                className="msg-reaction msg-reaction-wer"
                aria-label={tr('Wer hat reagiert?')}
                data-tipp={tr('Zeigt, wer womit reagiert hat')}
                onClick={() => onReaktionen(message)}
              >
                <span aria-hidden="true">⋯</span>
              </button>
            )}
          </div>
        )}
      </div>
      {!imAuswahlModus && (
        <button
          type="button"
          className="msg-more icon-btn"
          aria-label={tr('Nachrichtenoptionen')}
          data-tipp={tr('Nachrichtenoptionen')}
          onClick={() => onOpenActions(message)}
        >
          ⋯
        </button>
      )}
      {verwerfenFrage && (
        <ConfirmDialog
          open
          title={tr('Nachricht verwerfen?')}
          /*
              Was verloren geht, hängt an der Art.
              „Der getippte Text" stimmt für eine Textnachricht; bei einem Foto,
              einer Sprachnachricht oder einer Datei gibt es keinen Text, und der
              Satz beschriebe etwas, das gar nicht auf dem Spiel steht.
          */
          description={
            message.type === 'text'
              ? tr(
                  'Der getippte Text ist danach fort. Sie wurde nie gesendet – niemand sonst hat sie gesehen.',
                )
              : tr(
                  'Der Anhang wird nicht mehr gesendet und aus dem Verlauf genommen. Niemand sonst hat ihn gesehen.',
                )
          }
          confirmLabel={tr('Verwerfen')}
          cancelLabel={tr('Behalten')}
          danger
          onCancel={() => setVerwerfenFrage(false)}
          onConfirm={() => {
            setVerwerfenFrage(false);
            void discard();
          }}
        />
      )}
    </div>
  );
}

/**
 * ✓ gesendet, ✓✓ zugestellt, ✓✓ blau gelesen.
 *
 * Nicht nur die Farbe unterscheidet „gelesen“: Für Vorlesehilfen steht es im
 * Namen, und wer Blau nicht sieht, erkennt es am kräftigeren Strich.
 */
export function Haekchen({ haken }: { haken: Haken }) {
  if (haken === 'wartet') return null;
  const doppelt = haken !== 'gesendet';
  return (
    <span
      className={`msg-haken${haken === 'gelesen' ? ' msg-haken-gelesen' : ''}`}
      role="img"
      aria-label={hakenText(haken)}
      title={hakenText(haken)}
      data-haken={haken}
    >
      {doppelt ? '✓✓' : '✓'}
    </span>
  );
}
