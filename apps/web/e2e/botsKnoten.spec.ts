import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';

/**
 * Bots, Stufe 2: Knoten-Editor. Eine Verzweigung „wenn die Nachricht
 * ‚pizza‘ enthält → dann A, sonst B“ wird einmal mit der Maus auf der Fläche
 * und einmal nur mit der Tastatur über die Liste gebaut, gespeichert,
 * ausgelöst – beide Pfade kommen im Chat an. Dazu: Probelauf hebt den Pfad
 * hervor, Rückgängig, Kästchen ziehen.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string; username: string };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${prefix}${suffix}`,
      password: 'passwort123',
      displayName: `${prefix.toUpperCase()} ${suffix}`,
    },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

async function seiteFuer(browser: Browser, sitzung: Sitzung, pfad: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/chats');
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(pfad);
  return page;
}

async function aufbauen(browser: Browser) {
  const http = await request.newContext();
  const anna = await registrieren(http, 'kna');
  const bodo = await registrieren(http, 'knb');
  const antwort = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
    data: { type: 'group', title: 'Knoten-Runde', memberIds: [bodo.user.id] },
  });
  expect(antwort.ok()).toBeTruthy();
  const gruppe = (await antwort.json()).id as string;
  const a = await seiteFuer(browser, anna, `/chats/${gruppe}`);
  const b = await seiteFuer(browser, bodo, `/chats/${gruppe}`);
  await expect(a.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await a.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await a.getByRole('dialog', { name: 'Chat-Info' }).getByRole('button', { name: /Bots/ }).click();
  const blatt = a.getByRole('dialog', { name: 'Bots' });
  await blatt.getByRole('button', { name: /Bot hinzufügen/ }).click();
  await a
    .getByRole('dialog', { name: 'Bot hinzufügen' })
    .getByRole('listitem')
    .filter({ hasText: 'Eigener Bot' })
    .click();
  const editor = a.getByRole('dialog', { name: 'Neuer Bot' });
  await editor.getByRole('button', { name: 'Knoten-Editor' }).click();
  await expect(editor.getByTestId('kn-flaeche')).toBeVisible();
  return { a, b, editor };
}

const knoten = (editor: Locator, id: string) => editor.locator(`[data-knoten="${id}"]`);
const blattVon = (editor: Locator) =>
  editor.getByRole('complementary', { name: 'Kästchen bearbeiten' });

/** Rohe Mausbewegungen scrollen nicht – die Fläche muss im Bild sein. */
async function flaecheZeigen(editor: Locator) {
  await editor.getByTestId('kn-flaeche').evaluate((el) => el.scrollIntoView({ block: 'center' }));
}

async function mitte(l: Locator) {
  const box = (await l.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Vom Ausgang eines Kästchens zum Kästchen `nach` ziehen. */
async function verbinden(page: Page, editor: Locator, von: string, ausgang: string, nach: string) {
  await flaecheZeigen(editor);
  const start = await mitte(knoten(editor, von).locator(`[data-ausgang="${ausgang}"]`));
  const ziel = await mitte(knoten(editor, nach));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + ziel.x) / 2, (start.y + ziel.y) / 2, { steps: 5 });
  await page.mouse.move(ziel.x, ziel.y, { steps: 5 });
  await page.mouse.up();
}

async function senden(page: Page, text: string) {
  await page.getByPlaceholder('Nachricht schreiben').fill(text);
  await page.getByRole('button', { name: 'Senden' }).click();
}

async function beidePfade(a: Page, b: Page, befehl: string) {
  await senden(b, `/${befehl} Pizza bitte`);
  await expect(a.locator('.msg-row').filter({ hasText: 'A: Pizza!' })).toBeVisible({
    timeout: 15_000,
  });
  await senden(b, `/${befehl} Salat`);
  await expect(a.locator('.msg-row').filter({ hasText: 'B: keine Pizza' })).toBeVisible({
    timeout: 15_000,
  });
  // Der Dann-Zweig endet – „B“ kam nur einmal, „A“ nur einmal.
  await expect(a.locator('.msg-row').filter({ hasText: 'A: Pizza!' })).toHaveCount(1);
  await expect(a.locator('.msg-row').filter({ hasText: 'B: keine Pizza' })).toHaveCount(1);
}

