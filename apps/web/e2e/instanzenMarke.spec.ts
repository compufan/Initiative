import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Instanzen, zweite Runde – was auf echten Geräten aufgefallen ist:
 *
 * - „Marke von …“: Nach dem Speichern stand statt der Optionen eine CSS-Regel
 *   da, bis neu geladen wurde (gleiche Kennung `instanz-marke` für Abschnitt
 *   und Stilregel). Jetzt: Vorschau, Zuschnitt im Foto-Editor, Speichern –
 *   und die Karte zeigt sofort den neuen Stand.
 * - Die erste Instanz zeigt ihre eingebauten Bilder als Standard, nicht
 *   „keins“.
 * - Nach dem Wechsel tragen Manifest, Symbole und Titel schon beim Laden die
 *   neue Instanz (Samsung Internet liest sie nur dann).
 * - Kennung nach dem Anlegen, Löschen mit doppelter Bestätigung.
 *
 * Umgebung wie `instanzen.spec.ts` (eigene API mit `INSTANZEN=an`).
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';
const KOPF = 'x-initiative-instanz';

interface Welt {
  admin: { id: string; username: string; token: string };
  slug: string;
  name: string;
  id: number;
}

let welt: Welt | null = null;
let grund: string | null = null;

async function anmelden(http: APIRequestContext, username: string, slug?: string) {
  const antwort = await http.post(`${API}/auth/login`, {
    headers: slug ? { [KOPF]: slug } : {},
    data: { username, password: 'passwort123' },
  });
  expect(antwort.ok(), `Anmelden ${username}: ${antwort.status()}`).toBeTruthy();
  return (await antwort.json()).accessToken as string;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const http = await request.newContext();
  try {
    const stand = await (await http.get(`${API}/instanz`)).json().catch(() => ({}));
    if (stand.an !== true) {
      grund = `API unter ${API_URL} ohne INSTANZEN=an – siehe instanzen.spec.ts`;
      return;
    }
    const k = Math.random().toString(36).slice(2, 8);
    const username = `madm${k}`;
    const neu = await http.post(`${API}/auth/register`, {
      data: { username, password: 'passwort123', displayName: `Marke ${k}` },
    });
    if (!neu.ok()) {
      grund = `Registrieren geht nicht (${neu.status()})`;
      return;
    }
    const sitzung = await neu.json();
    const token = sitzung.accessToken as string;
    const auf = await http.post(`${API}/admin/unlock`, {
      headers: { authorization: `Bearer ${token}` },
      data: { password: PASSWORT },
    });
    if (!auf.ok()) {
      grund = `ADMIN_PASSWORD der API ist nicht E2E_ADMIN_PASSWORT (${auf.status()})`;
      return;
    }
    const slug = `orden${k}`;
    const name = `Orden ${k}`;
    const instanz = await http.post(`${API}/admin/instanzen`, {
      headers: { authorization: `Bearer ${token}` },
      data: { slug, name },
    });
    expect(instanz.status()).toBe(201);
    welt = {
      admin: { id: sitzung.user.id as string, username, token },
      slug,
      name,
      id: (await instanz.json()).id as number,
    };
  } catch (fehler) {
    grund = `API unter ${API_URL} nicht erreichbar: ${String(fehler)}`;
  } finally {
    await http.dispose();
  }
});

/** Angemeldet in einer Instanz – Token unter ihrem Namen, „Erste Schritte“ gesehen. */
async function hinein(page: Page, slug: string, token: string, id: string) {
  await page.addInitScript(
    ([s, t, i]) => {
      const name = s === 'haupt' ? 'initiative.tokens' : `initiative.tokens@${s}`;
      if (!localStorage.getItem(name)) {
        localStorage.setItem(
          name,
          JSON.stringify({ accessToken: t, expiresAt: Date.now() + 3_600_000 }),
        );
      }
      for (const n of [`initiative.ersteSchritte.${i}`, `initiative.ersteSchritte.${i}@${s}`]) {
        localStorage.setItem(n, 'gesehen');
      }
    },
    [slug, token, id] as const,
  );
}

