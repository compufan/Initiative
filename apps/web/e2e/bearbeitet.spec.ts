import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Bearbeitete Dateien (Migration 0113).
 *
 * 1. Ein Foto in einer Sammlung bearbeiten: Die Fassung steht in derselben
 *    Sammlung, mit ✎ und dem Verweis „Bearbeitete Version von …“, und in
 *    „Bearbeitete Dateien“ als Paar mit dem Original.
 * 2. In der Sammlung eines Chats bearbeiten: nichts wird gesendet, nur die
 *    Bearbeiterin sieht die Fassung („Nicht im Chat geteilt“); „Im Chat
 *    teilen“ macht sie für alle sichtbar („Im Chat geteilt“).
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

// 32 × 32 graublaue Pixel – gross genug für den Editor.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOo6FlAU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAMD2kFsHGX0MAAAAAElFTkSuQmCC',
  'base64',
);

function kennung(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz';
  return Array.from({ length: 7 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
}

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string };
}

async function konto(http: APIRequestContext, name: string): Promise<Sitzung> {
  const antwort = await http.post(`${API}/auth/register`, {
    data: { username: name, password: 'passwort123', displayName: name },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

const kopf = (s: Sitzung) => ({ authorization: `Bearer ${s.accessToken}` });

async function foto(http: APIRequestContext, wer: Sitzung, name: string): Promise<string> {
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf(wer),
      data: { kind: 'image', mime: 'image/png', size: PNG.length, fileName: name },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf(wer),
    multipart: { file: { name, mimeType: 'image/png', buffer: PNG } },
  });
  expect(hoch.ok(), `Hochladen: ${hoch.status()}`).toBeTruthy();
  const fertig = await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: kopf(wer),
    data: { width: 32, height: 32 },
  });
  expect(fertig.ok()).toBeTruthy();
  return upload.attachmentId as string;
}

async function feste(http: APIRequestContext, wer: Sitzung, art: string): Promise<string> {
  const liste = await (await http.get(`${API}/collections`, { headers: kopf(wer) })).json();
  const s = (liste.items as { id: string; art: string }[]).find((c) => c.art === art);
  expect(s, `Sammlung ${art}`).toBeTruthy();
  return s!.id;
}

async function eintraege(http: APIRequestContext, wer: Sitzung, sammlung: string) {
  const r = await http.get(`${API}/collections/${sammlung}/items`, { headers: kopf(wer) });
  expect(r.ok()).toBeTruthy();
  return (await r.json()).items as {
    attachment: { id: string; bearbeitetAus?: string; imChatGeteilt?: boolean };
  }[];
}

async function angemeldet(page: Page, sitzung: Sitzung) {
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
}

/** Kachel öffnen, Editor auf, mit `knopf` speichern. */
async function bearbeiten(page: Page, name: string, knopf: string) {
  await page.locator('.fil-tile-open', { hasText: name }).first().click();
  await page.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(page.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
  // Eine echte Änderung: drehen.
  const drehen = page.getByRole('button', { name: /Drehen|drehen/ }).first();
  if (await drehen.isVisible().catch(() => false)) await drehen.click();
  await page.getByRole('button', { name: knopf, exact: true }).click();
  await expect(page.locator('.bild-leinwand')).toBeHidden({ timeout: 30_000 });
}

test('In einer Sammlung bearbeiten: Fassung daneben, mit Verweis – und als Paar', async ({
  page,
}) => {
  const http = await request.newContext();
  const k = kennung();
  const anna = await konto(http, `bea${k}`);
  const berg = await foto(http, anna, `Berg ${k}.png`);
  const sammlung = await (
    await http.post(`${API}/collections`, { headers: kopf(anna), data: { name: `Urlaub ${k}` } })
  ).json();
  await http.post(`${API}/collections/${sammlung.id}/items`, {
    headers: kopf(anna),
    data: { attachmentId: berg },
  });

  await angemeldet(page, anna);
  await page.goto(`/dateien/${sammlung.id}`);
  await bearbeiten(page, `Berg ${k}`, 'In die Sammlung');

  // Der Betrachter schliessen; zwei Kacheln, eine mit ✎.
  await page.keyboard.press('Escape');
  await expect(page.locator('.fil-tile')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.locator('.fil-badge-bearbeitet')).toHaveCount(1);

  // Die Fassung nennt ihre Herkunft – und führt dorthin.
  await page
    .locator('.fil-tile', { has: page.locator('.fil-badge-bearbeitet') })
    .locator('.fil-tile-open')
    .click();
  const zeile = page.getByTestId('bearbeitung-zeile').last();
  await expect(zeile).toContainText(`Bearbeitete Version von Berg ${k}.png`);
  await page.keyboard.press('Escape');

  // „Bearbeitete Dateien“: Original und Fassung als Paar.
  const bearbeitet = await feste(http, anna, 'bearbeitet');
  await page.goto(`/dateien/${bearbeitet}`);
  const gruppe = page.locator('.fil-gruppe');
  await expect(gruppe).toHaveCount(1, { timeout: 15_000 });
  await expect(gruppe).toContainText('Paar');
  await expect(gruppe.locator('.fil-tile')).toHaveCount(2);
  await expect(gruppe.locator('.fil-tile').first()).toContainText(`Berg ${k}`);
  // Von Hand lässt sich nichts hinzufügen.
  await expect(page.getByRole('button', { name: /Dateien hinzufügen/ })).toHaveCount(0);
});

test('In der Sammlung eines Chats: erst nur bei mir, dann „Im Chat teilen“', async ({ page }) => {
  const http = await request.newContext();
  const k = kennung();
  const anna = await konto(http, `bca${k}`);
  const ben = await konto(http, `bcb${k}`);
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(anna),
      data: { type: 'group', title: `Chor ${k}`, memberIds: [ben.user.id] },
    })
  ).json();
  const probe = await foto(http, anna, `Probe ${k}.png`);
  const n = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf(anna),
    data: { type: 'image', attachmentIds: [probe] },
  });
  expect(n.ok()).toBeTruthy();
  const { id: sammlung } = await (
    await http.get(`${API}/conversations/${chat.id}/sammlung`, { headers: kopf(ben) })
  ).json();

  await angemeldet(page, ben);
  await page.goto(`/dateien/${sammlung}`);
  await bearbeiten(page, `Probe ${k}`, 'Speichern');
  await page.keyboard.press('Escape');

  // Ben: die Fassung, markiert „Nicht im Chat geteilt“.
  const offen = page.locator('.fil-tile', { hasText: 'Nicht im Chat geteilt' });
  await expect(offen).toHaveCount(1, { timeout: 15_000 });
  // Anna: nichts davon – und im Chat ist nichts angekommen.
  expect(await eintraege(http, anna, sammlung)).toHaveLength(1);
  const verlauf = await (
    await http.get(`${API}/conversations/${chat.id}/messages`, { headers: kopf(anna) })
  ).json();
  expect((verlauf.items as { type: string }[]).filter((m) => m.type !== 'system')).toHaveLength(1);

  await offen.getByRole('button', { name: 'Im Chat teilen' }).click();
  await expect(page.locator('.fil-tile', { hasText: 'Im Chat geteilt' })).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(page.locator('.fil-tile', { hasText: 'Nicht im Chat geteilt' })).toHaveCount(0);
  const beiAnna = await eintraege(http, anna, sammlung);
  expect(beiAnna).toHaveLength(2);
  expect(beiAnna.find((e) => e.attachment.bearbeitetAus === probe)?.attachment.imChatGeteilt).toBe(
    true,
  );
});
