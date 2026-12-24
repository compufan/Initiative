import { defineWebModule } from '../types.js';
import { GifBubble } from './GifBubble.js';
import { GifKnopf } from './GifKnopf.js';
import { GifSheet } from './GifSheet.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * GIFs über GIPHY: Auswahl in der Eingabezeile, Blase im Verlauf.
 *
 * Suche und Medien laufen direkt zwischen Gerät und GIPHY – so verlangen es
 * GIPHYs Bedingungen (siehe `giphy.ts` und `modules/gifs.rs` im Server).
 */
export default defineWebModule({
  key: 'gifs',
  title: 'GIFs',
  description: tr('GIFs über GIPHY suchen und senden.'),
  messageRenderers: { gif: GifBubble },
  composerActions: [
    {
      key: 'gif',
      label: 'GIF',
      icon: '🎞️',
      // Gleich neben dem Sticker-Knopf (50).
      order: 51,
      pinned: true,
      knopf: GifKnopf,
      render: GifSheet,
    },
  ],
});
