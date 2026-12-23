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
 * Ohne Verbindung bleibt die App bedienbar.
 *
 * Ben hat Chat, Aufgabe und Kalender einmal gesehen. Dann ist das Netz weg:
 * Der Banner sagt es, Kalender und Chat zeigen den letzten Stand (Lesevorrat),
 * Abhaken und eine neue Nachricht warten auf dem Gerät. Ist das Netz zurück,
 * kommt beides genau einmal beim Server an.
 *
 * Ein Kaltstart ohne Netz (Neuladen) lässt sich gegen den Vite-Entwicklungs-
 * server nicht prüfen – dessen Module liegen nicht im Precache; das prüft
 * der gebaute Service Worker (`sw.ts`, Navigation → App-Schale).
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

test('offline: Kalender und Chat aus dem Vorrat, Abhaken und Nachricht warten und kommen nach', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const alsAnna = { authorization: `Bearer ${anna.accessToken}` };
  const titel = `Verein ${Date.now()}`;
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: alsAnna,
      data: { type: 'group', title: titel, memberIds: [ben.user.id] },
    })
  ).json();
  const aufgabe = await (
    await http.post(`${API}/aufgaben`, {
      headers: alsAnna,
      data: { conversationId: gruppe.id, titel: 'Stühle stellen', zustaendig: [ben.user.id] },
    })
  ).json();
  const beginn = new Date(Date.now() + 3_600_000);
  await http.post(`${API}/calendar/events`, {
    headers: alsAnna,
    data: {
      conversationId: gruppe.id,
      title: 'Sommerfest',
      startsAt: beginn.toISOString(),
      endsAt: new Date(beginn.getTime() + 7_200_000).toISOString(),
      attendeeIds: [ben.user.id],
    },
  });

  const wurzel = baseURL ?? 'http://localhost:5173';
  const page = await seiteFuer(browser, ben, wurzel);

  // Einmal online ansehen: Kalender, dann der Chat mit der Aufgabe.
  await page.getByRole('link', { name: 'Kalender' }).click();
  await expect(page.getByText('Sommerfest').first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('link', { name: 'Chats' }).click();
  await page.getByText(titel).first().click();
  const karte = page.getByRole('article', { name: 'Aufgabe: Stühle stellen' });
  await expect(karte).toBeVisible({ timeout: 15_000 });

  // ---- Netz weg -------------------------------------------------------------
  await page.context().setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toContainText(
    'sobald die Verbindung wieder da ist',
  );

  await karte.getByRole('checkbox', { name: 'Abhaken' }).click();
  await expect(karte.getByRole('checkbox', { name: 'Wieder öffnen' })).toBeVisible();
  await page.getByPlaceholder('Nachricht schreiben').fill('Bin unterwegs ohne Netz');
  await page.getByPlaceholder('Nachricht schreiben').press('Enter');
  await expect(page.getByText('Bin unterwegs ohne Netz')).toBeVisible();

  // Kalender aus dem Vorrat statt „Keine Verbindung“ (im Chat ist die
  // Leiste ausgeblendet – zurück zur Liste).
  await page.goBack();
  await page.getByRole('link', { name: 'Kalender' }).click();
  await expect(page.getByText('Sommerfest').first()).toBeVisible({ timeout: 10_000 });
  await page.getByRole('link', { name: 'Chats' }).click();
  await expect(page.getByText(titel).first()).toBeVisible();

  // ---- Netz zurück ------------------------------------------------------------
  await page.context().setOffline(false);
  await expect
    .poll(
      async () =>
        (await (await http.get(`${API}/aufgaben/${aufgabe.id}`, { headers: alsAnna })).json())
          .erledigtAt,
      { timeout: 30_000 },
    )
    .toBeTruthy();
  await expect
    .poll(
      async () => {
        const verlauf = await (
          await http.get(`${API}/conversations/${gruppe.id}/messages`, { headers: alsAnna })
        ).json();
        return (verlauf.items as { body?: string }[]).filter(
          (m) => m.body === 'Bin unterwegs ohne Netz',
        ).length;
      },
      { timeout: 30_000 },
    )
    .toBe(1);
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toHaveCount(0, {
    timeout: 15_000,
  });
});
