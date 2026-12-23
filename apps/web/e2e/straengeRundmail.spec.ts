import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * Antwortstränge und Rundmail.
 *
 * - Unter der Wurzel steht „💬 1 Antwort · zuletzt …“; die Antwort selbst
 *   steht nicht im Verlauf. Ein Tipp öffnet den Strang, die Antwort aus dem
 *   Blatt landet dort – nicht im Verlauf, mit Strang-Kennung beim Server.
 * - „Im Strang antworten“ im Nachrichtenmenü öffnet einen neuen Strang.
 * - Rundmail (⋮ → „Rundmail an alle“): Vorschau mit Zahl der Empfänger,
 *   Senden, danach im Protokoll (MAIL_MODUS=senke).
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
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
  expect(antwort.ok()).toBeTruthy();
  return antwort.json();
}

async function seiteFuer(browser: Browser, sitzung: Sitzung, wurzel: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(wurzel);
  await page.evaluate(
    ({ werte, id }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
    },
    {
      werte: {
        accessToken: sitzung.accessToken,
        refreshToken: sitzung.refreshToken,
        expiresAt: Date.now() + 3_600_000,
      },
      id: sitzung.user.id,
    },
  );
  await page.goto(wurzel);
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 15_000 });
  return page;
}

const als = (s: Sitzung) => ({ authorization: `Bearer ${s.accessToken}` });

test('Strang öffnen, im Strang antworten – nichts davon im Verlauf', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: als(anna),
      data: { type: 'group', title: `Grillfest ${Date.now()}`, memberIds: [ben.user.id] },
    })
  ).json();
  const wurzelNachricht = await (
    await http.post(`${API}/conversations/${gruppe.id}/messages`, {
      headers: als(anna),
      data: { type: 'text', body: 'Wer bringt was mit?' },
    })
  ).json();
  await http.post(`${API}/conversations/${gruppe.id}/messages`, {
    headers: als(anna),
    data: { type: 'text', body: 'Zweites Thema: Termin' },
  });
  const bens = await http.post(`${API}/conversations/${gruppe.id}/messages`, {
    headers: als(ben),
    data: { type: 'text', body: 'Ich bringe Würstchen', strangId: wurzelNachricht.id },
  });
  expect(bens.status()).toBe(201);

  const wurzel = baseURL ?? 'http://localhost:5173';
  const page = await seiteFuer(browser, anna, wurzel);
  await page.goto(`${wurzel}/chats/${gruppe.id}`);
  await expect(page.getByText('Wer bringt was mit?')).toBeVisible({ timeout: 15_000 });
  // Die Antwort steht nicht im Verlauf – nur die Zusammenfassung an der Wurzel.
  await expect(page.getByText('Ich bringe Würstchen')).toHaveCount(0);
  const knopf = page.getByTestId('strang-oeffnen');
  await expect(knopf).toContainText(/1 Antwort · zuletzt \d\d:\d\d/);
  // Anna hat die Wurzel geschrieben, sie folgt also: eine ungelesene Antwort.
  await expect(knopf).toHaveAccessibleName(/1 ungelesen/);

  await knopf.click();
  const strang = page.getByRole('dialog', { name: 'Strang' });
  await expect(strang.getByText('Ich bringe Würstchen')).toBeVisible();
  await expect(strang.getByText('Wer bringt was mit?')).toBeVisible();
  await expect(strang.getByRole('button', { name: '🔕 Nicht mehr folgen' })).toBeVisible();

  // Antworten aus dem Blatt: steht im Strang, nicht im Verlauf.
  await strang.getByRole('combobox', { name: 'Nachricht schreiben' }).fill('Ich bringe Salat');
  await strang.getByRole('button', { name: 'Senden' }).click();
  await expect(strang.getByText('Ich bringe Salat')).toBeVisible();
  await expect(strang.getByText('2 Antworten')).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(strang).toHaveCount(0);
  await expect(page.getByText('Ich bringe Salat')).toHaveCount(0);
  await expect(knopf).toContainText('2 Antworten', { timeout: 15_000 });
  await expect(knopf).not.toHaveAccessibleName(/ungelesen/);

  const seite = await (
    await http.get(`${API}/messages/${wurzelNachricht.id}/strang`, { headers: als(ben) })
  ).json();
  const salat = seite.items.find((m: { body: string }) => m.body === 'Ich bringe Salat');
  expect(salat).toMatchObject({ strangId: wurzelNachricht.id, nurImStrang: true });
  const verlauf = await (
    await http.get(`${API}/conversations/${gruppe.id}/messages`, { headers: als(ben) })
  ).json();
  expect(verlauf.items.map((m: { body: string }) => m.body)).not.toContain('Ich bringe Salat');

  // „Im Strang antworten“ im Menü: ein neuer Strang unter der zweiten Nachricht,
  // mit „Auch im Chat senden“ zusätzlich im Verlauf.
  const zweite = page.locator('.msg-row', { hasText: 'Zweites Thema: Termin' });
  await zweite.hover();
  await zweite.getByRole('button', { name: 'Nachrichtenoptionen' }).click();
  await page.getByRole('button', { name: 'Im Strang antworten' }).click();
  await expect(strang.getByText('Noch keine Antworten')).toBeVisible();
  await strang.getByLabel('Auch im Chat senden').check();
  await strang.getByRole('combobox', { name: 'Nachricht schreiben' }).fill('Samstag passt');
  await strang.getByRole('button', { name: 'Senden' }).click();
  await expect(strang.getByText('Samstag passt')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.msg-body').getByText('Samstag passt')).toBeVisible();
  await expect(page.getByRole('button', { name: '↳ Antwort im Strang' })).toBeVisible();
  await http.dispose();
});

