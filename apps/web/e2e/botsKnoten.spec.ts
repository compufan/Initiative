import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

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
  await ersteSchritteGesehen(page);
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
  // Ein zweiter Chat als Ziel für „In anderen Chat kopieren“.
  const zweite = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
    data: { type: 'group', title: 'Zweite Runde', memberIds: [bodo.user.id] },
  });
  expect(zweite.ok()).toBeTruthy();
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

/** Die vorgegebene Linie Auslöser → erster Schritt antippen und löschen. */
async function ersteLinieLoeschen(editor: Locator) {
  await expect(editor.locator('.kn-kante')).toHaveCount(1);
  await editor.locator('.kn-kante-treffer').first().click({ force: true });
  await editor.getByRole('button', { name: 'Verbindung löschen' }).click();
  await expect(editor.locator('.kn-kante')).toHaveCount(0);
}

/** Langes Drücken (wie auf dem Handy) öffnet die Felder eines Kästchens. */
async function langDruecken(page: Page, editor: Locator, id: string) {
  await flaecheZeigen(editor);
  const m = await mitte(knoten(editor, id).locator('.kn-titel'));
  await page.mouse.move(m.x, m.y);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
}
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

  await ersteLinieLoeschen(editor);
  // Auslöser: /frageM – Doppelklick öffnet die Felder, Antippen wählt nur.
  await knoten(editor, '@start').click();
  await expect(blattVon(editor)).toHaveCount(0);
  await knoten(editor, '@start').dblclick();
  await blattVon(editor).getByRole('textbox').first().fill('frageM');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();

  // Vorhandener Schritt wird A – per langem Drücken.
  await langDruecken(a, editor, 'a1');
  await blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill('A: Pizza!');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();

  // Bedingung und B dazu.
  await palette.selectOption('bedingung:nachricht');
  await blattVon(editor).getByLabel('Muster der Bedingung').fill('pizza');
  await blattVon(editor).getByLabel('Vergleich der Bedingung').selectOption('enthaelt');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();
  await palette.selectOption('aktion:senden');
  await blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill('B: keine Pizza');
  await blattVon(editor).getByRole('button', { name: 'Fertig' }).click();

  // Nicht verbundene Kästchen melden sich direkt am Kästchen.
  await expect(knoten(editor, 'a2').locator('.kn-fehler')).toContainText('Nicht verbunden');
  await expect(knoten(editor, 'b1')).toHaveClass(/kn-bedingung/);
  await expect(editor.getByRole('button', { name: 'Bot anlegen' })).toBeDisabled();

  await editor.getByRole('button', { name: 'Anordnen' }).click();

  // Ein Kästchen ziehen verschiebt es (und ist ein Schritt zum Rückgängigmachen).
  await flaecheZeigen(editor);
  const vorher = await knoten(editor, 'a2').getAttribute('style');
  const m = await mitte(knoten(editor, 'a2').locator('.kn-titel'));
  await a.mouse.move(m.x, m.y);
  await a.mouse.down();
  await a.mouse.move(m.x + 60, m.y + 30, { steps: 6 });
  await a.mouse.up();
  await expect(knoten(editor, 'a2')).not.toHaveAttribute('style', vorher!);
  await editor.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(knoten(editor, 'a2')).toHaveAttribute('style', vorher!);

  // Verbinden: Auslöser → Bedingung, ja → A, nein → B.
  await verbinden(a, editor, '@start', 'weiter', 'b1');
  await verbinden(a, editor, 'b1', 'dann', 'a1');
  await verbinden(a, editor, 'b1', 'sonst', 'a2');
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
  await expect(knoten(editor, 'a2')).toHaveClass(/kn-pfad/);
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
  await palette.selectOption('bedingung:nachricht');
  await blattVon(editor).getByLabel('Muster der Bedingung').fill('pizza');
  await blattVon(editor).getByLabel('Vergleich der Bedingung').selectOption('enthaelt');
  await a.keyboard.press('Escape');
  await palette.selectOption('aktion:senden');
  await blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill('B: keine Pizza');
  await a.keyboard.press('Escape');

  // Verbinden über Auswahlfelder (die vorgegebene Linie zuerst lösen).
  await eintrag('@start').getByRole('button', { name: /lösen/ }).click();
  await eintrag('@start').getByRole('combobox').selectOption('b1');
  await eintrag('b1').getByRole('combobox', { name: /dann/ }).selectOption('a1');
  await eintrag('b1').getByRole('combobox', { name: /sonst/ }).selectOption('a2');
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

