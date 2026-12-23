import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Jeder Chat ist eine Sammlung, und jede Person hat „Meine Uploads“.
 *
 * Durch die echte Oberfläche: Ein Foto, das im Chat geschickt wird, steht in
 * „Dateien“ unter „Chats“ und in „Meine Uploads“ – ohne dass jemand es
 * abgelegt hat. Von dort lässt es sich in eine weitere Sammlung legen.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: { username: `${prefix}${suffix}`, password: 'passwort123', displayName: prefix },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

async function seiteFuer(browser: Browser, sitzung: Sitzung, baseURL: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(baseURL);
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(baseURL);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

async function langDruecken(page: Page, name: string) {
  const kachel = page.locator('.fil-tile-open').filter({ hasText: name }).first();
  await expect(kachel).toBeVisible({ timeout: 15_000 });
  const kasten = await kachel.boundingBox();
  if (!kasten) throw new Error(`Die Kachel „${name}“ hat keine Fläche`);
  await page.mouse.move(kasten.x + kasten.width / 2, kasten.y + kasten.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
}

test('Chat-Sammlung, Meine Uploads und Ablegen ohne Kopie', async ({ browser, baseURL }) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const kopf = { authorization: `Bearer ${anna.accessToken}` };
  const titel = `Chor ${Date.now()}`;

  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf,
      data: { type: 'group', title: titel, memberIds: [ben.user.id] },
    })
  ).json();
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: 'image', mime: 'image/png', size: PNG.length, fileName: 'probe.png' },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name: 'probe.png', mimeType: 'image/png', buffer: PNG } },
  });
  expect(hoch.ok(), `Hochladen: ${hoch.status()}`).toBeTruthy();
  await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: kopf,
    data: { width: 1, height: 1 },
  });
  const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf,
    data: { type: 'image', body: 'Probe', attachmentIds: [upload.attachmentId] },
  });
  expect(gesendet.ok()).toBeTruthy();
  const fotobuch = `Fotobuch ${Date.now()}`;
  await http.post(`${API}/collections`, { headers: kopf, data: { name: fotobuch } });

  const wurzel = baseURL ?? 'http://localhost:5173';

  // ---- Ben: der Chat steht unter „Chats“ in „Dateien“ ----------------------
  const benSeite = await seiteFuer(browser, ben, wurzel);
  await benSeite.goto(`${wurzel}/dateien`);
  const chats = benSeite.getByRole('region', { name: 'Chats' });
  await expect(chats.getByText(titel)).toBeVisible({ timeout: 15_000 });
  await chats.getByText(titel).click();
  await expect(benSeite.getByText('probe.png').first()).toBeVisible({ timeout: 15_000 });
  await expect(benSeite.getByText(/Alle im Chat haben Zugang/)).toBeVisible();
  // Fest: weder löschen noch teilen noch umbenennen.
  await expect(benSeite.getByRole('button', { name: 'Löschen' })).toHaveCount(0);
  await expect(benSeite.getByRole('button', { name: 'Teilen' })).toHaveCount(0);
  await expect(benSeite.getByRole('button', { name: 'Bearbeiten' })).toHaveCount(0);

  // ---- Anna: „Meine Uploads“ enthält das Foto, und es geht weiter ----------
  const annaSeite = await seiteFuer(browser, anna, wurzel);
  await annaSeite.goto(`${wurzel}/dateien`);
  // In der Liste – „Meine Uploads“ heisst auch der Filter darüber.
  await annaSeite.getByRole('list', { name: 'Sammlungen' }).getByText('Meine Uploads').click();
  await expect(annaSeite.getByText('probe.png').first()).toBeVisible({ timeout: 15_000 });
  await expect(annaSeite.getByText(/Nur du siehst diese Sammlung/)).toBeVisible();

  await langDruecken(annaSeite, 'probe.png');
  await expect(annaSeite.getByText('1 ausgewählt')).toBeVisible({ timeout: 10_000 });
  await annaSeite.getByRole('button', { name: 'Zu Sammlung' }).click();
  await annaSeite.getByRole('button', { name: new RegExp(fotobuch) }).click();
  await expect(annaSeite.getByText('Zur Sammlung hinzugefügt.')).toBeVisible({ timeout: 15_000 });

  await annaSeite.goto(`${wurzel}/dateien`);
  await annaSeite.getByText(fotobuch).click();
  await expect(annaSeite.getByText('probe.png').first()).toBeVisible({ timeout: 15_000 });

  // Dieselben Bytes: der Eintrag zeigt auf das hochgeladene Original.
  const liste = await (await http.get(`${API}/collections`, { headers: kopf })).json();
  const buch = liste.items.find((c: { name: string }) => c.name === fotobuch);
  const inhalt = await (
    await http.get(`${API}/collections/${buch.id}/items`, { headers: kopf })
  ).json();
  expect(inhalt.items.map((e: { attachment: { id: string } }) => e.attachment.id)).toEqual([
    upload.attachmentId,
  ]);

  await http.dispose();
});
