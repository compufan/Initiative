import { expect, request, test, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Passwort ändern: Dieses Gerät bleibt angemeldet (es bekommt eine neue
 * Sitzung), jedes andere ist sofort draussen.
 */
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

test('Passwort ändern: hier angemeldet bleiben, das andere Gerät ist draussen', async ({
  browser,
}) => {
  const http = await request.newContext();
  const name = `pw${Math.random().toString(36).slice(2, 8)}`;
  await http.post(`${API}/auth/register`, {
    data: { username: name, password: 'passwort123', displayName: 'Paula' },
  });
  const anmelden = async (): Promise<Page> => {
    const page = await (await browser.newContext()).newPage();
    await page.goto('/');
    await ersteSchritteGesehen(page);
    await page.getByLabel('Benutzername').fill(name);
    await page.getByLabel('Passwort', { exact: true }).fill('passwort123');
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
    return page;
  };
  const hier = await anmelden();
  const dort = await anmelden();

  await hier.goto('/profil/einstellungen');
  await hier.getByRole('button', { name: '🔑 Passwort ändern' }).click();
  await hier.getByLabel('Aktuelles Passwort').fill('passwort123');
  await hier.getByLabel('Neues Passwort', { exact: true }).fill('neuesPasswort456');
  await hier.getByLabel('Neues Passwort wiederholen').fill('neuesPasswort456');
  await hier.getByRole('button', { name: 'Passwort speichern' }).click();
  await expect(hier.getByText('Passwort geändert').first()).toBeVisible();

  await dort.reload();
  await expect(dort.getByLabel('Passwort', { exact: true })).toBeVisible({ timeout: 15_000 });

  // Über die Übergabe (5 s) hinaus: Die alte Sitzung ist weg, die neue trägt.
  await hier.waitForTimeout(7_000);
  await hier.reload();
  await expect(hier.getByRole('button', { name: '🔑 Passwort ändern' })).toBeVisible({
    timeout: 15_000,
  });
  await hier.goto('/');
  await expect(hier.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
});
