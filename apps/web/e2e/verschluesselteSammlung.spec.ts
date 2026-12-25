import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Verschlüsselte Sammlung (Stufe 3): Anna schaltet eine Sammlung auf
 * Ende-zu-Ende und legt ein Klartext-Bild aus einem gewöhnlichen Chat hinein.
 * Ihr Gerät verschlüsselt es einmal; danach liegt beim Server nur noch
 * Geheimtext – für den Chat UND die Sammlung dasselbe Objekt. Sichtbar bleibt
 * es an beiden Stellen: in der Sammlung bei Anna, im Chat bei Ben, der den
 * Schlüssel direkt bekommt (der Chat ist nicht verschlüsselt).
 *
 * Dass es wirklich EIN Objekt ist und der Klartext in den Müll wandert, prüft
 * `apps/api/tests/e2e_sammlungen.rs` (dort sieht man die Speicherschlüssel).
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8Dwn4GBgYEJRMAAAA' +
    'PsAQVj3vJTAAAAAElFTkSuQmCC',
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

async function seiteFuer(browser: Browser, sitzung: Sitzung): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

async function einrichten(page: Page) {
  await page.goto('/profil/einstellungen#verschluesselung');
  await page.getByRole('button', { name: 'Verschlüsselung einrichten' }).click();
  await expect(page.getByTestId('e2e-wiederherstellung')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Ich habe den Schlüssel sicher notiert.').check();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('e2e-bereit')).toBeVisible();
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

test('Verschlüsselte Sammlung: Klartext-Bild aus dem Chat liegt danach einmal verschlüsselt', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const kopf = { authorization: `Bearer ${anna.accessToken}` };
  const titel = `Wandergruppe ${Date.now()}`;

  // Ein gewöhnlicher Chat mit einem Klartext-Bild.
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf,
      data: { type: 'group', title: titel, memberIds: [ben.user.id] },
    })
  ).json();
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: 'image', mime: 'image/png', size: PNG.length, fileName: 'gipfel.png' },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name: 'gipfel.png', mimeType: 'image/png', buffer: PNG } },
  });
  expect(hoch.ok(), `Hochladen: ${hoch.status()}`).toBeTruthy();
  await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: kopf,
    data: { width: 2, height: 2 },
  });
  const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf,
    data: { type: 'image', body: 'Gipfelblick', attachmentIds: [upload.attachmentId] },
  });
  expect(gesendet.ok()).toBeTruthy();
  const tresorName = `Tresor ${Date.now()}`;
  const tresor = await (
    await http.post(`${API}/collections`, { headers: kopf, data: { name: tresorName } })
  ).json();

  const annaSeite = await seiteFuer(browser, anna);
  const benSeite = await seiteFuer(browser, ben);
  await einrichten(annaSeite);
  await einrichten(benSeite);

  // Anna schaltet die Sammlung auf Ende-zu-Ende.
  await annaSeite.goto('/dateien');
  await annaSeite.getByText(tresorName).click();
  await annaSeite.getByRole('button', { name: 'Bearbeiten' }).click();
  await annaSeite.getByTestId('sammlung-e2e-einschalten').click();
  await expect(annaSeite.getByTestId('sammlung-e2e-an')).toBeVisible({ timeout: 20_000 });
  await dialogZu(annaSeite);

  // … und legt das Bild aus „Meine Uploads“ hinein.
  await annaSeite.goto('/dateien');
  // In der Liste – „Meine Uploads“ heisst auch der Filter darüber.
  await annaSeite.getByRole('list', { name: 'Sammlungen' }).getByText('Meine Uploads').click();
  await langDruecken(annaSeite, 'gipfel.png');
  await expect(annaSeite.getByText('1 ausgewählt')).toBeVisible({ timeout: 10_000 });
  await annaSeite.getByRole('button', { name: 'Zu Sammlung' }).click();
  await annaSeite.getByRole('button', { name: new RegExp(tresorName) }).click();
  await expect(annaSeite.getByText('Zur Sammlung hinzugefügt.')).toBeVisible({ timeout: 30_000 });

  // Der Server kennt nur noch Geheimtext – im Chat wie in der Sammlung.
  await expect
    .poll(
      async () => {
        const info = await (
          await http.get(`${API}/e2e/dateien/${upload.attachmentId}`, { headers: kopf })
        ).json();
        return info.zustand;
      },
      { timeout: 30_000 },
    )
    .toBe('verschluesselt');
  const nachrichten = await (
    await http.get(`${API}/conversations/${chat.id}/messages`, { headers: kopf })
  ).json();
  const imChat = nachrichten.items.flatMap(
    (n: { attachments?: { id: string; mime: string; fileName: string }[] }) => n.attachments ?? [],
  );
  expect(imChat).toHaveLength(1);
  expect(imChat[0].mime).toBe('application/octet-stream');
  expect(imChat[0].fileName).toBe('verschluesselt.bin');
  const posten = await (
    await http.get(`${API}/collections/${tresor.id}/items`, { headers: kopf })
  ).json();
  const inSammlung = posten.items.map(
    (p: { attachment: { url: string; mime: string } }) => p.attachment,
  );
  expect(inSammlung).toHaveLength(1);
  expect(inSammlung[0].mime).toBe('application/octet-stream');

  // Sichtbar bei Anna in der Sammlung (auf dem Gerät entschlüsselt) …
  await annaSeite.goto('/dateien');
  await annaSeite.getByText(tresorName).click();
  const kachel = annaSeite.locator('.fil-tile').filter({ hasText: 'gipfel.png' }).first();
  await expect(kachel).toBeVisible({ timeout: 20_000 });
  const miniatur = kachel.locator('img.fil-thumb:not(.fil-thumb-klecks)').first();
  await expect
    .poll(async () => miniatur.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  // … und bei Ben im (unverschlüsselten) Chat.
  await benSeite.goto(`/chats/${chat.id}`);
  const bild = benSeite.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await expect(bild).toHaveAttribute('src', /e2e-medien|blob:/);

  await annaSeite.context().close();
  await benSeite.context().close();
  await http.dispose();
});
