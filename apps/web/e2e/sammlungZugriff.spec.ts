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
 * Alben, „Zur Sammlung hinzufügen“ (Betrachter und Auswahl), „+ → Aus
 * Sammlung“ und der Hinweis „Freigabe fehlt“ – durch die echte Oberfläche.
 * Die Zugriffsregeln selbst prüft `apps/api/tests/anhang_zugriff.rs`.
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
  expect(antwort.ok()).toBeTruthy();
  return antwort.json();
}

const kopf = (s: Sitzung) => ({ authorization: `Bearer ${s.accessToken}` });

async function hochladen(http: APIRequestContext, s: Sitzung, name: string): Promise<string> {
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf(s),
      data: { kind: 'image', mime: 'image/png', size: PNG.length, fileName: name },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf(s),
    multipart: { file: { name, mimeType: 'image/png', buffer: PNG } },
  });
  expect(hoch.ok()).toBeTruthy();
  return upload.attachmentId as string;
}

async function seiteFuer(browser: Browser, s: Sitzung, baseURL: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(baseURL);
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: s.accessToken,
    refreshToken: s.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(baseURL);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

test('Album, Zur Sammlung, Aus Sammlung und Freigabe fehlt', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const wurzel = baseURL ?? 'http://localhost:5173';
  const http = await request.newContext();
  const anna = await registrieren(http, 'alb');
  const bodo = await registrieren(http, 'bod');
  const cleo = await registrieren(http, 'cle');

  // Annas Sammlung „Urlaub“ mit einem Bild, das nur die Sammlung kennt; Bodo darf sie sehen.
  const urlaub = await (
    await http.post(`${API}/collections`, { headers: kopf(anna), data: { name: 'Urlaub' } })
  ).json();
  const geheim = await hochladen(http, anna, 'geheim1.png');
  await http.post(`${API}/collections/${urlaub.id}/items`, {
    headers: kopf(anna),
    data: { attachmentId: geheim },
  });
  await http.post(`${API}/collections/${urlaub.id}/grants`, {
    headers: kopf(anna),
    data: { userId: bodo.user.id, level: 'view' },
  });
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(anna),
      data: { type: 'group', title: 'Albumrunde', memberIds: [bodo.user.id, cleo.user.id] },
    })
  ).json();

  // Vier Fotos hintereinander → ein Album.
  for (let i = 1; i <= 4; i += 1) {
    const id = await hochladen(http, anna, `album${i}.png`);
    const r = await http.post(`${API}/conversations/${chat.id}/messages`, {
      headers: kopf(anna),
      data: { type: 'image', attachmentIds: [id] },
    });
    expect(r.ok()).toBeTruthy();
  }

  const seite = await seiteFuer(browser, anna, wurzel);
  await seite.goto(`${wurzel}/chats/${chat.id}`);
  const album = seite.locator('[data-album="4"]');
  await expect(album).toBeVisible({ timeout: 15_000 });
  await expect(seite.locator('.media-bubble')).toHaveCount(1);

  // Betrachter: wischen/blättern und „Zur Sammlung hinzufügen“.
  await album
    .getByRole('button', { name: /^(Bild|Foto in HD) von .* öffnen$/ })
    .first()
    .click();
  await expect(seite.getByText('1 / 4')).toBeVisible();
  await seite.getByRole('button', { name: 'Nächstes Foto' }).click();
  await expect(seite.getByText('2 / 4')).toBeVisible();
  await seite.getByRole('button', { name: 'Zur Sammlung hinzufügen' }).click();
  await seite.getByRole('button', { name: /Urlaub/ }).click();
  await expect(seite.getByText('Zur Sammlung hinzugefügt.')).toBeVisible({ timeout: 10_000 });
  await seite.keyboard.press('Escape');
  await seite.keyboard.press('Escape');
  // Das Schliessen nimmt den Verlaufseintrag des Dialogs aufgeschoben zurück
  // (lib/dialogVerlauf.ts); ein `goto` mittendrin bräche dieses `back()` ab.
  await seite.waitForFunction(
    () => !(window.history.state as { initiativeDialog?: boolean } | null)?.initiativeDialog,
  );
  await seite.goto(`${wurzel}/chats/${chat.id}`);

  // Mehrfachauswahl: langes Drücken (mit der Maus: Rechtsklick) aufs Album wählt alle vier.
  await seite.locator('[data-album="4"]').click({ button: 'right' });
  await expect(seite.getByText('4 ausgewählt')).toBeVisible({ timeout: 10_000 });
  await seite.getByRole('button', { name: 'Zur Sammlung hinzufügen' }).click();
  await seite.getByRole('button', { name: /Urlaub/ }).click();
  await expect(seite.getByText('4 Dateien hinzugefügt.')).toBeVisible({ timeout: 10_000 });
  const items = await (
    await http.get(`${API}/collections/${urlaub.id}/items`, { headers: kopf(anna) })
  ).json();
  expect(items.items).toHaveLength(5);

  // Bodo stellt Annas Bild „aus der Sammlung“ ein: nur ein Verweis.
  const bodoSeite = await seiteFuer(browser, bodo, wurzel);
  await bodoSeite.goto(`${wurzel}/chats/${chat.id}`);
  await bodoSeite.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await bodoSeite.getByRole('button', { name: /Aus Sammlung/ }).click();
  await bodoSeite.getByRole('button', { name: /Urlaub/ }).click();
  await bodoSeite.getByRole('button', { name: 'geheim1.png auswählen' }).click();
  await bodoSeite.getByRole('button', { name: 'Senden (1)' }).click();
  await expect(bodoSeite.getByText(/geschickt/i)).toBeVisible({ timeout: 10_000 });

  // Cleo ist im Chat, aber nicht in der Sammlung: Hinweis statt Bild.
  const cleoSeite = await seiteFuer(browser, cleo, wurzel);
  await cleoSeite.goto(`${wurzel}/chats/${chat.id}`);
  await expect(
    cleoSeite.getByText('🔒 Freigabe fehlt – nur für Mitglieder der Sammlung „Urlaub“'),
  ).toBeVisible({ timeout: 15_000 });
  // Bodo sieht das Bild normal.
  await bodoSeite.reload();
  await expect(bodoSeite.locator('.media-freigabe-fehlt')).toHaveCount(0);
  await expect(bodoSeite.locator('.media-bubble').last().locator('img.media-image')).toBeVisible({
    timeout: 15_000,
  });
});

