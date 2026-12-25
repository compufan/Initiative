import { expect, request, test, type Page } from '@playwright/test';
import { NEUIGKEITEN } from '../src/modules/hilfe/neuigkeiten.js';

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

  // Beim nächsten Start ist es wieder da – bis man es abwählt.
  await page.reload();
  await expect(blatt).toBeVisible({ timeout: 15_000 });
  await blatt.getByRole('switch', { name: /Nicht mehr von allein zeigen/ }).click();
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

test('Erste Schritte: „Ich auf Fotos“ fragt erst nach der Einwilligung', async ({
  page,
  baseURL,
}) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  const { token } = await konto('foto');
  // Ohne Inhaltsdienst fehlte der Schritt – hier so tun, als gäbe es ihn. Die
  // Einwilligung selbst geht an die echte API.
  let gesendet = 0;
  await page.route('**/api/v1/gesichter/ich', async (route) => {
    if (route.request().method() === 'PUT') gesendet += 1;
    const antwort = await route.fetch();
    await route.fulfill({ response: antwort, json: { ...(await antwort.json()), dienst: true } });
  });
  await anmelden(page, wurzel, token);
  await page.goto(`${wurzel}/chats`);
  const schritt = page.locator('[data-schritt="gesicht"]');
  await expect(schritt).toContainText('freiwillig', { timeout: 15_000 });

  // Lesen und ablehnen: Es bleibt aus.
  await schritt.getByRole('button', { name: 'Einwilligung lesen' }).click();
  const frage = page.getByRole('dialog', { name: /Gesichtserkennung für dein Konto/ });
  await expect(frage).toContainText('Art. 9 DSGVO');
  await frage.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(frage).toHaveCount(0);
  expect(gesendet).toBe(0);

  await schritt.getByRole('button', { name: 'Einwilligung lesen' }).click();
  await frage.getByRole('button', { name: 'Ich willige ein' }).click();
  // Danach, gesondert: dürfen andere mich zuordnen?
  const andere = page.locator('[data-schritt="gesichtAndere"]');
  await expect(andere).toContainText('freiwillig');
  await andere.getByRole('button', { name: 'Einwilligung lesen' }).click();
  const zweite = page.getByRole('dialog', { name: /Dürfen andere dich auf Fotos zuordnen/ });
  await zweite.getByRole('button', { name: 'Ich willige ein' }).click();
  await expect(andere).toHaveAttribute('data-erledigt', 'ja');
  await schritt.getByRole('button', { name: 'Foto von mir zeigen' }).click();
  expect(gesendet).toBe(2);
  await expect(page.getByTestId('ich-auf-fotos')).toBeInViewport({ timeout: 15_000 });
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

test('Was ist neu: Band über der Chatliste, Karte ganz oben in den Einstellungen', async ({
  page,
  baseURL,
}) => {
  const wurzel = baseURL ?? 'http://localhost:5173';
  const neueste = [...NEUIGKEITEN].sort((a, b) => b.nr - a.nr)[0]!;
  // Mittag am Tag des neuesten Eintrags – das Band gilt zwei Wochen, der Test
  // hängt so nicht am heutigen Datum.
  const [jahr, monat, tag] = neueste.datum.split('-').map(Number);
  const zeit = Date.UTC(jahr!, monat! - 1, tag!, 12);
  await page.clock.setFixedTime(zeit);
  const { http, token, id } = await konto('neuig');
  await page.goto(wurzel);
  await page.evaluate(
    ({ werte, kennung }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem(`initiative.ersteSchritte.${kennung}`, 'gesehen');
    },
    // Die Uhr der Seite steht womöglich vor der echten – die Sitzung muss
    // auch dann noch gelten.
    {
      werte: { accessToken: token, expiresAt: Math.max(Date.now(), zeit) + 3_600_000 },
      kennung: id,
    },
  );
  await page.reload();

  const band = page.getByRole('region', { name: 'Neu in der App' });
  await expect(band).toContainText(neueste.titel, { timeout: 15_000 });

  // Ein Tipp öffnet „Was ist neu“; gelesen, ist das Band weg – auch nach dem Neuladen.
  const blatt = page.getByRole('dialog', { name: 'Was ist neu' });
  await band.getByRole('button', { name: /Ansehen/ }).click();
  await expect(blatt).toContainText(neueste.punkte[0]!);
  const eintragWeg = page.evaluate(
    () =>
      new Promise<void>((fertig) => {
        window.addEventListener('popstate', () => fertig(), { once: true });
      }),
  );
  await blatt.getByRole('button', { name: 'Alles klar' }).click();
  await expect(blatt).toBeHidden();
  await eintragWeg;
  await expect(band).toBeHidden();
  await page.reload();
  await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 15_000 });
  await expect(band).toHaveCount(0);

  // ✕ blendet es ebenso aus.
  await page.evaluate(() => localStorage.removeItem('initiative.neuigkeiten.band'));
  await page.reload();
  await expect(band).toBeVisible({ timeout: 15_000 });
  await band.getByRole('button', { name: 'Hinweis ausblenden' }).click();
  await expect(band).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 15_000 });
  await expect(band).toHaveCount(0);

  // In den Einstellungen steht „Was ist neu“ ganz oben – unabhängig vom Band.
  await page.goto(`${wurzel}/profil/einstellungen`);
  const karte = page.locator('#neuigkeiten');
  await expect(karte).toContainText(neueste.titel, { timeout: 15_000 });
  const ersteKarte = page.locator('.page-body > section.card').first();
  await expect(ersteKarte).toHaveAttribute('id', 'neuigkeiten');
  await karte.getByRole('button', { name: 'Alle Neuigkeiten' }).click();
  await expect(blatt).toBeVisible();
  await http.dispose();
});
