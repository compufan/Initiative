import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Kleines Handy (360 px): Der Name im Chatkopf bleibt lesbar, nach einer
 * Antwort ist die Zeile leer, und das Band „Neue Version“ lässt sich drücken.
 */

const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

const kopf = (wer: Sitzung) => ({ authorization: `Bearer ${wer.accessToken}` });

async function registrieren(http: APIRequestContext, name: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: { username: `kopf${suffix}`, password: 'passwort123', displayName: name },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

/** Liegt die Mitte des Knopfs wirklich obenauf und im Bild? */
async function obenauf(page: Page, name: string): Promise<boolean> {
  const knopf = page.getByRole('button', { name, exact: true });
  return knopf.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (r.left < 0 || r.right > window.innerWidth) return false;
    const da = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return da != null && el.contains(da);
  });
}

test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  const http = await request.newContext();
  const a = await registrieren(http, 'Anna');
  const b = await registrieren(http, 'Bernadette Lang');
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(a),
      data: { type: 'direct', memberIds: [b.user.id] },
    })
  ).json();
  const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf(b),
    data: { type: 'text', body: 'Kommst du heute?', clientId: crypto.randomUUID() },
  });
  expect(gesendet.ok(), await gesendet.text()).toBeTruthy();
  await page.goto('/chats');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: a.accessToken,
    refreshToken: a.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(`/chats/${chat.id}`);
  await expect(page.getByText('Kommst du heute?')).toBeVisible();
});

test('der Name im Chatkopf ist lesbar', async ({ page }) => {
  await page.screenshot({ path: test.info().outputPath('kopf.png') });
  const titel = page.locator('.msg-header-title');
  const masse = await titel.evaluate((el) => {
    const t = el.getBoundingClientRect();
    const a = document.querySelector('[data-testid=chatkopf-avatar]')!.getBoundingClientRect();
    return { breite: t.width, abstand: t.left - a.right };
  });
  expect(masse.breite).toBeGreaterThan(100);
  expect(masse.abstand).toBeGreaterThanOrEqual(4);
});

test('nach dem Senden einer Antwort bleibt nichts in der Zeile', async ({ page }) => {
  await page.getByText('Kommst du heute?').click({ button: 'right' });
  await page
    .getByRole('button', { name: /Antworten/ })
    .first()
    .click();
  const zeile = page.locator('textarea').first();
  await zeile.fill('Ja, um acht');
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await expect(page.locator('.msg-scroll').getByText('Ja, um acht')).toBeVisible();
  await zeile.blur();
  await page.waitForTimeout(1500);
  await expect(zeile).toHaveValue('');
  // Auch nicht als Entwurf nach dem erneuten Öffnen.
  await page.reload();
  await expect(page.locator('.msg-scroll').getByText('Ja, um acht')).toBeVisible();
  await expect(zeile).toHaveValue('');
});

test('„Neue Version verfügbar“ lässt sich drücken', async ({ page }) => {
  await page.evaluate(async () => {
    const { useUi } = await import(/* @vite-ignore */ '/src/state/ui.ts' as string);
    useUi.getState().setSwUpdate(() => {
      document.body.dataset.gedrueckt = 'ja';
    });
  });
  await expect(page.getByText('Neue Version verfügbar')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('band.png') });
  expect(await obenauf(page, 'Was ist neu?')).toBe(true);
  expect(await obenauf(page, 'Aktualisieren')).toBe(true);
  // Das Band liegt hinter dem Blatt; der Knopf muss auch dort zu drücken sein.
  await page.getByRole('button', { name: 'Was ist neu?', exact: true }).tap();
  const blatt = page.getByRole('dialog');
  await blatt.getByRole('button', { name: 'Aktualisieren', exact: true }).tap();
  await expect(page.locator('body')).toHaveAttribute('data-gedrueckt', 'ja');
  await expect(blatt.getByRole('button', { name: 'Wird aktualisiert …' })).toBeVisible();
});
