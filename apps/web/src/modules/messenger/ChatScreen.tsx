import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  abgelaufen,
  hakenFuer,
  selbstloeschenText,
  type Haken,
  type MitgliedStand,
} from '@initiative/shared';
import { api } from '../../lib/api.js';
import { AngeheftetBanner } from './AngeheftetBanner.js';
import { useKreisHinweise, VerschluesselungBanner } from './VerschluesselungInfo.js';
import { BearbeitungsverlaufSheet } from './BearbeitungsverlaufSheet.js';
import { GeplantListeSheet } from './GeplantSheet.js';
import { SelbstloeschenSheet } from './SelbstloeschenSheet.js';
import { darfInfoAendern, darfModerieren } from './gruppenRechte.js';
import { chatZusatzVerdrahten, geplantLaden, useChatZusatz } from '../../state/angeheftet.js';
import { Avatar } from '../../components/Avatar.js';
import { profilOeffnen } from './ProfilSheet.js';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { useChat, type ChatMessage } from '../../state/chat.js';
import { useMyId, useSession } from '../../state/session.js';
import { useEntwuerfe } from '../../state/entwuerfe.js';
import { toast, useHideNav } from '../../state/ui.js';
import { ChatInfoSheet } from './ChatInfoSheet.js';
import { NachrichtenAnsage } from './NachrichtenAnsage.js';
import { AnrufKnoepfe } from '../anruf/AnrufKnoepfe.js';
import { Composer } from './Composer.js';
import { MessageActionsSheet } from './MessageActionsSheet.js';
import { MessageBubble } from './MessageBubble.js';
import { albenBilden, albumReaktionen } from '../media/album.js';
import { VerlaufsAntraege, VerlaufsGrenze, useVerlaufsantraege } from './VerlaufBand.js';
import { praesenzVon } from './praesenz.js';
import { abwesenheitText, laeuft as abwesenheitLaeuft } from './abwesenheit.js';
import { WeiterleitenSheet } from './WeiterleitenSheet.js';
import { NachrichtenInfoSheet } from './NachrichtenInfoSheet.js';
import { ReaktionenSheet } from './ReaktionenSheet.js';
import { AuswahlLeiste } from './AuswahlLeiste.js';
import { ChatSuche } from './ChatSuche.js';
import { ChatMenue } from './ChatMenue.js';
import { ChatHintergrundSheet, hintergrundAdresse } from './ChatHintergrundSheet.js';
import { hintergrundAnzeige } from './chatHintergrund.js';
import { StrangSheet } from './StrangSheet.js';
import { StrangHinweis } from './StrangHinweis.js';
import { RundmailSheet } from './RundmailSheet.js';
import { useStrangStaende } from './strangStand.js';
import { imVerlauf } from '../../lib/straenge.js';
import { WhatsappImportSheet } from './whatsapp/WhatsappImportSheet.js';
import { EmojiPicker } from './EmojiPicker.js';
import { suchbegriffSetzen } from './suchbegriff.js';
import { istSchreibfeld, tastaturHoehe } from './tastatur.js';
import { chatOffenSetzen } from '../../state/sichtbarkeit.js';
import {
  conversationAvatar,
  conversationTitle,
  counterpartOf,
  dayKey,
  formatDayLabel,
  formatLastSeen,
  isGrouped,
  memberCountLabel,
  memberName,
  typingLabel,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

const NO_MESSAGES: ChatMessage[] = [];
const KEINE_GEPLANTEN: never[] = [];
const NO_TYPING: { userId: string; until: number; art: 'text' | 'audio' }[] = [];

type RenderItem =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'unread'; key: string }
  | {
      kind: 'message';
      key: string;
      message: ChatMessage;
      showSender: boolean;
      showAvatar: boolean;
      haken: Haken | null;
    };

/**
 * Hält die Eingabe über der Bildschirmtastatur (iPhone: 100dvh bleibt stehen).
 *
 * Verlass ist nur auf das Messen selbst, nicht auf die Ereignisse: Schloss
 * sich die Tastatur, während die App im Hintergrund lag, blieb der Abstand
 * stehen, und die Leiste schwebte bis zum Neuladen in der Mitte.
 */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    let wecker: number | undefined;
    const update = () => {
      const hoehe = tastaturHoehe({
        fenster: window.innerHeight,
        sichtbar: viewport.height,
        oben: viewport.offsetTop,
        zoom: viewport.scale,
        schreibt: istSchreibfeld(document.activeElement),
      });
      setInset(hoehe);
      // Safari schiebt die Seite für die Tastatur hoch und manchmal nicht zurück.
      if (hoehe === 0 && viewport.scale <= 1.01 && window.scrollY > 0) window.scrollTo(0, 0);
    };
    // Gleich und noch einmal, wenn die Tastatur fertig gefahren ist.
    const nachher = () => {
      update();
      window.clearTimeout(wecker);
      wecker = window.setTimeout(update, 400);
    };
    nachher();
    const quellen: [EventTarget, string][] = [
      [viewport, 'resize'],
      [viewport, 'scroll'],
      [window, 'resize'],
      [window, 'pageshow'],
      [window, 'focus'],
      [document, 'visibilitychange'],
      [document, 'focusin'],
      [document, 'focusout'],
    ];
    for (const [ziel, art] of quellen) ziel.addEventListener(art, nachher);
    return () => {
      window.clearTimeout(wecker);
      for (const [ziel, art] of quellen) ziel.removeEventListener(art, nachher);
    };
  }, []);
  return inset;
}

