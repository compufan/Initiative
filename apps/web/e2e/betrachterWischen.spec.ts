import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Betrachter einer Sammlung: Wischen blättert (nur waagrecht, nur mit einem
 * Finger). Foto-Editor: Das Bild bleibt in JEDEM Reiter gross und gleich.
 */
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

async function hochladen(
  http: APIRequestContext,
  kopf: Record<string, string>,
  name: string,
  bytes: Buffer,
) {
  const { attachmentId } = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: 'image', mime: 'image/png', size: bytes.length, fileName: name },
    })
  ).json();
  await http.post(`${API}/media/uploads/${attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name, mimeType: 'image/png', buffer: bytes } },
  });
  const fertig = await http.post(`${API}/media/uploads/${attachmentId}/complete`, {
    headers: kopf,
    data: {},
  });
  expect(fertig.ok()).toBeTruthy();
  return attachmentId as string;
}

/** Ein Zug mit dem Finger über dem Inhalt. */
async function ziehen(page: Page, dx: number, dy: number) {
  await page.getByTestId('betrachter-inhalt').evaluate(
    (rumpf, [x, y]) => {
      const ziel = rumpf.firstElementChild!;
      const r = rumpf.getBoundingClientRect();
      const mx = r.left + r.width / 2;
      const my = r.top + r.height / 2;
      const senden = (art: string, px: number, py: number) => {
        const finger = new Touch({ identifier: 1, target: ziel, clientX: px, clientY: py });
        const liste = art === 'touchend' ? [] : [finger];
        ziel.dispatchEvent(
          new TouchEvent(art, {
            bubbles: true,
            cancelable: true,
            touches: liste,
            changedTouches: [finger],
          }),
        );
      };
      senden('touchstart', mx, my);
      for (const t of [0.3, 0.6, 1]) senden('touchmove', mx + x * t, my + y * t);
      senden('touchend', mx + x, my + y);
    },
    [dx, dy] as const,
  );
}

test('Wischen blättert, und der Editor zeigt das Bild in jedem Reiter gross', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const http = await request.newContext();
  const k = Math.random().toString(36).slice(2, 9);
  const sitzung = await (
    await http.post(`${API}/auth/register`, {
      data: { username: `wi${k}`, displayName: `Wisch ${k}`, password: 'richtigespasswort' },
    })
  ).json();
  const kopf = { authorization: `Bearer ${sitzung.accessToken}` };
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  const png = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 600;
      c.height = 800;
      const x = c.getContext('2d')!;
      x.fillStyle = '#0f766e';
      x.fillRect(0, 0, 600, 800);
      return c.toDataURL('image/png').split(',')[1]!;
    }),
    'base64',
  );
  const ordner = await (
    await http.post(`${API}/collections`, { headers: kopf, data: { name: `Bilder ${k}` } })
  ).json();
  for (const name of ['eins.png', 'zwei.png', 'drei.png']) {
    const attachmentId = await hochladen(http, kopf, name, png);
    await http.post(`${API}/collections/${ordner.id}/items`, {
      headers: kopf,
      data: { attachmentId },
    });
  }
  await page.goto(`/dateien/${ordner.id}`);
  await page.locator('.fil-tile-open').first().click();
  const betrachter = page
    .getByRole('dialog')
    .filter({ has: page.getByTestId('betrachter-inhalt') });
  await expect(betrachter).toContainText('1 von 3');
  await ziehen(page, -200, 10);
  await expect(betrachter).toContainText('2 von 3');
  await ziehen(page, 200, -10);
  await expect(betrachter).toContainText('1 von 3');
  // Zu kurz und senkrecht: nichts – und das Bild steht wieder gerade.
  await ziehen(page, -30, 0);
  await ziehen(page, 20, 250);
  await expect(betrachter).toContainText('1 von 3');
  await expect
    .poll(() =>
      page
        .getByTestId('betrachter-inhalt')
        .evaluate((r) => (r.firstElementChild as HTMLElement).style.transform),
    )
    .toBe('');
  // Rückwärts über den Anfang hinaus: hinten weiter, wie mit den Pfeilen.
  await ziehen(page, 200, 0);
  await expect(betrachter).toContainText('3 von 3');

  await page.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const editor = page.locator('.bild-editor');
  await expect(editor.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
  const reiter = editor.locator('.bild-reiter-knopf');
  const anzahl = await reiter.count();
  expect(anzahl).toBeGreaterThan(3);
  for (let i = 0; i < anzahl; i += 1) {
    await reiter.nth(i).click();
    const hoehe = (await editor.locator('.bild-buehne').boundingBox())!.height;
    expect(hoehe, `Reiter ${await reiter.nth(i).innerText()}`).toBeGreaterThan(780 * 0.45);
  }
  // Quer: Regler neben dem Bild.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect
    .poll(async () => {
      const b = (await editor.locator('.bild-buehne').boundingBox())!;
      const p = (await editor.locator('.bild-panel').boundingBox())!;
      return p.x >= b.x + b.width - 1 && b.height > 150;
    })
    .toBe(true);
  await http.dispose();
});
