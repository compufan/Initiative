import { tr } from '../../lib/sprache.js';

/**
 * Aus einem User-Agent einen Gerätenamen für die Geräteliste machen:
 * „Firefox auf Linux“, „Safari auf iPhone“.
 *
 * Bewusst grob: Es geht ums Wiedererkennen („das ist mein Laptop“), nicht um
 * Versionsnummern. Unbekanntes heisst „Unbekanntes Gerät“ – lieber das als ein
 * falscher Name.
 */
export function geraetName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  if (!ua.trim()) return tr('Unbekanntes Gerät');

  const plattform = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? tr('Android')
        : /Windows/.test(ua)
          ? tr('Windows')
          : /Mac OS X|Macintosh/.test(ua)
            ? tr('Mac')
            : /CrOS/.test(ua)
              ? tr('ChromeOS')
              : /Linux/.test(ua)
                ? tr('Linux')
                : null;

  // Reihenfolge zählt: Edge und Opera nennen sich auch „Chrome“, Chrome nennt
  // sich auch „Safari“.
  const browser = /Edg\//.test(ua)
    ? tr('Edge')
    : /OPR\/|Opera/.test(ua)
      ? tr('Opera')
      : /SamsungBrowser/.test(ua)
        ? tr('Samsung Internet')
        : /Firefox\/|FxiOS/.test(ua)
          ? tr('Firefox')
          : /Chrome\/|CriOS/.test(ua)
            ? tr('Chrome')
            : /Safari\//.test(ua)
              ? tr('Safari')
              : null;

  if (browser && plattform) return tr('{browser} auf {plattform}', { browser, plattform });
  if (browser) return browser;
  if (plattform) return plattform;
  return tr('Unbekanntes Gerät');
}

/** Ein passendes Zeichen zur Plattform. */
export function geraetZeichen(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  // Das Tablet zuerst: Safari auf dem iPad schreibt ebenfalls „Mobile/…“ in
  // seine Kennung und galt sonst als Telefon.
  if (/iPad|Tablet/.test(ua)) return '📲';
  if (/iPhone|Mobile/.test(ua)) return '📱';
  return '💻';
}
