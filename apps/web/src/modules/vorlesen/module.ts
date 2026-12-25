import { defineWebModule } from '../types.js';
import { stoppen } from '../../lib/vorlesen/vorlesen.js';
import { tr } from '../../lib/sprache.js';
import { VorleseHost } from './VorleseHost.js';

/** Vorlesen auf dem Gerät (Piper): Leiste oben und das Blatt für fehlende Stimmen. */
export default defineWebModule({
  key: 'vorlesen',
  title: tr('Vorlesen'),
  description: tr('Nachrichten und Seiten vorlesen lassen.'),
  overlay: VorleseHost,
  init: () => () => stoppen(),
});
