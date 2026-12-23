import { describe, expect, it } from 'vitest';
import { browserErkennen, installWege } from './installWeg.js';

const ua = {
  samsung:
    'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0',
  chrome:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
  safari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
};

describe('Installieren je Browser', () => {
  it('erkennt Samsung Internet vor Chrome (es nennt beide)', () => {
    expect(browserErkennen(ua.samsung, false)).toBe('samsung');
    expect(browserErkennen(ua.firefox, false)).toBe('firefox-android');
    expect(browserErkennen(ua.chrome, false)).toBe('chromium');
    expect(browserErkennen(ua.edge, false)).toBe('chromium');
    expect(browserErkennen(ua.safari, true)).toBe('ios');
    expect(browserErkennen('Lynx', false)).toBe('sonstig');
  });

  it('jeder Weg nennt den Namen der Instanz, Samsung den Startbildschirm', () => {
    const wege = installWege('Orden');
    expect(wege.map((w) => w.browser)).toEqual(['samsung', 'firefox-android', 'ios', 'chromium']);
    const samsung = wege[0]!.schritte.join(' ');
    expect(samsung).toContain('Seite hinzufügen zu');
    expect(samsung).toContain('Startbildschirm');
    expect(samsung).toContain('Orden');
  });
});
