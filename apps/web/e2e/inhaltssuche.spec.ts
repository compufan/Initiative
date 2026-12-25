import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * „Nach Inhalt suchen“ in der Dateisuche: Ohne Schalter findet ein Wort, das
 * nur IM PDF steht, nichts; mit Schalter findet es das PDF, und der Hinweis
 * sagt, dass in verschlüsselten Dateien das Gerät selbst sucht.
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
    pdf(`Mietvertrag Wohnung ${k}zimmer Kaution`),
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
    'In verschlüsselten Dateien sucht dieses Gerät selbst',
  );
  // Die lange Erklärung ist eingeklappt.
  const erklaerung = bereich.getByTestId('datei-suche-inhalt-hinweis');
  const zu = (await erklaerung.boundingBox())!.height;
  await erklaerung.getByRole('button', { name: 'Mehr ▾' }).click();
  await expect.poll(async () => (await erklaerung.boundingBox())!.height).toBeGreaterThan(zu + 30);
  await erklaerung.getByRole('button', { name: 'Weniger ▴' }).click();
  test.skip(!dienst, 'API ohne INHALT_URL');
  await expect(bereich.getByTestId('datei-suche-treffer')).toHaveCount(1);
  await expect(bereich.getByTestId('datei-suche-treffer')).toContainText('scan-0042.pdf');

  // Die Fundstelle: Zitat antippen, und die Seite geht mit dem Wort markiert auf.
  await bereich.getByTestId('datei-suche-treffer').getByRole('button').first().click();
  const leiste = page.getByTestId('fund-leiste');
  await expect(leiste.locator('mark')).toHaveText(`${k}zimmer`);
  await leiste.getByRole('button').first().click();
  await expect(page.getByTestId('pdf-seite')).toContainText('Seite 1 von 1');
  await expect(page.getByTestId('pdf-marke')).toHaveCount(1);
  await expect(page.getByTestId('pdf-marke')).toBeVisible();
});

