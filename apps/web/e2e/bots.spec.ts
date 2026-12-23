import { expect, request, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Bots mit zwei Browsern gegen den echten Server: Begrüßungs-Bot, /würfeln,
 * Wortfilter ersetzt vor dem Speichern, Bot-Hinweis sichtbar und in den
 * Einstellungen abschaltbar. Angelegt wird über die Oberfläche (Vorlagen-
 * Galerie und Assistent).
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
    data: { username: `${prefix}${suffix}`, password: 'passwort123', displayName: `${prefix.toUpperCase()} ${suffix}` },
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

async function vorlageAnlegen(page: Page, titel: string, vorher?: (blatt: ReturnType<Page['getByRole']>) => Promise<void>) {
  const blatt = page.getByRole('dialog', { name: 'Bots' });
  await blatt.getByRole('button', { name: /Bot hinzufügen/ }).click();
  const galerie = page.getByRole('dialog', { name: 'Bot hinzufügen' });
  await galerie.getByRole('listitem').filter({ hasText: titel }).click();
  const editor = page.getByRole('dialog', { name: 'Neuer Bot' });
  // Der Klartext-Satz steht oben in jeder Regel.
  await expect(editor.locator('.bot-satz').first()).toBeVisible();
  if (vorher) await vorher(editor);
  await editor.getByRole('button', { name: 'Bot anlegen' }).click();
  await expect(page.getByRole('dialog', { name: 'Bots' })).toBeVisible();
}

test('Bots: Begrüßung, /würfeln, Wortfilter, Bot-Hinweis abschaltbar', async ({ browser }) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'bota');
  const bodo = await registrieren(http, 'botb');
  const cleo = await registrieren(http, 'botc');
  const antwort = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
    data: { type: 'group', title: 'Bot-Runde', memberIds: [bodo.user.id] },
  });
  expect(antwort.ok()).toBeTruthy();
  const gruppe = (await antwort.json()).id as string;

  const a = await seiteFuer(browser, anna, `/chats/${gruppe}`);
  const b = await seiteFuer(browser, bodo, `/chats/${gruppe}`);
  await expect(a.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  // ---- Anna legt drei Bots aus Vorlagen an ---------------------------------
  await a.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await a.getByRole('dialog', { name: 'Chat-Info' }).getByRole('button', { name: /Bots/ }).click();
  await expect(a.getByRole('dialog', { name: 'Bots' }).getByText(/noch keine Bots/)).toBeVisible();

  await vorlageAnlegen(a, 'Begrüßung neuer Mitglieder');
  await vorlageAnlegen(a, 'Würfeln, Wer zahlt?, Essen', async (editor) => {
    // Probelauf: zeigt, was käme – ohne zu senden.
    const regel = editor.locator('.bot-regel').first();
    await regel.getByRole('button', { name: /Probelauf/ }).click();
    await expect(regel.locator('.bot-test-blase')).toContainText('würfelt eine');
  });
  await vorlageAnlegen(a, 'Moderation', async (editor) => {
    await editor.getByRole('button', { name: /Wort hinzufügen/ }).click();
    await editor.getByLabel('Wort oder Ausdruck').fill('brokkoli');
    await editor.getByLabel('Ersetzen durch').fill('Gemüse');
    await editor.getByLabel('Probetext').fill('Ich mag Brokkoli');
    await expect(editor.getByRole('status').filter({ hasText: 'Ich mag Gemüse' })).toBeVisible();
  });
  const liste = a.getByRole('dialog', { name: 'Bots' });
  await expect(liste.locator('.bot-eintrag')).toHaveCount(3);
  await expect(liste.getByText(/Wenn jemand neu in die Gruppe kommt sendet der Bot/)).toBeVisible();
  await a.keyboard.press('Escape');
  await a.keyboard.press('Escape');

  // ---- Begrüßung: Cleo kommt dazu ------------------------------------------
  const neu = await http.post(`${API}/conversations/${gruppe}/members`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
    data: { memberIds: [cleo.user.id] },
  });
  expect(neu.ok()).toBeTruthy();
  const willkommen = b.locator('.msg-row').filter({ hasText: `Willkommen, ${cleo.user.displayName}!` });
  await expect(willkommen).toBeVisible({ timeout: 15_000 });
  await expect(willkommen.locator('.msg-bot-kennung')).toHaveText('🤖 Bot: Begrüßung');
  // Eine Bot-Nachricht ist nicht „meine“ – auch nicht für den, der den Bot anlegte.
  await expect(a.locator('.msg-row-theirs').filter({ hasText: 'Willkommen,' })).toBeVisible({ timeout: 15_000 });

  // ---- /würfeln ------------------------------------------------------------
  await b.getByPlaceholder('Nachricht schreiben').fill('/würfeln');
  await b.getByRole('button', { name: 'Senden' }).click();
  const wurf = a.locator('.msg-row').filter({ hasText: /würfelt eine [1-6]\./ });
  await expect(wurf).toBeVisible({ timeout: 15_000 });
  await expect(wurf.locator('.msg-bot-kennung')).toHaveText('🤖 Bot: Zufall');

  // ---- Wortfilter ersetzt vor dem Speichern --------------------------------
  await b.getByPlaceholder('Nachricht schreiben').fill('Ich mag Brokkoli');
  await b.getByRole('button', { name: 'Senden' }).click();
  const gefiltert = a.locator('.msg-row').filter({ hasText: 'Ich mag Gemüse' });
  await expect(gefiltert).toBeVisible({ timeout: 15_000 });
  await expect(gefiltert.getByText('bearbeitet durch Bot-Filter')).toBeVisible();
  await expect(b.locator('.msg-row').filter({ hasText: 'Ich mag Gemüse' })).toBeVisible({ timeout: 15_000 });
  await expect(a.getByText('Ich mag Brokkoli')).toHaveCount(0);

  // ---- Bot-Hinweis abschalten (nur Annas Anzeige) --------------------------
  await a.goto('/profil/einstellungen');
  const schalter = a.getByRole('switch', { name: /Bot-Nachrichten kennzeichnen/ });
  await expect(schalter).toHaveAttribute('aria-checked', 'true');
  await schalter.click();
  await expect(schalter).toHaveAttribute('aria-checked', 'false');
  await a.goto(`/chats/${gruppe}`);
  const ohne = a.locator('.msg-row').filter({ hasText: 'Willkommen,' });
  await expect(ohne.locator('.msg-bot-kennung')).toHaveText('Begrüßung');
  // Bodo sieht ihn weiter.
  await expect(willkommen.locator('.msg-bot-kennung')).toHaveText('🤖 Bot: Begrüßung');
});

