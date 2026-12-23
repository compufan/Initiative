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
 * Kasse: Anna (Admin der Gruppe) legt einen Monatsbeitrag fest und trägt ein,
 * dass Ben für drei Monate bezahlt hat. Ben sieht danach „Bezahlt bis …“.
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
  expect(antwort.ok()).toBeTruthy();
  return antwort.json();
}

async function seiteFuer(browser: Browser, sitzung: Sitzung, wurzel: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(wurzel);
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

test('Monatsbeitrag festlegen, Zahlung für drei Monate erfassen, Mitglied sieht „bezahlt bis“', async ({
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

  // ---- Beitrag festlegen ---------------------------------------------------
  await annaPage.goto(`${wurzel}/ausgaben?kasse=${gruppe.id}`);
  await expect(annaPage.getByRole('tab', { name: 'Kasse' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await annaPage.getByRole('button', { name: 'Beitrag festlegen' }).click();
  await annaPage.getByLabel('Betrag je Zeitraum').fill('10,00');
  // „Ab“ steht auf dem Ersten dieses Monats, „monatlich“ ist vorgewählt.
  await annaPage.getByRole('button', { name: 'Speichern' }).click();
  await expect(annaPage.getByText(/Mitgliedsbeitrag: 10,00\s€ monatlich/)).toBeVisible();

  // ---- Zahlung für drei Monate --------------------------------------------
  const zeile = annaPage.getByTestId('kasse-zeile').filter({ hasText: ben.user.displayName });
  await expect(zeile).toContainText(/offen|überfällig/);
  await zeile.getByRole('button', { name: new RegExp(ben.user.displayName) }).click();
  await zeile.getByRole('button', { name: 'Zahlung erfassen' }).click();
  const blatt = annaPage.getByRole('dialog', { name: 'Zahlung erfassen' });
  await expect(blatt.getByLabel('Wer hat bezahlt?')).toHaveValue(ben.user.id);
  await expect(blatt.getByLabel('Anzahl')).toHaveValue('3');
  await expect(blatt.getByLabel('Betrag', { exact: true })).toHaveValue('30,00');
  await expect(blatt.getByTestId('kasse-zeitraum')).toContainText(' bis ');
  await blatt.getByRole('button', { name: 'Eintragen' }).click();
  await expect(zeile).toContainText('bis ');

  // ---- Ben sieht, bis wann er bezahlt hat ---------------------------------
  const heute = new Date();
  const letzter = new Date(heute.getFullYear(), heute.getMonth() + 3, 0);
  const zwei = (n: number) => String(n).padStart(2, '0');
  const erwartet = `${zwei(letzter.getDate())}.${zwei(letzter.getMonth() + 1)}.${letzter.getFullYear()}`;

  const benPage = await seiteFuer(browser, ben, wurzel);
  await benPage.goto(`${wurzel}/ausgaben?kasse=${gruppe.id}`);
  const mein = benPage.getByTestId('kasse-mein');
  await expect(mein).toContainText(`Bezahlt bis ${erwartet}`);
  // Fremde Konten sieht Ben nicht (Voreinstellung der Gruppe).
  await expect(benPage.getByRole('heading', { name: 'Wer hat bezahlt?' })).toHaveCount(0);
  await expect(benPage.getByRole('button', { name: 'Ich habe bezahlt' })).toBeVisible();
});
