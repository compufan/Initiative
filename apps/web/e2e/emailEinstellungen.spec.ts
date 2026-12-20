import { expect, request, test, type APIRequestContext } from '@playwright/test';

/**
 * Einstellungen → E-Mails: umschalten wird gespeichert, und eine Anmeldung
 * auf einem neuen Gerät erzeugt einen Sicherheitshinweis in der Mail-Senke.
 *
 * Braucht eine API mit Mail-Senke (`MAIL_MODUS=senke`), `REGISTRATION_MODE=invite`
 * und einen Start-Code in `INVITE_CODES` (Vorgabe `E2E-START`). Fehlt etwas,
 * überspringt sich der Test mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const START_CODE = process.env.E2E_START_CODE ?? 'E2E-START';

interface SenkenMail {
  vorlage: string;
  betreff: string;
  link: string | null;
}

async function mails(http: APIRequestContext, an: string): Promise<SenkenMail[]> {
  const antwort = await http.get(`${API}/test/mails?an=${encodeURIComponent(an)}`);
  return antwort.ok() ? ((await antwort.json()) as SenkenMail[]) : [];
}

test('E-Mail-Einstellungen umschalten, neues Gerät meldet sich per Mail', async ({ page }) => {
  const http = await request.newContext();
  const senke = await http.get(`${API}/test/mails?an=niemand@beispiel.de`);
  test.skip(!senke.ok(), 'API ohne Mail-Senke');

  const suffix = Math.random().toString(36).slice(2, 8);
  const email = `einst${suffix}@beispiel.de`;
  const name = `einst${suffix}`;
  // Registriert über die API – das ist für den Server ein anderes „Gerät“
  // als der Browser gleich (anderer User-Agent).
  const konto = await http.post(`${API}/auth/register`, {
    data: {
      username: name,
      password: 'richtigespasswort',
      displayName: 'Ella',
      inviteCode: START_CODE,
      email,
    },
    headers: { 'user-agent': 'Initiative-Test/1.0' },
  });
  test.skip(!konto.ok(), `Registrierung mit ${START_CODE} nicht möglich`);

  // Adresse bestätigen über den Link aus der Senke.
  let link: string | null = null;
  await expect
    .poll(async () => {
      link = (await mails(http, email)).find((m) => m.vorlage === 'bestaetigen')?.link ?? null;
      return link;
    })
    .not.toBeNull();
  const token = new URL(link as unknown as string).hash.replace('#t=', '');
  expect((await http.post(`${API}/auth/email/bestaetigen`, { data: { token } })).ok()).toBe(true);

  // Anmelden im Browser: neues Gerät („Chrome auf …“) → Sicherheitshinweis.
  await page.goto('/');
  await page.getByLabel('Benutzername oder E-Mail').fill(name);
  await page.getByLabel('Passwort', { exact: true }).fill('richtigespasswort');
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('button', { name: 'Anmelden' })).toHaveCount(0);
  await expect
    .poll(async () =>
      (await mails(http, email))
        .filter((m) => m.vorlage === 'sicherheit_anmeldung')
        .map((m) => m.betreff),
    )
    .toEqual([expect.stringContaining('Neue Anmeldung auf Chrome')]);

  // Einstellungen → E-Mails: Zusammenfassung einschalten.
  await page.goto('/profil/einstellungen#emails');
  const karte = page.locator('#emails');
  await expect(karte.getByRole('switch', { name: /Sicherheitshinweise/ })).toBeDisabled();
  await expect(karte.getByTestId('zusammenfassung-zeit')).toHaveCount(0);
  await karte.getByRole('switch', { name: /Wöchentliche Zusammenfassung/ }).click();
  await expect(karte.getByTestId('zusammenfassung-zeit')).toBeVisible();
  await karte.getByLabel('Wochentag').selectOption('5');
  await karte
    .getByLabel('Termineinladungen per E-Mail (mit Kalenderdatei)')
    .selectOption('selten');
  await expect(karte.getByText(/freitags um 18 Uhr/)).toBeVisible();

  // Nach dem Neuladen steht es noch so da – gespeichert am Konto.
  await page.reload();
  await expect(page.locator('#emails').getByTestId('zusammenfassung-zeit')).toBeVisible();
  await expect(
    page.locator('#emails').getByLabel('Termineinladungen per E-Mail (mit Kalenderdatei)'),
  ).toHaveValue('selten');
  await http.dispose();
});
