import { expect, request, test } from '@playwright/test';

/**
 * Einstellungen → Verwaltung → „Übersicht“: Ein Admin sieht Nutzerzahlen,
 * Speicher, Sicherung, Dienste und Fehler; ein Nicht-Admin bekommt 403.
 *
 * Braucht eine API mit `ADMIN_PASSWORD` (wie `adminKalt.spec.ts`; Passwort in
 * `E2E_ADMIN_PASSWORT`, Vorgabe `admin-passwort-e2e`). Ohne überspringt sich
 * der Admin-Teil mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';

async function konto() {
  const http = await request.newContext();
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: { username: `ueb${suffix}`, password: 'passwort123', displayName: `Übersicht ${suffix}` },
  });
  expect(antwort.ok(), `Registrieren: ${antwort.status()}`).toBeTruthy();
  const sitzung = await antwort.json();
  return { http, token: sitzung.accessToken as string };
}

test('Verwaltung: Admin sieht die Übersicht, Nicht-Admin bekommt 403', async ({
  page,
  baseURL,
}) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  const { http, token } = await konto();
  const kopf = { authorization: `Bearer ${token}` };

  // Vor dem Aufschliessen: kein Zugriff.
  expect((await http.get(`${API}/admin/uebersicht`, { headers: kopf })).status()).toBe(403);

  const stand = await (await http.get(`${API}/admin/status`, { headers: kopf })).json();
  test.skip(!stand.available, 'API ohne ADMIN_PASSWORD – siehe Kopf dieser Datei');
  const auf = await http.post(`${API}/admin/unlock`, {
    headers: kopf,
    data: { password: PASSWORT },
  });
  expect(auf.ok(), `Aufschliessen: ${auf.status()}`).toBeTruthy();

  await page.goto(wurzel);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: token,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(`${wurzel}/verwaltung`);

  const karte = page.getByTestId('admin-uebersicht');
  await expect(karte.getByRole('heading', { name: 'Übersicht' })).toBeVisible({ timeout: 15_000 });
  await expect(karte).toContainText('aktiv (24 h)');
  await expect(karte).toContainText('Platte des Servers');
  await expect(karte).toContainText('Datenbank');
  await expect(karte.getByRole('heading', { name: 'Sicherung' })).toBeVisible();
  await expect(karte.getByRole('heading', { name: 'Dienste' })).toBeVisible();
  await expect(karte).toContainText('Mailversand');
  await expect(karte).toContainText(/Version/);
  // Ohne Storage Box: als „nicht eingerichtet“, nicht als Fehler.
  await expect(karte).toContainText('Storage Box: nicht eingerichtet');

  // Von Hand aktualisieren geht.
  await karte.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(karte.getByRole('button', { name: 'Aktualisieren' })).toBeEnabled();
  await http.dispose();
});