export function ChatScreen() {
  useHideNav();
  const navigate = useNavigate();
  const myId = useMyId();
  const params = useParams();
  const conversationId = params.conversationId ?? '';
  // Welcher Chat gerade offen ist – für laufende asynchrone Arbeit, die den
  // Wechsel überleben würde (siehe `jumpTo`).
  const aktuellerChat = useRef(conversationId);
  aktuellerChat.current = conversationId;
  const keyboardInset = useKeyboardInset();
  useVerlaufsantraege(conversationId);

  const conversation = useChat(
    (state) => state.conversations.find((item) => item.id === conversationId) ?? null,
  );
  const hintergrund = hintergrundAnzeige(conversation, hintergrundAdresse);
  const alleNachrichten = useChat((state) => state.messages[conversationId] ?? NO_MESSAGES);
  /*
   * Selbstlöschende Nachrichten verschwinden zur Ablaufzeit auch hier, ohne
   * auf den Aufräumdienst des Servers zu warten: Ein Takt prüft, solange eine
   * mit Ablauf im Verlauf steht.
   */
  const [ablaufTakt, setAblaufTakt] = useState(() => Date.now());
  const hatAblauf = alleNachrichten.some((item) => item.expiresAt);
  // Antworten nur im Strang stehen unter ihrer Wurzel, nicht im Verlauf.
  const hatStrang = alleNachrichten.some((item) => item.nurImStrang);
  useEffect(() => {
    if (!hatAblauf) return undefined;
    const id = window.setInterval(() => setAblaufTakt(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [hatAblauf]);
  const messages = useMemo(
    () =>
      hatAblauf || hatStrang
        ? alleNachrichten.filter(
            (item) => imVerlauf(item) && !(hatAblauf && abgelaufen(item.expiresAt, ablaufTakt)),
          )
        : alleNachrichten,
    [alleNachrichten, hatAblauf, hatStrang, ablaufTakt],
  );
  const geplantAnzahl = useChatZusatz(
    (state) => (state.geplant[conversationId] ?? KEINE_GEPLANTEN).length,
  );
  const [geplantOffen, setGeplantOffen] = useState(false);
  const [selbstloeschenOffen, setSelbstloeschenOffen] = useState(false);
  const [whatsappOffen, setWhatsappOffen] = useState(false);
  // „Erstellen und WhatsApp-Chat importieren“ (NewChatSheet) öffnet den Import hier.
  const ort = useLocation();
  useEffect(() => {
    if ((ort.state as { whatsappImport?: boolean } | null)?.whatsappImport) {
      setWhatsappOffen(true);
      navigate(`${ort.pathname}${ort.search}`, { replace: true, state: null });
    }
  }, [ort, navigate]);
  /** Welche ungelesene Erwähnung als nächste dran ist. */
  const erwaehnungStelle = useRef(0);
  const loading = useChat((state) => state.loading[conversationId] ?? false);
  const hasMore = useChat((state) => state.hasMore[conversationId] ?? false);
  const typingEntries = useChat((state) => state.typing[conversationId] ?? NO_TYPING);
  /*
   * Nur der Eintrag des Gegenübers, nicht die ganze Karte: Sonst zeichnete
   * jede Online-Meldung irgendeines Kontakts diesen Chat neu (siehe
   * `praesenz.ts`). In einer Gruppe gibt es kein Gegenüber – dann gar nichts.
   */
  const gegenueberId = conversation ? (counterpartOf(conversation, myId)?.userId ?? null) : null;
  const gegenueberPraesenz = useChat((state) => praesenzVon(state.presence, gegenueberId));

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const restore = useRef<{ height: number; top: number } | null>(null);
  const didInitialScroll = useRef(false);
  const unreadAnchor = useRef<{
    conversationId: string;
    enabled: boolean;
    lastReadId: string | null;
  }>({
    conversationId: '',
    enabled: false,
    lastReadId: null,
  });

  const [showJump, setShowJump] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [actionsFor, setActionsFor] = useState<ChatMessage | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [bearbeiten, setBearbeiten] = useState<ChatMessage | null>(null);
  const [weiterleiten, setWeiterleiten] = useState<ChatMessage[]>([]);
  const [infoFuer, setInfoFuer] = useState<ChatMessage | null>(null);
  const [reaktionenFuer, setReaktionenFuer] = useState<ChatMessage | null>(null);
  const [emojiFuer, setEmojiFuer] = useState<ChatMessage | null>(null);
  /** Mehrfachauswahl: `null` heisst „keine läuft“. */
  const [auswahl, setAuswahl] = useState<Set<string> | null>(null);
  const [sucheOffen, setSucheOffen] = useState(false);
  const [menueOffen, setMenueOffen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const sprungZiel = searchParams.get('m');
  // Mitteilung oder Suchtreffer im Strang: `?strang=<Wurzel>` (mit `m`: die Antwort).
  const strangZiel = searchParams.get('strang');
  const [strangOffen, setStrangOffen] = useState<{ wurzelId: string; markiert?: string } | null>(
    null,
  );
  const [rundmailOffen, setRundmailOffen] = useState(false);
  const [hintergrundOffen, setHintergrundOffen] = useState(false);
  const staende = useChat((state) => state.staende[conversationId]);
  /*
   * Lesebestätigungen ausgeschaltet (Einstellungen → Privatsphäre): Im
   * Einzelchat sieht man dann auch die der anderen nicht – gegenseitig wie
   * bei WhatsApp. Der Server gibt die Stände dann schon nicht heraus; das hier
   * hält die Häkchen auch dann grau, wenn ein Ereignis sie doch brächte.
   */
  const lesebestaetigungenAus = useSession(
    (state) => state.user?.settings?.privacy?.readReceipts === false,
  );

  // Dieser Chat liegt jetzt vor Augen: Der Server schickt dafür keine
  // Mitteilungen, und die Liste zählt hier nichts hoch (`state/sichtbarkeit.ts`).
  useEffect(() => {
    if (!conversationId) return undefined;
    chatOffenSetzen(conversationId);
    return () => chatOffenSetzen(null);
  }, [conversationId]);

  useEffect(() => {
    if (!conversationId) return;
    didInitialScroll.current = false;
    atBottom.current = true;
    restore.current = null;
    setShowJump(false);
    setReplyTo(null);
    setActionsFor(null);
    setStrangOffen(null);
    setInfoOpen(false);
    setBearbeiten(null);
    setAuswahl(null);
    setSucheOffen(false);
    setGeplantOffen(false);
    setSelbstloeschenOffen(false);
    erwaehnungStelle.current = 0;
    suchbegriffSetzen(null, null);
    chatZusatzVerdrahten();
    void geplantLaden(conversationId);
    void useChat.getState().ensureConversation(conversationId);
    void useChat.getState().staendeLaden(conversationId);
    useChat
      .getState()
      .loadMessages(conversationId)
      .catch(() => toast(tr('Nachrichten konnten nicht geladen werden'), 'error'));
  }, [conversationId]);

  // Freeze the read marker when the chat opens so the divider does not jump
  // away the moment the messages are marked as read.
  if (conversation && unreadAnchor.current.conversationId !== conversationId) {
    const me = conversation.members.find((member) => member.userId === myId);
    unreadAnchor.current = {
      conversationId,
      enabled: conversation.unreadCount > 0,
      lastReadId: me?.lastReadMessageId ?? null,
    };
  }

  /*
   * Die Stände aller anderen – für die Häkchen. Geladen aus `/staende`, mit
   * den Lesezeichen aus der Chatliste als Rückfall, solange das noch läuft.
   */
  const mitgliedStaende = useMemo<MitgliedStand[]>(
    () =>
      (conversation?.members ?? []).map((member) => ({
        userId: member.userId,
        siehtAb: member.siehtAb,
        gelesen: staende?.[member.userId]?.gelesen ?? member.lastReadMessageId,
        zugestellt: staende?.[member.userId]?.zugestellt ?? null,
      })),
    [conversation?.members, staende],
  );
  const lesebestaetigungen = !(lesebestaetigungenAus && conversation?.type === 'direct');

  // Den Antwortbezug eines Entwurfs wiederherstellen, sobald die Nachricht da ist.
  const entwurfAntwort = useEntwuerfe(
    (state) => state.entwuerfe[conversationId]?.replyToId ?? null,
  );
  useEffect(() => {
    if (!entwurfAntwort || replyTo?.id === entwurfAntwort) return;
    const ziel = messages.find((item) => item.id === entwurfAntwort);
    if (ziel) setReplyTo(ziel);
    // Nur beim Öffnen und wenn die Nachricht nachkommt – nicht nach „✕“.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entwurfAntwort, messages.length > 0, conversationId]);

  /*
   * Verschlüsselter Chat: Hinweise, die das Gerät selbst festgestellt hat
   * („X liest ab jetzt mit“) – zeitlich einsortiert, nur im geladenen Bereich.
   */
  const kreisHinweise = useKreisHinweise(conversationId);
  const mitHinweisen = useMemo(() => {
    if (kreisHinweise.length === 0) return messages;
    const ab = messages[0]?.id;
    const passend = ab ? kreisHinweise.filter((h) => h.id > ab) : kreisHinweise;
    if (passend.length === 0) return messages;
    return [...messages, ...passend].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }, [messages, kreisHinweise]);

  const items = useMemo<RenderItem[]>(() => {
    const out: RenderItem[] = [];
    const anchor = unreadAnchor.current;
    let previous: ChatMessage | undefined;
    let dividerPlaced = false;
    // Alben: Die erste Nachricht zeigt alle Medien, die übrigen entfallen.
    const alben = albenBilden(mitHinweisen);
    const imAlbum = new Set<string>();
    for (const glieder of alben.values()) for (const g of glieder.slice(1)) imAlbum.add(g.id);

    for (const original of mitHinweisen) {
      if (imAlbum.has(original.id)) continue;
      const glieder = alben.get(original.id);
      const reaktionen = glieder ? albumReaktionen(glieder, myId) : null;
      const message: ChatMessage = glieder
        ? {
            ...original,
            type: 'image',
            attachments: glieder.flatMap((g) => g.attachments),
            reactions: reaktionen!.reactions,
            metadata: {
              albumMeine: reaktionen!.meine,
              ...original.metadata,
              albumIds: glieder.map((g) => g.id),
              albumNachrichten: Object.fromEntries(
                glieder.flatMap((g) => g.attachments.map((a) => [a.id, g.id])),
              ),
            },
          }
        : original;
      let breakGroup = false;
      if (!previous || dayKey(previous.createdAt) !== dayKey(message.createdAt)) {
        out.push({
          kind: 'day',
          key: `day-${dayKey(message.createdAt)}`,
          label: formatDayLabel(message.createdAt),
        });
        breakGroup = true;
      }
      // Aus WhatsApp Importiertes ist nie „neu“ – auch wenn es zeitlich
      // hinter dem Lesezeichen liegt. Häkchen hat es auch keine.
      const importiert = message.metadata?.importiert != null;
      const isTheirs = !importiert && message.senderId != null && message.senderId !== myId;
      const afterRead = anchor.lastReadId == null || message.id > anchor.lastReadId;
      if (anchor.enabled && !dividerPlaced && isTheirs && afterRead) {
        out.push({ kind: 'unread', key: 'unread-divider' });
        dividerPlaced = true;
        breakGroup = true;
      }
      const grouped = !breakGroup && isGrouped(previous, message);
      const meine = !importiert && (message.senderId == null || message.senderId === myId);
      out.push({
        kind: 'message',
        key: message.id,
        message,
        showSender: !grouped,
        showAvatar: !grouped,
        haken: meine ? hakenFuer(message, myId, mitgliedStaende, { lesebestaetigungen }) : null,
      });
      previous = message;
    }
    return out;
    /*
     * Nicht `conversation` selbst: Das Objekt wird bei jeder Kleinigkeit neu
     * gebaut (`unreadCount` nach dem Lesen, `lastMessage`), und jedes Mal
     * entstanden alle Alben-Nachrichten neu – deren Blasen zeichneten dann
     * trotz `memo` neu. Gelesen wird vom Chat hier nur der eingefrorene Anker.
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mitHinweisen,
    myId,
    mitgliedStaende,
    lesebestaetigungen,
    unreadAnchor.current.conversationId,
    unreadAnchor.current.enabled,
    unreadAnchor.current.lastReadId,
  ]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (restore.current) {
      const { height, top } = restore.current;
      restore.current = null;
      element.scrollTop = element.scrollHeight - height + top;
      return;
    }
    if (!didInitialScroll.current) {
      if (messages.length === 0) return;
      didInitialScroll.current = true;
      element.scrollTop = element.scrollHeight;
      return;
    }
    if (atBottom.current) element.scrollTop = element.scrollHeight;
  }, [items, messages.length, loading]);

  // Late-loading media must not push the newest message out of sight.
  useEffect(() => {
    const element = scrollRef.current;
    const content = contentRef.current;
    if (!element || !content || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (atBottom.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [conversationId]);

  useEffect(() => {
    // Offen heisst gelesen, egal wie weit gescrollt ist (`neuesSofortGesehen`).
    if (messages.length > 0) useChat.getState().markRead(conversationId);
  }, [messages, conversationId]);

  function onScroll() {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    const bottom = distance < 80;
    if (bottom !== atBottom.current) {
      atBottom.current = bottom;
      setShowJump(!bottom);
    }
    if (element.scrollTop < 260 && hasMore && !loading && !restore.current) {
      restore.current = { height: element.scrollHeight, top: element.scrollTop };
      void useChat.getState().loadOlder(conversationId);
    }
  }

  function scrollToBottom(smooth = false) {
    const element = scrollRef.current;
    if (!element) return;
    atBottom.current = true;
    setShowJump(false);
    element.scrollTo({ top: element.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }

  /**
   * Zur zitierten Nachricht springen – und sie notfalls erst holen.
   *
   * Vorher wurde nur im gerenderten Verlauf gesucht. Ein Zitat zeigt aber
   * gerade auf etwas Älteres, und älter heisst in einem langen Chat: noch
   * nicht geladen. Der Tipp auf das Zitatfeld endete deshalb regelmässig bei
   * „Die Nachricht ist noch nicht geladen“ – während der Knopf „Ältere laden“
   * einen Zentimeter weiter oben genau das getan hätte.
   *
   * Die Kennungen sind zeitlich sortiert (UUIDv7), also lässt sich am
   * Vergleich mit der ältesten geladenen ablesen, ob weiteres Nachladen
   * überhaupt helfen kann. Die Obergrenze steht gegen den Fall, dass der
   * Server eine Nachricht nicht mehr liefert (gelöscht, kein Zugriff): Sonst
   * lädt die Schleife den ganzen Chat und findet trotzdem nichts.
   */
  /*
   * Mit `useCallback` und ohne Abhängigkeiten: Die Funktion geht an JEDE Blase
   * (`onJumpTo`), und eine neue Funktion je Zeichnen hebelte deren `memo` aus.
   * Sie liest alles Veränderliche über Refs und `getState()` – den Chat
   * eingeschlossen, siehe `zielChat`.
   */
  const jumpTo = useCallback(async (messageId: string) => {
    // Der Chat, für den dieser Sprung gilt. Wechselt der Anwender währenddessen
    // den Chat, hört die Schleife auf – sonst lüde sie Seite um Seite eines
    // Verlaufs nach, den niemand mehr ansieht.
    const zielChat = aktuellerChat.current;
    const selector =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? `[data-message-id="${CSS.escape(messageId)}"]`
        : `[data-message-id="${messageId}"]`;

    const suchen = () => scrollRef.current?.querySelector(selector) ?? null;
    const liste = () => useChat.getState().messages[zielChat] ?? [];
    const geladen = () => liste().some((item) => item.id === messageId);

    /*
     * Erst in EINEM Zug holen, was bis zur Nachricht fehlt (`?bis=`). Ein
     * Treffer aus der Suche, ein Sternchen oder ein Datum liegen oft
     * hunderte Nachrichten zurück – Seite um Seite wären das viele Anfragen
     * und am Ende die Obergrenze unten. Die Schleife bleibt als Rückfall.
     */
    if (!suchen() && !geladen()) {
      atBottom.current = false;
      await useChat.getState().ladenBis(zielChat, messageId);
      if (aktuellerChat.current !== zielChat) return;
    }
    const aelteste = () => liste().find((item) => !item.pending)?.id ?? null;
    const bild = () => new Promise<void>((weiter) => requestAnimationFrame(() => weiter()));
    const warten = (ms: number) => new Promise<void>((weiter) => window.setTimeout(weiter, ms));

    let grund: 'gefunden' | 'nicht-im-verlauf' | 'aufgegeben' = 'aufgegeben';
    let ladeversuche = 0;
    let wartezeit = 0;

    while (ladeversuche < 20) {
      if (suchen() || geladen()) {
        grund = 'gefunden';
        break;
      }
      if (aktuellerChat.current !== zielChat) return;

      const zustand = useChat.getState();

      /*
       * Die Kennungen sind zeitlich sortiert (UUIDv7).
       *
       * Liegt das Ziel NICHT vor der ältesten geladenen Nachricht, kann
       * Nachladen es nicht herbeischaffen – es müsste dann schon in der Liste
       * stehen. Ohne diesen Vergleich lief die Schleife zwanzig Seiten weit,
       * also über tausend Nachrichten, für ein Ziel, das dort nie auftauchen
       * kann. (Dieser Vergleich stand vorher nur im Kommentar.)
       */
      const rand = aelteste();
      if (rand && messageId >= rand) {
        grund = 'nicht-im-verlauf';
        break;
      }
      if (!(zustand.hasMore[zielChat] ?? false)) {
        grund = 'nicht-im-verlauf';
        break;
      }

      /*
       * Läuft schon ein Ladevorgang – das Scrollen stösst denselben an –,
       * kehrt `loadOlder` sofort und wirkungslos zurück. Dann wird gewartet,
       * ohne einen Versuch zu verbrauchen: höchstens fünf Sekunden, damit ein
       * hängender Server die Schleife nicht festhält.
       */
      if (zustand.loading[zielChat]) {
        if (wartezeit >= 5000) break;
        wartezeit += 100;
        await warten(100);
        continue;
      }

      const vorher = liste().length;
      ladeversuche += 1;
      await zustand.loadOlder(zielChat);
      // Nichts dazugekommen und auch nichts unterwegs: Der Aufruf ist
      // gescheitert (`loadOlder` verschluckt seinen Fehler). Weitere Versuche
      // würden nur dasselbe tun.
      if (liste().length === vorher && !useChat.getState().loading[zielChat]) break;
    }

    if (aktuellerChat.current !== zielChat) return;
    // Nach dem Nachladen braucht React ein Bild, bevor die Zeile im DOM steht.
    if (!suchen()) await bild();

    const target = suchen();
    if (!target) {
      /*
       * Drei Ausgänge, drei Auskünfte.
       *
       * Vorher hiess jeder Fehlschlag „Die Nachricht ist nicht mehr da“ – auch
       * dann, wenn nur das Netz weg war. Das ist die schlechteste der drei
       * Auskünfte: Sie klingt endgültig und stimmt genau dann nicht, wenn ein
       * zweiter Versuch geholfen hätte.
       */
      toast(
        grund === 'nicht-im-verlauf'
          ? tr('Die Nachricht ist nicht mehr da')
          : tr('Der Verlauf liess sich gerade nicht weit genug laden. Versuch es noch einmal.'),
        'info',
      );
      return;
    }
    // Nicht mehr „unten“: Sonst zöge das nächste Bild (oder eine neue
    // Nachricht) den Verlauf wieder ans Ende, weg vom Ziel.
    atBottom.current = false;
    setShowJump(true);
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    /*
     * Liegt das Ziel ganz oben, löst das Scrollen dorthin das Nachladen
     * älterer Seiten aus (`onScroll`), und das Zurücksetzen der Position
     * danach schob es wieder aus dem Bild. Kurz danach also noch einmal
     * nachsehen und – ohne Animation – zurechtrücken.
     */
    window.setTimeout(() => {
      if (aktuellerChat.current !== zielChat) return;
      const jetzt = suchen();
      const rahmen = scrollRef.current?.getBoundingClientRect();
      if (!jetzt || !rahmen) return;
      const lage = jetzt.getBoundingClientRect();
      if (lage.bottom < rahmen.top || lage.top > rahmen.bottom) {
        atBottom.current = false;
        jetzt.scrollIntoView({ block: 'center' });
      }
    }, 900);
    target.classList.add('msg-row-flash');
    window.setTimeout(() => target.classList.remove('msg-row-flash'), 1400);
  }, []);

  // Ein Strang aus Mitteilung oder Suche: öffnen, die Parameter entfernen.
  useEffect(() => {
    if (!strangZiel || !conversationId) return;
    setStrangOffen({ wurzelId: strangZiel, markiert: searchParams.get('m') ?? undefined });
    setSearchParams(
      (vorher) => {
        const neu = new URLSearchParams(vorher);
        neu.delete('strang');
        neu.delete('m');
        return neu;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strangZiel, conversationId]);

  // Mein Stand in den Strängen dieses Chats (Punkt an der Wurzel).
  const istGruppenchat = conversation?.type === 'group';
  useEffect(() => {
    if (conversationId && istGruppenchat) void useStrangStaende.getState().laden(conversationId);
  }, [conversationId, istGruppenchat]);

  const strangOeffnen = useCallback((wurzelId: string) => setStrangOffen({ wurzelId }), []);
  const trefferOeffnen = useCallback(
    (messageId: string, strangId?: string) => {
      if (strangId) {
        setStrangOffen({ wurzelId: strangId, markiert: messageId });
        return;
      }
      return jumpTo(messageId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Aus der globalen Suche oder den gespeicherten Nachrichten: `?m=<Kennung>`.
  useEffect(() => {
    if (!sprungZiel || !conversationId || strangZiel) return;
    // Den Parameter gleich entfernen: Zurück und Neuladen springen nicht erneut.
    setSearchParams(
      (vorher) => {
        const neu = new URLSearchParams(vorher);
        neu.delete('m');
        return neu;
      },
      { replace: true },
    );
    void (async () => {
      // Erst die erste Seite, dann springen – sonst sucht der Sprung im Leeren.
      await useChat
        .getState()
        .loadMessages(conversationId)
        .catch(() => {});
      atBottom.current = false;
      didInitialScroll.current = true;
      await jumpTo(sprungZiel);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sprungZiel, conversationId]);

  /* ---------- Auswahl, Antworten, Bearbeiten ---------- */

  const auswahlUmschalten = useCallback((message: ChatMessage) => {
    // Ein Album wählt alle seine Nachrichten auf einmal (wie bei WhatsApp).
    const ids = message.metadata?.albumIds ?? [message.id];
    setAuswahl((bisher) => {
      const neu = new Set(bisher ?? []);
      if (neu.has(message.id)) for (const id of ids) neu.delete(id);
      else for (const id of ids) neu.add(id);
      return neu.size === 0 ? null : neu;
    });
  }, []);

  /** „⋯“ an einem Album: alle seine Nachrichten auswählen statt nur der ersten. */
  const aktionenOeffnen = useCallback((message: ChatMessage) => {
    const ids = message.metadata?.albumIds;
    if (ids) setAuswahl(new Set(ids));
    else setActionsFor(message);
  }, []);

  const antworten = useCallback((message: ChatMessage) => {
    setBearbeiten(null);
    setReplyTo(message);
    window.requestAnimationFrame(() =>
      document.querySelector<HTMLTextAreaElement>('.msg-composer-input')?.focus(),
    );
  }, []);

  const reaktionenZeigen = useCallback((message: ChatMessage) => setReaktionenFuer(message), []);

  /** ↑ in der leeren Zeile: die letzte eigene Textnachricht, die noch geht. */
  function letzteBearbeiten() {
    const eigene = [...messages]
      .reverse()
      .find(
        (item) =>
          item.senderId === myId &&
          item.type === 'text' &&
          !item.deletedAt &&
          !item.pending &&
          !item.failed,
      );
    if (eigene) setBearbeiten(eigene);
  }

  const ausgewaehlt = useMemo(
    () => (auswahl ? messages.filter((item) => auswahl.has(item.id)) : []),
    [auswahl, messages],
  );

  // Esc beendet die Auswahl (die Suche schliesst ihre eigene Leiste).
  useEffect(() => {
    if (!auswahl) return undefined;
    const beiTaste = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAuswahl(null);
    };
    window.addEventListener('keydown', beiTaste);
    return () => window.removeEventListener('keydown', beiTaste);
  }, [auswahl]);

  /** Ob hinter meiner Grenze wirklich etwas liegt – ändert zwei Texte. */
  const hatGrenze = conversation?.verdeckterVerlauf ?? false;

  const avatar = conversation ? conversationAvatar(conversation, myId) : null;
  const counterpart = conversation ? counterpartOf(conversation, myId) : null;
  const online = counterpart ? (gegenueberPraesenz?.online ?? false) : false;
  const typingNames = typingEntries
    .filter((entry) => entry.userId !== myId)
    .map((entry) => {
      const member = conversation?.members.find((item) => item.userId === entry.userId);
      return member ? memberName(member) : tr('Jemand');
    });

  let status = tr('Chat wird geladen …');
  if (typingNames.length > 0) {
    const aufnehmend = typingEntries
      .filter((entry) => entry.userId !== myId && entry.art === 'audio')
      .map((entry) => {
        const member = conversation?.members.find((item) => item.userId === entry.userId);
        return member ? memberName(member) : tr('Jemand');
      });
    status = typingLabel(typingNames, aufnehmend);
  } else if (conversation?.type === 'group') {
    status = memberCountLabel(conversation);
  } else if (counterpart) {
    status = online
      ? 'online'
      : formatLastSeen(gegenueberPraesenz?.lastSeenAt ?? counterpart.user.lastSeenAt);
    // Abwesend: „🌴 Im Urlaub bis 3.1. · zuletzt …“
    const abwesend = counterpart.user.abwesenheit;
    if (abwesenheitLaeuft(abwesend)) status = `🌴 ${abwesenheitText(abwesend!)} · ${status}`;
  }

  /** Zur nächsten ungelesenen Erwähnung springen – Tipp für Tipp weiter. */
  async function zurErwaehnung() {
    try {
      const { items } = await api.messages.erwaehnungen(conversationId);
      if (items.length === 0) {
        toast(tr('Keine ungelesenen Erwähnungen'), 'info');
        return;
      }
      const ziel = items[erwaehnungStelle.current % items.length]!;
      erwaehnungStelle.current += 1;
      await useChat.getState().ladenBis(conversationId, ziel);
      await jumpTo(ziel);
    } catch {
      toast(tr('Springen hat nicht geklappt'), 'error');
    }
  }

  return (
    <div className="app-main msg-screen" style={{ paddingBottom: keyboardInset }}>
      {auswahl ? (
        <AuswahlLeiste
          nachrichten={ausgewaehlt}
          conversation={conversation}
          onAbbrechen={() => setAuswahl(null)}
          onAntworten={(message) => {
            setAuswahl(null);
            antworten(message);
          }}
          onWeiterleiten={(liste) => setWeiterleiten(liste)}
          onMehr={(message) => {
            setAuswahl(null);
            setActionsFor(message);
          }}
        />
      ) : (
        <header className="app-header msg-header">
          {/* Jede Seite hat eine Hauptüberschrift; hier steckt der Titel
              sichtbar im Knopf zur Chat-Info, für die Überschriftennavigation
              einer Vorlesehilfe steht er zusätzlich hier. */}
          <h1 className="visually-hidden">
            {conversation ? conversationTitle(conversation, myId) : tr('Chat')}
          </h1>
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Zurück zu den Chats')}
            data-tipp={tr('Zurück zu den Chats')}
            onClick={() => navigate('/chats')}
          >
            ‹
          </button>
          <button type="button" className="msg-header-main" onClick={() => setInfoOpen(true)}>
            {avatar ? (
              <span
                className="avatar-tipp"
                // Für die Vorlesehilfe Schmuck: Ob jemand da ist, sagt die
                // Zeile darunter in Worten; der Punkt hängte sonst „Gerade
                // nicht zu sehen“ vor den Namen des Knopfes.
                aria-hidden="true"
                data-testid="chatkopf-avatar"
                onClick={(event) => {
                  // Im Direktchat öffnet das Bild das Profil des Gegenübers;
                  // der Rest des Kopfes bleibt die Chat-Info.
                  const gegenueber =
                    conversation?.type === 'direct'
                      ? conversation.members.find((m) => m.userId !== myId)?.userId
                      : undefined;
                  if (!conversation || !gegenueber) return;
                  event.stopPropagation();
                  profilOeffnen(conversation.id, gegenueber);
                }}
              >
                <Avatar
                  name={avatar.name}
                  id={avatar.id}
                  url={avatar.url}
                  size={38}
                  online={conversation?.type === 'direct' ? online : undefined}
                />
              </span>
            ) : (
              <span className="skeleton" style={{ width: 38, height: 38, borderRadius: '50%' }} />
            )}
            <span style={{ minWidth: 0 }}>
              <span className="msg-header-title truncate">
                {conversation ? conversationTitle(conversation, myId) : tr('Chat')}
              </span>
              <span
                className={`msg-header-status truncate ${typingNames.length > 0 ? 'is-typing' : ''}`}
              >
                {status}
              </span>
            </span>
            {/* Name = sichtbarer Titel + Zweck (WCAG 2.5.3): Wer „Barrierefrei“
                liest und sagt, trifft den Knopf. */}
            <span className="visually-hidden">{tr(', Chat-Info öffnen')}</span>
          </button>
          {conversation && <AnrufKnoepfe conversation={conversation} myId={myId} />}
          <button
            type="button"
            className="icon-btn msg-header-suche"
            aria-label={tr('Im Chat suchen')}
            data-tipp={tr('Im Chat suchen')}
            aria-expanded={sucheOffen}
            onClick={() => setSucheOffen((offen) => !offen)}
          >
            🔍
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Chat-Menü')}
            data-tipp={tr('Chat-Menü')}
            aria-haspopup="dialog"
            onClick={() => setMenueOffen(true)}
          >
            ⋮
          </button>
        </header>
      )}
      {sucheOffen && !auswahl && (
        <ChatSuche
          conversationId={conversationId}
          conversation={conversation}
          onSprung={trefferOeffnen}
          onSchliessen={() => {
            setSucheOffen(false);
            suchbegriffSetzen(null, null);
          }}
        />
      )}
      <VerlaufsAntraege conversation={conversation} myId={myId} />
      {conversation && <VerschluesselungBanner chat={conversation} />}
      <AngeheftetBanner
        conversationId={conversationId}
        conversation={conversation}
        onSprung={(id) => void jumpTo(id)}
      />
      {/* Hintergrund des Chats (für alle): Vorlage über `--hg` (verwaltung.css),
          eigenes Bild über `--hg-bild` (chatHintergrund.css); sonst scheint das
          Bild aus der Verwaltung durch. */}
      <div
        className={`msg-body${hintergrund.klasse}`}
        style={hintergrund.stil as CSSProperties | undefined}
      >
        <NachrichtenAnsage conversation={conversation} messages={messages} myId={myId} />
        {/* Mit Namen und per Tastatur erreichbar: Pfeiltasten scrollen den
            Verlauf erst, wenn er den Fokus bekommen kann (WCAG 2.1.1). */}
        <div
          className="msg-scroll"
          ref={scrollRef}
          onScroll={onScroll}
          role="region"
          aria-label={tr('Nachrichten')}
          tabIndex={0}
        >
          <div className="msg-content" ref={contentRef}>
            {hasMore && (
              <div className="msg-loader">
                {loading ? <Spinner label={tr('Ältere Nachrichten')} /> : '…'}
              </div>
            )}
            {/*
             * Unter dem Nachlader: Erst wenn nichts Älteres mehr kommt, steht
             * hier wirklich der Anfang dessen, was ich sehen darf. Darüber
             * wäre der Satz „hier beginnt, was du sehen kannst" schlicht
             * falsch, solange noch eine Seite unterwegs ist.
             */}
            {!hasMore && <VerlaufsGrenze conversation={conversation} myId={myId} />}
            {messages.length === 0 && loading && (
              <div className="msg-loader">
                <Spinner label={tr('Nachrichten werden geladen')} />
              </div>
            )}
            {/*
             * Zwei leere Verläufe, zwei Wahrheiten. Wer gerade erst
             * dazugekommen ist, sieht womöglich nur deshalb nichts, weil
             * alles vor seinem Beitritt liegt – „schreib die erste
             * Nachricht" wäre dort schlicht falsch.
             */}
            {messages.length === 0 &&
              !loading &&
              (hatGrenze ? (
                <EmptyState
                  emoji="🕐"
                  title={tr('Seit deinem Beitritt ist hier nichts geschrieben worden')}
                  description={tr('Was davor liegt, siehst du erst, wenn es dir jemand freigibt.')}
                />
              ) : (
                <EmptyState
                  emoji="👋"
                  title={tr('Noch keine Nachrichten')}
                  description={tr(
                    'Schreib die erste Nachricht – sie landet sofort bei allen Mitgliedern.',
                  )}
                />
              ))}
            {items.map((item) => {
              if (item.kind === 'day') {
                return (
                  <div key={item.key} className="msg-day">
                    <span>{item.label}</span>
                  </div>
                );
              }
              if (item.kind === 'unread') {
                return (
                  <div key={item.key} className="msg-unread">
                    <span>{tr('Neue Nachrichten')}</span>
                  </div>
                );
              }
              return (
                <Fragment key={item.key}>
                  <MessageBubble
                    message={item.message}
                    conversation={conversation}
                    showSender={item.showSender}
                    showAvatar={item.showAvatar}
                    onOpenActions={aktionenOeffnen}
                    onJumpTo={jumpTo}
                    haken={item.haken}
                    auswahl={auswahl ? auswahl.has(item.message.id) : null}
                    onAuswahl={auswahlUmschalten}
                    onReply={antworten}
                    onReaktionen={reaktionenZeigen}
                  />
                  {(item.message.strang || item.message.strangId) && (
                    <StrangHinweis
                      message={item.message}
                      conversation={conversation}
                      mine={item.message.senderId === myId}
                      onOeffnen={strangOeffnen}
                    />
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>
        {(conversation?.ungeleseneErwaehnungen ?? 0) > 0 && (
          <button
            type="button"
            className="msg-jump msg-jump-erwaehnung"
            aria-label={tr('Zur nächsten Erwähnung ({ungeleseneErwaehnungen} ungelesen)', {
              ungeleseneErwaehnungen: conversation?.ungeleseneErwaehnungen,
            })}
            data-tipp={tr('Zur nächsten Erwähnung ({ungeleseneErwaehnungen} ungelesen)', {
              ungeleseneErwaehnungen: conversation?.ungeleseneErwaehnungen,
            })}
            title={tr('Zur nächsten Erwähnung')}
            onClick={() => void zurErwaehnung()}
          >
            @<span className="chat-badge">{conversation?.ungeleseneErwaehnungen}</span>
          </button>
        )}
        {showJump && (
          <button
            type="button"
            className="msg-jump"
            aria-label={tr('Zu den neuesten Nachrichten')}
            data-tipp={tr('Zu den neuesten Nachrichten')}
            onClick={() => scrollToBottom(true)}
          >
            ↓
            {conversation && conversation.unreadCount > 0 && (
              <span className="chat-badge">{conversation.unreadCount}</span>
            )}
          </button>
        )}
      </div>
      {(geplantAnzahl > 0 || conversation?.selbstloeschenS) && (
        <div className="msg-zusatzleiste">
          {geplantAnzahl > 0 && (
            <button
              type="button"
              className="msg-zusatz-knopf"
              onClick={() => setGeplantOffen(true)}
            >
              {geplantAnzahl === 1
                ? tr('🕒 1 geplante Nachricht')
                : tr('🕒 {geplantAnzahl} geplante Nachrichten', { geplantAnzahl })}
            </button>
          )}
          {conversation?.selbstloeschenS ? (
            <button
              type="button"
              className="msg-zusatz-knopf"
              onClick={() => setSelbstloeschenOffen(true)}
              aria-label={tr('Selbstlöschende Nachrichten: {selbstloeschenText}', {
                selbstloeschenText: selbstloeschenText(conversation.selbstloeschenS),
              })}
              data-tipp={tr('Selbstlöschende Nachrichten: {selbstloeschenText}', {
                selbstloeschenText: selbstloeschenText(conversation.selbstloeschenS),
              })}
            >
              ⏱ {selbstloeschenText(conversation.selbstloeschenS)}
            </button>
          ) : null}
        </div>
      )}
      <Composer
        conversationId={conversationId}
        conversation={conversation}
        replyTo={replyTo}
        onCancelReply={() => setReplyTo(null)}
        onScrollToBottom={() => scrollToBottom()}
        bearbeiten={bearbeiten}
        onBearbeitenEnde={() => setBearbeiten(null)}
        onLetzteBearbeiten={letzteBearbeiten}
      />
      <MessageActionsSheet
        message={actionsFor}
        conversation={conversation}
        onClose={() => setActionsFor(null)}
        onReply={antworten}
        onEdit={(message) => {
          setReplyTo(null);
          setBearbeiten(message);
        }}
        onForward={(message) => setWeiterleiten([message])}
        onInfo={setInfoFuer}
        onReaktionen={setReaktionenFuer}
        onAuswaehlen={(message) => setAuswahl(new Set([message.id]))}
        onEmojiWahl={setEmojiFuer}
        onStrang={(message) => setStrangOffen({ wurzelId: message.strangId ?? message.id })}
      />
      <StrangSheet
        conversationId={conversationId}
        conversation={conversation}
        wurzelId={strangOffen?.wurzelId ?? null}
        markiert={strangOffen?.markiert}
        onClose={() => setStrangOffen(null)}
        onImChatZeigen={(id) => {
          setStrangOffen(null);
          void jumpTo(id);
        }}
        handlungen={{
          onForward: (message) => setWeiterleiten([message]),
          onInfo: setInfoFuer,
          onReaktionen: reaktionenZeigen,
          onEmojiWahl: setEmojiFuer,
        }}
      />
      <RundmailSheet
        open={rundmailOffen}
        conversation={conversation}
        onClose={() => setRundmailOffen(false)}
      />
      <EmojiPicker
        open={emojiFuer != null}
        onClose={() => setEmojiFuer(null)}
        titel={tr('Reagieren mit …')}
        onWaehlen={(emoji) => {
          const ziel = emojiFuer;
          setEmojiFuer(null);
          if (!ziel) return;
          const aktuell =
            useChat.getState().messages[ziel.conversationId]?.find((m) => m.id === ziel.id) ?? ziel;
          const meins = aktuell.reactions.some(
            (r) => r.emoji === emoji && r.userIds.includes(myId),
          );
          useChat
            .getState()
            .toggleReaction(aktuell, emoji, meins)
            .catch(() => toast(tr('Reaktion konnte nicht gespeichert werden'), 'error'));
        }}
      />
      <WeiterleitenSheet
        nachrichten={weiterleiten}
        onClose={() => setWeiterleiten([])}
        onFertig={() => setAuswahl(null)}
      />
      <NachrichtenInfoSheet
        message={infoFuer}
        conversation={conversation}
        onClose={() => setInfoFuer(null)}
      />
      <ReaktionenSheet
        message={reaktionenFuer}
        conversation={conversation}
        onClose={() => setReaktionenFuer(null)}
      />
      <ChatMenue
        open={menueOffen}
        conversationId={conversationId}
        onClose={() => setMenueOffen(false)}
        onInfo={() => setInfoOpen(true)}
        onSuche={() => setSucheOffen(true)}
        onSprung={jumpTo}
        onUnten={() => scrollToBottom(true)}
        onGeplant={() => setGeplantOffen(true)}
        onSelbstloeschen={() => setSelbstloeschenOffen(true)}
        onHintergrund={() => setHintergrundOffen(true)}
        onWhatsappImport={
          conversation != null &&
          (conversation.type === 'direct' || darfModerieren(conversation, myId))
            ? () => setWhatsappOffen(true)
            : undefined
        }
        onRundmail={
          conversation != null && darfModerieren(conversation, myId)
            ? () => setRundmailOffen(true)
            : undefined
        }
      />
      <WhatsappImportSheet
        open={whatsappOffen}
        conversation={conversation ?? null}
        onClose={() => setWhatsappOffen(false)}
      />
      <BearbeitungsverlaufSheet />
      <GeplantListeSheet
        conversationId={conversationId}
        open={geplantOffen}
        onClose={() => setGeplantOffen(false)}
      />
      <SelbstloeschenSheet
        open={selbstloeschenOffen}
        conversation={conversation}
        darfAendern={
          conversation != null &&
          (conversation.type === 'direct' || darfInfoAendern(conversation, myId))
        }
        onClose={() => setSelbstloeschenOffen(false)}
      />
      <ChatHintergrundSheet
        open={hintergrundOffen}
        conversation={conversation}
        onClose={() => setHintergrundOffen(false)}
      />
      <ChatInfoSheet
        open={infoOpen}
        conversation={conversation}
        onClose={() => setInfoOpen(false)}
        onHintergrund={() => {
          setInfoOpen(false);
          setHintergrundOffen(true);
        }}
      />
    </div>
  );
}
