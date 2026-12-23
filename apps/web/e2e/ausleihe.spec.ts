import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * Ausleihe und Inventar.
 *
 * Anna trägt im Gruppenchat über „＋ → Ausleihe“ ihren Beamer ein. Ben fragt
 * an, Anna bestätigt, Ben gibt zurück, Anna bestätigt den Empfang – danach ist
 * der Beamer wieder da und steht im Verlauf.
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
  await page.evaluate(
    ({ werte, id }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      // „Erste Schritte“ gilt als gesehen – hier geht es um die Ausleihe.
      localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
    },
    {
      werte: {
        accessToken: sitzung.accessToken,
        refreshToken: sitzung.refreshToken,
        expiresAt: Date.now() + 3_600_000,
      },
      id: sitzung.user.id,
    },
  );
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

async function inventarOeffnen(page: Page, wurzel: string, chat: string) {
  await page.goto(`${wurzel}/chats/${chat}`);
  await page.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await page.getByText('Ausleihe', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ausleihe & Inventar' })).toBeVisible();
}

test('Beamer eintragen, ausleihen, zurückgeben und den Empfang bestätigen', async ({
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

  // ---- Anna trägt den Beamer ein --------------------------------------------
  const annaPage = await seiteFuer(browser, anna, wurzel);
  await inventarOeffnen(annaPage, wurzel, gruppe.id);
  await annaPage.getByRole('button', { name: '＋ Gegenstand eintragen' }).click();
  await annaPage.getByLabel('Was ist es?').fill('Beamer');
  await annaPage.getByLabel('Lagerort (optional)').fill('Vereinsheim, Schrank');
  await annaPage.getByRole('button', { name: 'Anlegen' }).click();
  await expect(annaPage.getByRole('button', { name: /Beamer/ })).toBeVisible();

  // ---- Ben fragt an -----------------------------------------------------------
  const benPage = await seiteFuer(browser, ben, wurzel);
  await inventarOeffnen(benPage, wurzel, gruppe.id);
  await benPage.getByRole('button', { name: /Beamer/ }).click();
  await benPage.getByRole('button', { name: 'Ausleihen', exact: true }).click();
  await benPage.getByLabel('Notiz zur Übergabe (optional)').fill('Für den Filmabend');
  await benPage.getByRole('button', { name: 'Ausleihen anfragen' }).click();
  await expect(benPage.getByText('Angefragt – der Besitzer bestätigt')).toBeVisible();
  await expect(benPage.locator('.inv-ausleihe')).toContainText('angefragt');

  // ---- Anna bestätigt (live, ohne Neuladen) -----------------------------------
  await expect(annaPage.getByRole('button', { name: /Wartet auf mich \(1\)/ })).toBeVisible();
  await annaPage.getByRole('button', { name: /Beamer/ }).click();
  await expect(annaPage.getByText('„Für den Filmabend“')).toBeVisible();
  await annaPage.getByRole('button', { name: 'Bestätigen' }).click();
  await expect(annaPage.getByTestId('inv-frei')).toHaveText('0 von 1');

  // ---- Ben gibt zurück ---------------------------------------------------------
  await expect(benPage.locator('.inv-ausleihe')).toContainText('ausgeliehen');
  await benPage.getByRole('button', { name: 'Zurückgeben' }).click();
  await expect(benPage.getByText('Rückgabe gemeldet – der Besitzer bestätigt')).toBeVisible();

  // ---- Anna bestätigt den Empfang ------------------------------------------------
  await annaPage.getByRole('button', { name: 'Rückgabe bestätigen' }).click();
  await expect(annaPage.getByTestId('inv-frei')).toHaveText('1 von 1');
  await expect(annaPage.getByText('Niemand hat etwas davon – alles da.')).toBeVisible();
  await expect(annaPage.getByText('Verlauf (1)')).toBeVisible();
});
