import { expect, test, type Browser, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Bildschirm teilen im 1:1-Anruf – zwei Browser, ein Sprachanruf, dann teilt
 * Anna ihren Bildschirm. Chromium wählt die Quelle selbst
 * (`--auto-select-desktop-capture-source`), ohne Fenster zum Aussuchen.
 * Ohne Bildschirmaufnahme im Browser (etwa ohne Anzeige) überspringt sich der
 * Test mit Grund.
 */

test.use({
  launchOptions: {
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--auto-select-desktop-capture-source=Entire screen',
    ],
  },
});

function konto(prefix: string) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    username: `${prefix}${suffix}`,
    password: 'passwort123',
    displayName: `${prefix.toUpperCase()} ${suffix}`,
  };
}
type Konto = ReturnType<typeof konto>;

async function registrieren(browser: Browser, wer: Konto): Promise<Page> {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.getByRole('button', { name: /Noch kein Konto/ }).click();
  await page.getByLabel('Benutzername').fill(wer.username);
  await page.getByLabel('Anzeigename').fill(wer.displayName);
  await page.getByLabel('Passwort', { exact: true }).fill(wer.password);
  await page.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible();
  return page;
}

const anrufStatus = (page: Page) => page.locator('#anruf-status');

test('Sprachanruf: Bildschirm teilen und beenden', async ({ browser, isMobile }) => {
  const anna = konto('anna');
  const bodo = konto('bodo');
  const annaSeite = await registrieren(browser, anna);
  const bodoSeite = await registrieren(browser, bodo);

  const aufnahme = await annaSeite.evaluate(async () => {
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: true });
      s.getTracks().forEach((t) => t.stop());
      return true;
    } catch {
      return false;
    }
  });
  test.skip(!aufnahme, 'Chromium liefert hier keine Bildschirmaufnahme');

  await annaSeite.getByRole('button', { name: 'Neuer Chat' }).click();
  await annaSeite.getByPlaceholder('Wen möchtest du anschreiben?').fill(bodo.username);
  await annaSeite.getByText(bodo.displayName).first().click();
  await annaSeite.getByPlaceholder('Nachricht schreiben').fill('Ich zeig dir was');
  await annaSeite.getByRole('button', { name: 'Senden' }).click();
  await bodoSeite.goto('/chats');
  await bodoSeite.getByText(anna.displayName).first().click();
  await expect(bodoSeite.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  await annaSeite.getByRole('button', { name: 'Anrufen' }).click();
  await bodoSeite.getByRole('button', { name: 'Annehmen' }).click({ timeout: 15_000 });
  await expect(anrufStatus(annaSeite)).toContainText('Verbunden', { timeout: 30_000 });
  await expect(anrufStatus(bodoSeite)).toContainText('Verbunden', { timeout: 30_000 });
  // Sprachanruf: noch kein Bild.
  await expect(bodoSeite.locator('video.anruf-fern')).toHaveCount(0);

  const teilen = annaSeite.getByRole('button', { name: 'Bildschirm teilen' });
  if (isMobile) {
    // Handy und Tablet (Projekt „mobile“): Der Browser kann dort nicht teilen,
    // auch wenn es getDisplayMedia gibt – der Knopf sagt es, statt zu scheitern.
    await expect(teilen).toHaveAttribute('aria-disabled', 'true');
    await expect(teilen).toHaveAttribute('title', /geht auf Handy und Tablet im Browser nicht/);
    await annaSeite.getByRole('button', { name: 'Auflegen' }).click();
    await expect(anrufStatus(bodoSeite)).toContainText('Anruf beendet', { timeout: 15_000 });
    return;
  }
  await teilen.click();
  await expect(annaSeite.getByTestId('anruf-teilt')).toHaveText('Du teilst deinen Bildschirm');
  await expect(annaSeite.getByRole('button', { name: 'Teilen beenden' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(bodoSeite.getByTestId('anruf-teilt')).toContainText('teilt den Bildschirm');
  const fern = bodoSeite.locator('video.anruf-fern-bildschirm');
  await expect
    .poll(() => fern.evaluate((v: HTMLVideoElement) => v.videoWidth).catch(() => 0), {
      timeout: 20_000,
    })
    .toBeGreaterThan(0);

  await annaSeite.getByRole('button', { name: 'Teilen beenden' }).click();
  await expect(bodoSeite.getByTestId('anruf-teilt')).toHaveCount(0, { timeout: 10_000 });
  await expect(bodoSeite.locator('video.anruf-fern')).toHaveCount(0);
  await expect(annaSeite.getByRole('button', { name: 'Bildschirm teilen' })).toBeVisible();

  await annaSeite.getByRole('button', { name: 'Auflegen' }).click();
  await expect(anrufStatus(bodoSeite)).toContainText('Anruf beendet', { timeout: 15_000 });
});
