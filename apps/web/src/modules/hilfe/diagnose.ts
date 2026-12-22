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
  if (isIos() && !isStandalone()) return 'nicht möglich (iPhone ohne installierte App)';
  if (!pushSupported()) return 'nicht unterstützt';
  return Notification.permission;
}

async function dienstArbeiter(): Promise<string> {
  if (!('serviceWorker' in navigator)) return 'nicht unterstützt';
  try {
    const anmeldung = await navigator.serviceWorker.getRegistration();
    if (!anmeldung) return 'nicht angemeldet';
    const teile = [anmeldung.active ? `aktiv (${anmeldung.active.state})` : 'nicht aktiv'];
    if (anmeldung.waiting) teile.push('neue Fassung wartet');
    if (anmeldung.installing) teile.push('neue Fassung lädt');
    if (!navigator.serviceWorker.controller) teile.push('steuert diese Seite nicht');
    return teile.join(', ');
  } catch {
    return 'unbekannt';
  }
}

function plattform(): string {
  const daten = (navigator as { userAgentData?: { platform?: string; mobile?: boolean } })
    .userAgentData;
  if (daten?.platform) return `${daten.platform}${daten.mobile ? ' (mobil)' : ''}`;
  return navigator.platform || 'unbekannt';
}

/** Alles einsammeln. Scheitert eine Frage, steht „unbekannt“ da – nie ein Abbruch. */
export async function diagnoseSammeln(): Promise<Diagnose> {
  const [appStand, apiStand, arbeiter] = await Promise.all([
    ladeAppStand().catch(() => 'unbekannt'),
    api
      .health()
      .then((wert) => wert.version ?? 'unbekannt')
      .catch(() => 'nicht erreichbar'),
    dienstArbeiter(),
  ]);
  return {
    appVersion: APP_VERSION,
    appStand,
    apiStand,
    browser: navigator.userAgent,
    bildschirm: `${window.innerWidth}×${window.innerHeight} (Gerät ${window.screen?.width ?? '?'}×${window.screen?.height ?? '?'})`,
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
  appVersion: 'App-Version',
  appStand: 'App-Stand',
  apiStand: 'API-Stand',
  browser: 'Browser',
  bildschirm: 'Fenster',
  pixeldichte: 'Pixeldichte',
  installiert: 'Als App installiert',
  plattform: 'Betriebssystem',
  sprache: 'Sprache',
  online: 'Online',
  mitteilungen: 'Mitteilungen',
  dienstArbeiter: 'Offline-Dienst',
  seite: 'Seite',
  zeit: 'Zeitpunkt',
};

export function wertText(wert: unknown): string {
  if (wert === true) return 'ja';
  if (wert === false) return 'nein';
  return String(wert ?? '');
}
