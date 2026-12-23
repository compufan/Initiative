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
 * Sitzungen: Anna legt über „＋ → Sitzung“ eine Sitzung mit Ben als
 * Protokollführung an und setzt einen TOP; Ben schlägt einen zweiten vor, Anna
 * nimmt ihn auf. In der laufenden Sitzung hält Ben einen Beschluss mit
 * Stimmen fest, nach dem Ende erstellt er das Protokoll und gibt es frei –
 * im Chat stehen danach die Notiz und das PDF.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Konto {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Konto> {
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

async function seiteFuer(browser: Browser, konto: Konto, wurzel: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(wurzel);
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: konto.accessToken,
    refreshToken: konto.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  // Rückfragen („Freigeben?“) bestätigen.
  page.on('dialog', (dialog) => void dialog.accept());
  return page;
}

test('Sitzung anlegen, TOPs sammeln, Beschluss festhalten, Protokoll als Notiz und PDF', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: { authorization: `Bearer ${anna.accessToken}` },
      data: { type: 'group', title: `Verein ${Date.now()}`, memberIds: [ben.user.id] },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const annaPage = await seiteFuer(browser, anna, wurzel);
  const benPage = await seiteFuer(browser, ben, wurzel);

  // ---- Anlegen über das Plus-Menü -------------------------------------------
  await annaPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await annaPage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await annaPage.getByText('Sitzung', { exact: true }).click();
  await annaPage.getByLabel('Titel').fill('Vorstandssitzung');
  await annaPage.getByLabel('Protokollführung').selectOption({ label: ben.user.displayName });
  await annaPage.getByRole('button', { name: 'Sitzung anlegen' }).click();
  await expect(annaPage).toHaveURL(/\/sitzung\//, { timeout: 15_000 });
  const sitzungUrl = annaPage.url();

  // TOP 1 setzt die Leitung direkt.
  await annaPage.getByRole('button', { name: '＋ TOP hinzufügen' }).click();
  await annaPage.getByLabel('Titel des TOP').fill('Kassenbericht');
  await annaPage.getByRole('button', { name: 'Aufnehmen', exact: true }).click();
  await expect(annaPage.getByText('TOP 1: Kassenbericht')).toBeVisible();

  // TOP 2 schlägt Ben über die Karte im Chat vor.
  await benPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await benPage.getByRole('link', { name: /Öffnen/ }).click();
  await expect(benPage).toHaveURL(sitzungUrl);
  await benPage.getByRole('button', { name: '＋ TOP vorschlagen' }).click();
  await benPage.getByLabel('Titel des TOP').fill('Sommerfest');
  await benPage.getByRole('button', { name: 'Vorschlagen', exact: true }).click();

  // Anna sieht den Vorschlag live und nimmt ihn auf.
  const vorschlag = annaPage.locator('.sitzung-top.is-vorschlag', { hasText: 'Sommerfest' });
  await expect(vorschlag).toBeVisible({ timeout: 15_000 });
  await vorschlag.getByRole('button', { name: 'Aufnehmen' }).click();
  await expect(annaPage.getByText('TOP 2: Sommerfest')).toBeVisible();

  // ---- Sitzung ------------------------------------------------------------
  await annaPage.getByRole('button', { name: '▶ Sitzung starten' }).click();
  // Ben führt Protokoll: Live-Modus beim ersten TOP.
  await expect(benPage.getByRole('heading', { name: 'TOP 1: Kassenbericht' })).toBeVisible({
    timeout: 15_000,
  });
  await benPage.getByLabel('Notizen zum TOP').fill('Die Kasse wurde *geprüft*.');
  await benPage.getByLabel('Beschlusstext').fill('Der Kassenbericht wird angenommen.');
  await benPage.getByLabel('Ja', { exact: true }).fill('5');
  await benPage.getByLabel('Nein', { exact: true }).fill('1');
  await benPage.getByLabel('Enthaltung', { exact: true }).fill('2');
  await expect(benPage.getByRole('status').filter({ hasText: 'angenommen' })).toBeVisible();
  await benPage.getByRole('button', { name: 'Beschluss festhalten' }).click();
  await expect(
    benPage.getByText('Ja 5 · Nein 1 · Enthaltung 2 – angenommen').first(),
  ).toBeVisible();

  await annaPage.getByRole('button', { name: '■ Sitzung beenden' }).click();

  // ---- Protokoll ------------------------------------------------------------
  await benPage.getByRole('button', { name: 'Protokoll erstellen' }).click();
  const text = benPage.getByLabel('Protokolltext');
  await expect(text).toHaveValue(/# Protokoll: Vorstandssitzung/, { timeout: 15_000 });
  await expect(text).toHaveValue(/## TOP 2: Sommerfest/);
  await expect(text).toHaveValue(/Ja 5 · Nein 1 · Enthaltung 2 – angenommen/);
  await benPage.getByRole('button', { name: 'Freigeben' }).click();
  await expect(benPage.getByText(/freigegeben am .* – unveränderlich/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(benPage.getByLabel('Protokolltext')).toHaveCount(0);

  // Im Chat: die Notiz (Überschrift fett) und das PDF.
  await annaPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await expect(annaPage.getByText('Protokoll: Vorstandssitzung').first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(annaPage.getByText(/Protokoll-Vorstandssitzung-.*\.pdf/).first()).toBeVisible();

  // Das PDF ist eines.
  const nachrichten = await (
    await http.get(`${API}/conversations/${gruppe.id}/messages`, {
      headers: { authorization: `Bearer ${anna.accessToken}` },
    })
  ).json();
  const pdf = nachrichten.items
    .flatMap((n: { attachments?: { mime: string; url: string }[] }) => n.attachments ?? [])
    .find((a: { mime: string }) => a.mime === 'application/pdf');
  expect(pdf).toBeTruthy();
  const datei = await http.get(pdf.url.startsWith('http') ? pdf.url : `${API_URL}${pdf.url}`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
  });
  expect(datei.ok()).toBeTruthy();
  const inhalt = (await datei.body()).toString('latin1');
  expect(inhalt.startsWith('%PDF-1.4')).toBe(true);
  expect(inhalt).toContain('Kassenbericht');
});
