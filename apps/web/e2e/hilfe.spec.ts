import { expect, request, test, type Page } from '@playwright/test';

/**
 * Hilfe: „Fehler melden“ mit Bildschirmfoto bis in die Verwaltung, und
 * „Erste Schritte“ für ein neues Konto.
 *
 * Der Admin-Teil braucht eine API mit `ADMIN_PASSWORD` (wie
 * `adminUebersicht.spec.ts`; Passwort in `E2E_ADMIN_PASSWORT`, Vorgabe
 * `admin-passwort-e2e`). Ohne überspringt er sich mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';

/** 1×1-PNG, als „Bildschirmfoto“ gut genug. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function konto(vorsilbe: string) {
  const http = await request.newContext();
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${vorsilbe}${suffix}`,
      password: 'passwort123',
      displayName: `${vorsilbe} ${suffix}`,
    },
  });
  expect(antwort.ok(), `Registrieren: ${antwort.status()}`).toBeTruthy();
  const sitzung = await antwort.json();
  return {
    http,
    token: sitzung.accessToken as string,
    id: sitzung.user.id as string,
    name: `${vorsilbe} ${suffix}`,
  };
}

/**
 * Anmelden über den Speicher. `ohneErsteSchritte`: Das Blatt gilt auf diesem
 * Gerät schon als gesehen – sonst läge es über allem, was der Test anfasst.
 */
async function anmelden(page: Page, wurzel: string, token: string, ohneErsteSchritte?: string) {
  await page.goto(wurzel);
  await page.evaluate(
    ({ werte, id }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      if (id) localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
    },
    { werte: { accessToken: token, expiresAt: Date.now() + 3_600_000 }, id: ohneErsteSchritte },
  );
}

test('Erste Schritte: geht für ein neues Konto auf, hakt ab und lässt sich wieder öffnen', async ({
  page,
  baseURL,
}) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  const { http, token, name } = await konto('neu');
  await anmelden(page, wurzel, token);
  const blatt = page.getByRole('dialog', { name: 'Erste Schritte' });

  // Wer mitten in etwas ist – hier: im Profil, etwa um sich abzumelden –,
  // bekommt das Blatt nicht darüber. Es ginge im selben Zug auf, in dem das
  // Profil den Namen zeigt.
  await page.goto(`${wurzel}/profil`);
  await expect(page.locator('.prf-name')).toHaveText(name, { timeout: 15_000 });
  await expect(blatt).toHaveCount(0);

  // Auf der Chatliste geht es auf.
  await page.getByRole('link', { name: /Chats/ }).click();
  await expect(blatt).toBeVisible({ timeout: 15_000 });
  // Ohne Profilbild und Adresse: offen; im Browser-Tab nicht installiert.
  await expect(blatt.locator('[data-schritt="profilbild"]')).toHaveAttribute(
    'data-erledigt',
    'nein',
  );
  await expect(blatt.locator('[data-schritt="email"]')).toHaveAttribute('data-erledigt', 'nein');
  await expect(blatt.locator('[data-schritt="installieren"]')).toHaveAttribute(
    'data-erledigt',
    'nein',
  );
  await expect(blatt).toContainText('von 4 wichtigen Schritten erledigt');

  // Spitzname über die API setzen → „Erneut prüfen“ hakt ihn ab.
  const kopf = { authorization: `Bearer ${token}` };
  const gesetzt = await http.patch(`${API}/users/me`, {
    headers: kopf,
    data: { spitzname: 'Testi' },
  });
  if (gesetzt.ok()) {
    await page.reload();
    await expect(blatt).toBeVisible({ timeout: 15_000 });
    await expect(blatt.locator('[data-schritt="spitzname"]')).toHaveAttribute(
      'data-erledigt',
      'ja',
    );
  }

  // Beim Schliessen nimmt das Blatt seinen Verlaufseintrag zurück
  // (`lib/dialogVerlauf.ts`, aufgeschoben). Erst danach neu laden – kommt das
  // Zurück erst während des Neuladens an, bricht es dieses ab.
  const eintragWeg = page.evaluate(
    () =>
      new Promise<void>((fertig) => {
        window.addEventListener('popstate', () => fertig(), { once: true });
      }),
  );
  await blatt.getByRole('button', { name: 'Später weitermachen' }).click();
  await expect(blatt).toBeHidden();
  await eintragWeg;

  // Beim nächsten Start nicht mehr von allein …
  await page.reload();
  await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog', { name: 'Erste Schritte' })).toHaveCount(0);

  // … aber aus den Einstellungen.
  await page.goto(`${wurzel}/profil/einstellungen#hilfe`);
  await page.getByRole('button', { name: /Erste Schritte/ }).click();
  await expect(page.getByRole('dialog', { name: 'Erste Schritte' })).toBeVisible();
  await http.dispose();
});