test('Album zeigt Reaktionen aller Bilder; Klick nach langem Drücken hebt die Auswahl nicht auf', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const wurzel = baseURL ?? 'http://localhost:5173';
  const http = await request.newContext();
  const anna = await registrieren(http, 'rea');
  const bodo = await registrieren(http, 'reb');
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(anna),
      data: { type: 'group', title: 'Reaktionsrunde', memberIds: [bodo.user.id] },
    })
  ).json();
  const ids: string[] = [];
  for (let i = 1; i <= 4; i += 1) {
    const id = await hochladen(http, anna, `r${i}.png`);
    const r = await http.post(`${API}/conversations/${chat.id}/messages`, {
      headers: kopf(anna),
      data: { type: 'image', attachmentIds: [id] },
    });
    ids.push((await r.json()).id);
  }
  // Bodo reagiert auf das ZWEITE und das DRITTE Bild, nicht auf das erste.
  for (const [nr, emoji] of [
    [1, '❤️'],
    [2, '👍'],
  ] as const) {
    const r = await http.put(`${API}/messages/${ids[nr]}/reactions`, {
      headers: kopf(bodo),
      data: { emoji },
    });
    expect(r.ok()).toBeTruthy();
  }
  const text = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf(bodo),
    data: { type: 'text', body: 'Lang drücken hier' },
  });
  const textId = (await text.json()).id as string;

  const seite = await seiteFuer(browser, anna, wurzel);
  await seite.goto(`${wurzel}/chats/${chat.id}`);
  await expect(seite.locator('[data-album="4"]')).toBeVisible({ timeout: 15_000 });
  const albumZeile = seite.locator(`[data-message-id="${ids[0]}"]`);
  await expect(albumZeile.getByRole('button', { name: 'Mit ❤️ reagieren (1)' })).toBeVisible();
  await expect(albumZeile.getByRole('button', { name: 'Mit 👍 reagieren (1)' })).toBeVisible();

  // Langes Drücken mit dem Finger: Zeiger runter, warten, hoch – und dann der
  // Klick, den der Browser beim Loslassen nachschiebt.
  await seite.getByText('Lang drücken hier').evaluate(async (el) => {
    const opts = { bubbles: true, pointerType: 'touch', isPrimary: true, button: 0, pointerId: 7 };
    const r = el.getBoundingClientRect();
    const lage = { clientX: r.left + 5, clientY: r.top + 5 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, ...lage }));
    await new Promise((fertig) => setTimeout(fertig, 700));
    el.dispatchEvent(new PointerEvent('pointerup', { ...opts, ...lage }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...lage }));
  });
  await expect(seite.getByText('1 ausgewählt')).toBeVisible({ timeout: 5_000 });
  await seite.waitForTimeout(300);
  await expect(seite.getByText('1 ausgewählt')).toBeVisible();
  await expect(seite.locator(`[data-message-id="${textId}"] .msg-auswahl`)).toBeChecked();
  // Ein echter Tipp danach wählt wieder ab.
  await seite.locator(`[data-message-id="${textId}"] .msg-auswahl`).click();
  await expect(seite.getByText('1 ausgewählt')).toHaveCount(0);
});
