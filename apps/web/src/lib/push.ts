import { ApiError, api } from './api.js';
import { arbeiterAnmeldung, wurzelAnmeldung } from './arbeiter.js';
import { appName, imSpeicher, zuBesuchAus } from './instanz.js';
import { tr } from './sprache.js';

/**
 * Web Push registration.
 *
 * Android/Chrome/Firefox can subscribe from the browser; on iOS the PWA has to
 * be installed to the home screen first (iOS 16.4+), which the UI explains.
 */

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** iOS only exposes the Push API inside an installed (standalone) PWA. */
export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as { standalone?: boolean }).standalone === true
  );
}

export function isIos(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function urlBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalised = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(normalised);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export type PushStatus = 'unsupported' | 'needs-install' | 'denied' | 'granted' | 'default';

export function pushStatus(): PushStatus {
  /*
   * iOS zuerst: Ausserhalb der installierten App gibt es dort kein Push, ganz
   * gleich, welche Teile der Schnittstelle Safari im Tab schon zeigt. Vorher
   * wurde das nur geprüft, wenn `pushSupported()` falsch war – zeigte ein
   * neueres Safari im Tab `Notification` und `PushManager`, landete man im
   * Erlaubnis-Dialog, der dort nie „granted“ liefert.
   */
  if (isIos() && !isStandalone()) return 'needs-install';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'granted') return 'granted';
  return 'default';
}

/** Warum das Einschalten nicht geklappt hat – je Ursache eine Meldung. */
export type PushGrund =
  | 'nicht-unterstuetzt'
  | 'ios-installieren'
  | 'blockiert'
  | 'nicht-erlaubt'
  | 'server-ohne-schluessel'
  | 'server-nicht-erreichbar'
  | 'kein-service-worker'
  | 'abo-fehlgeschlagen'
  | 'server-lehnt-ab';

export type PushErgebnis = { ok: true } | { ok: false; grund: PushGrund; detail?: string };

/** Die Meldung an die Person – ehrlich, je Ursache, ohne zu raten. */
export function pushMeldung(ergebnis: Extract<PushErgebnis, { ok: false }>): string {
  const detail = ergebnis.detail ? ` (${ergebnis.detail})` : '';
  switch (ergebnis.grund) {
    case 'nicht-unterstuetzt':
      return tr('Dieser Browser kann keine Benachrichtigungen empfangen');
    case 'ios-installieren':
      return tr(
        'Auf dem iPhone gehen Benachrichtigungen nur in der installierten App (Zum Home-Bildschirm)',
      );
    case 'blockiert':
      return tr(
        'Benachrichtigungen sind für {appName} blockiert – in den Einstellungen des Geräts erlauben',
        { appName: appName() },
      );
    case 'nicht-erlaubt':
      return tr('Benachrichtigungen wurden nicht erlaubt');
    case 'server-ohne-schluessel':
      return tr('Dieser Server verschickt gerade keine Benachrichtigungen');
    case 'server-nicht-erreichbar':
      return tr('Server nicht erreichbar – bitte gleich noch einmal versuchen{detail}', { detail });
    case 'kein-service-worker':
      return tr(
        'Die App ist noch nicht fertig eingerichtet – Seite neu laden und noch einmal versuchen',
      );
    case 'abo-fehlgeschlagen':
      return tr('Das Gerät konnte kein Push-Abo anlegen{detail}', { detail });
    case 'server-lehnt-ab':
      return tr('Der Server hat das Push-Abo abgelehnt{detail}', { detail });
  }
}

/**
 * Fragt nach der Erlaubnis – in beiden Formen, die Browser kennen.
 *
 * Älteres Safari kennt nur den Rückruf und gibt kein Versprechen zurück.
 */
function erlaubnisAnfragen(): Promise<NotificationPermission> {
  if (Notification.permission !== 'default') return Promise.resolve(Notification.permission);
  return new Promise((fertig) => {
    const ergebnis = Notification.requestPermission(fertig);
    if (ergebnis && typeof ergebnis.then === 'function') {
      ergebnis.then(fertig, () => fertig(Notification.permission));
    }
  });
}

/** Wie lange höchstens auf den Service Worker gewartet wird. */
const SW_FRIST_MS = 10_000;

/**
 * Push auf diesem Gerät einschalten.
 *
 * **Die Reihenfolge ist der Kern.** Hier stand zuerst `await
 * api.push.publicKey()` und DANACH `Notification.requestPermission()`. Safari
 * (iOS, auch installiert) erlaubt die Abfrage aber nur unmittelbar aus einer
 * Geste der Person; nach dem Netzweg war die Geste verbraucht, und Safari
 * antwortete ohne Dialog mit „denied“ oder „default“ – auf dem Gerät hiess es
 * dann „Benachrichtigungen wurden nicht erlaubt“, obwohl niemand gefragt
 * wurde. Jetzt wird die Erlaubnis SYNCHRON im ersten Schritt angefragt, der
 * Schlüssel gleichzeitig geholt.
 *
 * Statt `true/false` gibt es einen Grund zurück: Vorher riet die Oberfläche
 * aus `pushStatus()`, und jeder Fehler nach erteilter Erlaubnis hiess
 * „Dieser Server verschickt gerade keine Benachrichtigungen“.
 */
