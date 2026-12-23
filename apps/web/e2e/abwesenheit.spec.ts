import { expect, test, type Browser, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Abwesenheit: Anna trägt sich in „Profil → Abwesenheit“ als im Urlaub ein,
 * mit automatischer Antwort. Bodo sieht es im Chatkopf, schreibt – und
 * bekommt genau eine automatische Antwort.
 */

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
  const context = await browser.newContext();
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

function datum(tage: number): string {
  const d = new Date(Date.now() + tage * 86_400_000);
  const zwei = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
}

test('Abwesenheit eintragen: Chatkopf, Profil und automatische Antwort', async ({ browser }) => {
  const anna = konto('anna');
  const bodo = konto('bodo');
  const annaSeite = await registrieren(browser, anna);
  const bodoSeite = await registrieren(browser, bodo);

  // Bodo schreibt Anna an (damit es den Direktchat gibt).
  await bodoSeite.getByRole('button', { name: 'Neuer Chat' }).click();
  await bodoSeite.getByPlaceholder('Wen möchtest du anschreiben?').fill(anna.username);
  await bodoSeite.getByText(anna.displayName).first().click();
  await bodoSeite.getByPlaceholder('Nachricht schreiben').fill('Hallo Anna');
  await bodoSeite.getByRole('button', { name: 'Senden' }).click();

  // Anna: Profil → Abwesenheit.
  await annaSeite.goto('/profil');
  const karte = annaSeite.locator('section', {
    has: annaSeite.getByRole('heading', { name: 'Abwesenheit' }),
  });
  await karte.getByLabel('Bis einschließlich').fill(datum(5));
  await karte.getByLabel('Text am Profil').fill('Im Urlaub, bald zurück');
  await karte.getByRole('switch', { name: /Automatisch antworten/ }).click();
  await karte.getByLabel('Automatische Antwort').fill('Bin im Urlaub – melde mich danach.');
  await karte.getByRole('switch', { name: /Benachrichtigungen gesammelt/ }).click();
  await karte.getByLabel('Höchstens alle').selectOption('12');
  await karte.getByRole('button', { name: 'Abwesenheit eintragen' }).click();
  await expect(karte.getByTestId('abwesenheit-lage')).toContainText('Aktiv bis einschließlich');

  // Bodo: Chatkopf zeigt die Abwesenheit (nach Neuladen bzw. Echtzeit).
  await bodoSeite.reload();
  await expect(bodoSeite.locator('.msg-header-status')).toContainText('Im Urlaub, bald zurück', {
    timeout: 15_000,
  });
  await bodoSeite.getByPlaceholder('Nachricht schreiben').fill('Bist du da?');
  await bodoSeite.getByRole('button', { name: 'Senden' }).click();
  await expect(bodoSeite.getByTestId('msg-automatisch')).toHaveCount(1, { timeout: 15_000 });
  await expect(bodoSeite.getByText('Bin im Urlaub – melde mich danach.')).toBeVisible();
  // Noch eine Nachricht: keine zweite automatische Antwort.
  await bodoSeite.getByPlaceholder('Nachricht schreiben').fill('Okay, bis dann');
  await bodoSeite.getByRole('button', { name: 'Senden' }).click();
  await bodoSeite.waitForTimeout(1500);
  await expect(bodoSeite.getByTestId('msg-automatisch')).toHaveCount(1);

  // Profil von Anna (Tipp aufs Bild im Kopf).
  await bodoSeite.getByTestId('chatkopf-avatar').click();
  await expect(bodoSeite.getByTestId('profil-sheet').getByTestId('abwesend-hinweis')).toHaveText(
    /Im Urlaub, bald zurück/,
  );
  await bodoSeite.keyboard.press('Escape');

  // Anna beendet: Bodo sieht den Hinweis nicht mehr.
  await karte.getByRole('button', { name: 'Jetzt beenden' }).click();
  await expect(karte.getByTestId('abwesenheit-lage')).toHaveCount(0);
  await expect(bodoSeite.locator('.msg-header-status')).not.toContainText('Im Urlaub', {
    timeout: 15_000,
  });
});
