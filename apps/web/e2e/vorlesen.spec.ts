import { expect, request, test, type Page } from '@playwright/test';
import { chatAnlegen, konto, type Sitzung } from './hilfen/anruf.js';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Das Laden und Sprechen selbst braucht die echte Stimme (60 MB, über den
 * Server von Hugging Face) – nur mit ECHTE_STIMME=1. Sonst bis zum Angebot.
 */
const ECHT = process.env.ECHTE_STIMME === '1';
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

async function anmelden(page: Page, s: Sitzung): Promise<void> {
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((t) => localStorage.setItem('initiative.tokens', JSON.stringify(t)), {
    accessToken: s.accessToken,
    refreshToken: s.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
}

test('Vorlesen: Nachricht wählen, Stimme laden, hören, steuern', async ({ page }) => {
  test.setTimeout(ECHT ? 150_000 : 60_000);
  const http = await request.newContext();
  const [a, b] = [await konto(http, 'Leser'), await konto(http, 'Leser')];
  const chat = await chatAnlegen(http, a, [b]);
  for (const body of [
    'Hallo Anna, das Grillfest beginnt am Samstag um 18:30 Uhr. Bringst du bitte die Bänke mit?',
    'Ja, das mache ich gerne.',
  ]) {
    const r = await http.post(`${API}/conversations/${chat}/messages`, {
      headers: { authorization: `Bearer ${b.accessToken}` },
      data: { type: 'text', body, clientId: crypto.randomUUID() },
    });
    expect(r.ok()).toBeTruthy();
  }
  await anmelden(page, a);
  await page.goto(`/chats/${chat}`);
  const blase = page.getByText('das Grillfest beginnt').first();
  await expect(blase).toBeVisible();
  await blase.click({ button: 'right' });
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('button', { name: 'Ab hier alles vorlesen' }).click();

  const blatt = page.getByTestId('stimme-laden');
  await expect(blatt).toContainText('Deutsch');
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/vl1.png` });
  if (!ECHT) return;

  await blatt.getByRole('button', { name: 'Herunterladen' }).click();
  await blatt.getByRole('button', { name: 'Jetzt vorlesen' }).click({ timeout: 60_000 });
  const leiste = page.getByTestId('vorlese-leiste');
  await expect(leiste).toContainText('Grillfest', { timeout: 60_000 });
  // Gleich anhalten: Sonst ist die Stimme weiter, als der Test glaubt.
  await leiste.getByRole('button', { name: 'Pause' }).click();
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/vl2.png` });
  await leiste.getByRole('button', { name: 'Weiter vorlesen' }).click();
  await leiste.getByRole('button', { name: 'Pause' }).click();
  await leiste.getByRole('button', { name: 'Einen Satz weiter' }).click();
  await expect(leiste).toContainText('Bänke');
  // Von selbst weiter bis zum Schluss, dann ist die Leiste fort.
  await expect(leiste).toContainText('das mache ich gerne', { timeout: 60_000 });
  await expect(leiste).toBeHidden({ timeout: 30_000 });

  // Und jede andere Seite über den Knopf oben.
  await page.goto('/profil/einstellungen');
  await page.getByTestId('vorlese-knopf').first().click();
  await expect(leiste).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('vorlese-leiste')).toContainText(/\p{L}{3}/u, { timeout: 60_000 });
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/vl3.png` });
  await leiste.getByRole('button', { name: 'Vorlesen beenden' }).click();
  await expect(leiste).toBeHidden();
});
