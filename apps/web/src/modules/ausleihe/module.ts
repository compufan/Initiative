import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { InventarComposerSheet } from './InventarComposerSheet.js';
import { MeineAusleihenScreen } from './MeineAusleihenScreen.js';
import './styles.css';

/**
 * Ausleihe und Inventar: Wer hat den Beamer, die Bierbänke, den Schlüssel?
 * Je Chat über „＋ → Ausleihe“ und die Chat-Info, „Meine Ausleihen“ unter
 * `/ausleihe` über alle Chats.
 */
export default defineWebModule({
  key: 'ausleihe',
  title: 'Ausleihe',
  description: 'Inventar mit Ausleihe, Reservierung, Rückgabe und Erinnerung – je Chat.',
  routes: [{ path: '/ausleihe', element: createElement(MeineAusleihenScreen) }],
  composerActions: [
    { key: 'ausleihe', label: 'Ausleihe', icon: '📦', order: 74, render: InventarComposerSheet },
  ],
});
