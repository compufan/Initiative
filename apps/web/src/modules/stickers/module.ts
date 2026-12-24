import { createElement } from 'react';
import { nachladbar } from '../../components/Nachladen.js';
import { defineWebModule } from '../types.js';
import { StickerBubble } from './StickerBubble.js';

// Die Bibliothek erreicht man nur über Profil oder Tastatur – sie muss nicht
// beim Start im Bündel liegen.
const StickerLibraryScreen = nachladbar(
  () => import('./StickerLibraryScreen.js').then((m) => m.StickerLibraryScreen),
  'bildschirm',
);
import { StickerPickerSheet } from './StickerPickerSheet.js';
import { SaveStickerSheet } from './SaveStickerSheet.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Sticker module – the keyboard in the composer, the studio for own stickers
 * and the library at `/sticker`. It has no navigation entry: stickers are
 * reached from a chat or from the profile screen.
 */
export default defineWebModule({
  key: 'stickers',
  title: tr('Sticker'),
  description: tr('Sticker senden, eigene Sticker erstellen und Pakete verwalten.'),
  routes: [{ path: '/sticker', element: createElement(StickerLibraryScreen) }],
  messageRenderers: { sticker: StickerBubble },
  messageActions: [
    {
      key: 'sticker-speichern',
      label: tr('Sticker aufs Handy'),
      icon: '⬇',
      order: 40,
      // Auch bei fremden Stickern: Ein Bild behalten zu duerfen, das einem
      // geschickt wurde, ist keine Frage der Rechte am Paket.
      applies: (message) => Boolean(message.sticker) && !message.deletedAt,
      render: SaveStickerSheet,
    },
  ],
  composerActions: [
    {
      key: 'sticker',
      label: tr('Sticker'),
      icon: '🌟',
      order: 50,
      // Eigener Knopf in der Eingabezeile – siehe `pinned` in ../types.ts.
      pinned: true,
      render: StickerPickerSheet,
    },
  ],
});
