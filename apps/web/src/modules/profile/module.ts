import { createElement } from 'react';
import { defineWebModule } from '../types.js';
import { ProfileScreen } from './ProfileScreen.js';
import { SettingsScreen } from './SettingsScreen.js';
import { AdminScreen } from './AdminScreen.js';
import { LizenzenScreen } from './LizenzenScreen.js';
import { DatenexportScreen } from './DatenexportScreen.js';
import { BotsAnleitungScreen } from '../bots/BotsAnleitung.js';
import { adoptAccountTheme } from './helpers.js';
import { gesichtFragenStarten, useGesichtFragen } from './gesichtFragen.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Profile & settings – the personal corner of the app.
 *
 * It owns the own account (picture, name, bio), the switches for look and
 * notifications, the home-screen installation, the calendar subscription and
 * the way out: password change, logout and the offline cache.
 */
export default defineWebModule({
  key: 'profile',
  title: tr('Profil'),
  description: tr('Profilbild, Anzeigename, Benachrichtigungen, Darstellung und Konto.'),
  nav: [
    {
      path: '/profil',
      label: tr('Profil'),
      icon: '👤',
      order: 90,
      useBadge: () => useGesichtFragen((s) => s.offen.length),
    },
  ],
  routes: [
    { path: '/profil', element: createElement(ProfileScreen) },
    { path: '/profil/einstellungen', element: createElement(SettingsScreen) },
    { path: '/profil/lizenzen', element: createElement(LizenzenScreen) },
    // Hilfe: die Bots-Anleitung (auch aus dem Bots-Blatt erreichbar).
    { path: '/hilfe/bots', element: createElement(BotsAnleitungScreen) },
    { path: '/verwaltung', element: createElement(AdminScreen) },
    // Ziel des Links aus der Mail „Dein Datenexport ist fertig“.
    { path: '/datenexport', element: createElement(DatenexportScreen) },
  ],
  init: () => {
    adoptAccountTheme();
    return gesichtFragenStarten();
  },
});
