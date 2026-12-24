import { tr } from '../../lib/sprache.js';

/**
 * Wie man die App in welchem Browser auf den Startbildschirm bekommt.
 *
 * Nur Chrome und Edge bieten einen Knopf an (`beforeinstallprompt`). Samsung
 * Internet, Firefox auf Android und Safari auf dem iPhone kennen nur ihren
 * eigenen Menüweg – den muss man ihnen sagen, sonst sucht man vergeblich.
 */
export type Browser = 'samsung' | 'firefox-android' | 'ios' | 'chromium' | 'sonstig';

export function browserErkennen(ua: string, ios: boolean): Browser {
  if (ios) return 'ios';
  if (/SamsungBrowser/i.test(ua)) return 'samsung';
  if (/Android/i.test(ua) && /Firefox|FxiOS/i.test(ua)) return 'firefox-android';
  if (/Chrome|Chromium|CriOS|Edg\//i.test(ua)) return 'chromium';
  return 'sonstig';
}

export interface Weg {
  browser: Browser;
  name: string;
  schritte: string[];
}

export function installWege(appName: string): Weg[] {
  return [
    {
      browser: 'samsung',
      name: tr('Samsung Internet'),
      schritte: [
        tr('Unten rechts auf das Menü tippen (☰ bzw. ⋮).'),
        tr('„Seite hinzufügen zu“ wählen, dann „Startbildschirm“.'),
        tr('Den Namen „{appName}“ lassen und „Hinzufügen“ bestätigen.', { appName }),
      ],
    },
    {
      browser: 'firefox-android',
      name: tr('Firefox (Android)'),
      schritte: [
        tr('Oben oder unten rechts auf ⋮ tippen.'),
        tr('„Installieren“ wählen (in älteren Fassungen „Zum Startbildschirm hinzufügen“).'),
        tr('„Hinzufügen“ bestätigen.'),
      ],
    },
    {
      browser: 'ios',
      name: tr('iPhone und iPad (Safari)'),
      schritte: [
        tr('Die Seite in Safari öffnen – andere Browser können das auf dem iPhone nicht.'),
        tr(
          'Unten in der Leiste auf das Teilen-Symbol tippen (das Quadrat mit dem Pfeil nach oben).',
        ),
        tr('„Zum Home-Bildschirm“ wählen.'),
        tr('Oben rechts „Hinzufügen“ bestätigen und „{appName}“ über das neue Symbol öffnen.', {
          appName,
        }),
      ],
    },
    {
      browser: 'chromium',
      name: tr('Chrome und Edge'),
      schritte: [
        tr('Auf dem Handy: ⋮ → „App installieren“ bzw. „Zum Startbildschirm hinzufügen“.'),
        tr(
          'Am Computer: das Installieren-Symbol rechts in der Adressleiste, oder im Menü „App installieren“ (Edge: … → Apps → „Diese Seite als App installieren“).',
        ),
      ],
    },
  ];
}
