import { defineWebModule } from '../types.js';
import { MitschriftFenster } from './Fenster.js';
import { verdrahten } from './mitschrift.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Live-Untertitel, ihre Übersetzung und das Protokoll eines Anrufs. Knopf und
 * Untertitel sitzen in den beiden Anruf-Oberflächen (`Untertitel.tsx`), die
 * Fragen und der Entwurf liegen über der ganzen App – auch wenn der Anruf
 * verkleinert oder schon vorbei ist.
 */
export default defineWebModule({
  key: 'mitschrift',
  title: tr('Untertitel und Protokoll'),
  description: tr('Live-Untertitel und Protokoll in Anrufen, nur mit Zustimmung.'),
  overlay: MitschriftFenster,
  init: () => verdrahten(),
});
