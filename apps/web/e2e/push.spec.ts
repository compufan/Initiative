import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

// Die Headless-Shell meldet `Notification.permission` immer als „denied“, auch
// mit erteiltem Recht – deshalb hier das volle Chromium (neuer Headless-Modus).
test.use({ channel: 'chromium' });

/**
 * Benachrichtigungen und Rückkehr aus dem Hintergrund – gegen einen Server
 * OHNE VAPID-Schlüssel in der Umgebung.
 *
 * Gemeldet von echten Geräten:
 * 1. Nach erteilter Erlaubnis hiess es „Benachrichtigungen wurden nicht
 *    erlaubt“ oder „Dieser Server verschickt gerade keine Benachrichtigungen“.
 *    Ein Server ohne Schlüssel hatte Push schlicht aus; jetzt legt er sich
 *    beim ersten Start selbst ein Paar an.
 * 2. Auf dem iPhone zeigte die Chatliste nach der Rückkehr in die App nicht,
 *    dass jemand geantwortet hatte: Die Leitung stirbt beim Einfrieren ohne
 *    `close`, und nichts holte nach.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${prefix}${suffix}`,
      password: 'passwort123',
      displayName: `${prefix.toUpperCase()} ${suffix}`,
    },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

async function anmelden(page: Page, sitzung: Sitzung, wurzel: string) {
  await page.goto(wurzel);
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 20_000 });
}

/**
 * Ein Push-Dienst zum Anfassen.
 *
 * Chromium ohne Google-Dienste hat keinen Push-Dienst: `subscribe` scheitert
 * dort IMMER (`AbortError`). Der erste Test zeigt, dass die App das jetzt
 * ehrlich sagt. Für den Weg bis „an“ ersetzt dieses Skript nur den letzten
 * Schritt – das Abo beim Dienst – durch eines mit echten Schlüsseln (P-256 per
 * WebCrypto, 16 Byte auth) und einer FCM-Adresse; alles davor (Erlaubnis,
 * Schlüssel vom Server, Service Worker) und danach (Anmelden, Prüfung der
 * Schlüssel und der Adresse auf dem Server) ist echt.
 */
