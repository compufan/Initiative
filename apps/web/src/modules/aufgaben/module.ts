import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { AufgabeBubble } from './AufgabeBubble.js';
import { AufgabeComposerSheet } from './AufgabeComposerSheet.js';
import { MeineAufgabenScreen } from './MeineAufgabenScreen.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Aufgaben: wer macht was bis wann – als Karte im Chat, als Liste in der
 * Chat-Info, am Termin und unter „Meine Aufgaben“ (über den Kalender).
 */
export default defineWebModule({
  key: 'aufgaben',
  title: tr('Aufgaben'),
  description: tr('Aufgaben mit Zuständigkeit, Frist und Erinnerung – je Chat und am Termin.'),
  routes: [{ path: '/aufgaben', element: createElement(MeineAufgabenScreen) }],
  messageRenderers: { aufgabe: AufgabeBubble },
  composerActions: [
    { key: 'aufgabe', label: tr('Aufgabe'), icon: '☑️', order: 72, render: AufgabeComposerSheet },
  ],
});
