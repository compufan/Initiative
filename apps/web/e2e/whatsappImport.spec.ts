import { expect, test, type Browser, type Page } from '@playwright/test';
import { zipBauen } from '../src/modules/messenger/whatsapp/testZip.js';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * WhatsApp-Chat importieren: Gruppe anlegen und gleich importieren, einen
 * kleinen Export (ZIP mit Text und einem Bild) wählen, Absender zuordnen –
 * danach stehen die Nachrichten mit Originalzeit, Gastname, Bild und dem
 * Hinweis „importiert“ im Chat.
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

/** Ein 2×2-PNG. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
);

test('WhatsApp-Export mit Bild in eine neue Gruppe importieren', async ({ browser }) => {
  const anna = konto('wa');
  const bodo = konto('wb');
  const seiteBodo = await registrieren(browser, bodo);
  await seiteBodo.close();
  const page = await registrieren(browser, anna);

  const text = [
    '12.03.24, 18:40 - Max hat die Gruppe „Verein“ erstellt',
    `12.03.24, 18:45 - ${bodo.displayName}: Hallo aus WhatsApp`,
    'mit zweiter Zeile',
    '12.03.24, 18:46 - Max Mustermann: IMG-20240312-WA0001.png (Datei angehängt)',
    'Das Foto vom Fest',
    '12.03.24, 18:47 - Max Mustermann: <Medien ausgelassen>',
  ].join('\n');
  const zip = await zipBauen([
    { name: '_chat.txt', inhalt: text, packen: true },
    { name: 'IMG-20240312-WA0001.png', inhalt: PNG },
  ]);

  // Neuer Chat → Gruppe → Erstellen und importieren.
  await page.getByRole('button', { name: 'Neuer Chat' }).click();
  await page.getByRole('tab', { name: 'Gruppe' }).click();
  await page.getByLabel('Gruppenname').fill('Verein');
  await page.getByPlaceholder('Mitglieder suchen').fill(bodo.username);
  await page.getByText(bodo.displayName).first().click();
  await page.getByRole('button', { name: 'Erstellen und WhatsApp-Chat importieren' }).click();

  const blatt = page.getByTestId('whatsapp-import');
  await expect(blatt).toBeVisible();
  await blatt.getByTestId('whatsapp-import-datei').setInputFiles({
    name: 'WhatsApp-Chat mit Verein.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zip),
  });
  await expect(blatt.getByTestId('whatsapp-import-ueberblick')).toContainText('4 Nachrichten');
  await expect(blatt.getByTestId('whatsapp-import-ueberblick')).toContainText('1 Medien');
  // Bodo wurde am Namen erkannt, Max bleibt Gast.
  await expect(blatt.getByLabel(bodo.displayName)).toHaveValue(/.+/);
  await expect(blatt.getByLabel('Max Mustermann')).toHaveValue('');
  await blatt.getByRole('button', { name: 'Importieren' }).click();
  await expect(blatt.getByTestId('whatsapp-import-fertig')).toContainText(
    '4 Nachrichten importiert',
  );
  await blatt.getByRole('button', { name: 'Fertig' }).click();

  const hallo = page.locator('.msg-row').filter({ hasText: 'Hallo aus WhatsApp' });
  await expect(hallo).toBeVisible();
  await expect(hallo).toContainText('importiert');
  await expect(hallo).toContainText('18:45');
  const foto = page.locator('.msg-row').filter({ hasText: 'Das Foto vom Fest' });
  await expect(foto).toBeVisible();
  await expect(foto).toContainText('Max Mustermann');
  await expect(foto.locator('img').first()).toBeVisible();
  await expect(page.getByText('Max hat die Gruppe „Verein“ erstellt')).toBeVisible();
  // Die Herkunft steht an der Datei (Max ist offen: niemandem zugeordnet).
  await foto.locator('img').first().click();
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await expect(page.getByTestId('whatsapp-herkunft')).toContainText(
    `Importiert aus WhatsApp von ${anna.displayName}`,
  );
  await expect(page.getByTestId('whatsapp-herkunft')).toContainText('nicht zugeordnet');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(
    page.locator('.msg-row').filter({ hasText: 'Medien nicht im Export' }),
  ).toBeVisible();
});
