import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Tipps an Knöpfen, deren langes Drücken schon etwas tut.
 *
 * - Desktop: Zeigen mit der Maus öffnet den Tipp (`data-tipp-zeigen`).
 * - Telefon: langes Drücken auf „Senden“ öffnet das Menü – mit Erklärung oben
 *   und OHNE Tipp-Blase, die mit dem Menü kollidierte.
 * - Mikrofon: einmaliger Hinweis, der nach dem Schliessen weg bleibt.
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

async function registrieren(browser: Browser, wer: Konto, optionen = {}): Promise<Page> {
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

async function direktchat(page: Page, mit: Konto): Promise<void> {
  await page.getByRole('button', { name: 'Neuer Chat' }).click();
  await page.getByPlaceholder('Wen möchtest du anschreiben?').fill(mit.username);
  await page.getByText(mit.displayName).first().click();
  await expect(page.getByPlaceholder('Nachricht schreiben')).toBeVisible();
}

/** Ein Finger, der liegen bleibt – als echte PointerEvents mit `touch`. */
async function fingerHalten(knopf: Locator, ms: number): Promise<void> {
  const art = { pointerType: 'touch', isPrimary: true, button: 0, pointerId: 7, bubbles: true };
  await knopf.dispatchEvent('pointerdown', art);
  await knopf.page().waitForTimeout(ms);
  await knopf.dispatchEvent('pointerup', art);
}

test('Desktop: Zeigen auf „Senden“ zeigt den Tipp; Mikrofon-Hinweis nur einmal', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Maus-Zeigen gibt es nur am Desktop');
  const bert = konto('tb');
  await (await registrieren(browser, bert)).context().close();
  const anna = konto('ta');
  const seite = await registrieren(browser, anna);
  await direktchat(seite, bert);

  // Der einmalige Hinweis am Mikrofon: da, schliessbar, danach weg – auch
  // nach dem Neuladen.
  const hinweis = seite.getByRole('note').filter({ hasText: 'gedrückt halten zum Aufnehmen' });
  await expect(hinweis).toBeVisible();
  await seite.getByRole('button', { name: 'Hinweis schliessen' }).click();
  await expect(hinweis).toHaveCount(0);
  await seite.reload();
  await expect(seite.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await expect(seite.getByRole('note').filter({ hasText: 'gedrückt halten' })).toHaveCount(0);

  await seite.getByPlaceholder('Nachricht schreiben').fill('Hallo');
  await seite.getByRole('button', { name: 'Senden' }).hover();
  await expect(seite.getByRole('tooltip')).toContainText('ohne Ton oder später senden');
  await seite.context().close();
});

test('Telefon: langes Drücken auf „Senden“ öffnet das Menü mit Erklärung', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'mobile', 'Finger-Halten im Mobilprofil');
  const bert = konto('tm');
  await (await registrieren(browser, bert)).context().close();
  const anna = konto('tn');
  const seite = await registrieren(browser, anna);
  await direktchat(seite, bert);

  await seite.getByPlaceholder('Nachricht schreiben').fill('Leise bitte');
  await fingerHalten(seite.getByRole('button', { name: 'Senden' }), 900);
  const menue = seite.getByRole('menu', { name: 'Senden-Optionen' });
  await expect(menue).toBeVisible();
  await expect(menue).toContainText('Ohne Ton: kommt ohne Benachrichtigungston an');
  await expect(menue.getByRole('menuitem', { name: /Ohne Ton senden/ })).toBeVisible();
  // Der Finger hat KEINE Tipp-Blase geöffnet – das Menü ist die Erklärung.
  await expect(seite.getByRole('tooltip')).toHaveCount(0);
  await seite.context().close();
});