/** Ein Bild aus dem Browser selbst (Verlauf mit Kreis), als PNG. */
async function bild(page: Page, breite: number, hoehe: number): Promise<Buffer> {
  const daten = await page.evaluate(
    ([b, h]) => {
      const leinwand = document.createElement('canvas');
      leinwand.width = b;
      leinwand.height = h;
      const ctx = leinwand.getContext('2d')!;
      const verlauf = ctx.createLinearGradient(0, 0, b, h);
      verlauf.addColorStop(0, '#0f766e');
      verlauf.addColorStop(1, '#f59e0b');
      ctx.fillStyle = verlauf;
      ctx.fillRect(0, 0, b, h);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(b / 2, h / 2, Math.min(b, h) / 4, 0, Math.PI * 2);
      ctx.fill();
      return leinwand.toDataURL('image/png').split(',')[1]!;
    },
    [breite, hoehe] as const,
  );
  return Buffer.from(daten, 'base64');
}

/** Was der Kopf beim Laden trug – bevor die App ihn anfassen konnte. */
async function kopfBeimLaden(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const href = (auswahl: string) =>
        document.querySelector<HTMLLinkElement>(auswahl)?.getAttribute('href') ?? '';
      (window as unknown as { __kopf: unknown }).__kopf = {
        manifest: href('link[rel="manifest"]'),
        apple: href('link[rel="apple-touch-icon"]'),
        icon: href('link[rel="icon"]'),
        titel: document.title,
      };
    });
  });
}

function gelesen(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __kopf?: { manifest: string; apple: string; icon: string; titel: string };
        }
      ).__kopf,
  );
}

