import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { SitzungAnlegenSheet } from './SitzungAnlegenSheet.js';
import { SitzungBubble } from './SitzungBubble.js';
import { SitzungScreen } from './SitzungScreen.js';
import { SitzungenScreen } from './SitzungenScreen.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Sitzungen: Tagesordnung vorab sammeln, in der Sitzung Beschlüsse mit
 * Abstimmungsergebnis festhalten, danach das Protokoll als Notiz und PDF in
 * den Chat stellen. Dazu die Beschlusssammlung je Chat.
 */
export default defineWebModule({
  key: 'sitzung',
  title: tr('Sitzungen'),
  description: tr('Tagesordnung, Beschlüsse und Protokoll für Versammlungen im Chat.'),
  routes: [
    { path: '/sitzung/:sitzungId', element: createElement(SitzungScreen) },
    { path: '/chats/:conversationId/sitzungen', element: createElement(SitzungenScreen) },
  ],
  messageRenderers: { sitzung: SitzungBubble },
  composerActions: [
    { key: 'sitzung', label: tr('Sitzung'), icon: '📋', order: 72, render: SitzungAnlegenSheet },
  ],
});