test('Fehler melden: mit Bildschirmfoto senden, der Admin sieht und erledigt es', async ({
  page,
  browser,
  baseURL,
}) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  const melder = await konto('melder');
  const admin = await konto('admin');
  const adminKopf = { authorization: `Bearer ${admin.token}` };

  const stand = await (await admin.http.get(`${API}/admin/status`, { headers: adminKopf })).json();
  test.skip(!stand.available, 'API ohne ADMIN_PASSWORD – siehe Kopf dieser Datei');
  const auf = await admin.http.post(`${API}/admin/unlock`, {
    headers: adminKopf,
    data: { password: PASSWORT },
  });
  expect(auf.ok(), `Aufschliessen: ${auf.status()}`).toBeTruthy();

  // Ein Browserfehler, der im Protokoll landen soll – mit Token in der Adresse.
  await anmelden(page, wurzel, melder.token, melder.id);
  await page.goto(`${wurzel}/profil/einstellungen`);
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('Testfehler bei https://x.example/a?token=geheim');
    });
  });
  await page
    .locator('#hilfe')
    .getByRole('button', { name: /Fehler melden/ })
    .click();
  const blatt = page.getByRole('dialog', { name: 'Fehler melden' });
  await expect(blatt).toBeVisible();
  await blatt.getByLabel('Beschreibung').fill('Der Knopf „Speichern“ reagiert nicht.');
  await blatt.getByTestId('fehler-foto').setInputFiles({
    name: 'bildschirmfoto.png',
    mimeType: 'image/png',
    buffer: PNG,
  });
  await expect(blatt.getByAltText('Ausgewähltes Bildschirmfoto')).toBeVisible();

  // Was mitgeht, ist vor dem Senden zu sehen – ohne das Token.
  const daten = blatt.getByTestId('fehler-diagnose');
  await daten.locator('summary').click();
  await expect(daten).toContainText('App-Stand');
  await expect(daten).toContainText('Mitteilungen');
  await expect(daten).toContainText('/profil/einstellungen');
  await expect(daten).toContainText('Testfehler bei https://x.example/a');
  await expect(daten).not.toContainText('geheim');

  await blatt.getByRole('button', { name: 'Meldung senden' }).click();
  await expect(blatt).toBeHidden({ timeout: 15_000 });

  // Die eigene Meldung ist unter „Meine Fehlermeldungen“.
  await page.locator('#hilfe').getByRole('button', { name: 'Meine Fehlermeldungen' }).click();
  const meine = page.getByRole('dialog', { name: 'Meine Fehlermeldungen' });
  await expect(meine).toContainText('reagiert nicht');
  await expect(meine).toContainText('Offen');

  // Der Admin sieht sie in der Verwaltung, samt Foto, und erledigt sie.
  const adminSeite = await browser.newPage();
  await anmelden(adminSeite, wurzel, admin.token, admin.id);
  await adminSeite.goto(`${wurzel}/verwaltung#fehlermeldungen`);
  const karte = adminSeite.locator('#fehlermeldungen');
  await expect(karte.getByRole('heading', { name: 'Fehlermeldungen' })).toBeVisible({
    timeout: 15_000,
  });
  const zeile = karte.getByTestId('fehlermeldung').filter({ hasText: 'reagiert nicht' });
  await expect(zeile).toContainText(melder.name);
  await zeile.getByRole('button', { name: /Bildschirmfoto ansehen/ }).click();
  await expect(zeile.getByAltText('Bildschirmfoto zur Meldung')).toBeVisible();
  await zeile.getByLabel('Antwort an den Meldenden').fill('Danke, ist behoben.');
  await zeile.getByRole('button', { name: 'Antwort speichern' }).click();
  await expect(adminSeite.getByText(/Antwort gespeichert/)).toBeVisible();
  await zeile.getByRole('button', { name: /Erledigt/ }).click();
  // Im Filter „Offen“ verschwindet sie.
  await expect(
    karte.getByTestId('fehlermeldung').filter({ hasText: 'reagiert nicht' }),
  ).toHaveCount(0);

  // Der Meldende sieht Antwort und Stand.
  await page.reload();
  await page.locator('#hilfe').getByRole('button', { name: 'Meine Fehlermeldungen' }).click();
  await expect(page.getByRole('dialog', { name: 'Meine Fehlermeldungen' })).toContainText(
    'Danke, ist behoben.',
  );
  await expect(page.getByRole('dialog', { name: 'Meine Fehlermeldungen' })).toContainText(
    'Erledigt',
  );

  // Ein Nicht-Admin kommt nicht an die Liste.
  const fremd = await melder.http.get(`${API}/admin/fehlermeldungen`, {
    headers: { authorization: `Bearer ${melder.token}` },
  });
  expect(fremd.status()).toBe(403);
  await adminSeite.close();
  await melder.http.dispose();
  await admin.http.dispose();
});