test('Marke: Vorschau, Bild zuschneiden, speichern – ohne Neuladen', async ({ page }) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  const http = await request.newContext();
  const token = await anmelden(http, w.admin.username, w.slug);
  await hinein(page, w.slug, token, w.admin.id);
  await page.goto(`/verwaltung?instanz=${w.slug}`);
  // Bilder holt der Browser mit dem Keks der Anmeldung – hier nachgeholt.
  const keks = await page.request.post('/api/v1/auth/login', {
    headers: { [KOPF]: w.slug },
    data: { username: w.admin.username, password: 'passwort123' },
  });
  expect(keks.ok()).toBeTruthy();
  // Eine Sammlung dieser Instanz mit einem Foto.
  const kopf = { authorization: `Bearer ${token}`, [KOPF]: w.slug };
  const foto = await bild(page, 320, 200);
  const { attachmentId } = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: 'image', mime: 'image/png', size: foto.length, fileName: 'see.png' },
    })
  ).json();
  await http.post(`${API}/media/uploads/${attachmentId}/data`, {
    headers: kopf,
    multipart: { file: { name: 'see.png', mimeType: 'image/png', buffer: foto } },
  });
  await http.post(`${API}/media/uploads/${attachmentId}/complete`, { headers: kopf, data: {} });
  const ausflug = await (
    await http.post(`${API}/collections`, { headers: kopf, data: { name: 'Ausflug' } })
  ).json();
  const abgelegt = await http.post(`${API}/collections/${ausflug.id}/items`, {
    headers: kopf,
    data: { attachmentId },
  });
  expect(abgelegt.ok()).toBeTruthy();
  await http.dispose();
  const karte = page.locator('#instanz-marke');
  await expect(karte.locator('#adm-marke-title')).toContainText(w.name);
  // Ohne Logo: das erzeugte Buchstaben-Symbol – nie das der ersten.
  const kachel = page.getByTestId('marke-vorschau-symbol').locator('img').first();
  await expect(kachel).toHaveAttribute(
    'src',
    new RegExp(`/api/v1/instanz/symbol.*instanz=${w.slug}`),
  );

  await test.step('Hintergrund wählen → Foto-Editor → zuschneiden → Vorschau', async () => {
    await page.locator('#instanz-hintergrund').setInputFiles({
      name: 'foto.png',
      mimeType: 'image/png',
      buffer: await bild(page, 640, 400),
    });
    const editor = page.getByRole('dialog', { name: 'Hintergrund anpassen' });
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await editor.getByRole('button', { name: '4:5' }).click();
    await expect(editor.getByRole('button', { name: '4:5' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await editor.getByRole('button', { name: 'Übernehmen' }).click();
    await expect(editor).toBeHidden({ timeout: 20_000 });
    await expect(page.getByTestId('marke-vorschau-chat')).toHaveAttribute('style', /blob:/);
    await expect(karte).toContainText('Neu gewählt – noch nicht gespeichert.');
  });

  await test.step('Dasselbe mit einem Foto aus einer Sammlung', async () => {
    await karte.getByRole('button', { name: 'Hintergrundbild aus einer Sammlung wählen' }).click();
    const auswahl = page.getByRole('dialog', { name: 'Foto aus Sammlung' });
    await auswahl.getByText('Ausflug').click();
    await page.getByRole('button', { name: 'see.png auswählen' }).click();
    const editor = page.getByRole('dialog', { name: 'Hintergrund anpassen' });
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await editor.getByRole('button', { name: 'Übernehmen' }).click();
    await expect(editor).toBeHidden({ timeout: 20_000 });
    await expect(page.getByTestId('marke-vorschau-chat')).toHaveAttribute('style', /blob:/);
  });

  await test.step('Füllend mit Bildpunkt, Abbrechen verwirft', async () => {
    await karte.getByLabel('Bild füllt den ganzen Bildschirm (für Fotos)').check();
    await karte
      .getByRole('button', { name: /Bildpunkt wählen/ })
      .click({ position: { x: 20, y: 20 } });
    await karte.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(page.getByTestId('marke-vorschau-chat')).not.toHaveAttribute('style', /blob:/);
  });

  await test.step('Noch einmal wählen und speichern: gilt sofort, Karte bleibt', async () => {
    await page.locator('#instanz-hintergrund').setInputFiles({
      name: 'foto.png',
      mimeType: 'image/png',
      buffer: await bild(page, 640, 400),
    });
    const editor = page.getByRole('dialog', { name: 'Hintergrund anpassen' });
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await editor.getByRole('button', { name: 'Übernehmen' }).click();
    await expect(editor).toBeHidden({ timeout: 20_000 });
    await karte.getByLabel('Bild füllt den ganzen Bildschirm (für Fotos)').check();
    await karte.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(page.getByText('Marke gespeichert')).toBeVisible();
    // Die Karte ist noch die Karte – keine CSS-Regel an ihrer Stelle.
    await expect(karte.locator('#adm-marke-title')).toBeVisible();
    await expect(karte).not.toContainText('--marke-bild');
    await expect(karte).toContainText('Eigenes Bild.');
    await expect
      .poll(() =>
        page.evaluate(() => document.getElementById('instanz-marke-stil')?.textContent ?? ''),
      )
      .toContain('/api/v1/instanz/bild/hintergrund');
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundSize))
      .toContain('cover, cover');
  });

  await test.step('App-Symbol: quadratisch zuschneiden, dann Farbe – zweimal ohne Neuladen', async () => {
    await page.locator('#instanz-logo').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: await bild(page, 300, 200),
    });
    const editor = page.getByRole('dialog', { name: 'App-Symbol anpassen' });
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await expect(editor.getByRole('button', { name: '1:1' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await editor.getByRole('button', { name: 'Übernehmen' }).click();
    await expect(editor).toBeHidden({ timeout: 20_000 });
    await expect(kachel).toHaveAttribute('src', /^blob:/);
    await karte.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(kachel).toHaveAttribute('src', /\/api\/v1\/instanz\/bild\/logo/);
    await karte.locator('#instanz-akzent').fill('#0f766e');
    await karte.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        ),
      )
      .toBe('#0f766e');
    await expect(karte.locator('#adm-marke-title')).toBeVisible();
    await expect(karte).not.toContainText('html:not');
  });
});

