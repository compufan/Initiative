import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Dateisuche über alle Sammlungen – im Suchfeld der Dateien-Übersicht.
 *
 * Ein Wortteil findet Dateien aus zwei Sammlungen; „Dezember 2025“ im
 * Suchtext wird zum Zeitraum (Aufnahmedatum) und engt ein; der Chip
 * „Dokumente/PDF“ lässt nur das PDF übrig. Daten kommen über die API.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

/** Nur Buchstaben – Ziffern könnten als Datum gelesen werden. */
function kennung(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz';
  return Array.from({ length: 7 }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
}

async function hochladen(
  http: APIRequestContext,
  kopf: Record<string, string>,
  datei: { kind: string; mime: string; name: string; bytes: Buffer; aufgenommenAt?: string },
): Promise<string> {
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: datei.kind, mime: datei.mime, size: datei.bytes.length, fileName: datei.name },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name: datei.name, mimeType: datei.mime, buffer: datei.bytes } },
  });
  expect(hoch.ok(), `Hochladen ${datei.name}: ${hoch.status()}`).toBeTruthy();
  const fertig = await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: kopf,
    data: datei.aufgenommenAt ? { aufgenommenAt: datei.aufgenommenAt } : {},
  });
  expect(fertig.ok(), `Abschliessen ${datei.name}: ${fertig.status()}`).toBeTruthy();
  return upload.attachmentId as string;
}

async function sammlung(
  http: APIRequestContext,
  kopf: Record<string, string>,
  name: string,
  anhaenge: string[],
): Promise<void> {
  const c = await (await http.post(`${API}/collections`, { headers: kopf, data: { name } })).json();
  for (const id of anhaenge) {
    const r = await http.post(`${API}/collections/${c.id}/items`, {
      headers: kopf,
      data: { attachmentId: id },
    });
    expect(r.ok(), `Ablegen: ${r.status()}`).toBeTruthy();
  }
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

test('Dateien in allen Sammlungen finden – Wortteil, Datum im Suchtext, Art', async ({ page }) => {
  const http = await request.newContext();
  const k = kennung();
  const antwort = await http.post(`${API}/auth/register`, {
    data: { username: `suche${k}`, password: 'passwort123', displayName: `Suche ${k}` },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  const sitzung = await antwort.json();
  const kopf = { authorization: `Bearer ${sitzung.accessToken}` };

  const nord = await hochladen(http, kopf, {
    kind: 'image',
    mime: 'image/png',
    name: `Leuchtturm Nord ${k}.png`,
    bytes: PNG,
  });
  const sued = await hochladen(http, kopf, {
    kind: 'image',
    mime: 'image/png',
    name: `Leuchtturm Süd ${k}.png`,
    bytes: PNG,
    aufgenommenAt: '2025-12-24T15:00:00Z',
  });
  const plan = await hochladen(http, kopf, {
    kind: 'file',
    mime: 'application/pdf',
    name: `Leuchtturm Plan ${k}.pdf`,
    bytes: PDF,
  });
  await sammlung(http, kopf, `Küste ${k}`, [nord]);
  await sammlung(http, kopf, `Insel ${k}`, [sued, plan]);

  await angemeldet(page, sitzung);
  await page.goto('/dateien');
  const feld = page.getByRole('searchbox', { name: 'Sammlungen und Dateien suchen …' });
  await expect(feld).toBeVisible({ timeout: 15_000 });

  // Wortteil, klein geschrieben: alle drei, aus beiden Sammlungen.
  await feld.fill(`leuchtt ${k}`);
  const bereich = page.getByTestId('datei-suche');
  const kacheln = bereich.getByTestId('datei-suche-treffer');
  await expect(kacheln).toHaveCount(3, { timeout: 15_000 });
  await expect(bereich.getByText(`Küste ${k}`)).toBeVisible();
  await expect(bereich.getByText(`Insel ${k}`).first()).toBeVisible();

  // Umlaut als „ue“ geschrieben – und ein Datum im Suchtext.
  await feld.fill(`leuchtturm ${k} Dezember 2025`);
  await expect(bereich.getByTestId('datei-suche-datum')).toContainText('Dezember 2025');
  await expect(kacheln).toHaveCount(1, { timeout: 15_000 });
  await expect(kacheln.first()).toContainText(`Leuchtturm Süd ${k}`);
  await expect(kacheln.first()).toContainText('📷 24.12.2025');
  await feld.fill(`leuchtturm sued ${k}`);
  await expect(kacheln).toHaveCount(1, { timeout: 15_000 });

  // Die Art: nur das PDF.
  await feld.fill(`leuchtt ${k}`);
  await expect(kacheln).toHaveCount(3, { timeout: 15_000 });
  await bereich.getByTestId('datei-suche-art-file').click();
  await expect(kacheln).toHaveCount(1, { timeout: 15_000 });
  await expect(kacheln.first()).toContainText(`Leuchtturm Plan ${k}`);
  await bereich.getByTestId('datei-suche-art-file').click();
  await expect(kacheln).toHaveCount(3, { timeout: 15_000 });

  // Antippen öffnet den Betrachter; dort „Von der normalen Suche ausnehmen“.
  await bereich.getByTestId('datei-suche-art-file').click();
  await expect(kacheln).toHaveCount(1, { timeout: 15_000 });
  await kacheln.first().click();
  await page.getByRole('button', { name: 'Mehr' }).click();
  await page.getByTestId('datei-suche-normal-aus').click();
  await expect(page.getByTestId('datei-suche-normal-an')).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');
  await dialogZu(page);
  await page.goto('/dateien');
  await feld.fill(`leuchtt ${k}`);
  await expect(kacheln).toHaveCount(2, { timeout: 15_000 });
  await expect(bereich.getByText(`Leuchtturm Plan ${k}`)).toHaveCount(0);
});
