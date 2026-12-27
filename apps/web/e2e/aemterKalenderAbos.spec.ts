import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * Ämter und abonnierte Kalender.
 *
 * Anna (Admin) legt in der Chat-Info das Amt „Kassenwart“ an und gibt es Ben –
 * Ben sieht das Abzeichen neben seinem Namen, live. Dann abonniert Anna einen
 * Feiertagskalender, den ein kleiner Server hier im Test ausliefert: Die
 * Termine stehen als eigene Ebene im Kalender und lassen sich ausblenden.
 *
 * Die API holt den Kalender nur über https – ausser für Testnamen aus
 * `KALENDER_ABO_TESTNAMEN` (in Produktion nie). `playwright.config.ts` setzt
 * `abo.test=127.0.0.1` für die API, die es selbst startet.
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

/** Ein Feiertag im übernächsten Monat – sicher im Fenster und nicht vorbei. */
function feiertag(): { jahr: number; monat: number; tag: number } {
  const jetzt = new Date();
  const ziel = new Date(jetzt.getFullYear(), jetzt.getMonth() + 2, 15);
  return { jahr: ziel.getFullYear(), monat: ziel.getMonth() + 1, tag: 15 };
}

function ics(): string {
  const { jahr, monat, tag } = feiertag();
  const d = `${jahr}${String(monat).padStart(2, '0')}${String(tag).padStart(2, '0')}`;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'X-WR-CALNAME:Feiertage Testland',
    'BEGIN:VEVENT',
    'UID:testfeiertag',
    `DTSTART;VALUE=DATE:${d}`,
    'SUMMARY:Tag der Probe',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

let server: Server;
let port = 0;

test.beforeAll(async () => {
  server = createServer((anfrage, antwort) => {
    if (anfrage.url === '/feiertage.ics') {
      antwort.writeHead(200, { 'content-type': 'text/calendar', etag: '"v1"' });
      antwort.end(ics());
    } else {
      antwort.writeHead(404).end();
    }
  });
  await new Promise<void>((fertig) => server.listen(0, '127.0.0.1', fertig));
  port = (server.address() as AddressInfo).port;
});

test.afterAll(async () => {
  await new Promise<void>((fertig) => server.close(() => fertig()));
});

test('Amt vergeben zeigt das Abzeichen, ein abonnierter Kalender erscheint als Ebene', async ({
  browser,
  baseURL,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const titel = `Verein ${Date.now()}`;
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: { authorization: `Bearer ${anna.accessToken}` },
      data: { type: 'group', title: titel, memberIds: [ben.user.id] },
    })
  ).json();
  const wurzel = baseURL ?? 'http://localhost:5173';

  // ---- Ben hat die Chat-Info offen ----------------------------------------------
  const benPage = await seiteFuer(browser, ben, wurzel);
  await benPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await benPage.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  const benInfo = benPage.getByRole('dialog', { name: 'Chat-Info' });
  const benZeile = benInfo.locator('.gv-mitglied', { hasText: ben.user.displayName });
  await expect(benZeile).toBeVisible();
  await expect(benZeile.getByTestId('amt-marken')).toHaveCount(0);

  // ---- Anna legt den Kassenwart an und gibt ihn Ben -------------------------------
  const annaPage = await seiteFuer(browser, anna, wurzel);
  await annaPage.goto(`${wurzel}/chats/${gruppe.id}`);
  await annaPage.getByRole('button', { name: 'Chat-Info öffnen' }).click();
  await annaPage
    .getByRole('dialog', { name: 'Chat-Info' })
    .getByRole('button', { name: /Ämter/ })
    .click();
  const aemter = annaPage.getByTestId('aemter-sheet');
  await aemter.getByRole('button', { name: '＋ 💰 Kassenwart' }).click();
  await aemter.getByLabel('Kassenwart vergeben an').selectOption({ label: ben.user.displayName });
  await expect(aemter.locator('.amt-person', { hasText: ben.user.displayName })).toBeVisible();

  // Ben sieht das Abzeichen live, ohne neu zu laden – und die Zeile im Chat.
  await expect(benZeile.getByTestId('amt-marken')).toContainText('Kassenwart');
  await benPage.keyboard.press('Escape');
  await expect(benPage.getByText(/hat dir das Amt „💰 Kassenwart“ gegeben/).first()).toBeVisible();

  // ---- Anna abonniert einen Kalender ------------------------------------------------
  // Escape schliesst das Ämter-Blatt; die Chat-Info darunter bleibt offen.
  await annaPage.keyboard.press('Escape');
  await expect(aemter).toHaveCount(0);
  await annaPage
    .getByRole('dialog', { name: 'Chat-Info' })
    .getByRole('button', { name: /Abonnierte Kalender/ })
    .click();
  const abos = annaPage.getByTestId('kalender-abos-sheet');
  await abos
    .getByLabel('Adresse (https oder webcal)')
    .fill(`http://abo.test:${port}/feiertage.ics`);
  await abos.getByRole('button', { name: 'Abonnieren' }).click();
  await expect(abos.getByRole('region', { name: 'Feiertage Testland' })).toBeVisible();
  await expect(abos).toContainText('1 Termin');

  // ---- Der Termin steht als Ebene in Bens Kalender ------------------------------------
  const { jahr, monat, tag } = feiertag();
  await benPage.goto(`${wurzel}/kalender`);
  const ebene = benPage.getByRole('group', { name: 'Abonnierte Kalender' });
  await expect(ebene.getByRole('button', { name: /Feiertage Testland/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await benPage.getByRole('button', { name: 'Nächster Monat' }).click();
  await benPage.getByRole('button', { name: 'Nächster Monat' }).click();
  const datum = new Intl.DateTimeFormat('de-DE', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(jahr, monat - 1, tag));
  const zelle = benPage.getByRole('button', { name: new RegExp(`${datum}, 0 Termine, 1 aus`) });
  await zelle.click();
  const liste = benPage.getByTestId('abo-termine');
  await expect(liste).toContainText('Tag der Probe');
  await expect(liste).toContainText('Feiertage Testland');

  // Einzelheiten und Erinnerung nur für Ben.
  await liste.getByRole('button', { name: /Tag der Probe/ }).click();
  await benPage.getByLabel('Mich erinnern').selectOption({ label: '1 Tag vorher' });
  await expect(benPage.getByText('Erinnerung 1 Tag vorher')).toBeVisible();
  await benPage.keyboard.press('Escape');

  // Für mich ausblenden: weg aus der Tagesliste, Knopf bleibt zum Einblenden.
  await ebene.getByRole('button', { name: /Feiertage Testland/ }).click();
  await expect(ebene.getByRole('button', { name: /Feiertage Testland/ })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(benPage.getByTestId('abo-termine')).toHaveCount(0);
});

test('Eigener Kalender: hinzufügen im Kalender, Termin erscheint, wieder entfernen', async ({
  browser,
  baseURL,
}) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  const cleo = await registrieren(await request.newContext(), 'cleo');
  const page = await seiteFuer(browser, cleo, wurzel);
  await page.goto(`${wurzel}/kalender`);
  await page.getByRole('button', { name: /Google, iCloud, Outlook/ }).click();
  const blatt = page.getByTestId('kalender-abos-sheet');
  await blatt.getByText('Wo finde ich die Adresse?').click();
  await expect(blatt).toContainText('Privatadresse im iCal-Format');
  await blatt
    .getByLabel('Adresse (https oder webcal)')
    .fill(`http://abo.test:${port}/feiertage.ics`);
  await blatt.getByLabel('Name (optional)').fill('Mein Google');
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/abo.png` });
  await blatt.getByRole('button', { name: 'Abonnieren' }).click();
  await expect(blatt.getByRole('region', { name: 'Mein Google' })).toContainText('1 Termin');
  await page.keyboard.press('Escape');
  const ebene = page.getByRole('button', { name: 'Mein Google' });
  await expect(ebene).toHaveAttribute('aria-pressed', 'true');
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/kalender.png` });

  await page.getByRole('button', { name: /Google, iCloud, Outlook/ }).click();
  page.once('dialog', (frage) => void frage.accept());
  await blatt.getByRole('button', { name: 'Entfernen' }).click();
  await expect(blatt).toContainText('Du hast noch keinen Kalender hinzugefügt.');
  await page.keyboard.press('Escape');
  await expect(ebene).toHaveCount(0);
});