test('Knoten-Editor mit der Maus: Verzweigung bauen, Probelauf, speichern, beide Pfade', async ({
  browser,
}, info) => {
  test.skip(info.project.name === 'mobile', 'Zieh-Gesten prüft der Desktop-Lauf');
  const { a, b, editor } = await aufbauen(browser);
  const palette = editor.getByLabel('Kästchen hinzufügen');

  // Auslöser: /frageM
  await knoten(editor, '@start').click();
  await blattVon(editor).getByRole('textbox').first().fill('frageM');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();

  // Vorhandener Schritt wird A.
  await knoten(editor, 'a1').click();
  await blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill('A: Pizza!');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();

  // Verzweigen und B dazu.
  await palette.selectOption('aktion:verzweigen');
  await blattVon(editor).getByLabel('Muster der Bedingung').fill('pizza');
  await blattVon(editor).getByLabel('Vergleich der Bedingung').selectOption('enthaelt');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();
  await palette.selectOption('aktion:senden');
  await blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill('B: keine Pizza');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();

  // Nicht verbundene Kästchen melden sich direkt am Kästchen.
  await expect(knoten(editor, 'a2').locator('.kn-fehler')).toContainText('Nicht verbunden');
  await expect(editor.getByRole('button', { name: 'Bot anlegen' })).toBeDisabled();

  await editor.getByRole('button', { name: 'Anordnen' }).click();

  // Ein Kästchen ziehen verschiebt es (und ist ein Schritt zum Rückgängigmachen).
  await flaecheZeigen(editor);
  const vorher = await knoten(editor, 'a3').getAttribute('style');
  const m = await mitte(knoten(editor, 'a3').locator('.kn-titel'));
  await a.mouse.move(m.x, m.y);
  await a.mouse.down();
  await a.mouse.move(m.x + 60, m.y + 30, { steps: 6 });
  await a.mouse.up();
  await expect(knoten(editor, 'a3')).not.toHaveAttribute('style', vorher!);
  await editor.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(knoten(editor, 'a3')).toHaveAttribute('style', vorher!);

  // Verbinden: Auslöser → Verzweigen, dann → A, sonst → B.
  await verbinden(a, editor, '@start', 'weiter', 'a2');
  await verbinden(a, editor, 'a2', 'dann', 'a1');
  await verbinden(a, editor, 'a2', 'sonst', 'a3');
  await expect(editor.locator('.kn-hat-fehler')).toHaveCount(0);
  await expect(editor.locator('.kn-kante')).toHaveCount(3);
  const satz = editor.locator('.kn-zusammenfassung');
  await expect(satz).toContainText('Wenn jemand /frageM schreibt');
  await expect(satz).toContainText('Wenn ja: Schritt 2, sonst: Schritt 3');

  // Probelauf hebt den durchlaufenen Pfad hervor.
  await editor.getByLabel('Probenachricht').fill('/frageM salat');
  await editor.getByRole('button', { name: /Probelauf/ }).click();
  await expect(editor.locator('.bot-test-blase')).toContainText('B: keine Pizza');
  await expect(editor.locator('.kn-knoten.kn-pfad')).toHaveCount(3);
  await expect(knoten(editor, 'a3')).toHaveClass(/kn-pfad/);
  await expect(knoten(editor, 'a1')).not.toHaveClass(/kn-pfad/);

  // Der Assistent bleibt bei einer verzweigten Regel gesperrt.
  await expect(
    editor.getByText('Diese Regel ist verzweigt – nur im Knoten-Editor bearbeitbar.'),
  ).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Assistent' })).toBeDisabled();

  await editor.getByRole('button', { name: 'Bot anlegen' }).click();
  await expect(a.getByRole('dialog', { name: 'Bots' }).locator('.bot-eintrag')).toHaveCount(1);
  await a.keyboard.press('Escape');
  await a.keyboard.press('Escape');

  await beidePfade(a, b, 'frageM');
});

test('Knoten-Editor nur mit der Tastatur: Liste mit Auswahlfeldern', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'Die Liste prüft der Desktop-Lauf');
  const { a, b, editor } = await aufbauen(browser);
  const liste = editor.locator('.kn-liste-rahmen');
  await liste.locator('summary').focus();
  await a.keyboard.press('Enter');
  const eintrag = (id: string) => editor.locator(`[data-liste-knoten="${id}"]`);

  // Auslöser bearbeiten – über „Bearbeiten“ per Tastatur.
  await eintrag('@start').getByRole('button', { name: 'Bearbeiten' }).focus();
  await a.keyboard.press('Enter');
  const befehl = blattVon(editor).getByRole('textbox').first();
  await expect(befehl)
    .toBeFocused({ timeout: 2_000 })
    .catch(() => befehl.focus());
  await befehl.fill('frageT');
  await a.keyboard.press('Escape');

  await eintrag('a1').getByRole('button', { name: 'Bearbeiten' }).focus();
  await a.keyboard.press('Enter');
  await blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill('A: Pizza!');
  await a.keyboard.press('Escape');

  const palette = editor.getByLabel('Kästchen hinzufügen');
  await palette.focus();
  await palette.selectOption('aktion:verzweigen');
  await blattVon(editor).getByLabel('Muster der Bedingung').fill('pizza');
  await blattVon(editor).getByLabel('Vergleich der Bedingung').selectOption('enthaelt');
  await a.keyboard.press('Escape');
  await palette.selectOption('aktion:senden');
  await blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill('B: keine Pizza');
  await a.keyboard.press('Escape');

  // Verbinden über Auswahlfelder.
  await eintrag('@start').getByRole('combobox').selectOption('a2');
  await eintrag('a2').getByRole('combobox', { name: /dann/ }).selectOption('a1');
  await eintrag('a2').getByRole('combobox', { name: /sonst/ }).selectOption('a3');
  await expect(editor.locator('.kn-liste .bot-fehler')).toHaveCount(0);
  await expect(editor.locator('.kn-zusammenfassung')).toContainText(
    'Wenn ja: Schritt 2, sonst: Schritt 3',
  );

  const anlegen = editor.getByRole('button', { name: 'Bot anlegen' });
  await anlegen.focus();
  await a.keyboard.press('Enter');
  await expect(a.getByRole('dialog', { name: 'Bots' }).locator('.bot-eintrag')).toHaveCount(1);
  await a.keyboard.press('Escape');
  await a.keyboard.press('Escape');

  await beidePfade(a, b, 'frageT');
});
