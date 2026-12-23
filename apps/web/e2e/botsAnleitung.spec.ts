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
 * Die Bots-Anleitung ist aufrufbar: aus dem Bots-Blatt („❓ Anleitung“) und
 * aus dem Profil („Hilfe: Bots“ → `/hilfe/bots`), auch direkt mit Abschnitt.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${prefix}${suffix}`,
      password: 'passwort123',
      displayName: `${prefix} ${suffix}`,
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

test('Bots-Anleitung: aus dem Bots-Blatt und aus dem Profil erreichbar', async ({ browser }) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'hilfa');
  const bodo = await registrieren(http, 'hilfb');
  const antwort = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
    data: { type: 'group', title: 'Hilfe-Runde', memberIds: [bodo.user.id] },
  });
  expect(antwort.ok()).toBeTruthy();
  const gruppe = (await antwort.json()).id as string;

  // ---- Aus dem Bots-Blatt ----------------------------------------------------
  const a = await seiteFuer(browser, anna, `/chats/${gruppe}`);
  await a.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await a.getByRole('dialog', { name: 'Chat-Info' }).getByRole('button', { name: /Bots/ }).click();
  await a
    .getByRole('dialog', { name: 'Bots' })
    .getByRole('button', { name: /Anleitung/ })
    .click();
  const blatt = a.getByRole('dialog', { name: 'Bots – Anleitung' });
  await expect(
    blatt.getByRole('heading', { name: 'Zugriff: Wo finde ich die Bots?' }),
  ).toBeVisible();
  // Abschnitte klappen auf.
  await blatt.getByRole('heading', { name: 'Webhook: Meldungen von außen' }).click();
  await expect(blatt.getByText(/HIER-DIE-KOPIERTE-WEBHOOK-ADRESSE/)).toBeVisible();
  // Zurück führt zur Liste.
  await blatt.getByRole('button', { name: /Zurück/ }).click();
  await expect(a.getByRole('dialog', { name: 'Bots' })).toBeVisible();

  // ---- Aus dem Profil --------------------------------------------------------
  await a.goto('/profil');
  await a.getByRole('button', { name: /Hilfe: Bots/ }).click();
  await expect(a).toHaveURL(/\/hilfe\/bots$/);
  await expect(a.getByRole('heading', { level: 1, name: 'Bots – Anleitung' })).toBeVisible();
  await a.getByRole('button', { name: 'Alle aufklappen' }).click();
  await expect(a.getByRole('heading', { name: '5. /würfeln und /wer-zahlt' })).toBeVisible();

  // ---- Direkt mit Abschnitt, auf Handybreite ohne seitliches Scrollen --------
  await a.setViewportSize({ width: 375, height: 800 });
  await a.goto('/hilfe/bots#faq');
  await expect(a.getByRole('heading', { name: 'Häufige Fragen und Fehlerbehebung' })).toBeVisible();
  await expect(a.locator('#bots-hilfe-faq')).toHaveAttribute('open', '');
  const breit = await a.evaluate(() => document.documentElement.scrollWidth);
  expect(breit).toBeLessThanOrEqual(375);

  // ---- Ein einfaches Mitglied erreicht die Anleitung ebenfalls --------------
  const b = await seiteFuer(browser, bodo, `/chats/${gruppe}`);
  await b.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await b.getByRole('dialog', { name: 'Chat-Info' }).getByRole('button', { name: /Bots/ }).click();
  await expect(
    b.getByRole('dialog', { name: 'Bots' }).getByText(/Admins der Gruppe/),
  ).toBeVisible();
  await b
    .getByRole('dialog', { name: 'Bots' })
    .getByRole('button', { name: /Anleitung/ })
    .click();
  await expect(b.getByRole('dialog', { name: 'Bots – Anleitung' })).toBeVisible();
});
