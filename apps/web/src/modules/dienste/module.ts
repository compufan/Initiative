import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { DienstplanAnlegen } from './DienstplanFormular.js';
import { MeineDiensteScreen } from './MeineDiensteScreen.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Dienstpläne im Wechsel: Putz-, Fahr- oder Thekendienst rotiert von selbst –
 * mit Pausen, Tauschen, Erinnerung und Karte im Chat. Anlegen über „+“ im
 * Chat, die Pläne stehen in der Chat-Info, die eigenen unter „Meine Dienste“
 * (über den Kalender).
 */
export default defineWebModule({
  key: 'dienste',
  title: tr('Dienstpläne'),
  description: tr('Dienste im Wechsel mit Tauschen und Erinnerung – je Chat.'),
  routes: [{ path: '/dienste', element: createElement(MeineDiensteScreen) }],
  composerActions: [
    {
      key: 'dienstplan',
      label: tr('Dienstplan'),
      icon: '🔁',
      order: 73,
      render: DienstplanAnlegen,
    },
  ],
});
