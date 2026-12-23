import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * „Nach Inhalt suchen“ in der Dateisuche: Ohne Schalter findet ein Wort, das
 * nur IM PDF steht, nichts; mit Schalter findet es das PDF, und der Hinweis
 * sagt, dass verschlüsselte Dateien vorerst nur über den Namen gehen.
 *
 * Braucht eine API mit `INHALT_URL` auf `e2e/hilfen/inhaltAttrappe.mjs`
 * (sonst wird der Inhaltsteil übersprungen).
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

function kennung(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz';
  return Array.from({ length: 8 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
}

async function hochladen(
  http: APIRequestContext,
  kopf: Record<string, string>,
  name: string,
  bytes: Buffer,
): Promise<string> {
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: 'file', mime: 'application/pdf', size: bytes.length, fileName: name },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name, mimeType: 'application/pdf', buffer: bytes } },
  });
  expect(hoch.ok(), `Hochladen: ${hoch.status()}`).toBeTruthy();
  const fertig = await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: kopf,
    data: {},
  });
  expect(fertig.ok(), `Abschliessen: ${fertig.status()}`).toBeTruthy();
  return upload.attachmentId as string;
}

async function angemeldet(page: Page, sitzung: { accessToken: string; refreshToken: string }) {
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
}

test('Nach Inhalt suchen: Schalter, Hinweis und ein Treffer im PDF-Text', async ({ page }) => {
  const http = await request.newContext();
  const k = kennung();
  const sitzung = await (
    await http.post(`${API}/auth/register`, {
      data: {
        username: `inh${k}`,
        displayName: `Inhalt ${k}`,
        password: 'richtigespasswort',
        email: `inh${k}@example.org`,
      },
    })
  ).json();
  const kopf = { authorization: `Bearer ${sitzung.accessToken}` };
  const id = await hochladen(
    http,
    kopf,
    'scan-0042.pdf',
    Buffer.from(`%PDF-1.4 Mietvertrag Wohnung ${k}zimmer Kaution`),
  );
  const c = await (
    await http.post(`${API}/collections`, { headers: kopf, data: { name: `Akten ${k}` } })
  ).json();
  await http.post(`${API}/collections/${c.id}/items`, {
    headers: kopf,
    data: { attachmentId: id },
  });

  // Erfasst wird gleich nach dem Hochladen – warten, bis der Inhalt trifft.
  let dienst = false;
  await expect
    .poll(
      async () => {
        const seite = await (
          await http.get(`${API}/dateien/suche`, {
            headers: kopf,
            params: { q: `${k}zimmer`, inhalt: 'true' },
          })
        ).json();
        dienst = seite.inhalt?.dienst ?? false;
        return dienst ? seite.items.length : 1;
      },
      { timeout: 20_000 },
    )
    .toBe(1);

  await angemeldet(page, sitzung);
  await page.goto('/dateien');
  const suche = page.getByRole('searchbox', { name: 'Sammlungen und Dateien suchen …' });
  await suche.fill(`${k}zimmer`);
  const bereich = page.getByTestId('datei-suche');
  await expect(bereich).toBeVisible();
  const schalter = bereich.getByTestId('datei-suche-inhalt');
  await expect(schalter).not.toBeChecked();
  await expect(bereich.getByText('Keine Datei passt.')).toBeVisible();

  await schalter.check();
  await expect(bereich.getByTestId('datei-suche-inhalt-hinweis')).toContainText(
    'Verschlüsselte Dateien werden vorerst nur über ihren Namen gefunden',
  );
  test.skip(!dienst, 'API ohne INHALT_URL');
  await expect(bereich.getByTestId('datei-suche-treffer')).toHaveCount(1);
  await expect(bereich.getByTestId('datei-suche-treffer')).toContainText('scan-0042.pdf');
});
