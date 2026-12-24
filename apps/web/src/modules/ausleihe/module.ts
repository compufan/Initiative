import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { InventarComposerSheet } from './InventarComposerSheet.js';
import { MeineAusleihenScreen } from './MeineAusleihenScreen.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Ausleihe und Inventar: Wer hat den Beamer, die Bierbänke, den Schlüssel?
 * Je Chat über „＋ → Ausleihe“ und die Chat-Info, „Meine Ausleihen“ unter
 * `/ausleihe` über alle Chats.
 */
export default defineWebModule({
  key: 'ausleihe',
  title: tr('Ausleihe'),
  description: tr('Inventar mit Ausleihe, Reservierung, Rückgabe und Erinnerung – je Chat.'),
  routes: [{ path: '/ausleihe', element: createElement(MeineAusleihenScreen) }],
  composerActions: [
    {
      key: 'ausleihe',
      label: tr('Ausleihe'),
      icon: '📦',
      order: 74,
      render: InventarComposerSheet,
    },
  ],
});
