import { expect, request, test, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

// Hier zählt der Zustand ab Werk: alles zugeklappt.
test.use({ storageState: { cookies: [], origins: [] } });

async function neuesKonto(page: Page): Promise<void> {
  const http = await request.newContext();
  const k = Math.random().toString(36).slice(2, 8);
  const s = await (
    await http.post(`${API}/auth/register`, {
      data: {
        username: `kl${k}`,
        password: 'passwort123',
        displayName: `Klapp ${k}`,
        email: `kl${k}@example.org`,
      },
    })
  ).json();
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((t) => localStorage.setItem('initiative.tokens', JSON.stringify(t)), {
    accessToken: s.accessToken,
    refreshToken: s.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
}

test('Einstellungen: zugeklappt, merken sich was offen ist, Links klappen auf', async ({
  page,
}) => {
  await neuesKonto(page);
  await page.goto('/profil/einstellungen');
  const karte = page.getByRole('button', { name: 'Benachrichtigungen', exact: true });
  const schalter = page.getByRole('switch', { name: /Push-Benachrichtigungen/ });
  await expect(karte).toHaveAttribute('aria-expanded', 'false');
  await expect(schalter).toHaveCount(0);

  await karte.click();
  await expect(schalter).toBeVisible();
  await page.reload();
  await expect(schalter).toBeVisible();
  await karte.click();
  await expect(schalter).toHaveCount(0);

  await page.goto('/profil/einstellungen#kalender');
  await expect(page.getByRole('button', { name: 'Kalender', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );

  await page.getByRole('button', { name: 'Alle aufklappen' }).click();
  await expect(schalter).toBeVisible();
  await page.getByRole('button', { name: 'Alle zuklappen' }).click();
  await expect(schalter).toHaveCount(0);
});

test('Smileys direkt an der Eingabezeile', async ({ page }) => {
  await neuesKonto(page);
  const chat = await page.evaluate(async () => {
    const { accessToken } = JSON.parse(localStorage.getItem('initiative.tokens')!) as {
      accessToken: string;
    };
    const antwort = await fetch('/api/v1/conversations', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ type: 'group', title: 'Smiley', memberIds: [] }),
    });
    return ((await antwort.json()) as { id: string }).id;
  });
  await page.goto(`/chats/${chat}`);
  const feld = page.getByRole('combobox', { name: 'Nachricht schreiben' });
  await feld.fill('Hallo Welt');
  await feld.evaluate((f: HTMLTextAreaElement) => f.setSelectionRange(5, 5));
  await page.getByRole('button', { name: 'Smileys' }).click();
  const smileys = page.getByRole('region', { name: 'Smileys' });
  const knopf = smileys.locator('.emoji-knopf');
  await expect(knopf.first()).toBeVisible();
  const [a, b] = [await knopf.nth(0).textContent(), await knopf.nth(1).textContent()];
  await knopf.nth(0).click();
  await knopf.nth(1).click();
  await expect(feld).toHaveValue(`Hallo${a}${b} Welt`);
  // Wer weiterschreibt, bekommt den Platz für die Tastatur zurück.
  await feld.click();
  await expect(smileys).toHaveCount(0);
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await expect(page.getByText(`Hallo${a}${b} Welt`)).toBeVisible();
});

test('Seitensuche: findet Eingeklapptes, klappt es auf und beim Verlassen wieder zu', async ({
  page,
}) => {
  await neuesKonto(page);
  await page.goto('/profil/einstellungen');
  const karte = page.getByRole('button', { name: 'Benachrichtigungen', exact: true });
  const schalter = page.getByRole('switch', { name: /Push-Benachrichtigungen/ });
  await expect(karte).toHaveAttribute('aria-expanded', 'false');

  await page.getByRole('button', { name: 'Hinweis ausblenden' }).click();
  await page.getByTestId('seitensuche-knopf').click();
  const leiste = page.getByRole('search', { name: 'Auf dieser Seite suchen' });
  const feld = leiste.getByRole('textbox');
  await feld.fill('push-benachr');
  await expect(leiste.getByRole('status')).toHaveText(/^1 von \d+$/);
  await expect(karte).toHaveAttribute('aria-expanded', 'true');
  await expect(schalter).toBeVisible();
  // Andere Karten bleiben zu, obwohl auch in ihnen gesucht wurde.
  await expect(page.getByRole('button', { name: 'Kalender', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/suche.png` });

  await feld.fill('gibtesnichtxyz');
  await expect(leiste.getByRole('status')).toHaveText('Nichts');
  await page.keyboard.press('Escape');
  await expect(leiste).toHaveCount(0);
  await expect(schalter).toBeVisible();

  // Ein anderer Reiter – und zurück: wieder zu.
  await page.getByRole('link', { name: 'Kalender' }).first().click();
  await expect(page).toHaveURL(/kalender/);
  await page.goto('/profil/einstellungen');
  await expect(karte).toHaveAttribute('aria-expanded', 'false');
  await expect(schalter).toHaveCount(0);
});