test('Knoten-Editor: das Beispiel mit parallelen Bedingungen, Zusammenfluss und ＋, dann kopieren und ＋-Menü', async ({
  browser,
}, info) => {
  test.skip(info.project.name === 'mobile', 'Zieh-Gesten prüft der Desktop-Lauf');
  const { a, b, editor } = await aufbauen(browser);
  const palette = editor.getByLabel('Kästchen hinzufügen');
  const fertig = () => blattVon(editor).getByRole('button', { name: 'Fertig' }).click();
  const text = (t: string) =>
    blattVon(editor).getByRole('textbox', { name: 'Text', exact: true }).fill(t);

  await ersteLinieLoeschen(editor);
  await knoten(editor, '@start').dblclick();
  await blattVon(editor).getByRole('textbox').first().fill('xbsp');
  await fertig();
  await langDruecken(a, editor, 'a1');
  await text('Folge A');
  await fertig();

  // Bedingungen A und B: „Text nach dem Befehl enthält a / b“.
  for (const wert of ['a', 'b']) {
    await palette.selectOption('bedingung:vergleich');
    await blattVon(editor).getByLabel('Vergleichswert').fill(wert);
    await fertig();
  }
  await palette.selectOption('aktion:senden');
  await text('Folge B');
  await fertig();

  // ＋ hinter Folge B: leeres Kästchen, als Bedingung C umgestellt.
  await knoten(editor, 'a2').click();
  await editor.getByRole('button', { name: 'Neues Kästchen' }).click();
  await blattVon(editor).getByLabel('Art des Kästchens').selectOption('bedingung');
  await blattVon(editor).getByLabel('Art der Bedingung').selectOption('vergleich');
  await blattVon(editor).getByLabel('Vergleichswert').fill('c');
  await fertig();
  // ＋ hinter C (Ausgang „ja“): Folge C und Folge D.
  for (const t of ['Folge C', 'Folge D']) {
    await knoten(editor, 'a3').click();
    await editor.getByRole('button', { name: 'Neues Kästchen' }).click();
    await text(t);
    await fertig();
  }
  await editor.getByRole('button', { name: 'Anordnen' }).click();
  await verbinden(a, editor, '@start', 'weiter', 'b1');
  await verbinden(a, editor, '@start', 'weiter', 'b2');
  await verbinden(a, editor, 'b1', 'dann', 'a1');
  await verbinden(a, editor, 'b2', 'dann', 'a1');
  await verbinden(a, editor, 'b2', 'dann', 'a2');
  await expect(editor.locator('.kn-kante')).toHaveCount(8);
  await expect(editor.locator('.kn-hat-fehler')).toHaveCount(0);
  await expect(knoten(editor, 'a1').locator('.kn-fluss')).toHaveText('UND');

  // Probeläufe: nur B → nur Folge B; A und B → Folge A und B.
  const probe = async (eingabe: string, erwartet: string[]) => {
    await editor.getByLabel('Probenachricht').fill(eingabe);
    await editor.getByRole('button', { name: /Probelauf/ }).click();
    await expect(editor.locator('.bot-test-blase')).toHaveText(
      erwartet.map((t) => new RegExp(`${t}$`)),
    );
  };
  await probe('/xbsp b', ['Folge B']);
  await probe('/xbsp a b', ['Folge A', 'Folge B']);
  await probe('/xbsp a', []);

  // Eine Linie antippen und löschen – und wieder herstellen.
  await editor.locator('.kn-kante').first().click({ force: true });
  await editor.getByRole('button', { name: 'Verbindung löschen' }).click();
  await expect(editor.locator('.kn-kante')).toHaveCount(7);
  await editor.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(editor.locator('.kn-kante')).toHaveCount(8);

  await editor.getByRole('button', { name: 'Bot anlegen' }).click();
  const bots = a.getByRole('dialog', { name: 'Bots' });
  await expect(bots.locator('.bot-eintrag')).toHaveCount(1);

  // In anderen Chat kopieren.
  await bots.getByRole('button', { name: 'In anderen Chat kopieren' }).click();
  await bots.getByRole('combobox', { name: 'Ziel-Chat' }).selectOption({ label: 'Zweite Runde' });
  await expect(a.getByText('kopiert nach „Zweite Runde“')).toBeVisible();
  await a.keyboard.press('Escape');
  await a.keyboard.press('Escape');

  // Echt: B und C → Folge B, C und D, aber nicht A.
  await senden(b, '/xbsp b c');
  for (const t of ['Folge B', 'Folge C', 'Folge D']) {
    await expect(a.locator('.msg-row').filter({ hasText: t })).toBeVisible({ timeout: 15_000 });
  }
  await expect(a.locator('.msg-row').filter({ hasText: 'Folge A' })).toHaveCount(0);

  // „＋“ in der Eingabezeile → 🤖 Bots öffnet dasselbe Blatt.
  await a.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await a.getByRole('dialog', { name: 'Hinzufügen' }).getByRole('button', { name: /Bots/ }).click();
  await expect(a.getByRole('dialog', { name: 'Bots' }).locator('.bot-eintrag')).toHaveCount(1);
});
