import { expect, request, test, type Browser, type Page } from '@playwright/test';
import { chatAnlegen, konto, type Sitzung } from './hilfen/anruf.js';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';
import { alleSpieleAn } from './hilfen/spieleFreigabe.js';

const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

test.beforeAll(alleSpieleAn);

async function anmelden(page: Page, s: Sitzung): Promise<void> {
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((t) => localStorage.setItem('initiative.tokens', JSON.stringify(t)), {
    accessToken: s.accessToken,
    refreshToken: s.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
}

const feld = (page: Page, name: string) => page.locator(`[data-feld="${name}"]`);
async function zug(page: Page, von: string, nach: string): Promise<void> {
  await feld(page, von).click();
  await feld(page, nach).click();
}

async function fenster(browser: Browser, s: Sitzung, pfad: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await anmelden(page, s);
  await page.goto(pfad);
  return page;
}

test('Schach zu zweit: Hinweise vereinbaren, Fehler erklärt bekommen, Matt, Analyse', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const http = await request.newContext();
  const [a, b] = [await konto(http, 'Weiss'), await konto(http, 'Weiss')];
  const chat = await chatAnlegen(http, a, [b]);
  const partie = await (
    await http.post(`${API}/games/sessions`, {
      headers: { authorization: `Bearer ${a.accessToken}` },
      data: { conversationId: chat, gameKey: 'schach', opponentIds: [b.user.id] },
    })
  ).json();
  // Wer Weiss hat, sagt das Los.
  const weissId = partie.players.find(
    (p: { seat: number }) => p.seat === partie.state.weiss,
  ).userId;
  const [w, s] = weissId === a.user.id ? [a, b] : [b, a];
  const weiss = await fenster(browser, w, `/spiele/${partie.id}`);
  const schwarz = await fenster(browser, s, `/spiele/${partie.id}`);

  // Heikle Züge: erst wenn beide zustimmen.
  const wachsam = { name: /Auf heikle Züge hinweisen/ };
  await weiss.getByRole('switch', wachsam).click();
  await expect(schwarz.getByRole('switch', wachsam)).toContainText('sobald auch du zustimmst');
  await schwarz.getByRole('switch', wachsam).click();
  await expect(weiss.getByRole('switch', wachsam)).toContainText('An für euch beide');
  await weiss.getByRole('switch', { name: /Nach meinen Fehlern/ }).click();

  // Remis anbieten und ablehnen.
  await schwarz.getByRole('button', { name: 'Remis anbieten' }).click();
  await weiss.getByTestId('schach-remis').getByRole('button', { name: 'Ablehnen' }).click();
  await expect(schwarz.getByRole('button', { name: 'Remis anbieten' })).toBeVisible();

  await zug(weiss, 'f2', 'f3');
  await zug(schwarz, 'e7', 'e5');
  await expect(feld(weiss, 'e5')).toHaveAttribute('aria-label', /Bauer schwarz/);
  await zug(weiss, 'g2', 'g4');
  await expect(weiss.getByTestId('schach-besser')).toContainText('g4 war ein grober Fehler', {
    timeout: 20_000,
  });
  // Nur wer es eingeschaltet hat, sieht es; Schwarz bekommt den Hinweis VOR dem Zug.
  await expect(schwarz.getByTestId('schach-achtung')).toBeVisible({ timeout: 20_000 });
  await expect(schwarz.getByTestId('schach-besser')).toHaveCount(0);
  if (process.env.BILDER) {
    await weiss.getByRole('button', { name: 'Besseren Zug auf dem Brett zeigen' }).click();
    await weiss.screenshot({ path: `${process.env.BILDER}/schach1.png` });
  }
  await zug(schwarz, 'd8', 'h4');
  await expect(schwarz.getByText('Du hast gewonnen').first()).toBeVisible();
  await expect(weiss.getByText('Schachmatt').first()).toBeVisible();

  await schwarz.getByRole('button', { name: 'Partie analysieren' }).click();
  const analyse = schwarz.getByTestId('schach-analyse');
  await expect(analyse).toContainText('Genauigkeit', { timeout: 30_000 });
  await expect(analyse).toContainText('Keine großen Fehler');
  await analyse.getByRole('button', { name: /^Weiss/ }).click();
  await analyse.getByRole('button', { name: /Zug 2: g4 – besser/ }).click();
  await expect(schwarz.getByText('Du siehst eine frühere Stellung.')).toBeVisible();
  if (process.env.BILDER)
    await schwarz.screenshot({ path: `${process.env.BILDER}/schach2.png`, fullPage: true });
});

test('Schach gegen den Computer: er antwortet, die Partie bleibt nach dem Neuladen', async ({
  page,
}) => {
  const http = await request.newContext();
  await anmelden(page, await konto(http, 'Solo'));
  await page.goto('/spiele');
  await page.getByTestId('schach-computer-karte').getByRole('link').click();
  await page.getByLabel('Spielstärke').selectOption({ label: 'Mittel' });
  await page.getByRole('button', { name: 'Mit Weiß spielen' }).click();
  // Ziehen statt tippen.
  await feld(page, 'e2').dragTo(feld(page, 'e4'));
  await expect(feld(page, 'e4')).toHaveAttribute('aria-label', /Bauer weiß/);
  await expect(page.getByRole('list', { name: 'Züge' }).getByRole('button')).toHaveCount(2, {
    timeout: 20_000,
  });
  await expect(page.getByText('Du bist am Zug')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('list', { name: 'Züge' }).getByRole('button')).toHaveCount(2);
  await page.getByRole('button', { name: 'Aufgeben' }).click();
  await expect(page.getByRole('button', { name: 'Partie analysieren' })).toBeVisible();
});

test('Spiel starten: Schach gegen den Computer, ganz ohne Chat eingestellt', async ({ page }) => {
  test.setTimeout(90_000);
  const http = await request.newContext();
  await anmelden(page, await konto(http, 'Solo'));
  await page.goto('/spiele');
  await page
    .getByRole('button', { name: /Spiel starten/ })
    .first()
    .click();
  const blatt = page.getByRole('dialog');
  await blatt.getByRole('radio', { name: /Schach/ }).click();
  await blatt.getByRole('radio', { name: /Computer/ }).click();
  await blatt.getByLabel('Spielstärke').selectOption({ index: 0 });
  await blatt.getByLabel('Deine Farbe').selectOption('b');
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/schachwahl.png` });
  await blatt.getByRole('button', { name: 'Spiel starten' }).click();
  await expect(page).toHaveURL(/\/spiele\/schach\/computer/);
  // Schwarz gewählt: Der Computer zieht zuerst – genau eine weisse Figur ist weg von ihrem Platz.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const k = Object.keys(localStorage).find((x) => x.includes('schach.computer'));
          return k ? JSON.parse(localStorage.getItem(k)!).zuege.length : -1;
        }),
      { timeout: 40_000 },
    )
    .toBe(1);
  // Beim nächsten Mal wird die angefangene Partie angeboten.
  await page.goto('/spiele');
  await page
    .getByRole('button', { name: /Spiel starten/ })
    .first()
    .click();
  await blatt.getByRole('radio', { name: /Schach/ }).click();
  await blatt.getByRole('radio', { name: /Computer/ }).click();
  await blatt.getByRole('button', { name: 'Angefangene Partie weiterspielen' }).click();
  await expect(page).toHaveURL(/\/spiele\/schach\/computer/);
});
