import { createElement } from 'react';
import { nachladbar } from '../../components/Nachladen.js';
import { defineWebModule } from '../types.js';
import { DokumentAnlegenSheet } from './DokumentAnlegenSheet.js';
import { DokumentKarte } from './DokumentKarte.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

// Editor, Yjs und ProseMirror kommen erst mit dem Öffnen eines Dokuments.
const DokumentScreen = nachladbar(
  () => import('./DokumentScreen.js').then((m) => m.default),
  'bildschirm',
);

/**
 * Gemeinsam bearbeitete Dokumente: Karte im Chat, Vollbild-Editor, Verlauf.
 */
export default defineWebModule({
  key: 'dokumente',
  title: tr('Dokumente'),
  description: tr('Gemeinsam und gleichzeitig Texte schreiben – im Chat oder in einer Sammlung.'),
  routes: [{ path: '/dokument/:id', element: createElement(DokumentScreen) }],
  messageRenderers: { dokument: DokumentKarte },
  composerActions: [
    { key: 'dokument', label: tr('Dokument'), icon: '📝', order: 72, render: DokumentAnlegenSheet },
  ],
});
