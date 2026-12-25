import { expect, test, type Browser, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Ende-zu-Ende-Verschlüsselung: Anna und Bodo richten sich Schlüssel ein,
 * Anna schaltet den Chat auf verschlüsselt, beide tauschen Text und ein Bild.
 * Die Suche nach „geh“ findet „gehen“ – obwohl der Server nur Geheimtext
 * kennt. Danach meldet sich Anna auf einem neuen Gerät an und holt ihre
 * Schlüssel mit dem Wiederherstellungsschlüssel zurück.
 *
 * Unterschrift je Absender (Stufe 6): Bodo sieht Annas Nachricht als
 * bestätigt (🔏). Verändert „der Server“ die Unterschrift, warnt die Blase
 * „Absender nicht bestätigt“.
 */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8Dwn4GBgYEJRMAAAA' +
    'PsAQVj3vJTAAAAAElFTkSuQmCC',
  'base64',
);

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

/** Schlüssel einrichten; gibt den Wiederherstellungsschlüssel zurück. */
async function einrichten(page: Page): Promise<string> {
  await page.goto('/profil/einstellungen#verschluesselung');
  await page.getByRole('button', { name: 'Verschlüsselung einrichten' }).click();
  const feld = page.getByTestId('e2e-wiederherstellung');
  await expect(feld).toBeVisible({ timeout: 20_000 });
  const schluessel = ((await feld.inputValue().catch(() => null)) ?? (await feld.textContent()))!;
  expect(schluessel.replace(/[^0-9A-Z]/g, '').length).toBeGreaterThanOrEqual(32);
  await page.getByLabel('Ich habe den Schlüssel sicher notiert.').check();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('e2e-bereit')).toBeVisible();
  return schluessel.trim();
}

const zeile = (page: Page, text: string) => page.locator('.msg-row', { hasText: text }).first();

test('Verschlüsselter Chat: Text, Bild, Suche nach Wortteil, neues Gerät', async ({ browser }) => {
  test.setTimeout(180_000);
  const anna = konto('anna');
  const bodo = konto('bodo');
  const annaSeite = await registrieren(browser, anna);
  const bodoSeite = await registrieren(browser, bodo);
  const wiederherstellung = await einrichten(annaSeite);
  await einrichten(bodoSeite);

  // Anna schreibt Bodo an und schaltet den Chat auf verschlüsselt.
  await annaSeite.goto('/chats');
  await annaSeite.getByRole('button', { name: 'Neuer Chat' }).click();
  await annaSeite.getByPlaceholder('Wen möchtest du anschreiben?').fill(bodo.username);
  await annaSeite.getByText(bodo.displayName).first().click();
  await annaSeite.getByPlaceholder('Nachricht schreiben').fill('Hallo Bodo');
  await annaSeite.getByRole('button', { name: 'Senden' }).click();
  await expect(zeile(annaSeite, 'Hallo Bodo')).toBeVisible();
  const chatUrl = annaSeite.url();

  await annaSeite
    .getByRole('button', { name: /Chat-Info|Info/ })
    .first()
    .click();
  await annaSeite.getByTestId('e2e-einschalten').click();
  await expect(annaSeite.getByTestId('e2e-an')).toBeVisible({ timeout: 15_000 });
  await dialogZu(annaSeite);
  await annaSeite.goto(chatUrl);
  await expect(annaSeite.getByTestId('e2e-banner')).toBeVisible({ timeout: 15_000 });

  await annaSeite.getByPlaceholder('Nachricht schreiben').fill('Wollen wir morgen wandern gehen?');
  await annaSeite.getByRole('button', { name: 'Senden' }).click();
  await expect(zeile(annaSeite, 'wandern gehen')).toBeVisible({ timeout: 15_000 });

  // Bodo liest im Klartext – und Annas Unterschrift passt.
  await bodoSeite.goto(chatUrl);
  await expect(zeile(bodoSeite, 'wandern gehen')).toBeVisible({ timeout: 20_000 });
  await expect(
    zeile(bodoSeite, 'wandern gehen').locator('[data-absender="bestaetigt"]'),
  ).toBeVisible({ timeout: 15_000 });
  await bodoSeite.getByPlaceholder('Nachricht schreiben').fill('Gern, ich bringe Brote mit');
  await bodoSeite.getByRole('button', { name: 'Senden' }).click();
  await expect(zeile(annaSeite, 'Brote mit')).toBeVisible({ timeout: 20_000 });

  // Dass der Server nur Geheimtext speichert, prüft apps/api/tests/ende_zu_ende.rs.

  // Ein Bild: kommt verschlüsselt an, Bodo sieht es.
  await annaSeite.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await annaSeite.getByText('Foto/Video').click();
  await annaSeite.locator('input[type=file]').setInputFiles({
    name: 'gipfel.png',
    mimeType: 'image/png',
    buffer: PNG,
  });
  await annaSeite.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = bodoSeite.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  // Suche nach einem Wortteil im verschlüsselten Chat.
  await annaSeite.getByRole('button', { name: 'Im Chat suchen' }).click();
  await annaSeite.getByLabel('Suchbegriff').fill('geh');
  await expect(annaSeite.getByText('1 von 1')).toBeVisible({ timeout: 15_000 });
  await expect(zeile(annaSeite, 'wandern gehen').locator('mark.msg-treffer')).toContainText('geh');

  // Neues Gerät: Anna meldet sich an, sieht zunächst nichts, stellt wieder her.
  const neu = await (await browser.newContext()).newPage();
  await neu.goto('/');
  await neu.getByLabel('Benutzername').fill(anna.username);
  await neu.getByLabel('Passwort', { exact: true }).fill(anna.password);
  await neu.getByRole('button', { name: 'Anmelden' }).click();
  await expect(neu.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await neu.goto('/profil/einstellungen#verschluesselung');
  await neu.getByRole('button', { name: 'Mit Wiederherstellungsschlüssel' }).click();
  await neu.getByLabel('Wiederherstellungsschlüssel').fill(wiederherstellung);
  await neu.getByRole('button', { name: 'Wiederherstellen' }).click();
  await expect(neu.getByTestId('e2e-bereit')).toBeVisible({ timeout: 20_000 });
  await neu.goto(chatUrl);
  await expect(zeile(neu, 'wandern gehen')).toBeVisible({ timeout: 20_000 });

  // Ein Server, der Unterschriften verändert: Bodo sieht die Warnung.
  await bodoSeite.route('**/api/v1/conversations/*/messages**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const antwort = await route.fetch();
    const text = (await antwort.text()).replace(
      /"s":"([A-Za-z0-9_-]{10})([A-Za-z0-9_-])/g,
      (_, a: string, b: string) => `"s":"${a}${b === 'A' ? 'B' : 'A'}`,
    );
    return route.fulfill({ response: antwort, body: text });
  });
  await bodoSeite.goto('/chats');
  await bodoSeite.goto(chatUrl);
  await expect(zeile(bodoSeite, 'wandern gehen').getByText('Absender nicht bestätigt')).toBeVisible(
    { timeout: 20_000 },
  );

  await annaSeite.context().close();
  await bodoSeite.context().close();
  await neu.context().close();
});
