import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Hintergrund eines Chats – für alle im Chat, direkt im Chat geändert.
 *
 * Anna (Besitzerin) wählt im Chat-Menü „Hintergrund ändern“ ein eigenes Foto,
 * schneidet es im Fotoeditor zu (Hochformat ist voreingestellt), sieht die
 * Vorschau mit Beispielblasen, dämpft das Bild und speichert. Bodo sieht den
 * neuen Hintergrund ohne Neuladen samt Systemzeile – und darf selbst nichts
 * ändern („nur Admins“). Zurück auf „Standard“ scheint wieder das Bild aus
 * der Verwaltung durch.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string; username: string };
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${prefix}${suffix}`,
      password: 'passwort123',
      displayName: `${prefix.toUpperCase()} ${suffix}`,
    },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

async function seiteFuer(browser: Browser, sitzung: Sitzung, pfad: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/chats');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(pfad);
  return page;
}

async function hintergrundBlatt(page: Page) {
  await page.getByRole('button', { name: 'Chat-Menü' }).click();
  await page.getByRole('button', { name: 'Hintergrund ändern' }).click();
  const blatt = page.getByRole('dialog', { name: 'Hintergrund' });
  await expect(blatt).toBeVisible();
  return blatt;
}

/** Ein Querformat-Foto mit Verlauf – damit der Hochformat-Zuschnitt etwas zu tun hat. */
async function querformatFoto(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(async () => {
    const leinwand = document.createElement('canvas');
    leinwand.width = 960;
    leinwand.height = 640;
    const ctx = leinwand.getContext('2d')!;
    const verlauf = ctx.createLinearGradient(0, 0, 960, 640);
    verlauf.addColorStop(0, '#d9480f');
    verlauf.addColorStop(1, '#1864ab');
    ctx.fillStyle = verlauf;
    ctx.fillRect(0, 0, 960, 640);
    const blob = await new Promise<Blob>((auf) =>
      leinwand.toBlob((b) => auf(b as Blob), 'image/png'),
    );
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  return Buffer.from(bytes);
}

/** Lädt das Bild hinter dem Verlauf – Breite und Höhe, oder null. */
async function hintergrundbildMasse(page: Page, wo = '.msg-body') {
  return page.evaluate(async (auswahl) => {
    const element = document.querySelector(auswahl) as HTMLElement | null;
    const wert = element?.style.getPropertyValue('--hg-bild') ?? '';
    const treffer = /^url\((".*")\)$/.exec(wert.trim());
    if (!treffer) return null;
    const adresse = JSON.parse(treffer[1]!) as string;
    const bild = new Image();
    bild.src = adresse;
    try {
      await bild.decode();
    } catch {
      return { adresse, breite: 0, hoehe: 0 };
    }
    return { adresse, breite: bild.naturalWidth, hoehe: bild.naturalHeight };
  }, wo);
}

test('eigenes Bild zuschneiden, Vorschau, speichern – Bodo sieht es live; Standard zeigt die Verwaltung', async ({
  browser,
}) => {
  const http = await request.newContext();
  const anna = await registrieren(http, 'hga');
  const bodo = await registrieren(http, 'hgb');
  const antwort = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${anna.accessToken}` },
    data: { type: 'group', title: 'Bühnenbau', memberIds: [bodo.user.id] },
  });
  expect(antwort.ok()).toBeTruthy();
  const chat = (await antwort.json()).id as string;

  const seiteA = await seiteFuer(browser, anna, `/chats/${chat}`);
  const seiteB = await seiteFuer(browser, bodo, `/chats/${chat}`);
  await expect(seiteA.locator('.msg-body')).toBeVisible({ timeout: 20_000 });
  await expect(seiteB.locator('.msg-body')).toBeVisible({ timeout: 20_000 });

  // Bodo ist nur Mitglied – „nur Admins ändern die Gruppeninfo“ ist an.
  const blattB = await hintergrundBlatt(seiteB);
  await expect(blattB.getByRole('button', { name: 'Sand' })).toBeDisabled();
  await expect(blattB.getByRole('button', { name: /Eigenes Bild/ })).toBeDisabled();
  await expect(
    blattB.getByText('In dieser Gruppe ändern nur Admins den Hintergrund.'),
  ).toBeVisible();
  await blattB.getByRole('button', { name: 'Schließen' }).click();

  // Anna: eigenes Foto → Editor mit Hochformat → Vorschau.
  const blattA = await hintergrundBlatt(seiteA);
  await expect(blattA.getByRole('button', { name: 'Standard', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await seiteA.getByTestId('hintergrund-datei').setInputFiles({
    name: 'buehne.png',
    mimeType: 'image/png',
    buffer: await querformatFoto(seiteA),
  });
  const editor = seiteA.getByRole('dialog', { name: 'Hintergrund zuschneiden' });
  await expect(editor.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
  await editor.getByRole('button', { name: 'Zur Vorschau' }).click();

  const vorschau = seiteA.getByRole('dialog', { name: 'Vorschau' });
  await expect(vorschau).toBeVisible({ timeout: 20_000 });
  await expect(vorschau.getByText('Treffen wir uns um sieben?')).toBeVisible();
  // Zugeschnitten auf Hochformat, nicht das Querformat des Originals.
  const masse = await hintergrundbildMasse(seiteA, '[data-testid="hintergrund-vorschau"]');
  expect(masse?.hoehe ?? 0).toBeGreaterThan(masse?.breite ?? 0);
  expect(Math.abs(masse!.hoehe / masse!.breite - 16 / 9)).toBeLessThan(0.03);
  await vorschau.getByRole('slider', { name: /Bild dämpfen/ }).fill('40');
  await expect(vorschau.getByText(/Bild dämpfen.*40 %/)).toBeVisible();
  await vorschau.getByRole('button', { name: 'Speichern' }).click();
  await expect(vorschau).toBeHidden({ timeout: 20_000 });

  // Bei Anna und – ohne Neuladen – bei Bodo.
  for (const seite of [seiteA, seiteB]) {
    await expect(seite.locator('.msg-body.hat-hintergrundbild')).toBeVisible({ timeout: 15_000 });
    await expect(
      seite.getByText(/hat den Hintergrund geändert|hast den Hintergrund geändert/),
    ).toBeVisible();
    const geladen = await hintergrundbildMasse(seite);
    expect(geladen?.adresse).toContain('/api/v1/media/');
    expect(geladen?.breite ?? 0, 'Bodo darf das Bild laden').toBeGreaterThan(0);
    expect(
      await seite
        .locator('.msg-body')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('--hg-schleier').trim()),
    ).toBe('40%');
  }

  // Zurück auf Standard: das Bild aus der Verwaltung scheint durch.
  const wieder = await hintergrundBlatt(seiteA);
  await expect(wieder.getByRole('button', { name: 'Eigenes', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await wieder.getByRole('button', { name: 'Standard', exact: true }).click();
  await expect(wieder.getByRole('button', { name: 'Standard', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await wieder.getByRole('button', { name: 'Schließen' }).click();
  for (const seite of [seiteA, seiteB]) {
    await expect(seite.locator('.msg-body.hat-hintergrundbild')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(seite.getByText(/den Hintergrund auf Standard zurückgesetzt/)).toBeVisible();
    const stand = await seite.evaluate(() => ({
      verlauf: getComputedStyle(document.querySelector('.msg-body')!).backgroundImage,
      rumpf: getComputedStyle(document.body).backgroundImage,
    }));
    expect(stand.verlauf).toBe('none');
    expect(stand.rumpf).toMatch(/url\(/);
  }
});
