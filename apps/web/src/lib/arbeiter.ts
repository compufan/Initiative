import { Workbox } from 'workbox-window';
import { appBasis } from './instanz.js';

/**
 * Der Service Worker dieser App – je Instanz ein eigener.
 *
 * Android zeigt eine Mitteilung im Namen der installierten App, deren Bereich
 * zum Bereich des SERVICE WORKERS passt (Chrome,
 * `NotificationPlatformBridge.getWebApkPackage(scopeUrl)`). Seit jede Instanz
 * als eigene App unter `/i/<slug>/` liegt, gehörte zum Arbeiter unter `/`
 * keine mehr: Chrome zeigte die Mitteilungen selbst – oder gar nicht, wenn
 * Chrome auf dem Gerät keine zeigen darf. Unter `/i/<slug>/` angemeldet passt
 * es wieder, und jede App hat ihr eigenes Push-Abo.
 *
 * Wer die App vor den Instanzen installiert hat (Bereich `/`), ist mit
 * gemeint: `/i/haupt/` liegt auch in deren Bereich.
 *
 * Der alte Arbeiter unter `/` bleibt: Über ihn startet die ältere App, und an
 * ihm hängen Abos von Instanzen, die hier noch nicht wieder geöffnet wurden.
 */
export function arbeiterBereich(): string {
  return `${appBasis()}/`;
}

function vonBereich(bereich: string): Promise<ServiceWorkerRegistration | null> {
  return navigator.serviceWorker
    .getRegistration(bereich)
    .then((r) => (r && new URL(r.scope).pathname === bereich ? r : null))
    .catch(() => null);
}

/** Der Arbeiter unter `/` – `null`, wenn es ihn nicht gibt oder es der eigene ist. */
export async function wurzelAnmeldung(): Promise<ServiceWorkerRegistration | null> {
  return arbeiterBereich() === '/' ? null : vonBereich('/');
}

/** Die Anmeldung dieser App, sobald sie läuft; `null` nach `fristMs`. */
export async function arbeiterAnmeldung(
  fristMs = 10_000,
): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const ende = Date.now() + fristMs;
  for (;;) {
    const anmeldung = await vonBereich(arbeiterBereich());
    if (anmeldung?.active) return anmeldung;
    if (Date.now() >= ende) return null;
    await new Promise((weiter) => setTimeout(weiter, 200));
  }
}

export interface ArbeiterMeldungen {
  neueFassung: () => void;
  offlineBereit: () => void;
  angemeldet: (anmeldung: ServiceWorkerRegistration) => void;
}

/** Anmelden – wie `virtual:pwa-register`, nur mit dem Bereich dieser Instanz. */
export function arbeiterAnmelden(meldungen: ArbeiterMeldungen): void {
  if (!('serviceWorker' in navigator)) return;
  const wb = new Workbox(import.meta.env.DEV ? '/dev-sw.js?dev-sw' : '/sw.js', {
    scope: arbeiterBereich(),
    type: import.meta.env.DEV ? 'module' : 'classic',
  });
  wb.addEventListener('waiting', () => meldungen.neueFassung());
  wb.addEventListener('installed', (ereignis) => {
    if (ereignis.isExternal) meldungen.neueFassung();
    else if (!ereignis.isUpdate) meldungen.offlineBereit();
  });
  wb.register({ immediate: true })
    .then((anmeldung) => {
      if (anmeldung) meldungen.angemeldet(anmeldung);
    })
    .catch(() => {});
}
