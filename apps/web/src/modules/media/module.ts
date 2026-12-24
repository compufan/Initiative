import { defineWebModule } from '../types.js';
import { AudioBubble } from './AudioBubble.js';
import { CameraSheet } from './CameraSheet.js';
import { FileBubble } from './FileBubble.js';
import { FileSheet } from './FileSheet.js';
import { GallerySheet } from './GallerySheet.js';
import { ImageBubble } from './ImageBubble.js';
import { RezeptBubble } from './RezeptBubble.js';
import { VideoBubble } from './VideoBubble.js';
import { VoiceSheet } from './VoiceSheet.js';
import { HaltenAufnahme } from './HaltenAufnahme.js';
import { VideoNachrichtSheet } from './VideoNachrichtSheet.js';
import './styles.css';
// Der Cast-Knopf sitzt in der Lightbox – also kommt sein Blatt mit ihr.
import '../fernseher/styles.css';
// „GIF aus Video" hängt an der Videoblase – also kommen seine Formen mit ihr.
import '../video/styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Media module – camera, gallery, voice messages and files.
 *
 * It owns no screen of its own: it only contributes the composer actions that
 * capture media and the chat bubbles that render them.
 */
export default defineWebModule({
  key: 'media',
  title: tr('Medien'),
  description: tr('Kamera, Fotos, Videos, Sprachnachrichten und Dateien im Chat.'),
  messageRenderers: {
    image: ImageBubble,
    rezept: RezeptBubble,
    video: VideoBubble,
    audio: AudioBubble,
    file: FileBubble,
  },
  composerActions: [
    { key: 'camera', label: tr('Kamera'), icon: '📷', order: 10, render: CameraSheet },
    { key: 'gallery', label: tr('Foto/Video'), icon: '🖼️', order: 20, render: GallerySheet },
    {
      key: 'voice',
      label: tr('Sprachnachricht'),
      icon: '🎤',
      order: 30,
      // Eigener Knopf in der Eingabezeile: gedrückt halten nimmt auf.
      pinned: true,
      knopf: HaltenAufnahme,
      render: VoiceSheet,
    },
    {
      key: 'videonachricht',
      label: tr('Videonachricht'),
      icon: '⭕',
      order: 35,
      render: VideoNachrichtSheet,
    },
    { key: 'file', label: tr('Datei'), icon: '📎', order: 40, render: FileSheet },
  ],
});
