import { expect, test, type Browser, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Suche nach Wortteilen: „geh“ findet „gehen“ und „geheim“, markiert genau den
 * passenden Teil, und die Sortierung lässt sich umstellen – in der Chatliste
 * und in der Suche im Chat.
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

async function direktchat(page: Page, mit: Konto): Promise<void> {
  await page.getByRole('button', { name: 'Neuer Chat' }).click();
  await page.getByPlaceholder('Wen möchtest du anschreiben?').fill(mit.username);
  await page.getByText(mit.displayName).first().click();
  await expect(page.getByPlaceholder('Nachricht schreiben')).toBeVisible();
}

async function senden(page: Page, text: string): Promise<void> {
  await page.getByPlaceholder('Nachricht schreiben').fill(text);
  await page.getByRole('button', { name: 'Senden' }).click();
}

test('„geh“ findet gehen und geheim, markiert den Wortteil, Sortierung umstellbar', async ({
  browser,
}) => {
  const anna = konto('anna');
  const bodo = konto('bodo');
  const seite = await registrieren(browser, anna);
  await registrieren(browser, bodo);

  await direktchat(seite, bodo);
  // Eindeutig je Lauf, damit frühere Läufe nicht mitgezählt werden.
  const marke = Math.random().toString(36).slice(2, 7);
  await senden(seite, `Wir gehen ${marke} los`);
  await senden(seite, `Das ist geheim ${marke}`);
  await senden(seite, `Gegangen ${marke}`);
  await expect(seite.getByLabel('wird gesendet')).toHaveCount(0, { timeout: 30_000 });

  await seite.goto('/chats');
  await seite.getByRole('button', { name: 'Chats durchsuchen' }).click();
  await seite.getByRole('searchbox').first().fill(`geh ${marke}`);

  const treffer = seite.getByTestId('nachrichtentreffer');
  await expect(treffer).toHaveCount(2, { timeout: 15_000 });
  await expect(treffer.filter({ hasText: 'gehen' })).toHaveCount(1);
  await expect(treffer.filter({ hasText: 'geheim' })).toHaveCount(1);
  // Markiert ist genau „geh“ – in beiden Wörtern.
  const marken = seite.locator('[data-testid="nachrichtentreffer"] mark.msg-treffer');
  await expect(marken.filter({ hasText: /^geh$/ })).toHaveCount(2);

  // Älteste zuerst: „gehen“ oben; neueste zuerst: „geheim“ oben.
  await seite.getByLabel('Sortierung').selectOption('alt');
  await expect(treffer.first()).toContainText('gehen');
  await seite.getByLabel('Sortierung').selectOption('neu');
  await expect(treffer.first()).toContainText('geheim');

  // Filter „Links“: keine.
  await seite.getByRole('button', { name: 'Links', exact: true }).click();
  await expect(seite.getByText('Keine passenden Nachrichten.')).toBeVisible();
  await seite.getByLabel('Art der Nachricht').getByRole('button', { name: 'Alle' }).click();
  await expect(treffer).toHaveCount(2);

  // Im Chat: Wortteil markiert in der Blase.
  await treffer.filter({ hasText: 'geheim' }).click();
  await seite.getByRole('button', { name: 'Im Chat suchen' }).click();
  await seite.getByLabel('Suchbegriff').fill('heim');
  await expect(seite.getByText('1 von 1')).toBeVisible({ timeout: 15_000 });
  const blase = seite
    .locator('.msg-row')
    .filter({ hasText: `Das ist geheim ${marke}` })
    .last();
  await expect(blase.locator('mark.msg-treffer')).toHaveText('heim');

  await seite.context().close();
});
