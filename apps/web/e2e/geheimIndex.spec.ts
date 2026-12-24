import {
  expect,
  request,
  test,
  type BrowserContext,
  type Page,
  type Request,
  type Route,
} from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Verschlüsselte Dateien auf dem Gerät erfassen und durchsuchen.
 *
 * Ein PDF mit zwölf Seiten (drei Stücke) liegt in einer verschlüsselten
 * Sammlung. Nach dem ersten Stück geht die Seite zu; die nächste macht beim
 * zweiten weiter. Danach findet „Nach Inhalt suchen“ das PDF samt Zitat –
 * und in keiner Anfrage steht etwas aus der Datei: nur HMAC und
 * undurchsichtige Blobs.
 *
 * Der Scan (Tesseract) läuft nur mit, wenn `/models/deu.traineddata` da ist
 * (`scripts/prepare-models.mjs`, vor jedem Bauen; `pnpm dev` lädt es nicht).
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

/** Ein einfaches PDF, je Seite eine Zeile Text. */
function pdf(seiten: string[]): Buffer {
  const objekte: string[] = [];
  const kinder = seiten.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objekte.push('<< /Type /Catalog /Pages 2 0 R >>');
  objekte.push(`<< /Type /Pages /Kids [${kinder}] /Count ${seiten.length} >>`);
  objekte.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (const [i, text] of seiten.entries()) {
    const inhalt = `BT /F1 14 Tf 60 700 Td (${text}) Tj ET`;
    objekte.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${inhalt.length} >>\nstream\n${inhalt}\nendstream`,
    );
  }
  let raus = '%PDF-1.4\n';
  const stellen = objekte.map((o, i) => {
    const stelle = raus.length;
    raus += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return stelle;
  });
  const xref = raus.length;
  raus += `xref\n0 ${objekte.length + 1}\n0000000000 65535 f \n`;
  for (const s of stellen) raus += `${String(s).padStart(10, '0')} 00000 n \n`;
  raus += `trailer << /Size ${objekte.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(raus, 'latin1');
}

async function einrichten(page: Page) {
  await page.goto('/profil/einstellungen#verschluesselung');
  await page.getByRole('button', { name: 'Verschlüsselung einrichten' }).click();
  await expect(page.getByTestId('e2e-wiederherstellung')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Ich habe den Schlüssel sicher notiert.').check();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('e2e-bereit')).toBeVisible();
}

async function hinein(page: Page, sammlung: string, name: string, mime: string, buffer: Buffer) {
  await page.goto('/dateien');
  await page.getByRole('list', { name: 'Sammlungen' }).getByText(sammlung).click();
  await page.getByRole('button', { name: 'Dateien hinzufügen' }).first().click();
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: mime, buffer });
  await expect(page.locator('.fil-tile').filter({ hasText: name }).first()).toBeVisible({
    timeout: 30_000,
  });
}

/** Alles, was die App an Rümpfen und Adressen hinausschickt. */
function mithoeren(ctx: BrowserContext): Request[] {
  const alle: Request[] = [];
  ctx.on('request', (r) => {
    if (r.url().includes('/api/')) alle.push(r);
  });
  return alle;
}

test('Verschlüsselte Dateien erfassen: unterbrochen, fortgesetzt, gefunden – ohne Klartext', async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  const http = await request.newContext();
  const k = Math.random()
    .toString(36)
    .replace(/[^a-z]/g, '')
    .slice(0, 6)
    .padEnd(6, 'q');
  const anna = await (
    await http.post(`${API}/auth/register`, {
      data: { username: `gix${k}`, password: 'passwort123', displayName: `Gix ${k}` },
    })
  ).json();
  const kopf = { authorization: `Bearer ${anna.accessToken}` };
  const sammlung = `Akten ${k}`;
  await http.post(`${API}/collections`, { headers: kopf, data: { name: sammlung } });

  const { defaultBrowserType: _b, ...geraeteprofil } = info.project.use;
  void _b;
  const ctx = await browser.newContext(geraeteprofil);
  const anfragen = mithoeren(ctx);
  let page = await ctx.newPage();
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: anna.accessToken,
    refreshToken: anna.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await einrichten(page);
  await page.goto('/dateien');
  await page.getByText(sammlung).click();
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await page.getByTestId('sammlung-e2e-einschalten').click();
  await expect(page.getByTestId('sammlung-e2e-an')).toBeVisible({ timeout: 20_000 });

  // Je Seite ein eigenes Wort; „Kaffeekasse“ steht auf Seite 7 (zweites Stück).
  const seiten = Array.from({ length: 12 }, (_, i) =>
    i === 6
      ? `Seite 7: Die Kaffeekasse ${k} hat einen Fehlbetrag von zwei Euro.`
      : `Seite ${i + 1}: Zitronenfalter${k} beobachtet am Waldrand Nummer ${i + 1}.`,
  );
  await hinein(page, sammlung, 'bericht.pdf', 'application/pdf', pdf(seiten));

  // Einschalten – und nach dem ersten Stück geht die Seite zu.
  const erstes: string[] = [];
  let haengt = null as Route | null;
  await ctx.route(/\/inhalt\/geraet\/[^/]+\/text\/\d+$/, async (route) => {
    const nr = Number(route.request().url().split('/').pop());
    if (nr > 0) {
      haengt = route; // kommt nie an: Das Gerät „geht aus“.
      return;
    }
    erstes.push(route.request().url());
    await route.continue();
  });
  await page.goto('/profil/einstellungen#geheim-index');
  const karte = page.getByTestId('geheim-index');
  await karte
    .getByRole('switch', { name: /Verschlüsselte Dateien auf diesem Gerät erfassen/ })
    .click();
  const zweites = page.waitForRequest(/\/inhalt\/geraet\/[^/]+\/text\/1$/, { timeout: 60_000 });
  await zweites;
  await expect.poll(() => haengt !== null).toBe(true);
  await expect(karte.getByTestId('geheim-stand')).toContainText('0 von 1');
  expect(erstes).toHaveLength(1);
  // Erst abbrechen: Beim Schliessen schickte Chromium die angehaltene Anfrage sonst ab.
  await Promise.all([haengt!.abort(), page.close()]);
  await ctx.unroute(/\/inhalt\/geraet\/[^/]+\/text\/\d+$/);

  // Wieder da: Der Server nennt Stück 0 als vorhanden, es geht mit 1 weiter.
  const vorher = anfragen.length;
  page = await ctx.newPage();
  await page.goto('/profil/einstellungen#geheim-index');
  await expect(page.getByTestId('geheim-stand')).toContainText('1 von 1', { timeout: 90_000 });
  const stuecke = anfragen
    .slice(vorher)
    .filter((r) => r.method() === 'PUT' && /\/inhalt\/geraet\/.*\/text\/\d+$/.test(r.url()))
    .map((r) => Number(r.url().split('/').pop()));
  expect(stuecke).toEqual([1, 2]);

  // Ein Scan: nur Bildpunkte, kein Text.
  const modell = await page.evaluate(async () => {
    const a = await fetch('/models/deu.traineddata', { method: 'HEAD' });
    return a.ok && !(a.headers.get('content-type') ?? '').includes('html');
  });
  if (modell) {
    const png = await page.evaluate(async (wort) => {
      const c = document.createElement('canvas');
      c.width = 1400;
      c.height = 500;
      const x = c.getContext('2d')!;
      x.fillStyle = '#fff';
      x.fillRect(0, 0, c.width, c.height);
      x.fillStyle = '#111';
      x.font = '44px sans-serif';
      x.fillText('Quittung über den Gartenschlauch', 60, 140);
      x.fillText('Bezahlt am dritten Oktober in bar', 60, 240);
      x.fillText(wort, 60, 340);
      return c.toDataURL('image/png').split(',')[1]!;
    }, 'Vielen Dank für den Einkauf');
    await hinein(page, sammlung, 'quittung.png', 'image/png', Buffer.from(png, 'base64'));
    await page.goto('/profil/einstellungen#geheim-index');
    await expect(page.getByTestId('geheim-stand')).toContainText('2 von 2', { timeout: 90_000 });
  }

  // Suchen: Das Wort steht nur IN der Datei.
  await page.goto('/dateien');
  const suche = page.getByRole('searchbox', { name: 'Sammlungen und Dateien suchen …' });
  await suche.fill('Kaffeekassen');
  const bereich = page.getByTestId('datei-suche');
  await expect(bereich.getByText('Keine Datei passt.')).toBeVisible();
  await bereich.getByTestId('datei-suche-inhalt').check();
  const treffer = bereich.getByTestId('datei-suche-treffer');
  await expect(treffer).toHaveCount(1, { timeout: 20_000 });
  await expect(treffer).toContainText('bericht.pdf');
  // Ein Wortteil: Den kennt nur der entschlüsselte Text auf dem Gerät – mit Zitat.
  await suche.fill('ffeekass');
  await expect(treffer.getByTestId('datei-suche-zitat')).toContainText('Fehlbetrag', {
    timeout: 20_000,
  });
  if (modell) {
    await suche.fill('Gartenschlauch');
    await expect(treffer).toContainText('quittung.png', { timeout: 20_000 });
  }

  // Was hinausging: kein Wort aus den Dateien (die gesuchten ausgenommen).
  const inhalt = anfragen.filter((r) => r.url().includes('/inhalt/'));
  expect(inhalt.length).toBeGreaterThan(5);
  const verboten = [`zitronenfalter${k}`, 'waldrand', 'fehlbetrag', 'bericht.pdf', 'quittung'];
  for (const r of anfragen) {
    const alles = `${r.url()} ${r.postData() ?? ''}`.toLowerCase();
    for (const wort of verboten) expect(alles, r.url()).not.toContain(wort);
  }
  for (const r of inhalt.filter((x) => x.method() === 'PUT')) {
    const rumpf = r.postDataJSON() as { blob: string; token: { token: string[] }[] };
    expect(Object.keys(rumpf).sort()).toEqual(['blob', 'token']);
    const roh = Buffer.from(rumpf.blob, 'base64url').toString('latin1').toLowerCase();
    for (const wort of verboten) expect(roh).not.toContain(wort);
    for (const o of rumpf.token) {
      expect(Object.keys(o).sort()).toEqual(['epoche', 'ortId', 'token']);
      expect(o.token.length).toBeGreaterThan(3);
      for (const t of o.token) expect(t).toMatch(/^[0-9a-f]{32}$/);
    }
  }

  // Auf dem Gerät liegt nur Geheimtext – und nach dem Abmelden nichts mehr.
  const ablage = await page.evaluate(
    () =>
      new Promise<string>((fertig) => {
        const r = indexedDB.open('initiative-geheimindex');
        r.onsuccess = () => {
          const a = r.result.transaction('blobs').objectStore('blobs').getAll();
          a.onsuccess = () => {
            r.result.close();
            fertig(JSON.stringify(a.result));
          };
        };
      }),
  );
  expect(ablage).toContain(anna.user.id);
  expect(ablage.toLowerCase()).not.toContain('fehlbetrag');
  await page.goto('/profil');
  await page
    .getByRole('button', { name: /Abmelden/ })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Abmelden' }).click();
  await expect(page.getByRole('button', { name: 'Anmelden' })).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).join()),
    )
    .not.toContain('initiative-geheimindex');
  await ctx.close();
  await http.dispose();
});
