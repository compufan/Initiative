import { expect, request, test } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Passwort vergessen: Admin erzeugt einen Einmal-Code, das Mitglied löst ihn
 * am Anmeldebildschirm ein und meldet sich mit dem neuen Passwort an – und
 * sieht dabei den Hinweis auf die Rücksetzung.
 *
 * Braucht eine API mit `ADMIN_PASSWORD` (Vorgabe `admin-passwort-e2e`, siehe
 * `E2E_ADMIN_PASSWORT`) und `RATE_LIMIT=false`. Ohne Passwort überspringt
 * sich der Test mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';

test('Passwort per Admin-Code zurücksetzen', async ({ page, baseURL }) => {
  const http = await request.newContext();
  const suffix = Math.random().toString(36).slice(2, 8);
  const konto = async (vorne: string) => {
    const antwort = await http.post(`${API}/auth/register`, {
      data: { username: `${vorne}${suffix}`, password: 'altespasswort', displayName: vorne },
    });
    expect(antwort.ok(), `Registrieren ${antwort.status()}`).toBeTruthy();
    return (await antwort.json()) as { accessToken: string; user: { id: string } };
  };
  const admin = await konto('pwadm');
  const kopf = { authorization: `Bearer ${admin.accessToken}` };
  const stand = await (await http.get(`${API}/admin/status`, { headers: kopf })).json();
  test.skip(!stand.available, 'API ohne ADMIN_PASSWORD');
  const auf = await http.post(`${API}/admin/unlock`, {
    headers: kopf,
    data: { password: PASSWORT },
  });
  expect(auf.ok()).toBeTruthy();
  const mitglied = await konto('pwmit');

  // Admin: Code in der Verwaltung erzeugen.
  const wurzel = baseURL ?? 'http://localhost:5173';
  await page.goto(wurzel);
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: admin.accessToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(`${wurzel}/verwaltung`);
  const zeile = page.locator('li', { hasText: `@pwmit${suffix}` });
  await zeile.getByRole('button', { name: 'Notfall-Code' }).click();
  // Notfallweg: erst nach Häkchen und Begründung.
  await expect(page.getByRole('button', { name: 'Code erzeugen' })).toBeDisabled();
  await page.getByLabel('Identität persönlich geprüft').check();
  await page.getByLabel(/Begründung/).fill('Im Training persönlich gesprochen');
  await page.getByRole('button', { name: 'Code erzeugen' }).click();
  const code = (await page.getByTestId('passwort-code').innerText()).trim();
  expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  await expect(zeile.getByRole('button', { name: 'Code zurückziehen' })).toBeVisible();

  // Mitglied: frischer Browser-Zustand, Code einlösen.
  await page.evaluate(() => localStorage.clear());
  await page.context().clearCookies();
  await page.goto(wurzel);
  await page.getByRole('button', { name: 'Notfall-Code vom Admin' }).click();
  await page.getByLabel('Benutzername').fill(`pwmit${suffix}`);
  await page.getByLabel('Code vom Admin').fill(code.toLowerCase());
  await page.getByLabel('Neues Passwort').fill('neuespasswort');
  await page.getByRole('button', { name: 'Passwort neu setzen' }).click();
  await expect(page.getByText('Neues Passwort gesetzt')).toBeVisible();

  // Die alte Sitzung des Mitglieds ist widerrufen.
  const alt = await http.get(`${API}/auth/me`, {
    headers: { authorization: `Bearer ${mitglied.accessToken}` },
  });
  expect(alt.status()).toBe(401);

  await page.getByLabel('Passwort').fill('neuespasswort');
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByText(/über einen Admin-Code zurückgesetzt am/)).toBeVisible();
  await http.dispose();
});
