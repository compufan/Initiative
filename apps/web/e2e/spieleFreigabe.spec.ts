import { expect, request, test } from '@playwright/test';
import { credentials, signUp } from './pressenHilfen.js';
import { spieleSetzen, wegwerfAdmin } from './hilfen/spieleFreigabe.js';

/**
 * Verwaltung → „Spiele dieser Instanz“ (Standard: alles aus).
 *
 * Ein Admin hakt Pressen an: Ein Mitglied, das schon in der App ist, sieht
 * ohne Neuladen den Eintrag „Spiele“ in der Leiste und in der Übersicht nur
 * Pressen (mit „Gegen den Spiegel“). Ausgeschaltet verschwindet beides wieder.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';

test.afterAll(() => spieleSetzen(['tic-tac-toe', 'connect-four', 'pressen']));

test('Admin schaltet Pressen ein und wieder aus – Mitglieder sehen es sofort', async ({
  browser,
  baseURL,
}) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  await spieleSetzen([]);

  // Ein gewöhnliches Mitglied: keine Spiele, kein Eintrag in der Leiste.
  const mitglied = await signUp(browser, credentials('mitspiel'));
  const leiste = mitglied.getByRole('navigation', { name: 'Hauptnavigation' });
  await expect(leiste.getByRole('link', { name: 'Chats' })).toBeVisible();
  await expect(leiste.getByRole('link', { name: 'Spiele' })).toHaveCount(0);
  // … und kein Strichmännchen in den Einstellungen.
  const maennchen = mitglied.locator('#prf-spiele-title');
  await mitglied.goto(`${wurzel}/profil/einstellungen`);
  await expect(
    mitglied.getByTestId('ich-auf-fotos').or(mitglied.locator('.card')).first(),
  ).toBeVisible();
  await expect(maennchen).toHaveCount(0);

  // Gegenprobe: Der Server lehnt ein ausgeschaltetes Spiel ab.
  const http = await request.newContext();
  const token = await wegwerfAdmin();
  const abgelehnt = await http.post(`${API_URL}/api/v1/games/sessions`, {
    headers: { authorization: `Bearer ${token}` },
    data: { gameKey: 'pressen', opponentIds: [] },
  });
  expect(abgelehnt.status()).toBe(403);
  expect((await abgelehnt.json()).error.code).toBe('spiel_aus');
  await http.dispose();

  // Der Admin in der Verwaltung.
  const adminKontext = await browser.newContext();
  const admin = await adminKontext.newPage();
  await admin.goto(wurzel);
  await admin.evaluate(
    (werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)),
    {
      accessToken: token,
      expiresAt: Date.now() + 3_600_000,
    },
  );
  await admin.goto(`${wurzel}/verwaltung`);
  const karte = admin.getByTestId('spiele-freigabe');
  await expect(karte.getByRole('heading', { name: 'Spiele dieser Instanz' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(karte).toContainText(
    'Neue Spiele sind zunächst aus und müssen hier eingeschaltet werden.',
  );
  for (const spiel of ['tic-tac-toe', 'connect-four', 'pressen']) {
    await expect(karte.getByTestId(`spiel-freigabe-${spiel}`)).not.toBeChecked();
  }
  await karte.getByTestId('spiel-freigabe-pressen').check();
  await karte.getByTestId('spiele-freigabe-speichern').click();
  await expect(karte.getByTestId('spiele-freigabe-speichern')).toBeDisabled();

  // Das Mitglied: ohne Neuladen.
  await expect(leiste.getByRole('link', { name: 'Spiele' })).toBeVisible({ timeout: 15_000 });
  await expect(maennchen).toBeVisible();
  await leiste.getByRole('link', { name: 'Spiele' }).click();
  await expect(mitglied.getByTestId('spiegel-karte')).toBeVisible();
  const katalog = mitglied.getByRole('region', { name: 'Spiele' });
  await expect(katalog.getByRole('heading', { name: 'Pressen' })).toBeVisible();
  await expect(katalog.getByRole('heading', { name: 'Tic Tac Toe' })).toHaveCount(0);

  // Wieder aus.
  await karte.getByTestId('spiel-freigabe-pressen').uncheck();
  await karte.getByTestId('spiele-freigabe-speichern').click();
  await expect(
    mitglied.getByText('Für diese Gemeinschaft sind keine Spiele eingeschaltet.'),
  ).toBeVisible({ timeout: 15_000 });
  await expect(leiste.getByRole('link', { name: 'Spiele' })).toHaveCount(0);
  await expect(mitglied.getByTestId('spiegel-karte')).toHaveCount(0);

  await adminKontext.close();
  await mitglied.context().close();
});
