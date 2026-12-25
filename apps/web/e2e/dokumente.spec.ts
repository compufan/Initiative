import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Gemeinsam Dokumente bearbeiten.
 *
 * 1. Anna legt im Gruppenchat über „＋ → Dokument“ ein Dokument an; der
 *    Editor geht auf. Ben öffnet es über die Karte im Chat.
 * 2. Beide tippen gleichzeitig – beide sehen danach denselben Text mit
 *    beiden Teilen.
 * 3. Ben geht offline, schreibt weiter; Anna auch. Wieder online fügt sich
 *    alles zusammen.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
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
  expect(antwort.ok()).toBeTruthy();
  return antwort.json();
}

async function seiteFuer(
  browser: Browser,
  sitzung: Sitzung,
  wurzel: string,
): Promise<{ page: Page; kontext: BrowserContext }> {
  const kontext = await browser.newContext();
  const page = await kontext.newPage();
  await page.goto(wurzel);
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return { page, kontext };
}

function editor(page: Page) {
  return page.getByRole('textbox', { name: 'Dokumentinhalt' });
}

/** Der Text ohne die Namensschilder fremder Cursor. */
function inhalt(page: Page): Promise<string> {
  return page.locator('.dok-inhalt').evaluate((el) => {
    const kopie = el.cloneNode(true) as HTMLElement;
    kopie.querySelectorAll('.ProseMirror-yjs-cursor').forEach((c) => c.remove());
    return (kopie.textContent ?? '').replace(/\u2060/g, '');
  });
}

async function tippen(page: Page, text: string, ort = 'End'): Promise<void> {
  await editor(page).click();
  await page.keyboard.press(`ControlOrMeta+${ort}`);
  await page.keyboard.type(text, { delay: 15 });
}

test('Dokument anlegen, gleichzeitig bearbeiten und offline weiterschreiben', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: { authorization: `Bearer ${anna.accessToken}` },
      data: { type: 'group', title: `Zeltlager ${Date.now()}`, memberIds: [ben.user.id] },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const a = await seiteFuer(browser, anna, wurzel);
  const b = await seiteFuer(browser, ben, wurzel);

  // ---- Anlegen über das Plus-Menü --------------------------------------
  await a.page.goto(`${wurzel}/chats/${gruppe.id}`);
  await a.page.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await a.page.getByText('Dokument', { exact: true }).click();
  await a.page.getByLabel('Titel').fill('Packliste');
  await a.page.getByRole('button', { name: 'Anlegen und öffnen' }).click();
  await expect(a.page).toHaveURL(/\/dokument\//);
  await expect(a.page.getByText('Verbunden – Änderungen werden sofort geteilt')).toBeVisible();

  // ---- Ben öffnet über die Karte im Chat -------------------------------
  await b.page.goto(`${wurzel}/chats/${gruppe.id}`);
  await b.page.getByRole('button', { name: /Dokument „Packliste“ öffnen/ }).click();
  await expect(b.page.getByText('Verbunden – Änderungen werden sofort geteilt')).toBeVisible();
  // Anna sieht Ben als anwesend.
  await expect(a.page.getByRole('listitem', { name: ben.user.displayName })).toBeVisible();

  // ---- Gleichzeitig tippen -------------------------------------------
  // Jeder in seiner Zeile: Stehen beide Schreibmarken auf demselben Zeichen,
  // mischen sich die Buchstaben je nach Laufzeit – so arbeitet jeder solche Editor.
  await tippen(a.page, 'Oben');
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.type('Unten ');
  await expect(editor(b.page)).toContainText('Unten');
  await Promise.all([
    tippen(a.page, 'Zelt Schlafsack ', 'Home'),
    tippen(b.page, 'Isomatte Lampe '),
  ]);
  for (const page of [a.page, b.page]) {
    for (const wort of ['Zelt', 'Schlafsack', 'Isomatte', 'Lampe']) {
      await expect(editor(page)).toContainText(wort);
    }
  }
  await expect.poll(async () => (await inhalt(b.page)) === (await inhalt(a.page))).toBe(true);

  // ---- Offline weiterschreiben ----------------------------------------
  await b.kontext.setOffline(true);
  // Eine schon offene Leitung reisst bei der Emulation nicht immer von selbst
  // ab; das Ereignis „offline“ des Browsers trennt sie in der App.
  await b.page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(b.page.getByText(/Offline – deine Änderungen/)).toBeVisible();
  await tippen(b.page, 'Kocher ');
  await tippen(a.page, 'Zeltheringe ');
  await expect(editor(a.page)).not.toContainText('Kocher');
  await expect(editor(b.page)).not.toContainText('Zeltheringe');
  await b.kontext.setOffline(false);
  await b.page.evaluate(() => window.dispatchEvent(new Event('online')));
  for (const page of [a.page, b.page]) {
    await expect(editor(page)).toContainText('Kocher', { timeout: 20_000 });
    await expect(editor(page)).toContainText('Zeltheringe', { timeout: 20_000 });
  }
  await expect.poll(async () => (await inhalt(b.page)) === (await inhalt(a.page))).toBe(true);

  // Nach dem Neuladen ist alles noch da (vom Server).
  await a.page.reload();
  await expect(editor(a.page)).toContainText('Kocher');

  await a.kontext.close();
  await b.kontext.close();
});
