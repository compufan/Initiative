import { defineWebModule } from '../types.js';
import { MiniSpieler } from './MiniSpieler.js';
import { schliessen } from './spieler.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Globaler Spieler für Sprachnachrichten – spielt weiter, wenn man den Chat
 * verlässt, mit Mini-Leiste und Sperrbildschirm-Steuerung.
 */
export default defineWebModule({
  key: 'player',
  title: tr('Sprachnachrichten-Spieler'),
  description: tr('Sprachnachrichten im Hintergrund weiterhören.'),
  overlay: MiniSpieler,
  // Beim Abmelden darf nichts weiterspielen.
  init: () => () => schliessen(),
});
