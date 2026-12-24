/**
 * Was „Fehler melden“ über das Gerät mitschickt.
 *
 * Alles hier ist technisch und ohne Inhalt: Stand von App und API, Browser,
 * Bildschirm, ob die App installiert ist, wie Push und Dienst-Arbeiter
 * stehen, die Seite und die letzten Browserfehler (entschärft, siehe
 * `fehlerProtokoll.ts`). Der Meldende sieht genau dieses Objekt, bevor er
 * absendet – deshalb ist es flach und mit deutschen Schlüsseln, die man ohne
 * Erklärung lesen kann.
 */
import { api } from '../../lib/api.js';
import { isIos, isStandalone, pushSupported } from '../../lib/push.js';
import { APP_VERSION, ladeAppStand } from '../profile/helpers.js';
import { letzteFehler, nurPfad, type ProtokollEintrag } from './fehlerProtokoll.js';
import { tr } from '../../lib/sprache.js';

export interface Diagnose {
  appVersion: string;
  appStand: string;
  apiStand: string;
  browser: string;
  bildschirm: string;
  pixeldichte: number;
  installiert: boolean;
  plattform: string;
  sprache: string;
  online: boolean;
  mitteilungen: string;
  dienstArbeiter: string;
  seite: string;
  zeit: string;
  fehler: ProtokollEintrag[];
}

function mitteilungen(): string {
  if (isIos() && !isStandalone()) return tr('nicht möglich (iPhone ohne installierte App)');
  if (!pushSupported()) return tr('nicht unterstützt');
  return Notification.permission;
}

async function dienstArbeiter(): Promise<string> {
  if (!('serviceWorker' in navigator)) return tr('nicht unterstützt');
  try {
    const anmeldung = await navigator.serviceWorker.getRegistration();
    if (!anmeldung) return tr('nicht angemeldet');
    const teile = [
      anmeldung.active
        ? tr('aktiv ({state})', { state: anmeldung.active.state })
        : tr('nicht aktiv'),
    ];
    if (anmeldung.waiting) teile.push(tr('neue Fassung wartet'));
    if (anmeldung.installing) teile.push(tr('neue Fassung lädt'));
    if (!navigator.serviceWorker.controller) teile.push(tr('steuert diese Seite nicht'));
    return teile.join(', ');
  } catch {
    return tr('unbekannt');
  }
}

function plattform(): string {
  const daten = (navigator as { userAgentData?: { platform?: string; mobile?: boolean } })
    .userAgentData;
  if (daten?.platform) return `${daten.platform}${daten.mobile ? tr(' (mobil)') : ''}`;
  return navigator.platform || tr('unbekannt');
}

/** Alles einsammeln. Scheitert eine Frage, steht „unbekannt“ da – nie ein Abbruch. */
export async function diagnoseSammeln(): Promise<Diagnose> {
  const [appStand, apiStand, arbeiter] = await Promise.all([
    ladeAppStand().catch(() => tr('unbekannt')),
    api
      .health()
      .then((wert) =>
        wert.version && wert.version !== 'unbekannt' ? wert.version : tr('unbekannt'),
      )
      .catch(() => tr('nicht erreichbar')),
    dienstArbeiter(),
  ]);
  return {
    appVersion: APP_VERSION,
    appStand,
    apiStand,
    browser: navigator.userAgent,
    bildschirm: tr('{innerWidth}×{innerHeight} (Gerät {width}×{height})', {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      width: window.screen?.width ?? '?',
      height: window.screen?.height ?? '?',
    }),
    pixeldichte: Math.round((window.devicePixelRatio || 1) * 100) / 100,
    installiert: isStandalone(),
    plattform: plattform(),
    sprache: navigator.language,
    online: navigator.onLine,
    mitteilungen: mitteilungen(),
    dienstArbeiter: arbeiter,
    seite: nurPfad(window.location.pathname),
    zeit: new Date().toISOString(),
    fehler: letzteFehler(),
  };
}

/** Lesbare Bezeichnungen für die Vorschau „Das wird gesendet“. */
export const DIAGNOSE_TEXT: Record<Exclude<keyof Diagnose, 'fehler'>, string> = {
  appVersion: tr('App-Version'),
  appStand: tr('App-Stand'),
  apiStand: 'API-Stand',
  browser: tr('Browser'),
  bildschirm: tr('Fenster'),
  pixeldichte: tr('Pixeldichte'),
  installiert: tr('Als App installiert'),
  plattform: tr('Betriebssystem'),
  sprache: tr('Sprache##einstellung'),
  online: tr('Online'),
  mitteilungen: tr('Mitteilungen'),
  dienstArbeiter: tr('Offline-Dienst'),
  seite: tr('Seite'),
  zeit: tr('Zeitpunkt'),
};

export function wertText(wert: unknown): string {
  if (wert === true) return 'ja';
  if (wert === false) return 'nein';
  return String(wert ?? '');
}