test('die erste Instanz zeigt ihre eingebaute Marke als Standard', async ({ page }) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  await hinein(page, 'haupt', w.admin.token, w.admin.id);
  await page.goto('/verwaltung?instanz=haupt');
  const karte = page.locator('#instanz-marke');
  await expect(karte).toContainText('Standard: das eingebaute Symbol der App.');
  await expect(karte).toContainText('Standard: das eingebaute Zeichen der App.');
  await expect(karte).not.toContainText('keins');
  await expect(page.getByTestId('marke-vorschau-symbol').locator('img').first()).toHaveAttribute(
    'src',
    /\/icons\/icon-192/,
  );
  await expect(page.getByTestId('marke-vorschau-chat')).toHaveAttribute(
    'style',
    /\/marke\/hintergrund\.png/,
  );
  // Ihre Symbole im Kopf bleiben die eingebauten.
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? '',
      ),
    )
    .toMatch(/^\/icons\/apple-touch-icon/);
});

test('nach dem Wechsel tragen Manifest, Symbol und Titel schon beim Laden die neue Instanz', async ({
  page,
  browser,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  await hinein(page, 'haupt', w.admin.token, w.admin.id);
  // Das Token für die andere Instanz liegt schon da (in echt holt es der
  // gemeinsame Erneuerungs-Keks; den gibt es bei einer Anmeldung per API nicht).
  const http = await request.newContext();
  await hinein(page, w.slug, await anmelden(http, w.admin.username, w.slug), w.admin.id);
  await http.dispose();
  await kopfBeimLaden(page);
  await page.goto('/profil/einstellungen?instanz=haupt');
  await page.locator('#instanzen').getByTestId(`instanz-wechseln-${w.slug}`).click();
  await expect(page).toHaveURL(new RegExp(`/i/${w.slug}/`));
  await expect
    .poll(() => gelesen(page).then((k) => k?.manifest ?? ''))
    .toContain(`instanz=${w.slug}`);
  const kopf = await gelesen(page);
  expect(kopf!.manifest).toContain('/api/v1/instanz/manifest.webmanifest');
  expect(kopf!.apple).toContain('/api/v1/instanz/symbol');
  expect(kopf!.apple).toContain(`instanz=${w.slug}`);
  expect(kopf!.icon).toContain(`instanz=${w.slug}`);
  expect(kopf!.titel).toBe(w.name);
  // Was Chromium beim Installieren liest.
  const cdp = await page.context().newCDPSession(page);
  await expect
    .poll(async () => (await cdp.send('Page.getAppManifest')).url)
    .toContain(`instanz=${w.slug}`);
  const manifest = JSON.parse((await cdp.send('Page.getAppManifest')).data ?? '{}');
  expect(manifest.name).toBe(w.name);
  expect(JSON.stringify(manifest.icons)).toContain(`instanz=${w.slug}`);

  // „App installieren“: die Adresse dieser Instanz und der Weg je Browser.
  await page.goto(`/profil/einstellungen?instanz=${w.slug}`);
  await expect(page.getByTestId('install-adresse')).toHaveText(new RegExp(`/i/${w.slug}/$`));

  // Frisch, ohne gemerkten Kopf (wie ein geteilter Link in Samsung Internet).
  const frisch = await browser.newContext();
  const seite = await frisch.newPage();
  await kopfBeimLaden(seite);
  await seite.goto(`/?instanz=${w.slug}`);
  await expect
    .poll(() => gelesen(seite).then((k) => k?.apple ?? ''))
    .toContain(`instanz=${w.slug}`);
  const roh = await gelesen(seite);
  expect(roh!.manifest).toContain(`/api/v1/instanz/manifest.webmanifest?instanz=${w.slug}`);
  const symbol = await seite.request.get(new URL(roh!.apple, seite.url()).toString());
  expect(symbol.status()).toBe(200);
  expect(symbol.headers()['content-type']).toBe('image/png');
  await frisch.close();
});

test('Kennung nach dem Anlegen, Löschen nur leer oder nach 30 Tagen, doppelt bestätigt', async ({
  page,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  const http = await request.newContext();
  const k = Math.random().toString(36).slice(2, 7);
  // Eine Instanz mit Inhalt, abgeschaltet: noch 30 Tage.
  const voll = await http.post(`${API}/admin/instanzen`, {
    headers: { authorization: `Bearer ${w.admin.token}` },
    data: { slug: `voll${k}`, name: `Voll ${k}` },
  });
  const vollId = (await voll.json()).id as number;
  const inVoll = {
    authorization: `Bearer ${await anmelden(http, w.admin.username, `voll${k}`)}`,
    [KOPF]: `voll${k}`,
  };
  // Inhalt: ein persönlicher Termin.
  const beginn = new Date(Date.now() + 86_400_000);
  const termin = await http.post(`${API}/calendar/events`, {
    headers: inVoll,
    data: {
      title: 'Vorstandssitzung',
      startsAt: beginn.toISOString(),
      endsAt: new Date(beginn.getTime() + 3_600_000).toISOString(),
    },
  });
  expect(termin.ok(), `Termin: ${termin.status()} ${await termin.text()}`).toBeTruthy();
  await http.patch(`${API}/admin/instanzen/${vollId}`, {
    headers: { authorization: `Bearer ${w.admin.token}` },
    data: { aktiv: false },
  });
  await http.dispose();

  await hinein(page, 'haupt', w.admin.token, w.admin.id);
  await page.goto('/verwaltung?instanz=haupt');
  const liste = page.locator('#instanzen-verwaltung');

  await test.step('Anlegen: die Kennung steht gross da, mit Adresse zum Kopieren', async () => {
    await liste.locator('#instanz-neu-name').fill(`Chor ${k}`);
    await liste.locator('#instanz-neu-slug').fill(`chor${k}`);
    await liste.getByRole('button', { name: 'Instanz anlegen' }).click();
    const neu = page.getByTestId('instanz-neu-kennung');
    // Anlegen baut Schema und Tabellen – das dauert einen Moment.
    await expect(neu).toContainText(`chor${k}`, { timeout: 45_000 });
    await expect(neu).toContainText(`/i/chor${k}/`);
    await expect(neu.getByRole('button', { name: /Adresse .*kopieren/ })).toBeVisible();
    await expect(liste.getByRole('listitem').filter({ hasText: `Chor ${k}` })).toContainText(
      `Kennung chor${k}`,
    );
  });

  await test.step('Mit Inhalt und abgeschaltet: noch 30 Tage, Löschen gesperrt', async () => {
    const eintrag = liste.getByRole('listitem').filter({ hasText: `Voll ${k}` });
    await eintrag.getByRole('button', { name: 'Bearbeiten' }).click();
    await expect(eintrag).toContainText('noch 30 Tage');
    await expect(eintrag.getByRole('button', { name: 'Instanz löschen …' })).toBeDisabled();
    await eintrag.getByRole('button', { name: 'Bearbeiten' }).click();
  });

  await test.step('Leer: sofort – nach Kennung und zweiter Bestätigung', async () => {
    const eintrag = liste.getByRole('listitem').filter({ hasText: `Chor ${k}` });
    await eintrag.getByRole('button', { name: 'Bearbeiten' }).click();
    await expect(eintrag).toContainText('lässt sich sofort löschen');
    await eintrag.getByRole('button', { name: 'Instanz löschen …' }).click();
    const dialog = page.getByRole('dialog', { name: `„Chor ${k}“ löschen` });
    await expect(dialog).toContainText('Konten bleiben bestehen.');
    const weiter = dialog.getByRole('button', { name: 'Weiter' });
    await expect(weiter).toBeDisabled();
    await dialog.getByLabel(`Zur Bestätigung die Kennung „chor${k}“ eintippen`).fill('chor');
    await expect(weiter).toBeDisabled();
    await dialog.getByLabel(`Zur Bestätigung die Kennung „chor${k}“ eintippen`).fill(`chor${k}`);
    await weiter.click();
    await dialog.getByRole('button', { name: 'Endgültig löschen' }).click();
    await expect(page.getByText(`„Chor ${k}“ ist gelöscht.`)).toBeVisible({ timeout: 20_000 });
    await expect(liste.getByRole('listitem').filter({ hasText: `Chor ${k}` })).toHaveCount(0);
  });

  await test.step('Die erste lässt sich nie löschen', async () => {
    const erste = liste.getByRole('listitem').filter({ hasText: 'Kennung haupt' });
    await erste.getByRole('button', { name: 'Bearbeiten' }).click();
    await expect(erste.getByRole('button', { name: 'Instanz löschen …' })).toHaveCount(0);
  });
});