test('Bots: Knöpfe unter Bot-Nachrichten, Export und Import als Datei', async ({ browser }) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'bka');
  const bodo = await registrieren(http, 'bkb');
  const gruppe = async (titel: string) => {
    const antwort = await http.post(`${API}/conversations`, {
      headers: { authorization: `Bearer ${anna.accessToken}` },
      data: { type: 'group', title: titel, memberIds: [bodo.user.id] },
    });
    expect(antwort.ok()).toBeTruthy();
    return (await antwort.json()).id as string;
  };
  const quizChat = await gruppe('Quiz-Runde');
  const zielChat = await gruppe('Import-Ziel');

  const a = await seiteFuer(browser, anna, `/chats/${quizChat}`);
  const b = await seiteFuer(browser, bodo, `/chats/${quizChat}`);
  await expect(a.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  // ---- Quiz-Vorlage anlegen und als Datei exportieren ----------------------
  await a.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await a.getByRole('dialog', { name: 'Chat-Info' }).getByRole('button', { name: /Bots/ }).click();
  await vorlageAnlegen(a, 'Quiz mit Knöpfen');
  const liste = a.getByRole('dialog', { name: 'Bots' });
  const herunter = a.waitForEvent('download');
  await liste.getByRole('button', { name: 'Als Datei exportieren' }).click();
  const download = await herunter;
  expect(download.suggestedFilename()).toBe('Quiz.bot.json');
  const pfad = await download.path();
  const inhalt = JSON.parse(readFileSync(pfad!, 'utf8'));
  expect(inhalt.format).toBe('initiative-bot');
  expect(inhalt.version).toBe(1);
  expect(JSON.stringify(inhalt)).not.toContain('webhook');

  // ---- Import in den zweiten Chat: Vorschau, Ziel wählen, anlegen ----------
  await liste.getByLabel('Bot-Datei wählen').setInputFiles(pfad!);
  const vorschau = liste.getByRole('region', { name: 'Bot importieren' });
  await expect(vorschau).toContainText('Import: „Quiz“');
  await vorschau.getByLabel('Ziel-Chat für den Import').selectOption(zielChat);
  await vorschau.getByRole('button', { name: 'Importieren' }).click();
  await expect(a.getByText('„Quiz“ importiert')).toBeVisible();
  const bots = await http.get(`${API}/conversations/${zielChat}/bots`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
  });
  expect(bots.ok()).toBeTruthy();
  expect(((await bots.json()) as { name: string }[]).map((x) => x.name)).toEqual(['Quiz']);
  // Kaputte Datei: klare Meldung, kein Bot.
  await liste.getByLabel('Bot-Datei wählen').setInputFiles({
    name: 'kaputt.bot.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"initiative-bot","version":9}'),
  });
  await expect(a.getByText(/Import nicht möglich/)).toBeVisible();
  await a.keyboard.press('Escape');
  await a.keyboard.press('Escape');

  // ---- /quiz: Knöpfe, ein Tipp je Person, Antwort des Bots -----------------
  await b.getByPlaceholder('Nachricht schreiben').fill('/quiz');
  await b.getByRole('button', { name: 'Senden' }).click();
  const frage = b.locator('.msg-row').filter({ hasText: 'Wie viele Beine hat eine Spinne?' });
  const reihe = frage.getByRole('group', { name: 'Antworten an den Bot' });
  await expect(reihe.getByRole('button')).toHaveCount(3, { timeout: 15_000 });
  await reihe.getByRole('button', { name: '8' }).click();
  await expect(reihe.getByRole('button', { name: '8' })).toHaveAttribute('aria-pressed', 'true');
  await expect(reihe.getByRole('button', { name: '6' })).toBeDisabled();
  await expect(a.locator('.msg-row').filter({ hasText: /liegt richtig \(8\) und hat jetzt 1 Punkte/ })).toBeVisible({
    timeout: 15_000,
  });
  // Ein zweiter Tipp derselben Person zählt nicht (Server: 409).
  const nachricht = await frage.getAttribute('data-message-id');
  const nochmal = await http.post(`${API}/messages/${nachricht}/bot-knopf`, {
    headers: { authorization: `Bearer ${bodo.accessToken}` },
    data: { knopf: 0 },
  });
  expect(nochmal.status()).toBe(409);
  // Anna kann noch tippen.
  const annasReihe = a
    .locator('.msg-row')
    .filter({ hasText: 'Wie viele Beine hat eine Spinne?' })
    .getByRole('group', { name: 'Antworten an den Bot' });
  await annasReihe.getByRole('button', { name: '10' }).click();
  await expect(b.locator('.msg-row').filter({ hasText: /stimmt leider nicht/ })).toBeVisible({ timeout: 15_000 });
});
