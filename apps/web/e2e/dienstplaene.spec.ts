import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Dienstpläne im Wechsel.
 *
 * Anna legt im Gruppenchat über „＋ → Dienstplan“ einen wöchentlichen
 * Putzdienst für sich, Ben und Cora an und sieht die nächsten acht Dienste
 * reihum. Unter „Meine Dienste“ bietet sie ihren ersten Dienst allen an; Ben
 * übernimmt ihn – danach steht Ben dort.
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
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

test('Wöchentlichen Dienstplan anlegen, die nächsten Dienste sehen und einen tauschen', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const cora = await registrieren(http, 'cora');
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: { authorization: `Bearer ${anna.accessToken}` },
      data: {
        type: 'group',
        title: `WG ${Date.now()}`,
        memberIds: [ben.user.id, cora.user.id],
      },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const annaPage = await seiteFuer(browser, anna, wurzel);

  // ---- Anlegen -------------------------------------------------------------
  await annaPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await annaPage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await annaPage.getByText('Dienstplan', { exact: true }).click();
  await annaPage.getByLabel('Name').fill('Putzdienst');
  await annaPage.getByRole('button', { name: `＋ ${ben.user.displayName}` }).click();
  await annaPage.getByRole('button', { name: `＋ ${cora.user.displayName}` }).click();
  const morgen = new Date(Date.now() + 86_400_000);
  const zwei = (n: number) => String(n).padStart(2, '0');
  await annaPage
    .getByLabel('Ab', { exact: true })
    .fill(`${morgen.getFullYear()}-${zwei(morgen.getMonth() + 1)}-${zwei(morgen.getDate())}`);
  await annaPage.getByRole('button', { name: 'Anlegen' }).click();
  await expect(annaPage.getByText('Dienstplan angelegt')).toBeVisible();

  // ---- Meine Dienste → der Plan: acht Dienste reihum -------------------------
  await annaPage.goto(`${wurzel}/dienste`);
  await annaPage
    .getByRole('list', { name: 'Meine nächsten Dienste' })
    .getByRole('button')
    .first()
    .click();
  const liste = annaPage.getByRole('list', { name: 'Die nächsten Dienste' });
  await expect(liste.getByTestId('dienst-wer')).toHaveCount(8);
  const reihe = ['Du', ben.user.displayName, cora.user.displayName];
  for (let i = 0; i < 8; i += 1) {
    await expect(liste.getByTestId('dienst-wer').nth(i)).toHaveText(reihe[i % 3]!);
  }

  // ---- Tauschen: an alle anbieten ------------------------------------------
  await liste.getByRole('button', { name: '⇄ Tauschen' }).first().click();
  await liste.getByRole('button', { name: /An alle/ }).click();
  await expect(annaPage.getByText('An alle angeboten')).toBeVisible();
  await expect(annaPage.getByText(/Du suchst Ersatz/)).toBeVisible();

  // ---- Ben übernimmt -------------------------------------------------------
  const benPage = await seiteFuer(browser, ben, wurzel);
  await benPage.goto(`${wurzel}/dienste`);
  await benPage.getByRole('button', { name: /Putzdienst: Wer übernimmt\?/ }).click();
  await benPage.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(benPage.getByText('Übernommen')).toBeVisible();
  const bensListe = benPage.getByRole('list', { name: 'Die nächsten Dienste' });
  await expect(bensListe.getByTestId('dienst-wer').first()).toHaveText('Du');

  // Live bei Anna: der erste Dienst gehört jetzt Ben.
  await expect(liste.getByTestId('dienst-wer').first()).toHaveText(ben.user.displayName, {
    timeout: 15_000,
  });
});
