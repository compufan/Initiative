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
 * Dateien & Sammlungen durch die echte Oberfläche.
 *
 * Der Kern ist nicht, dass etwas ankommt, sondern **wer was darf**. Deshalb
 * prüft dieser Test vor allem die Grenze: Anna sieht Bens Sammlung, weil beide
 * im selben Chat sind – und darf sie trotzdem nicht löschen.
 *
 * Chat und Anhang werden über die API vorbereitet. Das Verschicken von Dateien
 * hat mit `messenger.spec.ts` einen eigenen Test; hier soll nur das
 * Hinzufügen aus dem Chat und die Rechteansicht geprüft werden, und ein
 * Umweg über den Dateiwähler würde diesen Test nur brüchig machen.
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
  username: string;
}

function credentials(prefix: string) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    username: `${prefix}${suffix}`,
    password: 'passwort123',
    displayName: `${prefix.toUpperCase()} ${suffix}`,
  };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const daten = credentials(prefix);
  const antwort = await http.post(`${API}/auth/register`, { data: daten });
  expect(antwort.ok(), `Registrierung ${daten.username}: ${antwort.status()}`).toBeTruthy();
  return { ...(await antwort.json()), username: daten.username };
}

/** Eine angemeldete Seite, ohne den Anmeldebildschirm durchzuklicken. */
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

/** Öffnet das Menü einer Nachricht über „⋯“ (langes Drücken startet die Auswahl). */
async function nachrichtenMenue(page: Page, text: string) {
  const zeile = page.locator('.msg-row').filter({ hasText: text }).first();
  await expect(zeile).toBeVisible({ timeout: 15_000 });
  await zeile.hover();
  await zeile.getByRole('button', { name: 'Nachrichtenoptionen' }).click();
}

test('eine Datei aus dem Chat in eine Sammlung legen', async ({ browser, baseURL }) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const alsAnna = { authorization: `Bearer ${anna.accessToken}` };

  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: alsAnna,
      data: { type: 'direct', memberIds: [ben.user.id] },
    })
  ).json();

  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: alsAnna,
      data: { kind: 'image', mime: 'image/png', size: PNG.length, fileName: 'urlaub.png' },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: alsAnna,
    multipart: { file: { name: 'urlaub.png', mimeType: 'image/png', buffer: PNG } },
  });
  expect(hoch.ok(), `Hochladen: ${hoch.status()}`).toBeTruthy();
  await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: alsAnna,
    data: { width: 1, height: 1 },
  });
  await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: alsAnna,
    data: { type: 'image', body: 'Vom Urlaub', attachmentIds: [upload.attachmentId] },
  });
  // Fremde Bilder ablegen darf nur, wem der Besitzer es erlaubt – Vorgabe ist
  // „Nur ich“ (Einstellungen → Privatsphäre → Meine Bilder in Sammlungen).
  const erlaubt = await http.patch(`${API}/users/me`, {
    headers: alsAnna,
    data: { settings: { privacy: { bilderInSammlungen: 'ohneErweitern' } } },
  });
  expect(erlaubt.ok(), `Einstellung: ${erlaubt.status()}`).toBeTruthy();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const annaPage = await seiteFuer(browser, anna, wurzel);
  const benPage = await seiteFuer(browser, ben, wurzel);

  // ---- Ben legt die Datei aus dem Chat in eine neue Sammlung --------------
  await benPage.goto(`${wurzel}/chats/${chat.id}`);
  // Langes Drücken startet seit der Mehrfachauswahl die Auswahl (wie bei
  // WhatsApp); das Menü einer Nachricht liegt hinter „⋯“.
  await nachrichtenMenue(benPage, 'Vom Urlaub');

  await benPage.getByText('Zur Sammlung hinzufügen').click();
  await benPage.getByText('Neue Sammlung anlegen').click();
  const name = `Urlaubsbilder ${Date.now()}`;
  await benPage.locator('#col-name').fill(name);
  await benPage.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(benPage.getByText('Zur Sammlung hinzugefügt.')).toBeVisible({ timeout: 15_000 });

  // ---- Ben besitzt sie ---------------------------------------------------
  await benPage.goto(`${wurzel}/dateien`);
  await expect(benPage.getByText(name)).toBeVisible({ timeout: 15_000 });
  await benPage.getByText(name).click();
  await expect(benPage.getByText('urlaub.png').first()).toBeVisible({ timeout: 15_000 });
  await expect(benPage.getByRole('button', { name: 'Löschen' })).toBeVisible();

  // ---- Anna kommt über den Chat hinein, ohne eigenes Recht ---------------
  await annaPage.goto(`${wurzel}/dateien`);
  await expect(annaPage.getByText(name)).toBeVisible({ timeout: 15_000 });
  await annaPage.getByText(name).click();
  await expect(annaPage.getByText('urlaub.png').first()).toBeVisible({ timeout: 15_000 });
  await expect(annaPage.getByText('ansehen und ändern')).toBeVisible();
  // Aber löschen darf sie nicht: die Sammlung gehört Ben.
  await expect(annaPage.getByRole('button', { name: 'Löschen' })).toHaveCount(0);

  await http.dispose();
});

test('Sammlungen filtern und suchen wie die Chatliste', async ({ browser, baseURL }) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  const http = await request.newContext();
  const anna = await registrieren(http, 'filt');
  const kopf = { authorization: `Bearer ${anna.accessToken}` };
  for (const name of ['Urlaub Sommer', 'Vereinsfeier']) {
    const antwort = await http.post(`${API}/collections`, { headers: kopf, data: { name } });
    expect(antwort.ok(), `Sammlung ${name}: ${antwort.status()}`).toBeTruthy();
  }
  const page = await seiteFuer(browser, anna, wurzel);
  await page.goto(`${wurzel}/dateien`);
  const liste = page.getByRole('list', { name: 'Sammlungen' });
  await expect(liste.getByText('Urlaub Sommer')).toBeVisible({ timeout: 15_000 });
  await expect(liste.getByText('Vereinsfeier')).toBeVisible();

  // Suche nach dem Namen.
  const suche = page.getByRole('searchbox', { name: 'Sammlungen und Dateien suchen …' });
  await suche.fill('urlaub');
  await expect(liste.getByText('Urlaub Sommer')).toBeVisible();
  await expect(liste.getByText('Vereinsfeier')).toHaveCount(0);

  // Nichts passt: ein Hinweis statt einer leeren Seite, Zurücksetzen holt alles zurück.
  await suche.fill('gibt es nicht');
  await expect(page.getByRole('status').filter({ hasText: 'Keine Sammlung passt' })).toBeVisible();
  await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(liste.getByText('Vereinsfeier')).toBeVisible();

  // Art: „Meine Uploads“ gegen „Von mir angelegt“.
  const art = page.getByRole('group', { name: 'Art' });
  await art.getByRole('button', { name: 'Meine Uploads' }).click();
  await expect(liste.getByText('Urlaub Sommer')).toHaveCount(0);
  await expect(liste.getByText('Meine Uploads')).toBeVisible();
  await art.getByRole('button', { name: 'Meine Uploads' }).click();
  await art.getByRole('button', { name: 'Von mir angelegt' }).click();
  await expect(liste.getByText('Urlaub Sommer')).toBeVisible();
  await expect(liste.getByText('Vereinsfeier')).toBeVisible();
  await expect(liste.getByText('Meine Uploads')).toHaveCount(0);
  await http.dispose();
});
