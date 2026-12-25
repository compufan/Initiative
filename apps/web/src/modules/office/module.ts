import { createElement } from 'react';
import { nachladbar } from '../../components/Nachladen.js';
import { defineWebModule } from '../types.js';
import { OfficeAnlegenSheet } from './OfficeAnlegenSheet.js';
import { useOfficeSichtbar } from './office.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

const OfficeScreen = nachladbar(
  () => import('./OfficeScreen.js').then((m) => m.default),
  'bildschirm',
);

/** Word, Excel und PowerPoint in der App – allein oder gemeinsam. */
export default defineWebModule({
  key: 'office',
  title: tr('Office-Dateien'),
  description: tr('Word, Excel und PowerPoint in der App bearbeiten – auch gleichzeitig.'),
  routes: [{ path: '/office/:id', element: createElement(OfficeScreen) }],
  composerActions: [
    {
      key: 'office',
      label: tr('Office-Datei'),
      icon: '📘',
      order: 73,
      useSichtbar: useOfficeSichtbar,
      render: OfficeAnlegenSheet,
    },
  ],
});