test('Rundmail: Vorschau mit Empfängern, senden, Protokoll', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: als(anna),
      data: { type: 'group', title: `Kegelclub ${Date.now()}`, memberIds: [ben.user.id] },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const page = await seiteFuer(browser, anna, wurzel);
  await page.goto(`${wurzel}/chats/${gruppe.id}`);
  await page.getByRole('button', { name: 'Chat-Menü' }).click();
  await page.getByRole('button', { name: 'Rundmail an alle' }).click();
  const blatt = page.getByRole('dialog', { name: 'Rundmail an alle' });
  // Ben hat keine bestätigte Adresse: niemand bekäme sie.
  await expect(blatt.getByText(/an 0 Mitglieder/)).toBeVisible({ timeout: 15_000 });
  await expect(blatt.getByText('Heute noch 3 von 3 Rundmails.')).toBeVisible();

  await blatt.getByLabel('Betreff').fill('Jahreshauptversammlung');
  await blatt.getByLabel('Text').fill('Am 3. März um 19 Uhr\nim Vereinsheim.');
  await blatt.getByLabel('Auch angeheftet im Chat zeigen').check();
  await blatt.getByRole('button', { name: 'Vorschau' }).click();
  const vorschau = blatt.getByTestId('rundmail-vorschau');
  await expect(vorschau.getByText('📣 Jahreshauptversammlung')).toBeVisible();
  await expect(vorschau.getByText(/im Vereinsheim\./)).toBeVisible();
  await expect(vorschau.getByText(/rundmail\/abbestellen/)).toBeVisible();
  // Ohne Empfänger geht nichts hinaus.
  await expect(vorschau.getByRole('button', { name: 'Jetzt senden' })).toBeDisabled();
  await vorschau.getByRole('button', { name: 'Zurück' }).click();
  await expect(blatt.getByLabel('Betreff')).toHaveValue('Jahreshauptversammlung');
  await page.keyboard.press('Escape');

  // Mitglieder ohne Rechte sehen weder Übersicht noch Protokoll.
  const verboten = await http.get(`${API}/conversations/${gruppe.id}/rundmails`, {
    headers: als(ben),
  });
  expect(verboten.status()).toBe(403);

  // Gesendet (auch ohne Empfänger mit „angeheftet“) steht sie im Protokoll.
  const gesendet = await http.post(`${API}/conversations/${gruppe.id}/rundmails`, {
    headers: als(anna),
    data: { betreff: 'Kurz notiert', text: 'Bitte Beitrag zahlen', alsNachricht: true },
  });
  expect(gesendet.status()).toBe(201);
  await page.getByRole('button', { name: 'Chat-Menü' }).click();
  await page.getByRole('button', { name: 'Rundmail an alle' }).click();
  await expect(blatt.getByText('Zuletzt verschickt')).toBeVisible({ timeout: 15_000 });
  await expect(blatt.getByText('Kurz notiert')).toBeVisible();
  await expect(blatt.getByText('Heute noch 2 von 3 Rundmails.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.msg-body').getByText('Bitte Beitrag zahlen')).toBeVisible();
  await http.dispose();
});
