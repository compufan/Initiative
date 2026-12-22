import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { DienstplanAnlegen } from './DienstplanFormular.js';
import { MeineDiensteScreen } from './MeineDiensteScreen.js';
import './styles.css';

/**
 * Dienstpläne im Wechsel: Putz-, Fahr- oder Thekendienst rotiert von selbst –
 * mit Pausen, Tauschen, Erinnerung und Karte im Chat. Anlegen über „+“ im
 * Chat, die Pläne stehen in der Chat-Info, die eigenen unter „Meine Dienste“
 * (über den Kalender).
 */
export default defineWebModule({
  key: 'dienste',
  title: 'Dienstpläne',
  description: 'Dienste im Wechsel mit Tauschen und Erinnerung – je Chat.',
  routes: [{ path: '/dienste', element: createElement(MeineDiensteScreen) }],
  composerActions: [
    { key: 'dienstplan', label: 'Dienstplan', icon: '🔁', order: 73, render: DienstplanAnlegen },
  ],
});
