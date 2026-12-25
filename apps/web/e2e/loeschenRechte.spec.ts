import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Löschen mit Rangordnung, Gruppe für alle löschen, Teilen einer Sammlung.
 *
 * - Löscht die Besitzerin Bens Nachricht, sieht Ben sofort, wer es war.
 * - „Gruppe für alle löschen“ braucht zwei Schritte, der zweite den Namen;
 *   bei Ben verschwindet die Gruppe ohne Neuladen. Ben (Mitglied) sieht den
 *   Knopf gar nicht.
 * - Im „Teilen“-Blatt einer eigenen Sammlung stehen die Bekannten ohne
 *   Suchen da, „Alle auswählen“ geht, das Suchfeld filtert.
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

async function seiteFuer(browser: Browser, sitzung: Sitzung, wurzel: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(wurzel);
  await page.evaluate(
    ({ werte, id }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
    },
    {
      werte: {
        accessToken: sitzung.accessToken,
        refreshToken: sitzung.refreshToken,
        expiresAt: Date.now() + 3_600_000,
      },
      id: sitzung.user.id,
    },
  );
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

const als = (s: Sitzung) => ({ authorization: `Bearer ${s.accessToken}` });

test('Platzhalter nennt die Löschende, Gruppe für alle löschen mit Namensbestätigung', async ({
  browser,
  baseURL,
}) => {
  // Zwei Browser, ein Vite-Dev-Server, der beim ersten Aufruf noch übersetzt.
  test.setTimeout(150_000);
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const titel = `Hütte ${Date.now()}`;
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: als(anna),
      data: { type: 'group', title: titel, memberIds: [ben.user.id] },
    })
  ).json();
  const nachricht = await (
    await http.post(`${API}/conversations/${gruppe.id}/messages`, {
      headers: als(ben),
      data: { type: 'text', body: 'Das war daneben' },
    })
  ).json();
  const wurzel = baseURL ?? 'http://localhost:5173';
  const benPage = await seiteFuer(browser, ben, wurzel);
  await benPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await expect(benPage.getByText('Das war daneben')).toBeVisible({ timeout: 15_000 });

  // ---- Anna löscht Bens Nachricht: Ben sieht sofort, wer es war -----------
  const geloescht = await http.delete(`${API}/messages/${nachricht.id}?scope=all`, {
    headers: als(anna),
  });
  expect(geloescht.status()).toBe(204);
  await expect(benPage.getByTestId('fremd-geloescht')).toHaveText(
    `🛡️ Deine Nachricht wurde von ${anna.user.displayName} (Ersteller) gelöscht`,
    { timeout: 15_000 },
  );

  // ---- Ben ist kein Besitzer: kein Knopf ---------------------------------
  await benPage.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await expect(benPage.getByRole('dialog', { name: 'Chat-Info' })).toBeVisible();
  await expect(benPage.getByTestId('gruppe-loeschen')).toHaveCount(0);
  await dialogZu(benPage);
  await benPage.goto(`${wurzel}/chats`);
  await expect(benPage.getByText(titel).first()).toBeVisible({ timeout: 15_000 });

  // ---- Anna löscht die Gruppe: Frage, dann Name --------------------------
  const annaPage = await seiteFuer(browser, anna, wurzel);
  await annaPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await annaPage.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await expect(annaPage.getByRole('dialog', { name: 'Chat-Info' })).toBeVisible();
  await annaPage.getByTestId('gruppe-loeschen').click();
  await expect(
    annaPage.getByRole('dialog', { name: `„${titel}“ für alle löschen?` }),
  ).toBeVisible();
  await annaPage.getByRole('button', { name: 'Weiter' }).click();
  const feld = annaPage.getByLabel(/um die Gruppe für alle zu löschen/);
  const endgueltig = annaPage.getByRole('button', { name: 'Gruppe für alle löschen', exact: true });
  await expect(endgueltig).toBeDisabled();
  await feld.fill('Hütte');
  await expect(endgueltig).toBeDisabled();
  await feld.fill(titel.toLowerCase());
  await expect(endgueltig).toBeEnabled();
  await endgueltig.click();
  await expect(annaPage).toHaveURL(/\/chats$/, { timeout: 15_000 });
  await expect(annaPage.getByText(`Gruppe „${titel}“ gelöscht`)).toBeVisible();

  // Bei Ben ist sie ohne Neuladen fort – und auf dem Server ebenso.
  await expect(benPage.getByText(titel)).toHaveCount(0, { timeout: 15_000 });
  const weg = await http.get(`${API}/conversations/${gruppe.id}`, { headers: als(ben) });
  expect([403, 404]).toContain(weg.status());
  await http.dispose();
});

test('Teilen einer Sammlung: Bekannte ohne Suchen, „Alle auswählen“ und Filter', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const cleo = await registrieren(http, 'cleo');
  await http.post(`${API}/conversations`, {
    headers: als(anna),
    data: { type: 'group', title: `Verein ${Date.now()}`, memberIds: [ben.user.id] },
  });
  await http.post(`${API}/conversations`, {
    headers: als(anna),
    data: { type: 'direct', memberIds: [cleo.user.id] },
  });
  const name = `Fotos ${Date.now()}`;
  const sammlung = await (
    await http.post(`${API}/collections`, { headers: als(anna), data: { name } })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const page = await seiteFuer(browser, anna, wurzel);
  await page.goto(`${wurzel}/dateien`);
  await page.getByText(name).click();
  await page.getByRole('button', { name: 'Teilen', exact: true }).click();
  const wahl = page.getByRole('group', { name: 'Wem die Sammlung freigegeben wird' });

  // Ohne Suchen: beide Bekannten, ich selbst nicht.
  await expect(wahl.getByText(ben.user.displayName)).toBeVisible({ timeout: 15_000 });
  await expect(wahl.getByText(cleo.user.displayName)).toBeVisible();
  await expect(wahl.getByText(anna.user.displayName)).toHaveCount(0);

  // „Alle auswählen“ wählt die gezeigten.
  await wahl.getByRole('button', { name: 'Alle auswählen' }).click();
  await expect(wahl.getByText('2 Personen')).toBeVisible();
  await wahl.getByRole('button', { name: 'Auswahl leeren' }).click();
  await expect(wahl.getByText('0 Personen')).toBeVisible();

  // Das Suchfeld filtert – „Alle auswählen“ nimmt dann nur Cleo.
  await wahl.getByRole('searchbox').fill(cleo.user.displayName);
  await expect(wahl.getByText(ben.user.displayName)).toHaveCount(0);
  await wahl.getByRole('button', { name: 'Alle auswählen' }).click();
  await expect(wahl.getByText('1 Person', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Freigeben: ansehen', exact: true }).click();
  await expect(page.getByText('Recht vergeben.')).toBeVisible();

  const rechte = await (
    await http.get(`${API}/collections/${sammlung.id}/grants`, { headers: als(anna) })
  ).json();
  expect(rechte.items.map((r: { userId: string }) => r.userId)).toEqual([cleo.user.id]);
  await http.dispose();
});
