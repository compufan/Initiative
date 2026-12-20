import { expect, request, test } from '@playwright/test';

/**
 * Übersetzen über das eigene LibreTranslate: Aktion im Nachrichtenmenü,
 * Übersetzung unter dem Original, „Original zeigen“, Zielsprache aus den
 * Einstellungen.
 *
 * Braucht eine API mit `UEBERSETZEN_URL` auf einen (nachgeahmten) Dienst, der
 * `[ziel] text` antwortet. Ohne eingerichteten Dienst überspringt sich der
 * Test mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

test('Nachricht übersetzen und Original zeigen', async ({ page, baseURL }) => {
  const http = await request.newContext();
  const suffix = Math.random().toString(36).slice(2, 8);
  const konto = async (vorne: string) => {
    const antwort = await http.post(`${API}/auth/register`, {
      data: {
        username: `${vorne}${suffix}`,
        password: 'passwort123',
        displayName: `${vorne} ${suffix}`,
      },
    });
    expect(antwort.ok(), `Registrieren ${antwort.status()}`).toBeTruthy();
    return (await antwort.json()) as { accessToken: string; user: { id: string } };
  };
  const anna = await konto('uanna');
  const bodo = await konto('ubodo');
  const kopf = (wer: { accessToken: string }) => ({ authorization: `Bearer ${wer.accessToken}` });
  const stand = await (
    await http.get(`${API}/uebersetzen/sprachen`, { headers: kopf(bodo) })
  ).json();
  test.skip(!stand.an || stand.sprachen.length === 0, 'API ohne UEBERSETZEN_URL');

  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(anna),
      data: { type: 'direct', memberIds: [bodo.user.id] },
    })
  ).json();
  const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf(anna),
    data: { type: 'text', body: '*Good* morning' },
  });
  expect(gesendet.ok()).toBeTruthy();

  const wurzel = baseURL ?? 'http://localhost:5173';
  await page.goto(wurzel);
  await page.evaluate(
    (werte) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem('initiative.uebersetzen-ziel', 'de');
    },
    { accessToken: bodo.accessToken, expiresAt: Date.now() + 3_600_000 },
  );
  await page.goto(`${wurzel}/chats/${chat.id}`);
  const zeile = page.locator('.msg-row').filter({ hasText: 'morning' }).last();
  await expect(zeile).toBeVisible();
  await zeile.getByRole('button', { name: 'Nachrichtenoptionen' }).click();
  await page.getByRole('button', { name: 'Übersetzen' }).click();

  // Unter dem Original, ohne Formatierungsmarken an den Dienst.
  await expect(zeile.locator('.msg-uebersetzung-text')).toHaveText('[de] Good morning');
  await expect(zeile.getByText('Übersetzt aus Englisch')).toBeVisible();
  await expect(zeile.locator('strong', { hasText: 'Good' })).toBeVisible();

  await zeile.getByRole('button', { name: 'Original zeigen' }).click();
  await expect(zeile.locator('.msg-uebersetzung-text')).toHaveCount(0);
  await zeile.getByRole('button', { name: 'Übersetzung zeigen' }).click();
  await expect(zeile.locator('.msg-uebersetzung-text')).toHaveText('[de] Good morning');

  // Zielsprache in den Einstellungen umstellen – die nächste Übersetzung folgt ihr.
  await page.goto(`${wurzel}/profil/einstellungen#uebersetzen`);
  await page.getByLabel('Übersetzen in').selectOption('en');
  await page.goto(`${wurzel}/chats/${chat.id}`);
  await zeile.getByRole('button', { name: 'Nachrichtenoptionen' }).click();
  await page.getByRole('button', { name: 'Übersetzen' }).click();
  await expect(zeile.locator('.msg-uebersetzung-text')).toHaveText('[en] Good morning');
  await http.dispose();
});
