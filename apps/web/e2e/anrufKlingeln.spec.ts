import { expect, request, test, type Page } from '@playwright/test';
import { chatAnlegen, geraet, konto } from './hilfen/anruf.js';

/**
 * Klingeln: die Einstellungen (Melodie, eigener Ton, Lautstärke, Vibration),
 * was die Mitteilung bei geschlossener App tut, und ein Gruppenanruf in der
 * offenen App (nur mit Medienserver, siehe `gruppenanruf.spec.ts`).
 */
const MIT_LIVEKIT = process.env.E2E_LIVEKIT === '1';

/** Ein kurzer Piepton als WAV-Datei. */
function wav(): Buffer {
  const rate = 8000;
  const proben = rate / 2;
  const b = Buffer.alloc(44 + proben * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + proben * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(proben * 2, 40);
  for (let i = 0; i < proben; i += 1) {
    b.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 660) * 12000), 44 + i * 2);
  }
  return b;
}

/** Zählt, was der Klingelton abspielt (Schwingung oder eigene Datei). */
async function tonZaehlen(page: Page): Promise<() => Promise<{ melodie: number; datei: number }>> {
  await page.addInitScript(() => {
    const zahl = { melodie: 0, datei: 0 };
    (window as unknown as { __ton: typeof zahl }).__ton = zahl;
    const osz = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...a) {
      zahl.melodie += 1;
      return osz.apply(this, a);
    };
    const quelle = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) {
      zahl.datei += 1;
      return quelle.apply(this, a);
    };
  });
  return () =>
    page.evaluate(() => ({
      ...(window as unknown as { __ton: { melodie: number; datei: number } }).__ton,
    }));
}

/** Das Muster „Lang“ (`MUSTER` in `src/lib/klingelEinstellung.ts`). */
const LANG = [600, 300, 600, 300, 600];

// Das volle Chromium: Der abgespeckte Testbrowser („headless shell“, auf GitHub
// die Vorgabe) verweigert Mitteilungen immer.
test.use({ channel: 'chromium' });

test('Einstellungen: Melodie, eigener Ton, Lautstärke und Vibration – bleiben auf dem Gerät', async ({
  browser,
}) => {
  const http = await request.newContext();
  const anna = await konto(http, 'Anna');
  const page = await geraet(browser, anna, '/chats', { width: 360, height: 740 });
  const ton = await tonZaehlen(page);
  await page.goto('/profil/einstellungen#anrufe');
  const karte = page.locator('#anrufe');
  const melodie = karte.getByRole('combobox', { name: 'Klingelton', exact: true });
  await expect(melodie).toBeVisible();

  await melodie.selectOption({ label: 'Marimba' });
  await karte.getByRole('button', { name: 'Probe hören' }).click();
  await expect.poll(async () => (await ton()).melodie).toBeGreaterThan(0);
  await karte.getByRole('button', { name: 'Probe beenden' }).click();

  // Zu gross und kein Ton: klare Absage, die Melodie bleibt.
  const datei = page.getByTestId('klingelton-datei');
  await datei.setInputFiles({
    name: 'riesig.mp3',
    mimeType: 'audio/mpeg',
    buffer: Buffer.alloc(3 * 1024 * 1024 + 1),
  });
  await expect(page.getByText('höchstens 3 MB')).toBeVisible();
  await datei.setInputFiles({
    name: 'kaputt.mp3',
    mimeType: 'audio/mpeg',
    buffer: Buffer.from('kein Ton'),
  });
  await expect(page.getByText('kann der Browser nicht abspielen')).toBeVisible();
  await expect(melodie).toHaveValue('marimba');

  await datei.setInputFiles({ name: 'mein-ton.wav', mimeType: 'audio/wav', buffer: wav() });
  await expect(melodie).toHaveValue('eigen');
  await expect(karte.getByText('mein-ton.wav')).toBeVisible();
  await karte.getByRole('slider', { name: 'Lautstärke des Klingeltons' }).fill('35');
  await karte
    .getByRole('combobox', { name: 'Vibration', exact: true })
    .selectOption({ label: 'Herzschlag' });
  await karte.getByRole('switch', { name: /Gruppenanrufe klingeln/ }).click();

  // Nach dem Neuladen steht alles noch da, und der eigene Ton spielt.
  await page.reload();
  await expect(melodie).toHaveValue('eigen');
  await expect(karte.getByText('Lautstärke: 35 %')).toBeVisible();
  await expect(karte.getByRole('combobox', { name: 'Vibration', exact: true })).toHaveValue(
    'herzschlag',
  );
  await expect(karte.getByRole('switch', { name: /Gruppenanrufe klingeln/ })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await karte.getByRole('button', { name: 'Probe hören' }).click();
  await expect.poll(async () => (await ton()).datei).toBeGreaterThan(0);

  // Nichts ragt auf dem schmalen Telefon hinaus.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  await karte.getByRole('button', { name: 'Entfernen' }).click();
  await expect(melodie).toHaveValue('glocken');
  await page.context().close();
});

test('App zu: Die Mitteilung klingelt mit Knöpfen und gewählter Vibration, bis der Anruf vorbei ist', async ({
  browser,
}) => {
  const http = await request.newContext();
  const anna = await konto(http, 'Anna');
  const page = await geraet(browser, anna, '/profil/einstellungen#anrufe');
  const context = page.context();
  await page
    .locator('#anrufe')
    .getByRole('combobox', { name: 'Vibration', exact: true })
    .selectOption({ label: 'Lang' });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));

  let klingeltNoch = true;
  await context.route('**/api/v1/push/klingelt', (route) =>
    route.fulfill({ json: { klingelt: klingeltNoch } }),
  );
  const cdp = await context.newCDPSession(page);
  const anmeldung = new Promise<string>((fertig) => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const eine = registrations.find((r) => !r.isDeleted);
      if (eine) fertig(eine.registrationId);
    });
  });
  await cdp.send('ServiceWorker.enable');
  const registrationId = await anmeldung;
  const zustellen = (kind: string, id: string, title = 'Anrufrunde') =>
    cdp.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(page.url()).origin,
      registrationId,
      data: JSON.stringify({
        title,
        body: 'Gruppenanruf',
        tag: `gruppenanruf:${id}`,
        url: '/chats',
        kind,
        klingeln: { person: anna.user.id, anruf: id, nachweis: 'x' },
      }),
    });
  // Über den Arbeiter statt über die Seite: Die ist gleich „zu“.
  const arbeiter = context.serviceWorkers()[0]!;
  const gezeigt = () =>
    arbeiter.evaluate(async () => {
      const { registration } = self as unknown as ServiceWorkerGlobalScope;
      return (await registration.getNotifications()).map((m) => {
        const n = m as Notification & { vibrate?: number[]; actions?: { action: string }[] };
        return {
          titel: n.title,
          bleibt: n.requireInteraction,
          vibriert: [...(n.vibrate ?? [])],
          knoepfe: (n.actions ?? []).map((a) => a.action),
        };
      });
    });

  // Die App ist offen und sichtbar: Sie klingelt selbst, keine Mitteilung.
  await zustellen('gruppenanruf', crypto.randomUUID());
  await page.waitForTimeout(1_000);
  expect(await gezeigt()).toEqual([]);

  // App zu: Sie klingelt – auch die Wiederholung bleibt EINE Mitteilung.
  await page.goto('about:blank');
  const eins = crypto.randomUUID();
  const klingelnd = {
    titel: 'Anrufrunde',
    bleibt: true,
    vibriert: LANG,
    knoepfe: ['annehmen', 'ablehnen'],
  };
  await zustellen('gruppenanruf', eins);
  await expect.poll(gezeigt).toEqual([klingelnd]);
  await zustellen('gruppenanruf', eins);
  await page.waitForTimeout(700);
  expect(await gezeigt()).toEqual([klingelnd]);

  // Vorbei: Die Mitteilung verschwindet, eine verspätete klingelt nicht mehr.
  await zustellen('gruppenanruf-ende', eins);
  await page.waitForTimeout(700);
  expect((await gezeigt()).filter((m) => m.bleibt)).toEqual([]);
  await zustellen('gruppenanruf', eins);
  await page.waitForTimeout(700);
  expect((await gezeigt()).filter((m) => m.bleibt)).toEqual([]);

  // Kam das Ende hier nie an, weiss es der Server.
  klingeltNoch = false;
  await zustellen('gruppenanruf', crypto.randomUUID(), 'Zu spät');
  await page.waitForTimeout(1_000);
  expect((await gezeigt()).map((m) => m.titel)).not.toContain('Zu spät');
  await context.close();
});

