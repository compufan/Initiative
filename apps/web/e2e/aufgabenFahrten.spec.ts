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
 * Aufgaben und Mitfahrgelegenheiten.
 *
 * 1. Anna legt im Gruppenchat über „＋ → Aufgabe“ eine Aufgabe für Ben mit
 *    Frist an; Ben hakt sie auf der Karte ab, Anna sieht „Erledigt von“.
 * 2. Am Termin bietet Ben eine Fahrt mit zwei Plätzen an, Anna fragt einen
 *    Platz an, Ben nimmt sie mit – es bleibt ein Platz frei.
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

test('Aufgabe mit Zuständigkeit und Frist anlegen und abhaken; Mitfahrt anbieten und bestätigen', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const alsAnna = { authorization: `Bearer ${anna.accessToken}` };
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: alsAnna,
      data: { type: 'group', title: `Verein ${Date.now()}`, memberIds: [ben.user.id] },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const annaPage = await seiteFuer(browser, anna, wurzel);
  const benPage = await seiteFuer(browser, ben, wurzel);

  // ---- Aufgabe anlegen -----------------------------------------------------
  await annaPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await annaPage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await annaPage.getByText('Aufgabe', { exact: true }).click();
  await annaPage.getByLabel('Was ist zu tun?').fill('Getränke besorgen');
  await annaPage.getByRole('checkbox', { name: ben.user.displayName }).check();
  const morgen = new Date(Date.now() + 86_400_000);
  const zwei = (n: number) => String(n).padStart(2, '0');
  await annaPage
    .getByLabel('Frist (optional)')
    .fill(`${morgen.getFullYear()}-${zwei(morgen.getMonth() + 1)}-${zwei(morgen.getDate())}T18:00`);
  await annaPage.getByLabel('Erinnerung').selectOption('60');
  await annaPage.getByRole('button', { name: 'Aufgabe anlegen' }).click();

  const annasKarte = annaPage.getByRole('article', { name: 'Aufgabe: Getränke besorgen' });
  await expect(annasKarte).toBeVisible({ timeout: 15_000 });
  await expect(annasKarte).toContainText(ben.user.displayName);
  await expect(annasKarte).toContainText('morgen 18:00');

  // ---- Ben hakt ab --------------------------------------------------------
  await benPage.goto(`${wurzel}/chats/${gruppe.id}`);
  const bensKarte = benPage.getByRole('article', { name: 'Aufgabe: Getränke besorgen' });
  await expect(bensKarte).toBeVisible({ timeout: 15_000 });
  await bensKarte.getByRole('checkbox', { name: 'Abhaken' }).click();
  await expect(bensKarte.getByRole('checkbox', { name: 'Wieder öffnen' })).toBeVisible();
  // Live bei Anna.
  await expect(annasKarte).toContainText('Erledigt von', { timeout: 15_000 });

  // ---- Mitfahrt ------------------------------------------------------------
  const beginn = new Date(Date.now() + 3 * 86_400_000);
  const termin = await (
    await http.post(`${API}/calendar/events`, {
      headers: alsAnna,
      data: {
        conversationId: gruppe.id,
        title: 'Ausflug',
        startsAt: beginn.toISOString(),
        endsAt: new Date(beginn.getTime() + 7_200_000).toISOString(),
        attendeeIds: [ben.user.id],
      },
    })
  ).json();

  await benPage.goto(`${wurzel}/kalender/termin/${termin.id}`);
  const benFahrten = benPage.locator('section', {
    has: benPage.getByRole('heading', { name: 'Mitfahrgelegenheiten' }),
  });
  await benFahrten.getByRole('button', { name: /Ich fahre/ }).click();
  await benFahrten.getByLabel('Abfahrtsort (optional)').fill('Bahnhof');
  await benFahrten.getByLabel('Freie Plätze').fill('2');
  await benFahrten.getByRole('button', { name: 'Fahrt anbieten' }).click();
  await expect(benFahrten).toContainText('2 von 2 Plätzen frei');

  await annaPage.goto(`${wurzel}/kalender/termin/${termin.id}`);
  const annaFahrten = annaPage.locator('section', {
    has: annaPage.getByRole('heading', { name: 'Mitfahrgelegenheiten' }),
  });
  await expect(annaFahrten).toContainText('ab Bahnhof', { timeout: 15_000 });
  await annaFahrten.getByRole('button', { name: 'Platz anfragen' }).click();
  await expect(annaFahrten).toContainText('wartet auf Bestätigung');

  // Ben sieht die Anfrage live und nimmt Anna mit.
  await expect(benFahrten).toContainText('möchte mit', { timeout: 15_000 });
  await benFahrten.getByRole('button', { name: 'Mitnehmen' }).click();
  await expect(benFahrten).toContainText('1 von 2 Plätzen frei');
  await expect(benFahrten).toContainText(`Mit dabei: ${anna.user.displayName}`);
  await expect(annaFahrten).toContainText('Du fährst hier mit', { timeout: 15_000 });
});