export function enablePush(): Promise<PushErgebnis> {
  if (isIos() && !isStandalone()) {
    return Promise.resolve({ ok: false, grund: 'ios-installieren' });
  }
  if (!pushSupported()) return Promise.resolve({ ok: false, grund: 'nicht-unterstuetzt' });
  if (Notification.permission === 'denied') {
    return Promise.resolve({ ok: false, grund: 'blockiert' });
  }

  // Beides sofort, im selben Takt wie der Klick – siehe oben.
  const erlaubnis = erlaubnisAnfragen();
  const schluessel = api.push.publicKey().then(
    (antwort) => antwort,
    (error: unknown) => error,
  );
  return pushFortsetzen(erlaubnis, schluessel);
}

async function pushFortsetzen(
  erlaubnis: Promise<NotificationPermission>,
  schluessel: Promise<unknown>,
): Promise<PushErgebnis> {
  const permission = await erlaubnis;
  if (permission === 'denied') return { ok: false, grund: 'blockiert' };
  if (permission !== 'granted') return { ok: false, grund: 'nicht-erlaubt' };

  const antwort = await schluessel;
  if (antwort instanceof Error || !antwort || typeof antwort !== 'object') {
    return {
      ok: false,
      grund: 'server-nicht-erreichbar',
      detail: antwort instanceof Error ? antwort.message : undefined,
    };
  }
  const { publicKey, enabled } = antwort as { publicKey: string | null; enabled: boolean };
  if (!enabled || !publicKey) return { ok: false, grund: 'server-ohne-schluessel' };

  const registration = await arbeiterAnmeldung(SW_FRIST_MS);
  if (!registration) return { ok: false, grund: 'kein-service-worker' };
  const ergebnis = await aboMelden(registration.pushManager, publicKey);
  if (ergebnis.ok) {
    wunschMerken('an');
    await altesAboLoesen();
  }
  return ergebnis;
}

/** Ist dieses Browser-Abo an genau diesen Server-Schlüssel gebunden? */
function gleicherSchluessel(subscription: PushSubscription, erwartet: Uint8Array): boolean {
  const vorhanden = subscription.options?.applicationServerKey;
  // Ohne Angabe (manche Browser liefern `null`) lässt sich nichts vergleichen –
  // dann gilt das Abo als passend, wie bisher.
  if (!vorhanden) return true;
  const bytes = new Uint8Array(vorhanden);
  return bytes.length === erwartet.length && bytes.every((byte, index) => byte === erwartet[index]);
}

function fehlerText(error: unknown): string {
  if (error instanceof Error)
    return error.name && error.name !== 'Error' ? error.name : error.message;
  return String(error);
}

/**
 * Das Abo dieses Browsers anlegen (oder das passende wiederverwenden) und
 * beim Server anmelden.
 *
 * - Gehört das vorhandene Abo zu einem ANDEREN Server-Schlüssel (der Schlüssel
 *   wurde getauscht, oder der Server hat sich selbst eines erzeugt), nimmt der
 *   Push-Dienst nichts mehr an, was mit dem neuen signiert ist. Es wird gelöst
 *   und neu angelegt – sonst wäre das Gerät angemeldet und trotzdem stumm.
 * - Antwortet der Server mit 409, gehört die Adresse schon einem anderen
 *   Konto (etwa weil sich auf diesem Gerät jemand angemeldet hat, ohne dass
 *   das vorige Konto sauber abgemeldet wurde). Der Server hängt ein fremdes
 *   Abo nicht um (sonst ließe es sich kapern). Also wird das Browser-Abo
 *   gelöst und ein neues mit neuer Adresse angelegt – einmal, nicht in einer
 *   Schleife.
 */
export async function aboMelden(
  pushManager: PushManager,
  publicKey: string,
  zweiterVersuch = false,
): Promise<PushErgebnis> {
  const schluessel = urlBase64ToBytes(publicKey);
  let subscription: PushSubscription;
  try {
    let vorhanden = await pushManager.getSubscription();
    if (vorhanden && !gleicherSchluessel(vorhanden, schluessel)) {
      await vorhanden.unsubscribe().catch(() => false);
      vorhanden = null;
    }
    subscription =
      vorhanden ??
      (await pushManager.subscribe({
        // Pflicht für Chrome und Safari: Jede Mitteilung wird angezeigt.
        userVisibleOnly: true,
        applicationServerKey: schluessel,
      }));
  } catch (error) {
    return { ok: false, grund: 'abo-fehlgeschlagen', detail: fehlerText(error) };
  }

  const json = subscription.toJSON() as {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    return { ok: false, grund: 'abo-fehlgeschlagen', detail: tr('Abo ohne Schlüssel') };
  }

  try {
    await api.push.subscribe({
      endpoint: json.endpoint,
      keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    });
  } catch (error) {
    if (!zweiterVersuch && error instanceof ApiError && error.status === 409) {
      await subscription.unsubscribe().catch(() => false);
      return aboMelden(pushManager, publicKey, true);
    }
    if (error instanceof ApiError && error.isOffline) {
      return { ok: false, grund: 'server-nicht-erreichbar' };
    }
    return {
      ok: false,
      grund: 'server-lehnt-ab',
      detail: error instanceof Error ? error.message : undefined,
    };
  }
  return { ok: true };
}