test('Zu sehen und zu hören: Treffer in Video und Ton gehen an der Stelle auf', async ({
  page,
}) => {
  const http = await request.newContext();
  const k = kennung();
  const sitzung = await (
    await http.post(`${API}/auth/register`, {
      data: {
        username: `bld${k}`,
        displayName: `Bilder ${k}`,
        password: 'richtigespasswort',
        email: `bld${k}@example.org`,
      },
    })
  ).json();
  const kopf = { authorization: `Bearer ${sitzung.accessToken}` };

  // Das Video ist nur ein Rumpf: Geprüft wird, wohin der Betrachter springt.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  const foto = await hochladen(
    http,
    kopf,
    'a.png',
    Buffer.concat([png, Buffer.from(' hut ')]),
    'image',
    'image/png',
  );
  const film = await hochladen(http, kopf, 'b.mp4', Buffer.from('film'), 'video', 'video/mp4');
  const rede = await hochladen(http, kopf, 'c.ogg', Buffer.from('rede'), 'audio', 'audio/ogg');
  const c = await (
    await http.post(`${API}/collections`, { headers: kopf, data: { name: `Album ${k}` } })
  ).json();
  for (const id of [foto, film, rede]) {
    await http.post(`${API}/collections/${c.id}/items`, {
      headers: kopf,
      data: { attachmentId: id },
    });
  }
  let dienst = true;
  // „Kaffeemaschine“ sagt die Attrappe in jeder Aufnahme: Video und Ton.
  for (const [wort, anzahl] of [
    ['Hut', 1],
    ['Hund', 1],
    ['Kaffeemaschinen', 2],
  ] as const) {
    await expect
      .poll(
        async () => {
          const seite = await (
            await http.get(`${API}/dateien/suche`, {
              headers: kopf,
              params: { q: wort, inhalt: 'true' },
            })
          ).json();
          dienst = seite.inhalt?.dienst ?? false;
          return dienst ? seite.items.length : anzahl;
        },
        { timeout: 20_000 },
      )
      .toBe(anzahl);
  }
  test.skip(!dienst, 'API ohne INHALT_URL');

  // Die Stelle, an die der Betrachter springt, statt eines echten Videos.
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      get(this: HTMLMediaElement) {
        return Number(this.dataset.stelle ?? 0);
      },
      set(this: HTMLMediaElement, sekunden: number) {
        this.dataset.stelle = String(sekunden);
      },
    });
  });
  await angemeldet(page, sitzung);
  await page.goto('/dateien');
  const suche = page.getByRole('searchbox', { name: 'Sammlungen und Dateien suchen …' });
  await suche.fill('Hut');
  const bereich = page.getByTestId('datei-suche');
  await bereich.getByTestId('datei-suche-inhalt').check();
  const treffer = bereich.getByTestId('datei-suche-treffer');
  await expect(treffer).toHaveCount(1);
  await expect(treffer).toContainText('a.png');
  await expect(treffer.getByTestId('datei-suche-stelle')).toHaveCount(0);
  // Schon die Kachel zeigt, wo.
  await expect(treffer.getByTestId('kachel-fund').locator('.fv-fund-linie')).toHaveCount(1);
  if (process.env.E2E_BILD) await page.screenshot({ path: process.env.E2E_BILD });
  // Der Rahmen: erst grob aus dem Index, dann genauer – und abschaltbar.
  await treffer.getByRole('button').first().click();
  const rahmen = page.getByTestId('fundstelle').locator('.fv-fund-linie');
  await expect(rahmen).toHaveAttribute('width', '0.3');
  await page.getByRole('button', { name: '🔎 Fundstelle ausblenden' }).click();
  await expect(rahmen).toHaveCount(0);
  // „Passt nicht“: für mich weg, bis ich es zurücknehme.
  await page.getByRole('button', { name: '👎 Passt nicht' }).click();
  await expect(page.getByRole('button', { name: '👎 Passt nicht' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(treffer).toHaveCount(0);
  await bereich.getByRole('button', { name: 'Wieder zeigen' }).click();
  await expect(treffer).toHaveCount(1);

  await suche.fill('Hund');
  await expect(treffer).toContainText('b.mp4');
  await expect(treffer.getByTestId('datei-suche-stelle')).toHaveText('▶ passt ab 0:07');
  await treffer.getByRole('button').first().click();
  const video = page.locator('video.fv-video');
  await expect(video).toBeAttached();
  await video.dispatchEvent('loadedmetadata');
  await expect(video).toHaveAttribute('data-stelle', '7');
  await expect(page.getByTestId('fund-leiste')).toContainText('▶ 0:07');
  await page.keyboard.press('Escape');
  await expect(video).toHaveCount(0);

  // Gesagt: mit Ausschnitt; eine Tonaufnahme geht ebenso an der Stelle auf.
  await suche.fill('Kaffeemaschinen');
  await expect(treffer).toHaveCount(2);
  const ton = treffer.filter({ hasText: 'c.ogg' });
  await expect(ton.getByTestId('datei-suche-zitat')).toContainText('endlich die Kaffeemaschine');
  await expect(ton.getByTestId('datei-suche-stelle')).toHaveText('▶ passt ab 0:33');
  await ton.getByRole('button').first().click();
  const aufnahme = page.locator('audio.fv-audio');
  await aufnahme.dispatchEvent('loadedmetadata');
  await expect(aufnahme).toHaveAttribute('data-stelle', /^3[23]\./);
});

test('Ich auf Fotos: einwilligen, bestätigen, finden, markieren, widerrufen', async ({ page }) => {
  const http = await request.newContext();
  const k = kennung();
  const name = `Paula${k}`;
  const sitzung = await (
    await http.post(`${API}/auth/register`, {
      data: {
        username: `ges${k}`,
        displayName: name,
        password: 'richtigespasswort',
        email: `ges${k}@example.org`,
      },
    })
  ).json();
  const kopf = { authorization: `Bearer ${sitzung.accessToken}` };
  const lesen = async (pfad: string) => (await http.get(`${API}${pfad}`, { headers: kopf })).json();
  test.skip(!(await lesen('/gesichter/ich')).dienst, 'API ohne INHALT_URL');

  await angemeldet(page, sitzung);
  // Ein Bildpunkt; die „Gesichter“ stehen als Text dahinter (Attrappe).
  const bild = (leute: string) =>
    Buffer.concat([
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
      Buffer.from(`GESICHTER ${leute}`),
    ]);

  await page.goto('/profil/einstellungen');
  const karte = page.getByTestId('ich-auf-fotos');
  const schalter = karte.getByRole('switch', { name: /mit Gesichtsdaten verknüpft/ });
  await expect(schalter).not.toBeChecked();
  await expect(karte.getByRole('button', { name: 'Foto von mir zeigen' })).toHaveCount(0);
  await schalter.click();
  await expect(page.getByText(/biometrische Daten, Art. 9 DSGVO/)).toBeVisible();
  await page.getByRole('button', { name: 'Ich willige ein' }).click();
  await expect(karte.getByRole('button', { name: 'Foto von mir zeigen' })).toBeVisible();
  await karte
    .getByTestId('gesicht-foto')
    .setInputFiles({ name: 'wir.png', mimeType: 'image/png', buffer: bild(`fremd${k} ${k}`) });
  await expect(karte.getByTestId('gesicht')).toHaveCount(2);
  await karte.getByRole('button', { name: 'Gesicht 2 von 2' }).click();
  await expect(karte.getByText(/1 Beschreibung deines Gesichts/)).toBeVisible();

  const id = await hochladen(http, kopf, 'fest.png', bild(`${k} anders${k}`), 'image', 'image/png');
  const ordner = await (
    await http.post(`${API}/collections`, { headers: kopf, data: { name: `Fest ${k}` } })
  ).json();
  const abgelegt = await http.post(`${API}/collections/${ordner.id}/items`, {
    headers: kopf,
    data: { attachmentId: id },
  });
  expect(abgelegt.ok()).toBeTruthy();
  await expect
    .poll(async () => (await lesen(`/dateien/${id}/personen`)).funde.length, { timeout: 60_000 })
    .toBe(1);
  // Oben im Profil steht die Frage, mit einer Zahl am Reiter.
  await page.goto('/profil');
  const fragen = page.getByTestId('gesicht-fragen');
  await expect(fragen.getByTestId('mein-fund')).toHaveCount(1);
  await expect(page.locator('a[href$="/profil"] .nav-badge')).toHaveText('1');
  await page.goto('/profil/einstellungen');
  await expect(karte.getByTestId('mein-fund')).toHaveCount(1);
  await karte.getByTestId('mein-fund').scrollIntoViewIfNeeded();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBeTruthy();
  await karte.getByRole('button', { name: 'Das bin ich', exact: true }).click();
  await expect(karte.getByTestId('mein-fund')).toHaveCount(0);
  await expect(karte.getByText(/auf 1 Datei bestätigt/)).toBeVisible();
  await page.goto('/profil');
  await expect(page.getByRole('button', { name: 'Profilbild ändern' })).toBeVisible();
  await expect(fragen).toHaveCount(0);
  await page.goto('/profil/einstellungen');

  // Auch auf dem eigenen Profilbild.
  const portraet = await hochladen(http, kopf, 'ich.png', bild(k), 'image', 'image/png');
  const gesetzt = await http.patch(`${API}/users/me`, {
    headers: kopf,
    data: { avatarAttachmentId: portraet },
  });
  expect(gesetzt.ok(), `Profilbild: ${gesetzt.status()}`).toBeTruthy();
  await page.reload();
  await karte.getByRole('button', { name: 'Mein Profilbild' }).click();
  await karte.getByRole('button', { name: 'Gesicht 1 von 1' }).click();
  await expect(karte.getByText(/auf 2 Dateien bestätigt/)).toBeVisible();
  await http.patch(`${API}/users/me`, { headers: kopf, data: { avatarAttachmentId: null } });
  await http.delete(`${API}/media/${portraet}`, { headers: kopf });

  // Die Suche kennt den Namen; im Betrachter steht, wer zu sehen ist.
  await page.goto('/dateien');
  await page.getByRole('searchbox', { name: 'Sammlungen und Dateien suchen …' }).fill(name);
  const bereich = page.getByTestId('datei-suche');
  await bereich.getByTestId('datei-suche-inhalt').check();
  await expect(bereich.getByText(`👤 ${name}`)).toBeVisible();
  const treffer = bereich.getByTestId('datei-suche-treffer');
  await expect(treffer).toHaveCount(1);
  // Zurück schliesst den Betrachter; Suche und Treffer bleiben stehen.
  await treffer.getByRole('button').first().click();
  await expect(page.getByTestId('betrachter-inhalt')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('betrachter-inhalt')).toHaveCount(0);
  await expect(page).toHaveURL(/\/dateien/);
  await expect(treffer).toHaveCount(1);
  await treffer.getByRole('button').first().click();
  await page.getByRole('button', { name: 'Personen', exact: true }).click();
  const blatt = page.getByTestId('personen-blatt');
  await expect(blatt.getByTestId('person-fund')).toContainText('Du');
  await expect(blatt.getByTestId('person-fund')).toContainText('bestätigt');
  await blatt.getByLabel('Name', { exact: true }).fill('Tante Erna');
  await blatt.getByRole('button', { name: 'Markieren', exact: true }).click();
  await expect(blatt.getByTestId('person-markierung')).toContainText('Tante Erna');
  // Die Rahmen liegen auf dem Foto, und meiner trägt schon meinen Namen.
  await expect(blatt.getByTestId('gesicht')).toHaveCount(2);
  await expect(blatt.getByRole('button', { name: 'Gesicht 1 von 2: Du' })).toBeVisible();
  await blatt.getByRole('button', { name: 'Markierung Tante Erna entfernen' }).click();
  await expect(blatt.getByTestId('person-markierung')).toHaveCount(0);

  // Jemand anderes erlaubt, zugeordnet zu werden: ein Vorschlag, mehr nicht.
  const zweiter = await (
    await http.post(`${API}/auth/register`, {
      data: { username: `ga${k}`, displayName: `Greta ${k}`, password: 'richtigespasswort' },
    })
  ).json();
  const zweiterKopf = { authorization: `Bearer ${zweiter.accessToken}` };
  for (const data of [{ an: true }, { durchAndere: true }]) {
    const r = await http.put(`${API}/gesichter/ich`, { headers: zweiterKopf, data });
    expect(r.ok()).toBeTruthy();
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Personen', exact: true }).click();
  await blatt.getByRole('button', { name: 'Gesicht 2 von 2', exact: true }).click();
  await expect(blatt.getByRole('button', { name: 'Das bin ich', exact: true })).toBeVisible();
  await blatt.getByLabel('Mitglied zuordnen').selectOption({ label: `Greta ${k}` });
  await expect(blatt.getByText('zugeordnet von', { exact: false })).toBeVisible();
  await expect(blatt.getByRole('button', { name: `Gesicht 2 von 2: Greta ${k}?` })).toBeVisible();
  await blatt.getByRole('button', { name: `Zuordnung Greta ${k} zurücknehmen` }).click();
  await expect(blatt.getByText('zugeordnet von', { exact: false })).toHaveCount(0);

  // In der geöffneten Sammlung: dieselbe Suche, nur hier (samt Personen).
  const zweites = await hochladen(http, kopf, 'solo.png', bild(`${k}`), 'image', 'image/png');
  await http.post(`${API}/collections/${ordner.id}/items`, {
    headers: kopf,
    data: { attachmentId: zweites },
  });
  await page.goto(`/dateien/${ordner.id}`);
  await page.getByRole('searchbox', { name: 'Datei suchen …' }).fill(name);
  await expect(bereich.getByRole('heading')).toHaveText('Weitere Treffer in dieser Sammlung');
  await expect(bereich.getByText(`👤 ${name}`)).toBeVisible();
  await expect(treffer.filter({ hasText: 'fest.png' })).toHaveCount(1);

  // „Foto von mir“ aus einer Sammlung statt neu hochgeladen.
  await page.goto('/profil/einstellungen');
  await karte.getByRole('button', { name: 'Aus einer Sammlung' }).click();
  const auswahl = page.getByRole('dialog', { name: 'Foto aus Sammlung' });
  await auswahl.getByText(`Fest ${k}`).click();
  await page.getByRole('button', { name: 'fest.png auswählen' }).click();
  await expect(karte.getByTestId('gesicht')).toHaveCount(2);
  await karte.getByRole('button', { name: 'Gesicht 1 von 2' }).click();
  await expect(karte.getByTestId('gesicht')).toHaveCount(0);

  await schalter.click();
  await page.getByRole('button', { name: 'Widerrufen und löschen' }).click();
  await expect(schalter).not.toBeChecked();
  expect((await lesen('/gesichter/ich')).vorlagen).toBe(0);
  expect((await lesen(`/dateien/${id}/personen`)).funde).toHaveLength(0);
});
