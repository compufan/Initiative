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
      name: 'Samsung Internet',
      schritte: [
        'Unten rechts auf das Menü tippen (☰ bzw. ⋮).',
        '„Seite hinzufügen zu“ wählen, dann „Startbildschirm“.',
        `Den Namen „${appName}“ lassen und „Hinzufügen“ bestätigen.`,
      ],
    },
    {
      browser: 'firefox-android',
      name: 'Firefox (Android)',
      schritte: [
        'Oben oder unten rechts auf ⋮ tippen.',
        '„Installieren“ wählen (in älteren Fassungen „Zum Startbildschirm hinzufügen“).',
        '„Hinzufügen“ bestätigen.',
      ],
    },
    {
      browser: 'ios',
      name: 'iPhone und iPad (Safari)',
      schritte: [
        'Die Seite in Safari öffnen – andere Browser können das auf dem iPhone nicht.',
        'Unten in der Leiste auf das Teilen-Symbol tippen (das Quadrat mit dem Pfeil nach oben).',
        '„Zum Home-Bildschirm“ wählen.',
        `Oben rechts „Hinzufügen“ bestätigen und „${appName}“ über das neue Symbol öffnen.`,
      ],
    },
    {
      browser: 'chromium',
      name: 'Chrome und Edge',
      schritte: [
        'Auf dem Handy: ⋮ → „App installieren“ bzw. „Zum Startbildschirm hinzufügen“.',
        'Am Computer: das Installieren-Symbol rechts in der Adressleiste, oder im Menü „App installieren“ (Edge: … → Apps → „Diese Seite als App installieren“).',
      ],
    },
  ];
}
