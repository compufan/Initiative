import { expect, request, test, type Browser, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Word-Dateien in der App: anlegen, gemeinsam bearbeiten, früheren Stand
 * zurückholen, Mitbearbeiten abschalten. Der Editor ist eine Attrappe
 * (`hilfen/officeAttrappe.mjs`); ohne `OFFICE_URL` am Server wird übersprungen.
 */

const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

async function seiteFuer(browser: Browser, sitzung: Sitzung, wurzel: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(wurzel);
  await ersteSchritteGesehen(page);
  await page.evaluate((w) => localStorage.setItem('initiative.tokens', JSON.stringify(w)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  return page;
}

test('Word-Datei anlegen, gemeinsam bearbeiten, früheren Stand zurückholen', async ({
  browser,
  baseURL,
  isMobile,
}) => {
  const http = await request.newContext();
  const registrieren = async (prefix: string): Promise<Sitzung> => {
    const name = `${prefix}${Math.random().toString(36).slice(2, 8)}`;
    const antwort = await http.post(`${API}/auth/register`, {
      data: { username: name, password: 'passwort123', displayName: name },
    });
    expect(antwort.ok()).toBeTruthy();
    return antwort.json();
  };
  const anna = await registrieren('anna');
  const ben = await registrieren('ben');
  const kopf = { authorization: `Bearer ${anna.accessToken}` };
  const { an } = await (await http.get(`${API}/office`, { headers: kopf })).json();
  test.skip(!an, 'Der Server läuft ohne OFFICE_URL');
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: kopf,
      data: { type: 'group', title: `Kasse ${Date.now()}`, memberIds: [ben.user.id] },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const a = await seiteFuer(browser, anna, wurzel);
  const b = await seiteFuer(browser, ben, wurzel);

  await a.goto(`${wurzel}/chats/${gruppe.id}`);
  await a.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await a.getByText('Office-Datei', { exact: true }).click();
  await a.getByLabel('Name', { exact: true }).fill('Abrechnung');
  await a.getByRole('button', { name: 'Anlegen und öffnen' }).click();
  await expect(a).toHaveURL(/\/office\//);
  const beiAnna = a.frameLocator('iframe.office-rahmen');
  await expect(beiAnna.locator('#wer')).toHaveText(anna.user.displayName);
  await expect(a.getByText('Der Editor startet …')).toBeHidden();

  // Ben öffnet sie aus dem Chat und schreibt.
  await b.goto(`${wurzel}/chats/${gruppe.id}`);
  await b.getByRole('link', { name: /Abrechnung\.docx/ }).click();
  const beiBen = b.frameLocator('iframe.office-rahmen');
  // Am Handy zuerst nur zum Lesen.
  const bearbeiten = b.getByRole('button', { name: 'Bearbeiten', exact: true });
  if (isMobile) {
    await expect(beiBen.getByLabel('Text')).toHaveAttribute('readonly', '');
    await bearbeiten.click();
  }
  await expect(beiBen.getByLabel('Text')).toBeEditable();
  await beiBen.getByLabel('Text').fill('Ben war hier');
  await beiBen.getByRole('button', { name: 'Speichern' }).click();
  await expect(beiBen.locator('#o')).toHaveText('200');
  // Der Editor schliesst sich selbst: zurück in den Chat.
  await beiBen.getByRole('button', { name: 'Zu', exact: true }).click();
  await expect(b).toHaveURL(new RegExp(`/chats/${gruppe.id}`));
  await expect(b.getByText('12 B · In der App öffnen')).toBeVisible({ timeout: 45_000 });

  // Anna holt den leeren Anfang zurück und schaltet das Mitbearbeiten ab.
  await a.getByRole('button', { name: 'Mehr', exact: true }).click();
  await a.getByRole('button', { name: 'Zurückholen' }).click();
  await expect(a.getByText(/^Zurückgeholt/)).toBeVisible();
  await expect(b.getByText('12 B · In der App öffnen')).toBeHidden();
  await a.getByRole('button', { name: 'Mehr', exact: true }).click();
  await a.getByLabel(/Andere dürfen mitbearbeiten/).click();
  await expect(a.getByLabel(/Andere dürfen mitbearbeiten/)).not.toBeChecked();
  await b.getByRole('link', { name: /Abrechnung\.docx/ }).click();
  await expect(b.getByText('Nur ansehen')).toBeVisible();
});
