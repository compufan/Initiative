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
 * „Wo ist diese Datei?“ – durch die echte Oberfläche.
 *
 * Die Regeln (wer was sieht, wann alles zu ist) prüft
 * `apps/api/tests/dateischutz.rs` über jeden Weg. Hier geht es darum, dass
 * die Besitzerin die Übersicht über das Aktionsmenü erreicht, dort sieht,
 * wer die Datei über welchen Chat hat – und eine Person mit einem Tipp
 * ausschliesst, ohne die Datei für die anderen anzufassen.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

/** 1×1 transparentes PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const daten = {
    username: `${prefix}${suffix}`,
    password: 'passwort123',
    displayName: `${prefix.toUpperCase()} ${suffix}`,
  };
  const antwort = await http.post(`${API}/auth/register`, { data: daten });
  expect(antwort.ok(), `Registrierung ${daten.username}: ${antwort.status()}`).toBeTruthy();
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

/** Eine fertige Datei hochladen und ihre Kennung zurückgeben. */
async function hochladen(http: APIRequestContext, sitzung: Sitzung, name: string): Promise<string> {
  const kopf = { authorization: `Bearer ${sitzung.accessToken}` };
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: 'image', mime: 'image/png', size: PNG.length, fileName: name },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name, mimeType: 'image/png', buffer: PNG } },
  });
  expect(hoch.ok(), `Hochladen ${name}: ${hoch.status()}`).toBeTruthy();
  await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: kopf,
    data: { width: 1, height: 1 },
  });
  return upload.attachmentId as string;
}

/**
 * Langes Drücken auf einer Kachel.
 *
 * Die Handler hängen an `.fil-tile-open`, und `useLongPress` bricht ab, sobald
 * sich der Zeiger um mehr als zwölf Punkte bewegt – deshalb wird der Zeiger
 * vor dem Drücken gesetzt und danach nicht mehr angefasst.
 */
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

test('die Besitzerin sieht, wer die Datei hat, und nimmt sie einer Person weg', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'wo');
  const bodo = await registrieren(http, 'wobodo');
  const cleo = await registrieren(http, 'wocleo');
  const kopf = (s: Sitzung) => ({ authorization: `Bearer ${s.accessToken}` });

  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(anna),
      data: { type: 'group', title: 'Vorstand', memberIds: [bodo.user.id, cleo.user.id] },
    })
  ).json();
  const foto = await hochladen(http, anna, 'protokoll.png');
  const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf(anna),
    data: { type: 'image', attachmentIds: [foto] },
  });
  expect(gesendet.ok(), `Senden: ${gesendet.status()}`).toBeTruthy();
  const sammlung = await (
    await http.post(`${API}/collections`, {
      headers: kopf(anna),
      data: { name: `Ablage ${Date.now()}` },
    })
  ).json();
  await http.post(`${API}/collections/${sammlung.id}/items`, {
    headers: kopf(anna),
    data: { attachmentId: foto },
  });
  expect((await http.get(`${API}/media/${foto}`, { headers: kopf(bodo) })).status()).toBe(200);
  // Nur die Besitzerin bekommt die Übersicht.
  expect(
    (await http.get(`${API}/media/${foto}/uebersicht`, { headers: kopf(bodo) })).status(),
  ).toBe(404);

  const wurzel = baseURL ?? 'http://localhost:5173';
  const seite = await seiteFuer(browser, anna, wurzel);
  await seite.goto(`${wurzel}/dateien/${sammlung.id}`);
  await langDruecken(seite, 'protokoll.png');
  await expect(seite.getByText('1 ausgewählt')).toBeVisible({ timeout: 10_000 });
  await seite.getByRole('button', { name: '⋯ Aktionen' }).click();
  await seite.getByTestId('datei-wo').click();

  const uebersicht = seite.getByTestId('datei-uebersicht');
  await expect(uebersicht).toBeVisible({ timeout: 10_000 });
  await expect(uebersicht.getByText('Vorstand').first()).toBeVisible();
  const zeileBodo = uebersicht
    .getByTestId('datei-person')
    .filter({ hasText: bodo.user.displayName });
  await expect(zeileBodo).toContainText('Chat „Vorstand“');
  await zeileBodo.getByRole('button', { name: 'Ausschliessen' }).click();
  await expect(zeileBodo.getByRole('button', { name: 'Wieder zulassen' })).toBeVisible({
    timeout: 10_000,
  });
  await expect(zeileBodo).toContainText('ausgeschlossen');

  // Bodo ist draussen, Cleo nicht.
  expect((await http.get(`${API}/media/${foto}`, { headers: kopf(bodo) })).status()).toBe(404);
  expect((await http.get(`${API}/media/${foto}`, { headers: kopf(cleo) })).status()).toBe(200);

  // Weitergabe sperren: Cleo kann es nicht mehr in eine eigene Sammlung legen.
  await uebersicht.getByRole('radio', { name: /Niemand ausser mir/ }).click();
  await expect(uebersicht.getByRole('radio', { name: /Niemand ausser mir/ })).toHaveAttribute(
    'aria-checked',
    'true',
    { timeout: 10_000 },
  );
  const cleosOrdner = await (
    await http.post(`${API}/collections`, { headers: kopf(cleo), data: { name: 'Cleo' } })
  ).json();
  const ablegen = await http.post(`${API}/collections/${cleosOrdner.id}/items`, {
    headers: kopf(cleo),
    data: { attachmentId: foto },
  });
  expect(ablegen.status()).toBe(403);
  expect(JSON.stringify(await ablegen.json())).toContain('Weitergeben gesperrt');

  // Der Speicherort steht da, und auf dem Handy ragt nichts hinaus.
  await expect(uebersicht.getByTestId('datei-speicherort')).toContainText('Auf dem Server');
  expect(
    await uebersicht.evaluate((u) => {
      const breite = document.documentElement.clientWidth;
      return [...u.querySelectorAll('*')].filter(
        (e) => e.getBoundingClientRect().right > breite + 1,
      ).length;
    }),
  ).toBe(0);
  if (process.env.E2E_BILD) await seite.screenshot({ path: process.env.E2E_BILD });

  // Überall gelöscht: Die Kachel ist sofort weg, ohne die App neu zu laden.
  await uebersicht.getByRole('button', { name: /Überall löschen/ }).click();
  await seite
    .getByRole('dialog')
    .last()
    .getByRole('button', { name: /löschen/i })
    .last()
    .click();
  await expect(seite.locator('.fil-tile-open').filter({ hasText: 'protokoll.png' })).toHaveCount(
    0,
    {
      timeout: 10_000,
    },
  );

  await http.dispose();
});