function pushDienstNachbauen() {
  const b64 = (bytes: ArrayBuffer) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const abos = new WeakMap<PushManager, PushSubscription>();
  PushManager.prototype.getSubscription = async function (this: PushManager) {
    return abos.get(this) ?? null;
  };
  PushManager.prototype.subscribe = async function (
    this: PushManager,
    optionen?: PushSubscriptionOptionsInit,
  ) {
    const paar = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ]);
    const p256dh = b64(await crypto.subtle.exportKey('raw', paar.publicKey));
    const auth = b64(crypto.getRandomValues(new Uint8Array(16)).buffer);
    const schluessel = optionen?.applicationServerKey as Uint8Array;
    const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${crypto.randomUUID()}`;
    const abo = {
      endpoint,
      expirationTime: null,
      options: {
        userVisibleOnly: optionen?.userVisibleOnly,
        applicationServerKey: new Uint8Array(schluessel).buffer,
      },
      toJSON: () => ({ endpoint, keys: { p256dh, auth } }),
      unsubscribe: async () => {
        abos.delete(this);
        return true;
      },
      getKey: () => null,
    };
    abos.set(this, abo as unknown as PushSubscription);
    return abo as unknown as PushSubscription;
  };
}

test('ohne Push-Dienst sagt die App ehrlich, woran es liegt', async ({ browser, baseURL }) => {
  const http = await request.newContext();
  const wurzel = baseURL ?? 'http://localhost:5173';
  const context = await browser.newContext();
  await context.grantPermissions(['notifications'], { origin: new URL(wurzel).origin });
  const page = await context.newPage();
  await anmelden(page, await registrieren(http, 'psn'), wurzel);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.goto(`${wurzel}/profil/einstellungen`);
  const schalter = page.getByRole('switch', { name: /Push-Benachrichtigungen/ });
  await expect(schalter).toBeEnabled({ timeout: 15_000 });
  await schalter.click();
  // Früher: „Dieser Server verschickt gerade keine Benachrichtigungen“.
  await expect(page.getByText(/Das Gerät konnte kein Push-Abo anlegen/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText('Dieser Server verschickt gerade keine')).toHaveCount(0);
  await context.close();
});

test('Push einschalten mit erteilter Erlaubnis und selbst erzeugtem Schlüssel', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const schluessel = await (await http.get(`${API}/push/public-key`)).json();
  // Ohne VAPID_* in der Umgebung: an, mit einem P-256-Punkt (65 Byte).
  expect(schluessel.enabled).toBe(true);
  expect(schluessel.publicKey).toHaveLength(87);

  const wurzel = baseURL ?? 'http://localhost:5173';
  const context = await browser.newContext();
  await context.grantPermissions(['notifications'], { origin: new URL(wurzel).origin });
  await context.addInitScript(pushDienstNachbauen);
  const page = await context.newPage();
  const ida = await registrieren(http, 'psh');
  await anmelden(page, ida, wurzel);

  // Der Service Worker muss stehen, sonst gibt es keinen PushManager.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));

  await page.goto(`${wurzel}/profil/einstellungen`);
  const schalter = page.getByRole('switch', { name: /Push-Benachrichtigungen/ });
  await expect(schalter).toBeEnabled({ timeout: 15_000 });
  await schalter.click();

  await expect(page.getByText('Benachrichtigungen sind an')).toBeVisible({ timeout: 20_000 });
  await expect(schalter).toHaveAttribute('aria-checked', 'true');

  // Das Abo im Browser ist an GENAU den Schlüssel des Servers gebunden.
  const gebunden = await page.evaluate(async () => {
    const alle = await navigator.serviceWorker.getRegistrations();
    const abos = await Promise.all(alle.map((r) => r.pushManager.getSubscription()));
    const abo = abos.find((eines) => eines !== null);
    const roh = abo?.options.applicationServerKey;
    if (!roh) return null;
    return btoa(String.fromCharCode(...new Uint8Array(roh)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  });
  expect(gebunden).toBe(schluessel.publicKey);

  // Der Server hat das Abo angenommen: Der Testversand findet ein Gerät
  // (ob FCM die erfundene Adresse annimmt, ist hier ohne Belang – gezählt
  // wird nur, was zugestellt wurde; es darf also 0 sein, aber kein Fehler).
  const test = await http.post(`${API}/push/test`, {
    headers: { authorization: `Bearer ${ida.accessToken}` },
  });
  expect(test.ok()).toBeTruthy();
  await context.close();
});

/**
 * Gemeldet: Seit dem Neuinstallieren kamen keine Mitteilungen mehr. Android
 * ordnet sie über den Bereich des Service Workers einer App zu – der lag für
 * alle Instanzen unter `/`, die Apps unter `/i/<slug>/`.
 *
 * Wer NICHT neu installiert hat, bringt den Arbeiter unter `/` samt Abo mit:
 * Er zieht um, ohne etwas zu tun und ohne doppelte Mitteilungen.
 */
test('Umzug: vom Abo unter / zu dem der Instanz, genau eines bleibt', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  // Ohne Instanzen verlässt die App `/i/<slug>/` und lädt dafür neu.
  const instanz = await (await http.get(`${API}/instanz`)).json().catch(() => ({}));
  test.skip(!instanz.an, 'API ohne INSTANZEN=an');
  const wurzel = baseURL ?? 'http://localhost:5173';
  const context = await browser.newContext();
  await context.grantPermissions(['notifications'], { origin: new URL(wurzel).origin });
  await context.addInitScript(pushDienstNachbauen);
  const page = await context.newPage();
  await anmelden(page, await registrieren(http, 'psu'), wurzel);
  await page.goto(`${wurzel}/i/haupt/chats`);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));

  const wege: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /\/push\/subs/.test(r.url())) {
      const koerper = (r.postDataJSON() ?? {}) as { endpoint?: string };
      wege.push(`${r.method()} ${koerper.endpoint ?? r.url()}`);
    }
  });
  const stand = await page.evaluate(async () => {
    const eigene = await navigator.serviceWorker.ready;
    // Der Zustand einer älteren Installation: Arbeiter und Abo unter `/`.
    const alt = await navigator.serviceWorker.register(eigene.active!.scriptURL, {
      scope: '/',
      type: 'module',
    });
    while (!alt.active) await new Promise((f) => setTimeout(f, 100));
    const weg = '/src/lib/push.ts';
    const push = (await import(/* @vite-ignore */ weg)) as {
      aboMelden(pm: PushManager, schluessel: string): Promise<unknown>;
      aboAuffrischen(): Promise<unknown>;
      aboVorhanden(): Promise<boolean>;
    };
    const { publicKey } = await (await fetch('/api/v1/push/public-key')).json();
    await push.aboMelden(alt.pushManager, publicKey);
    const altes = (await alt.pushManager.getSubscription())!.endpoint;
    const umzug = await push.aboAuffrischen();
    const nochmal = await push.aboAuffrischen();
    return {
      bereich: new URL(eigene.scope).pathname,
      altes,
      neues: (await eigene.pushManager.getSubscription())?.endpoint,
      umzug,
      nochmal,
      an: await push.aboVorhanden(),
    };
  });
  expect(stand).toMatchObject({
    bereich: '/i/haupt/',
    umzug: { ok: true },
    nochmal: { ok: true },
    an: true,
  });
  expect(stand.neues).toBeTruthy();
  expect(stand.neues).not.toBe(stand.altes);
  // Altes angemeldet, neues angemeldet, altes abgemeldet.
  expect(wege[0]).toBe(`POST ${stand.altes}`);
  expect(wege[1]).toBe(`POST ${stand.neues}`);
  expect(wege[2]).toContain(stand.altes);
  expect(wege[2]).not.toMatch(/^POST /);
  await context.close();
});

test('Chatliste holt nach stumm gestorbener Leitung beim Zurückkommen nach', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const ida = await registrieren(http, 'frz');
  const jan = await registrieren(http, 'frj');
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: { authorization: `Bearer ${ida.accessToken}` },
      data: { type: 'direct', memberIds: [jan.user.id] },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const context = await browser.newContext();
  // Jede Leitung merken, um sie später „einfrieren“ zu können.
  await context.addInitScript(() => {
    const Echt = window.WebSocket;
    const alle: WebSocket[] = [];
    (window as unknown as { __leitungen: WebSocket[] }).__leitungen = alle;
    window.WebSocket = new Proxy(Echt, {
      construct(ziel, argumente: [string, string?]) {
        const socket = new ziel(...argumente);
        alle.push(socket);
        return socket;
      },
    });
  });
  const page = await context.newPage();
  await anmelden(page, ida, wurzel);
  const zeile = page.locator(`a[href$="/chats/${chat.id}"]`);
  await expect(zeile).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __leitungen: WebSocket[] }).__leitungen.some(
          (socket) => socket.readyState === WebSocket.OPEN,
        ),
      ),
    )
    .toBe(true);

  // Einfrieren wie auf dem iPhone: Die Leitung steht auf OPEN, bringt aber
  // nichts mehr – und meldet kein `close`.
  const vorher = await page.evaluate(() => {
    const alle = (window as unknown as { __leitungen: WebSocket[] }).__leitungen;
    for (const socket of alle) {
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.send = () => {};
    }
    return alle.length;
  });

  const text = `Antwort ${Date.now()}`;
  const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: { authorization: `Bearer ${jan.accessToken}` },
    data: { type: 'text', body: text, clientId: `frz-${Date.now()}` },
  });
  expect(gesendet.ok()).toBeTruthy();

  // Über die tote Leitung kommt nichts an.
  await page.waitForTimeout(1_500);
  await expect(zeile).not.toContainText(text);

  // Zurück in den Vordergrund.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  // Vorschau und Ungelesen-Zähler stimmen – ohne Neuladen.
  await expect(zeile).toContainText(text, { timeout: 10_000 });
  await expect(zeile.locator('.chat-badge')).toHaveText('1');

  // Und die tote Leitung wurde ersetzt (ping ohne Antwort → neu).
  await expect
    .poll(
      () =>
        page.evaluate(() => (window as unknown as { __leitungen: WebSocket[] }).__leitungen.length),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(vorher);

  // Über die neue Leitung kommt wieder alles live an.
  const zweiter = `Noch eine ${Date.now()}`;
  await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: { authorization: `Bearer ${jan.accessToken}` },
    data: { type: 'text', body: zweiter, clientId: `frz2-${Date.now()}` },
  });
  await expect(zeile).toContainText(zweiter, { timeout: 10_000 });
  await expect(zeile.locator('.chat-badge')).toHaveText('2');
  await context.close();
});

/**
 * Gemeldet: Nach drei Nachrichten kam zuerst die Mitteilung zur letzten, und
 * nachdem man den Chat gelesen hatte, trafen die zu den früheren noch ein.
 *
 * Die Push-Dienste stellen verspätet und in beliebiger Reihenfolge zu; das
 * Gerät muss selbst wissen, was gelesen ist. Zugestellt wird hier über das
 * Prüfwerkzeug des Browsers, alles dahinter (Service Worker, Lesemarke) ist echt.
 */
test('Mitteilungen nur für Ungelesenes, auch wenn sie verspätet eintreffen', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const wurzel = baseURL ?? 'http://localhost:5173';
  const a = await registrieren(http, 'pga');
  const b = await registrieren(http, 'pgb');
  const kopf = { authorization: `Bearer ${a.accessToken}` };
  const chat = (
    await (
      await http.post(`${API}/conversations`, {
        headers: kopf,
        data: { type: 'direct', memberIds: [b.user.id] },
      })
    ).json()
  ).id as string;
  const senden = async (text: string): Promise<string> => {
    const antwort = await http.post(`${API}/conversations/${chat}/messages`, {
      headers: kopf,
      data: { type: 'text', body: text },
    });
    expect(antwort.ok()).toBeTruthy();
    const koerper = await antwort.json();
    return (koerper.message ?? koerper).id as string;
  };
  const ids: string[] = [];
  for (let i = 0; i < 25; i += 1) ids.push(await senden(`Zeile ${i}\nund noch\neine`));

  const context = await browser.newContext();
  await context.grantPermissions(['notifications'], { origin: new URL(wurzel).origin });
  const page = await context.newPage();
  await anmelden(page, b, wurzel);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));

  const cdp = await context.newCDPSession(page);
  const anmeldung = new Promise<string>((fertig) => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const eine = registrations.find((r) => !r.isDeleted);
      if (eine) fertig(eine.registrationId);
    });
  });
  await cdp.send('ServiceWorker.enable');
  const registrationId = await anmeldung;
  const zustellen = (nr: number, extra: object = {}) =>
    cdp.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(wurzel).origin,
      registrationId,
      data: JSON.stringify({
        title: 'A',
        body: `Text ${nr}`,
        tag: `conversation:${chat}`,
        url: `/chats/${chat}?m=${ids[nr]}`,
        conversationId: chat,
        messageId: ids[nr],
        kind: 'message',
        ...extra,
      }),
    });
  const gezeigt = () =>
    page.evaluate(async () => {
      const r = await navigator.serviceWorker.ready;
      return (await r.getNotifications()).map((m) => m.body);
    });

  // Die neueste zuerst, dann eine ältere: Die neueste bleibt stehen.
  await zustellen(24);
  await expect.poll(gezeigt).toEqual(['Text 24']);
  await zustellen(3);
  await page.waitForTimeout(1_000);
  expect(await gezeigt()).toEqual(['Text 24']);

  // „Inhalt: Nichts“: eine Mitteilung, die mitzählt.
  const nichts = { body: 'Neues', tag: 'neu-zusammen', url: '/' };
  await zustellen(1, nichts);
  await zustellen(2, nichts);
  await expect.poll(async () => (await gezeigt()).sort()).toEqual(['Neues (2)', 'Text 24']);

  // Über eine ältere Mitteilung in den Chat – also nicht am Ende: trotzdem
  // ist alles gelesen, und die Mitteilungen verschwinden.
  await page.goto(`${wurzel}/chats/${chat}?m=${ids[2]}`);
  await expect(page.getByText('Zeile 2', { exact: false }).first()).toBeVisible();
  const ungelesen = async () => {
    const antwort = await http.get(`${API}/conversations`, {
      headers: { authorization: `Bearer ${b.accessToken}` },
    });
    const { items } = (await antwort.json()) as { items: { id: string; unreadCount: number }[] };
    return items.find((c) => c.id === chat)?.unreadCount;
  };
  await expect.poll(ungelesen, { timeout: 10_000 }).toBe(0);
  await expect.poll(gezeigt).toEqual([]);

  // Kommt etwas dazu, während man weiter oben liest: auch gelesen.
  ids.push(await senden('während des Lesens'));
  await expect(page.getByText('während des Lesens')).toBeAttached();
  await expect.poll(ungelesen, { timeout: 10_000 }).toBe(0);

  // Zurück in der Liste treffen die verspäteten ein: keine Mitteilung mehr.
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await zustellen(5);
  await zustellen(25);
  await zustellen(6, nichts);
  await page.waitForTimeout(1_500);
  expect(await gezeigt()).toEqual([]);

  // Wirklich Neues kommt weiterhin an.
  ids.push(await senden('neu'));
  await zustellen(26);
  await expect.poll(gezeigt).toEqual(['Text 26']);

  // Auf einem anderen Gerät gelesen: Der Service Worker fragt den Server. Die
  // Mitteilung kommt nicht, und die schon gezeigte verschwindet.
  await context.route('**/api/v1/push/ungelesen', (route) =>
    route.fulfill({ json: { ungelesen: false } }),
  );
  ids.push(await senden('anderswo gelesen'));
  await zustellen(27, { pruefen: { person: b.user.id, nachweis: 'x' } });
  await expect.poll(gezeigt).toEqual([]);
  await context.close();
});

test('Mitteilungen: ältere und doppelte stören nicht, anderswo Gelesenes verschwindet', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const wurzel = baseURL ?? 'http://localhost:5173';
  const context = await browser.newContext();
  await context.grantPermissions(['notifications'], { origin: new URL(wurzel).origin });
  const page = await context.newPage();
  await anmelden(page, await registrieren(http, 'psg'), wurzel);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const cdp = await context.newCDPSession(page);
  const kennung = new Promise<string>((ja) =>
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const da = registrations.find((r) => !r.isDeleted);
      if (da) ja(da.registrationId);
    }),
  );
  await cdp.send('ServiceWorker.enable');
  const registrationId = await kennung;
  const chat = '01a0a7f0-7647-7e80-82ac-fbb9d8f8f449';
  const push = (nr: number, body: string) =>
    cdp.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(wurzel).origin,
      registrationId,
      data: JSON.stringify({
        title: 'Anna',
        body,
        kind: 'message',
        tag: `conversation:${chat}`,
        url: `/chats/${chat}`,
        conversationId: chat,
        messageId: `01a0a7f0-7647-7e80-82ac-00000000000${nr}`,
        pruefen: { person: chat, nachweis: 'x', abo: chat },
      }),
    });
  const texte = () =>
    page.evaluate(async () =>
      (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => n.body),
    );
  await push(5, 'neu');
  await expect.poll(texte).toEqual(['neu']);
  await push(3, 'alt');
  await push(5, 'neu');
  await page.waitForTimeout(1_500);
  expect(await texte()).toEqual(['neu']);

  // Am Rechner gelesen; hier kommt die App wieder nach vorn.
  await page.route('**/api/v1/push/ungelesen', (r) => r.fulfill({ json: { ungelesen: false } }));
  await page.reload();
  await expect.poll(texte, { timeout: 15_000 }).toEqual([]);
  await context.close();
});
