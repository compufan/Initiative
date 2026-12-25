import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Verschlüsselte Chats ohne stille Lücken:
 *  * Standort geht verschlüsselt (Bodo sieht ihn, der Server nur Geheimtext –
 *    das prüft `apps/api/tests/e2e_absender.rs`).
 *  * Link-Vorschau nur auf Wunsch – vorher fragt die App den Server nicht.
 *  * Wird die Verschlüsselung ausgeschaltet, während eine Nachricht noch in
 *    der Outbox liegt, geht sie nicht still im Klartext hinaus: „Nicht
 *    gesendet – Verschlüsselung wurde ausgeschaltet“, bis „Unverschlüsselt
 *    senden“.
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

async function registrieren(
  browser: Browser,
  wer: Konto,
  optionen: BrowserContextOptions = {},
): Promise<Page> {
  const page = await (await browser.newContext(optionen)).newPage();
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

async function einrichten(page: Page): Promise<void> {
  await page.goto('/profil/einstellungen#verschluesselung');
  await page.getByRole('button', { name: 'Verschlüsselung einrichten' }).click();
  await expect(page.getByTestId('e2e-wiederherstellung')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Ich habe den Schlüssel sicher notiert.').check();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('e2e-bereit')).toBeVisible();
}

const zeile = (page: Page, text: string) => page.locator('.msg-row', { hasText: text }).first();

async function chatInfo(page: Page): Promise<void> {
  await page
    .getByRole('button', { name: /Chat-Info|Info/ })
    .first()
    .click();
}

test('Verschlüsselter Chat: Standort, Link-Vorschau auf Wunsch, kein stiller Klartext', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const anna = konto('anna');
  const bodo = konto('bodo');
  const annaSeite = await registrieren(browser, anna, {
    permissions: ['geolocation'],
    geolocation: { latitude: 48.13743, longitude: 11.57549, accuracy: 20 },
  });
  const bodoSeite = await registrieren(browser, bodo);
  await einrichten(annaSeite);
  await einrichten(bodoSeite);

  // Anna will Link-Vorschauen.
  await annaSeite.goto('/profil/einstellungen');
  const vorschauen = annaSeite.getByRole('switch', { name: /Link-Vorschauen erzeugen/ });
  await vorschauen.click();
  await expect(vorschauen).toHaveAttribute('aria-checked', 'true');

  await annaSeite.goto('/chats');
  await annaSeite.getByRole('button', { name: 'Neuer Chat' }).click();
  await annaSeite.getByPlaceholder('Wen möchtest du anschreiben?').fill(bodo.username);
  await annaSeite.getByText(bodo.displayName).first().click();
  await annaSeite.getByPlaceholder('Nachricht schreiben').fill('Hallo Bodo');
  await annaSeite.getByRole('button', { name: 'Senden' }).click();
  await expect(zeile(annaSeite, 'Hallo Bodo')).toBeVisible();
  const chatUrl = annaSeite.url();
  await chatInfo(annaSeite);
  await annaSeite.getByTestId('e2e-einschalten').click();
  await expect(annaSeite.getByTestId('e2e-an')).toBeVisible({ timeout: 15_000 });
  await dialogZu(annaSeite);
  await annaSeite.goto(chatUrl);
  await expect(annaSeite.getByTestId('e2e-banner')).toBeVisible({ timeout: 15_000 });

  // Link: keine Anfrage an den Server, nur das Angebot.
  const vorschauAnfragen: string[] = [];
  annaSeite.on('request', (r) => {
    if (r.url().includes('/link-vorschau')) vorschauAnfragen.push(r.url());
  });
  await annaSeite.getByPlaceholder('Nachricht schreiben').fill('Schau mal https://example.com/');
  await expect(annaSeite.getByTestId('e2e-vorschau-anbieten')).toBeVisible();
  await annaSeite.waitForTimeout(1500);
  expect(vorschauAnfragen).toEqual([]);
  await annaSeite.getByRole('button', { name: 'Senden' }).click();
  await expect(zeile(annaSeite, 'Schau mal')).toBeVisible({ timeout: 15_000 });

  // Standort: verschlüsselt, Bodo sieht die Koordinaten.
  await annaSeite.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await annaSeite.getByText('Standort', { exact: true }).click();
  await annaSeite.getByRole('button', { name: '📍 Diesen Standort senden' }).click();
  await bodoSeite.goto(chatUrl);
  await expect(bodoSeite.getByText(/48\.13743° N, 11\.57549° O/)).toBeVisible({
    timeout: 20_000,
  });

  // Anna ist offline und schreibt; Bodo schaltet die Verschlüsselung ab.
  await annaSeite.context().setOffline(true);
  await annaSeite.getByPlaceholder('Nachricht schreiben').fill('Nur für uns beide');
  await annaSeite.getByRole('button', { name: 'Senden' }).click();
  await expect(zeile(annaSeite, 'Nur für uns beide')).toBeVisible();
  await chatInfo(bodoSeite);
  await bodoSeite.getByRole('button', { name: 'Verschlüsselung abschalten …' }).click();
  await bodoSeite.getByRole('button', { name: 'Abschalten', exact: true }).click();
  await expect(bodoSeite.getByTestId('e2e-an')).toHaveCount(0, { timeout: 15_000 });
  await bodoSeite.keyboard.press('Escape');

  // Wieder online: nicht gesendet, Bodo bekommt nichts.
  await annaSeite.context().setOffline(false);
  await expect(annaSeite.getByTestId('e2e-aus-hinweis')).toBeVisible({ timeout: 30_000 });
  await bodoSeite.goto(chatUrl);
  await expect(zeile(bodoSeite, 'Schau mal')).toBeVisible({ timeout: 20_000 });
  await bodoSeite.waitForTimeout(1500);
  await expect(zeile(bodoSeite, 'Nur für uns beide')).toHaveCount(0);

  // Erst auf ausdrücklichen Wunsch im Klartext.
  await annaSeite.getByRole('button', { name: 'Unverschlüsselt senden' }).click();
  await expect(zeile(bodoSeite, 'Nur für uns beide')).toBeVisible({ timeout: 20_000 });
  await expect(annaSeite.getByTestId('e2e-aus-hinweis')).toHaveCount(0);

  await annaSeite.context().close();
  await bodoSeite.context().close();
});