/*
 * Was für diese Instanz auf diesem Gerät gewollt ist. Das Abo selbst sagt es
 * nicht: Wird eine App deinstalliert, nimmt der Browser die Abos mit – auch
 * die der anderen Instanzen –, und niemand hat sie abgeschaltet.
 */
const WUNSCH = () => imSpeicher('initiative.push');

export function pushWunsch(): 'an' | 'aus' | null {
  try {
    const wert = localStorage.getItem(WUNSCH());
    return wert === 'an' || wert === 'aus' ? wert : null;
  } catch {
    return null;
  }
}

export function wunschMerken(wert: 'an' | 'aus'): void {
  try {
    localStorage.setItem(WUNSCH(), wert);
  } catch {
    /* privater Modus */
  }
}

/** Das Abo am Arbeiter unter `/`, aus der Zeit vor `lib/arbeiter.ts`. */
async function altesAbo(): Promise<PushSubscription | null> {
  return (await (await wurzelAnmeldung())?.pushManager.getSubscription()) ?? null;
}

/**
 * Diese Instanz hat ihr eigenes Abo: das alte beim Server abmelden, sonst
 * käme alles doppelt. Im Browser bleibt es – andere Instanzen nutzen es
 * womöglich noch.
 */
async function altesAboLoesen(): Promise<void> {
  const alt = await altesAbo().catch(() => null);
  if (alt) await api.push.unsubscribe(alt.endpoint).catch(() => {});
}

/** Hat diese App auf diesem Gerät ein Push-Abo? */
export async function aboVorhanden(): Promise<boolean> {
  if (!pushSupported() || (isIos() && !isStandalone())) return false;
  try {
    const registration = await arbeiterAnmeldung(SW_FRIST_MS);
    if (await registration?.pushManager.getSubscription()) return true;
    return pushWunsch() !== 'aus' && (await altesAbo()) !== null;
  } catch {
    return false;
  }
}

export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  wunschMerken('aus');
  await altesAboLoesen();
  const registration = await arbeiterAnmeldung(SW_FRIST_MS);
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await api.push.unsubscribe(subscription.endpoint).catch(() => {});
  await subscription.unsubscribe().catch(() => {});
}

/** Beim Abmelden: alle Abos dieses Browsers lösen – die Anmeldung gilt für alle Instanzen. */
export async function pushAbmelden(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  for (const registration of await navigator.serviceWorker.getRegistrations()) {
    const abo = await registration.pushManager?.getSubscription();
    if (!abo) continue;
    // Erst beim Server (dafür braucht es den noch gültigen Token), dann beim
    // Browser. Abos anderer Instanzen kennt dieser Server-Teil nicht; sie
    // sterben mit dem Browser-Abo und fallen beim nächsten Senden weg.
    await api.push.unsubscribe(abo.endpoint).catch(() => {});
    await abo.unsubscribe().catch(() => {});
  }
  try {
    localStorage.removeItem(WUNSCH());
  } catch {
    /* privater Modus */
  }
}

/**
 * Bringt das Abo dieses Geräts still in Ordnung – beim Start der App und wenn
 * der Service Worker meldet, dass der Browser es ausgetauscht hat
 * (`pushsubscriptionchange`): an den Arbeiter dieser Instanz umziehen, nach
 * einem Verlust neu anlegen, beim Server auffrischen.
 *
 * Nur wenn die Erlaubnis steht; gefragt wird hier nie.
 */
export async function aboAuffrischen(): Promise<PushErgebnis | null> {
  if (pushStatus() !== 'granted') return null;
  // Nur zu Besuch: Diese Instanz meldet ihre eigene App an. Sonst käme jede
  // ihrer Mitteilungen doppelt.
  if (zuBesuchAus()) return null;
  const wunsch = pushWunsch();
  if (wunsch === 'aus') return null;
  try {
    const registration = await arbeiterAnmeldung();
    if (!registration) return null;
    const alt = await altesAbo();
    const eigenes = await registration.pushManager.getSubscription();
    // Nie eingeschaltet: dann bleibt es so (`PushHinweis` fragt).
    if (!eigenes && !alt && wunsch !== 'an') return null;
    const { publicKey, enabled } = await api.push.publicKey();
    if (!enabled || !publicKey) return null;
    const ergebnis = await aboMelden(registration.pushManager, publicKey);
    if (ergebnis.ok) {
      wunschMerken('an');
      await altesAboLoesen();
      return ergebnis;
    }
    // Lieber über den alten Weg als gar nicht.
    const wurzel = alt && (await wurzelAnmeldung());
    return wurzel ? await aboMelden(wurzel.pushManager, publicKey) : ergebnis;
  } catch {
    return null;
  }
}
