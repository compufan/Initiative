import { expect, test, type Browser, type Page } from '@playwright/test';
import { zipBauen } from '../src/modules/messenger/whatsapp/testZip.js';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * WhatsApp-Import, später zuordnen: Anna importiert einen Verlauf, in dem
 * „Max Mustermann“ offen bleibt, und ordnet ihn danach in der Chat-Info
 * (WhatsApp-Import) sich selbst zu – die Blase wechselt. Bodo, dem sein Name
 * zugeordnet wurde, sagt „Das bin ich nicht“, und sein Name ist wieder offen.
 * Anna bestätigt „Max“ mit „Ja, das bin ich“.
 */

function konto(prefix: string) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    username: `${prefix}${suffix}`,
    password: 'passwort123',
    displayName: `${prefix.toUpperCase()} ${suffix}`,
  };
}

async function registrieren(browser: Browser, wer: ReturnType<typeof konto>): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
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

async function waImportOeffnen(page: Page) {
  await page.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  const info = page.getByRole('dialog', { name: 'Chat-Info' });
  await info.getByTestId('whatsapp-importe-oeffnen').click();
  const blatt = page.getByTestId('whatsapp-importe');
  await expect(blatt).toBeVisible();
  return blatt;
}

test('WhatsApp-Namen später zuordnen und eine Zuordnung ablehnen', async ({ browser }) => {
  const anna = konto('za');
  const bodo = konto('zb');
  const seiteBodo = await registrieren(browser, bodo);
  const page = await registrieren(browser, anna);

  const text = [
    `12.03.24, 18:45 - ${bodo.displayName}: Hallo aus WhatsApp`,
    '12.03.24, 18:46 - Max Mustermann: Moin von Max',
  ].join('\n');
  const zip = await zipBauen([{ name: '_chat.txt', inhalt: text, packen: true }]);

  await page.getByRole('button', { name: 'Neuer Chat' }).click();
  await page.getByRole('tab', { name: 'Gruppe' }).click();
  await page.getByLabel('Gruppenname').fill('Zuordnen');
  await page.getByPlaceholder('Mitglieder suchen').fill(bodo.username);
  await page.getByText(bodo.displayName).first().click();
  await page.getByRole('button', { name: 'Erstellen und WhatsApp-Chat importieren' }).click();

  const importBlatt = page.getByTestId('whatsapp-import');
  await importBlatt.getByTestId('whatsapp-import-datei').setInputFiles({
    name: 'WhatsApp-Chat.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zip),
  });
  await expect(importBlatt.getByLabel('Max Mustermann')).toHaveValue('');
  await importBlatt.getByRole('button', { name: 'Importieren' }).click();
  await expect(importBlatt.getByTestId('whatsapp-import-fertig')).toContainText(
    '2 Nachrichten importiert',
  );
  await importBlatt.getByRole('button', { name: 'Fertig' }).click();

  const moin = page.locator('.msg-row').filter({ hasText: 'Moin von Max' });
  await expect(moin.getByTestId('msg-importiert')).toContainText('nicht zugeordnet');
  await expect(moin).toContainText('Max Mustermann');

  // ---- Später zuordnen: Max bin ich -----------------------------------------
  const blatt = await waImportOeffnen(page);
  const max = blatt.locator('[data-testid="whatsapp-name"][data-name="Max Mustermann"]');
  await expect(max.getByTestId('whatsapp-name-status')).toHaveText('Nicht zugeordnet');
  await max.getByLabel(/Max Mustermann/).selectOption({ label: `${anna.displayName} (du)` });
  await expect(max.getByTestId('whatsapp-name-status')).toContainText(
    `Zugeordnet: ${anna.displayName} (du)`,
  );
  // Bodo ist schon „seinem“ Namen zugeordnet und steht für Max nicht zur Wahl.
  await expect(max.locator('option', { hasText: bodo.displayName })).toHaveCount(0);
  // „Ja, das bin ich“: bestätigt – danach ändert es nur noch Anna selbst.
  await max.getByRole('button', { name: 'Ja, das bin ich' }).click();
  await expect(max.getByTestId('whatsapp-name-status')).toContainText('bestätigt');
  await expect(max.getByRole('button', { name: 'Das bin ich nicht' })).toHaveCount(0);
  await expect(max.getByRole('button', { name: /Zuordnung aufheben/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(moin.getByTestId('msg-importiert')).toHaveText('aus WhatsApp importiert');

  // ---- Bodo: „Das bin ich nicht“ ---------------------------------------------
  await seiteBodo.reload();
  await seiteBodo.locator('a.chat-row').filter({ hasText: 'Zuordnen' }).click();
  const hallo = seiteBodo.locator('.msg-row').filter({ hasText: 'Hallo aus WhatsApp' });
  await expect(hallo.getByTestId('msg-importiert')).toHaveText('aus WhatsApp importiert');
  const beiBodo = await waImportOeffnen(seiteBodo);
  const seiner = beiBodo.locator(`[data-testid="whatsapp-name"][data-name="${bodo.displayName}"]`);
  await seiner.getByRole('button', { name: 'Das bin ich nicht' }).click();
  await seiteBodo.getByRole('button', { name: 'Zuordnung aufheben' }).click();
  await expect(seiner.getByTestId('whatsapp-name-status')).toContainText('Nicht zugeordnet');
  await expect(seiner.getByTestId('whatsapp-name-status')).toContainText('abgelehnt von');
  await seiteBodo.keyboard.press('Escape');
  await seiteBodo.keyboard.press('Escape');
  await expect(hallo.getByTestId('msg-importiert')).toContainText('nicht zugeordnet');
  // Anna sieht es ohne Neuladen (Echtzeit).
  const halloAnna = page.locator('.msg-row').filter({ hasText: 'Hallo aus WhatsApp' });
  await expect(halloAnna.getByTestId('msg-importiert')).toContainText('nicht zugeordnet');
});
