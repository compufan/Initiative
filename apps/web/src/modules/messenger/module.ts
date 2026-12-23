import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { useChat } from '../../state/chat.js';
import { ChatListScreen } from './ChatListScreen.js';
import { ChatScreen } from './ChatScreen.js';
import { GespeichertScreen } from './GespeichertScreen.js';
import { ShareTargetScreen } from './ShareTargetScreen.js';
import { SystemBubble } from './SystemBubble.js';
import { TextBubble } from './TextBubble.js';
import { BeitrittScreen } from './BeitrittScreen.js';
import { MeldenAktion } from './MeldenAktion.js';
import { DateiOhneBesitzAktion, dateiOhneBesitzMoeglich } from './DateiOhneBesitzAktion.js';
import { reiterZahl } from './chatliste.js';
import { leerenVerdrahten } from './leeren.js';
import { KontaktBubble, KontaktTeilenAktion } from './Kontaktkarte.js';
import { StandortBubble, StandortTeilenAktion } from './Standort.js';
import { EinmalSendenAktion } from './EinmalSendenAktion.js';
import { BotsAktion } from '../bots/BotsAktion.js';
import './styles.css';
import './welle2.css';

/**
 * Messenger – the first feature module of Initiative.
 *
 * It owns the chat list, the chat view and the composer, and it contributes the
 * two message renderers every other module can rely on as a fallback.
 */
export default defineWebModule({
  key: 'messenger',
  title: 'Chats',
  description: 'Direktnachrichten, Gruppen und der gemeinsame Verlauf',
  nav: [
    {
      path: '/chats',
      label: 'Chats',
      icon: '💬',
      order: 10,
      // Ein als ungelesen markierter Chat zählt eins (siehe `reiterZahl`).
      useBadge: () => useChat((state) => reiterZahl(state.conversations)),
    },
  ],
  routes: [
    { path: '/chats', element: createElement(ChatListScreen) },
    { path: '/chats/:conversationId', element: createElement(ChatScreen) },
    // Gespeicherte Nachrichten über alle Chats (aus dem Chat-Menü und der Chatliste).
    { path: '/gespeichert', element: createElement(GespeichertScreen) },
    // Ziel des System-Teilen-Dialogs (share_target im Manifest).
    { path: '/teilen', element: createElement(ShareTargetScreen) },
    // Einladungslink einer Gruppe – Vorschau ohne Inhalt, dann beitreten.
    { path: '/join/:token', element: createElement(BeitrittScreen) },
  ],
  messageActions: [
    {
      key: 'melden',
      label: 'Melden',
      icon: '🚩',
      order: 90,
      // Eigene, gelöschte und Systemzeilen meldet man nicht.
      applies: (message) =>
        message.type !== 'system' && !message.deletedAt && message.senderId != null,
      render: MeldenAktion,
    },
    {
      key: 'datei-ohne-besitz',
      label: 'Datei eines gelöschten Kontos entfernen',
      icon: '🧹',
      order: 85,
      applies: dateiOhneBesitzMoeglich,
      render: DateiOhneBesitzAktion,
    },
  ],
  // Geleerte Chats auch im Gerät leeren – auf allen Geräten (siehe `leeren.ts`).
  init: leerenVerdrahten,
  messageRenderers: {
    text: TextBubble,
    system: SystemBubble,
    contact: KontaktBubble,
    location: StandortBubble,
  },
  composerActions: [
    { key: 'einmal', label: 'Einmal ansehen', icon: '①', order: 25, render: EinmalSendenAktion },
    { key: 'standort', label: 'Standort', icon: '📍', order: 45, render: StandortTeilenAktion },
    { key: 'kontakt', label: 'Kontakt', icon: '👤', order: 46, render: KontaktTeilenAktion },
    { key: 'bots', label: 'Bots', icon: '🤖', order: 95, render: BotsAktion },
  ],
});
