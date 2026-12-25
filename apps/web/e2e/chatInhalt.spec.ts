import { deflateSync, crc32 } from 'node:zlib';
import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Suche im Chat „Nach Inhalt“: Ein Wort, das nur IM PDF steht, wird gefunden,
 * und „Im Chat zeigen“ springt zur Nachricht (braucht `INHALT_URL`, siehe
 * `inhaltssuche.spec.ts`). Und: Ein hohes Bild ist im Betrachter ganz zu
 * sehen, der Hinweis zum Wischen verschwindet.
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
  kind = 'file',
  mime = 'application/pdf',
): Promise<string> {
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind, mime, size: bytes.length, fileName: name },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name, mimeType: mime, buffer: bytes } },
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

/** Eine echte, kleinste PDF mit einer Zeile Text. */
function pdf(text: string): Buffer {
  const strom = `BT /F1 18 Tf 40 700 Td (${text}) Tj ET`;
  const teile = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${strom.length} >>\nstream\n${strom}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let raus = '%PDF-1.4\n';
  const wo = teile.map((t, i) => {
    const hier = raus.length;
    raus += `${i + 1} 0 obj\n${t}\nendobj\n`;
    return hier;
  });
  const tabelle = raus.length;
  raus += `xref\n0 6\n0000000000 65535 f \n`;
  raus += wo.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  raus += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${tabelle}\n%%EOF`;
  return Buffer.from(raus, 'latin1');
}

/** Ein einfarbiges PNG. */
function png(breite: number, hoehe: number): Buffer {
  const block = (art: string, daten: Buffer) => {
    const inhalt = Buffer.concat([Buffer.from(art, 'latin1'), daten]);
    const laenge = Buffer.alloc(4);
    laenge.writeUInt32BE(daten.length);
    const pruef = Buffer.alloc(4);
    pruef.writeUInt32BE(crc32(inhalt));
    return Buffer.concat([laenge, inhalt, pruef]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(breite, 0);
  ihdr.writeUInt32BE(hoehe, 4);
  ihdr[8] = 8;
  const zeile = Buffer.concat([Buffer.from([0]), Buffer.alloc(breite, 120)]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    block('IHDR', ihdr),
    block('IDAT', deflateSync(Buffer.concat(Array.from({ length: hoehe }, () => zeile)))),
    block('IEND', Buffer.alloc(0)),
  ]);
}

async function chatMit(http: APIRequestContext, k: string) {
  const konto = async (name: string) =>
    (
      await http.post(`${API}/auth/register`, {
        data: { username: name, displayName: name, password: 'richtigespasswort' },
      })
    ).json();
  const anna = await konto(`ca${k}`);
  const ben = await konto(`cb${k}`);
  const kopf = { authorization: `Bearer ${anna.accessToken}` };
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf,
      data: { type: 'group', title: `Runde ${k}`, memberIds: [ben.user.id] },
    })
  ).json();
  const senden = async (typ: string, attachmentId: string) => {
    const antwort = await http.post(`${API}/conversations/${chat.id}/messages`, {
      headers: kopf,
      data: { type: typ, attachmentIds: [attachmentId], clientId: `c${Math.random()}` },
    });
    expect(antwort.ok(), await antwort.text()).toBeTruthy();
  };
  return { anna, kopf, chat, senden };
}

test('Im Chat nach Inhalt suchen und zur Nachricht springen', async ({ page }) => {
  const http = await request.newContext();
  const k = kennung();
  const { anna, kopf, chat, senden } = await chatMit(http, k);
  await senden('file', await hochladen(http, kopf, 'scan-0042.pdf', pdf(`Kaution ${k}zimmer`)));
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

  await angemeldet(page, anna);
  await page.goto(`/chats/${chat.id}`);
  // Auf schmalen Geräten steht die Lupe nur im Menü.
  await page.getByRole('button', { name: 'Chat-Menü' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Im Chat suchen/ })
    .click();
  await page.getByRole('searchbox', { name: 'Suchbegriff' }).fill(`${k}zimmer`);
  const schalter = page.getByTestId('chat-suche-inhalt');
  await expect(schalter).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('datei-suche')).toHaveCount(0);
  await schalter.click();
  await expect(page.getByTestId('datei-suche')).toBeVisible();
  test.skip(!dienst, 'API ohne INHALT_URL');
  const treffer = page.getByTestId('datei-suche-treffer');
  await expect(treffer).toHaveCount(1);
  await expect(treffer).toContainText('scan-0042.pdf');
  await treffer.getByTestId('datei-suche-zur-nachricht').click();
  await expect(page.getByTestId('datei-suche')).toHaveCount(0);
  await expect(page.getByText('scan-0042.pdf').first()).toBeInViewport();
});

test('Ein hohes Bild ist ganz zu sehen, der Hinweis verschwindet', async ({ page }) => {
  const http = await request.newContext();
  const { anna, kopf, chat, senden } = await chatMit(http, kennung());
  await senden(
    'image',
    await hochladen(http, kopf, 'hoch.png', png(600, 2400), 'image', 'image/png'),
  );
  await angemeldet(page, anna);
  await page.goto(`/chats/${chat.id}`);
  await page.locator('.media-bubble button').first().click();
  const bild = page.locator('.media-lightbox .media-zoom-image');
  await expect(bild).toBeVisible();
  await expect
    .poll(() => bild.evaluate((b: HTMLImageElement) => b.naturalHeight))
    .toBeGreaterThan(0);
  const rahmen = (await page.locator('.media-zoom').boundingBox())!;
  const mass = (await bild.boundingBox())!;
  expect(mass.y).toBeGreaterThanOrEqual(rahmen.y - 1);
  expect(mass.y + mass.height).toBeLessThanOrEqual(rahmen.y + rahmen.height + 1);
  await expect(page.locator('.media-lightbox-hint')).toBeHidden({ timeout: 6_000 });
  // Personen lassen sich auch hier markieren – und alle Knöpfe passen hin.
  await page.getByRole('button', { name: 'Personen', exact: true }).click();
  await expect(page.getByTestId('personen-blatt')).toBeVisible();
  for (const knopf of await page.locator('.media-lightbox-bar .media-round-btn').all()) {
    const ort = (await knopf.boundingBox())!;
    expect(ort.x).toBeGreaterThanOrEqual(0);
    expect(ort.x + ort.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
});