test('App offen: Ein Gruppenanruf klingelt, lässt sich ablehnen und annehmen', async ({
  browser,
}) => {
  test.skip(!MIT_LIVEKIT, 'kein livekit-server für diesen Lauf (E2E_LIVEKIT=1 setzen)');
  test.setTimeout(120_000);
  const http = await request.newContext();
  const [anna, bodo, cleo] = await Promise.all([
    konto(http, 'Anna'),
    konto(http, 'Bodo'),
    konto(http, 'Cleo'),
  ]);
  const gruppe = await chatAnlegen(http, anna, [bodo, cleo], 'Klingelrunde');
  const a = await geraet(browser, anna, `/chats/${gruppe}`);
  const b = await geraet(browser, bodo, '/chats', { width: 360, height: 640 });
  const c = await geraet(browser, cleo, '/chats');
  const ton = await tonZaehlen(b);
  await b.reload();
  await expect(b.getByRole('heading', { name: 'Chats' })).toBeVisible();
  // Ton gibt es im Browser erst nach einer Berührung.
  await b.getByRole('heading', { name: 'Chats' }).click();
  await expect(c.getByRole('heading', { name: 'Chats' })).toBeVisible();

  await a.getByRole('button', { name: 'Gruppenanruf', exact: true }).click();
  const beiB = b.getByTestId('gruppenanruf-klingelt');
  const beiC = c.getByTestId('gruppenanruf-klingelt');
  await expect(beiB).toContainText('Klingelrunde', { timeout: 30_000 });
  await expect(beiB).toContainText('Anna');
  await expect(beiC).toBeVisible();
  await expect.poll(async () => (await ton()).melodie).toBeGreaterThan(0);
  // Wer anfing, bei dem klingelt nichts.
  await expect(a.getByTestId('gruppenanruf-klingelt')).toHaveCount(0);
  for (const name of ['Annehmen', 'Ablehnen']) {
    await expect(beiB.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }

  // Bodo lehnt ab: Bei ihm ist Ruhe, das kleine Banner bleibt; Cleo klingelt weiter.
  await beiB.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(beiB).toHaveCount(0);
  await expect(b.getByTestId('gruppenanruf-banner')).toContainText('Gruppenanruf läuft');
  await expect(beiC).toBeVisible();
  await beiC.getByRole('button', { name: 'Annehmen' }).click();
  await expect(a.getByTestId('gruppenanruf-status')).toContainText('2 dabei', { timeout: 30_000 });

  await c.getByRole('button', { name: 'Auflegen' }).click();
  await a.getByRole('button', { name: 'Auflegen' }).click();
  for (const seite of [a, b, c]) await seite.context().close();
});
