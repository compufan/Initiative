import { api } from './api.js';
import { aktiveInstanz, appName, imSpeicher } from './instanz.js';

/**
 * Die Klingel-App für Android (`apps/klingel`): eine kleine eigene App, die
 * bei Anrufen klingelt, wenn diese hier geschlossen ist. Der Server weiß, ob
 * dieses Gerät gekoppelt ist; hier steht nur eine Abschrift, damit der
 * Klingelton der Web-App nicht danebenspielt.
 */
const SCHLUESSEL = 'initiative.klingelApp';

export function klingelAppGekoppelt(): boolean {
  try {
    return localStorage.getItem(imSpeicher(SCHLUESSEL)) === '1';
  } catch {
    return false;
  }
}

export async function klingelAppPruefen(): Promise<boolean> {
  const { gekoppelt } = await api.klingel.stand();
  try {
    if (gekoppelt) localStorage.setItem(imSpeicher(SCHLUESSEL), '1');
    else localStorage.removeItem(imSpeicher(SCHLUESSEL));
  } catch {
    /* privater Modus: dann klingelt eben beides */
  }
  return gekoppelt;
}

/** Diese Adresse öffnet die Klingel-App und fragt dort nach dem Koppeln. */
export function koppelAdresse(code: string, vapid: string, server = location.origin): string {
  const daten = new URLSearchParams({
    server,
    instanz: aktiveInstanz() ?? '',
    titel: appName(),
    code,
    vapid,
  });
  // `+` liest Android nicht als Leerzeichen.
  return `initiativeklingel://koppeln?${daten.toString().replace(/\+/g, '%20')}`;
}
