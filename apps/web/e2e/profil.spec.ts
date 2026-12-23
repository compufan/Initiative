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
 * Profilblatt und Namen je Chat – mit zwei Browsern gegen den echten Server.
 *
 *  - Profilbild in der Chatliste (Direktchat) und an einer Nachricht in der
 *    Gruppe öffnet das Profil: Über mich und Spitzname, der Geburtstag fehlt,
 *    weil er auf „Niemand“ steht (der Server schickt ihn gar nicht).
 *  - B setzt den eigenen Spitznamen im Chat, A (Besitzer) gibt B einen Titel;
 *    beide sehen es beim jeweils anderen.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string; username: string };
}

const kopf = (wer: Sitzung) => ({ authorization: `Bearer ${wer.accessToken}` });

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

async function seiteFuer(browser: Browser, sitzung: Sitzung, pfad = '/chats'): Promise<Page> {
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

async function chat(http: APIRequestContext, von: Sitzung, body: object): Promise<string> {
  const antwort = await http.post(`${API}/conversations`, { headers: kopf(von), data: body });
  expect(antwort.ok()).toBeTruthy();
  return (await antwort.json()).id;
}

async function senden(http: APIRequestContext, von: Sitzung, chatId: string, text: string) {
  const antwort = await http.post(`${API}/conversations/${chatId}/messages`, {
    headers: kopf(von),
    data: { type: 'text', body: text },
  });
  expect(antwort.ok()).toBeTruthy();
}

test('Profilbild öffnet das Profil; Spitzname und Titel im Chat', async ({ browser }) => {
  const http = await request.newContext();
  const a = await registrieren(http, 'pfa');
  const b = await registrieren(http, 'pfb');
  const aendern = await http.patch(`${API}/users/me`, {
    headers: kopf(a),
    data: {
      bio: 'Ich mag Tee',
      spitzname: 'Ali',
      geburtstag: '05-17',
      settings: { privacy: { geburtstag: 'niemand' } },
    },
  });
  expect(aendern.ok()).toBeTruthy();
  await chat(http, a, { type: 'direct', memberIds: [b.user.id] });
  const gruppe = await chat(http, a, {
    type: 'group',
    title: 'Profilrunde',
    memberIds: [b.user.id],
  });
  await senden(http, a, gruppe, 'Hallo von A');
  await senden(http, b, gruppe, 'Hallo von B');

  // B: Avatar in der Chatliste öffnet das Profil von A, nicht den Chat.
  const seiteB = await seiteFuer(browser, b);
  await seiteB.getByTestId('chatliste-avatar').first().click();
  const blatt = seiteB.getByTestId('profil-sheet');
  await expect(blatt).toBeVisible();
  await expect(blatt).toContainText('Ich mag Tee');
  await expect(blatt).toContainText('Ali');
  await expect(blatt.getByTestId('profil-geburtstag')).toHaveCount(0);
  await expect(seiteB).toHaveURL(/\/chats$/);
  await seiteB.keyboard.press('Escape');
  await expect(blatt).toHaveCount(0);

  // B: Avatar an A's Nachricht in der Gruppe.
  await seiteB.locator('.chat-row', { hasText: 'Profilrunde' }).click();
  await expect(seiteB).toHaveURL(new RegExp(gruppe));
  await seiteB.getByTestId('nachricht-avatar').first().click();
  await expect(blatt).toContainText('Ich mag Tee');
  await seiteB.keyboard.press('Escape');

  // B setzt den eigenen Spitznamen in diesem Chat (Chat-Info → eigener Eintrag).
  await seiteB.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await seiteB.getByRole('button', { name: /\(du\)/ }).click();
  await seiteB.getByRole('button', { name: /Im Chat: Spitzname/ }).click();
  await seiteB.getByLabel('Spitzname in diesem Chat').fill('Bobbi');
  await seiteB.getByLabel(/Beiname/).fill('der Schnelle');
  await seiteB.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(seiteB.getByText('Gespeichert')).toBeVisible();

  // A sieht Spitzname und Beiname an B's Nachricht – und gibt B einen Titel.
  const seiteA = await seiteFuer(browser, a, `/chats/${gruppe}`);
  await expect(seiteA.locator('.msg-sender', { hasText: 'Bobbi' })).toContainText('»der Schnelle«');
  await seiteA.getByTestId('nachricht-avatar').first().click();
  await seiteA.getByRole('button', { name: /Im Chat: Spitzname/ }).click();
  await expect(seiteA.getByLabel(/Beiname/)).toHaveCount(0);
  await seiteA.getByLabel(/Titel/).fill('Kassenwart');
  await seiteA.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(seiteA.getByTestId('chat-titel').first()).toHaveText('Kassenwart');

  // B sieht den Titel in der noch offenen Mitgliederliste (Echtzeit).
  await expect(seiteB.getByTestId('chat-titel').first()).toHaveText('Kassenwart');

  await http.dispose();
});
