import { expect, request, test, type APIRequestContext } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Registrierung mit Einladungscode und E-Mail, Bestätigungslink aus der
 * Test-Senke, „Passwort vergessen?“ bis zum neuen Passwort.
 *
 * Braucht eine API mit Mail-Senke (`MAIL_MODUS=senke`, Vorgabe ausserhalb der
 * Produktion), `REGISTRATION_MODE=invite`, einem Start-Code in `INVITE_CODES`
 * (Vorgabe `E2E-START`, siehe `E2E_START_CODE`) und `ADMIN_PASSWORD`. Fehlt
 * etwas davon, überspringt sich der Test mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const ADMIN_PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';
const START_CODE = process.env.E2E_START_CODE ?? 'E2E-START';

interface SenkenMail {
  vorlage: string;
  link: string | null;
}

async function letzterLink(http: APIRequestContext, an: string, vorlage: string): Promise<string> {
  let gefunden: string | null = null;
  await expect
    .poll(async () => {
      const antwort = await http.get(`${API}/test/mails?an=${encodeURIComponent(an)}`);
      if (!antwort.ok()) return null;
      const mails = (await antwort.json()) as SenkenMail[];
      gefunden = mails.reverse().find((m) => m.vorlage === vorlage)?.link ?? null;
      return gefunden;
    })
    .not.toBeNull();
  // Der Link zeigt auf PUBLIC_APP_URL; geöffnet wird er hier auf dem Testserver.
  const url = new URL(gefunden as unknown as string);
  return `${url.pathname}${url.hash}`;
}

test('Registrieren mit Code und E-Mail, bestätigen, Passwort vergessen', async ({ page }) => {
  const http = await request.newContext();
  const stand = await http.get(`${API}/auth/registrierung`);
  test.skip(!stand.ok(), 'API ohne /auth/registrierung');
  const { einladung } = (await stand.json()) as { einladung: boolean };
  test.skip(!einladung, 'API nicht im Einladungsmodus (REGISTRATION_MODE=invite)');
  const senke = await http.get(`${API}/test/mails?an=niemand@beispiel.de`);
  test.skip(!senke.ok(), 'API ohne Mail-Senke');

  const suffix = Math.random().toString(36).slice(2, 8);
  // Admin über den Start-Code aus INVITE_CODES.
  const admin = await http.post(`${API}/auth/register`, {
    data: {
      username: `mailadm${suffix}`,
      password: 'adminpasswort',
      displayName: 'Admin',
      inviteCode: START_CODE,
    },
  });
  test.skip(!admin.ok(), `Start-Code ${START_CODE} nicht in INVITE_CODES`);
  const kopf = {
    authorization: `Bearer ${((await admin.json()) as { accessToken: string }).accessToken}`,
  };
  const frei = await http.post(`${API}/admin/unlock`, {
    headers: kopf,
    data: { password: ADMIN_PASSWORT },
  });
  test.skip(!frei.ok(), 'ADMIN_PASSWORD passt nicht');
  const code = (
    (await (
      await http.post(`${API}/admin/invites`, { headers: kopf, data: { maxUses: 1 } })
    ).json()) as { code: string }
  ).code;

  // Registrieren über die Oberfläche: Code, E-Mail, eigenes Passwort.
  let email = `mail${suffix}@beispiel.de`;
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.getByRole('button', { name: 'Noch kein Konto? Registrieren' }).click();
  await page.getByLabel('E-Mail-Adresse').fill(email);
  await page.getByLabel('Benutzername').fill(`mailmit${suffix}`);
  await page.getByLabel('Anzeigename').fill('Mira');
  await page.getByLabel('Passwort', { exact: true }).fill('altespasswort');
  await page.getByLabel('Einladungscode').fill(code.toLowerCase());
  await page.getByRole('button', { name: 'Konto erstellen' }).click();
  // Unbestätigt: deutlicher Hinweis.
  await expect(page.getByTestId('email-hinweis')).toBeVisible();

  // Der Code ist aufgebraucht.
  const zweiter = await http.post(`${API}/auth/register`, {
    data: {
      username: `mailzwei${suffix}`,
      password: 'irgendwas123',
      displayName: 'Zwei',
      inviteCode: code,
      email: `zwei${suffix}@beispiel.de`,
    },
  });
  expect(zweiter.status()).toBe(403);

  // Bestätigungslink öffnen.
  await page.goto(await letzterLink(http, email, 'bestaetigen'));
  await expect(page.getByText(`Deine Adresse ${email} ist bestätigt.`)).toBeVisible();
  await page.getByRole('button', { name: 'Zur App' }).click();
  await expect(page.getByTestId('email-hinweis')).toHaveCount(0);

  // Adresse in der App ändern: vom Profil direkt ins Formular, mit Passwort.
  // Die alte bleibt, bis die neue bestätigt ist, und bekommt einen Hinweis.
  const neu = `neu${suffix}@beispiel.de`;
  await page.goto('/profil');
  await page.getByRole('button', { name: /E-Mail-Adresse ändern/ }).click();
  await page.getByLabel('Neue Adresse').fill(neu);
  await page.getByLabel('Dein Passwort').fill('altespasswort');
  await page.locator('#email-aendern').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText(`Neue Adresse ${neu} wartet auf Bestätigung.`)).toBeVisible();
  await expect(page.getByTestId('email-zustand')).toContainText(email);
  await expect
    .poll(async () => {
      const antwort = await http.get(`${API}/test/mails?an=${encodeURIComponent(email)}`);
      const mails = (await antwort.json()) as SenkenMail[];
      return mails.some((m) => m.vorlage === 'adresse_aendern_hinweis');
    })
    .toBe(true);
  await page.goto(await letzterLink(http, neu, 'bestaetigen'));
  await expect(page.getByText(`Deine Adresse ${neu} ist bestätigt.`)).toBeVisible();
  await page.getByRole('button', { name: 'Zur App' }).click();
  email = neu;

  // Abmelden: frischer Zustand, dann „Passwort vergessen?“.
  await page.evaluate(() => localStorage.clear());
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByRole('button', { name: 'Passwort vergessen?' }).click();
  await page.getByLabel('E-Mail-Adresse').fill(email);
  await page.getByRole('button', { name: 'Link schicken' }).click();
  await expect(page.getByText(/ist ein Link unterwegs/)).toBeVisible();

  await page.goto(await letzterLink(http, email, 'zuruecksetzen'));
  await page.getByLabel('Neues Passwort').fill('neuespasswort');
  await page.getByLabel('Noch einmal').fill('neuespasswort');
  await page.getByRole('button', { name: 'Passwort setzen' }).click();
  await expect(page.getByText(/Neues Passwort gesetzt/)).toBeVisible();
  await page.getByRole('button', { name: 'Zur App' }).click();

  // Anmelden mit E-Mail und neuem Passwort.
  await page.getByLabel('Benutzername oder E-Mail').fill(email);
  await page.getByLabel('Passwort', { exact: true }).fill('neuespasswort');
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('button', { name: 'Anmelden' })).toHaveCount(0);
  await http.dispose();
});
