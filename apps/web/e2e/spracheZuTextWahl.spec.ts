import { existsSync, readFileSync } from 'node:fs';
import { expect, request, test } from '@playwright/test';

/**
 * „Als Text“ mit Modellwahl: Blatt → ein noch nicht geladenes Modell wählen
 * → laden (mit Fortschritt) → Text; danach „Nochmal mit anderem Modell“,
 * wobei der alte Text stehen bleibt, bis der neue da ist.
 *
 * Braucht dasselbe wie `spracheZuText.spec.ts`: eine API, deren
 * `SPRACHE_ZU_TEXT_QUELLE` auf einen Spiegel mit Whisper Tiny UND Base zeigt
 * (Pfade wie bei Hugging Face), und `WHISPER_E2E_TON` mit der Aufnahme.
 * Fehlt beides, überspringt sich der Test mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const TON = process.env.WHISPER_E2E_TON ?? '';
const ERWARTET = process.env.WHISPER_E2E_ERWARTET ?? 'ask not what your country';

test.use({ serviceWorkers: 'block' });

test('Sprachnachricht als Text: Modell wählen, laden, nochmal mit anderem', async ({
  page,
  baseURL,
}) => {
  test.skip(!TON || !existsSync(TON), 'WHISPER_E2E_TON fehlt (Aufnahme + Modell-Spiegel)');
  test.setTimeout(240_000);
  const http = await request.newContext();
  const suffix = Math.random().toString(36).slice(2, 8);
  const konto = async (vorne: string) => {
    const antwort = await http.post(`${API}/auth/register`, {
      data: {
        username: `${vorne}${suffix}`,
        password: 'passwort123',
        displayName: `${vorne} ${suffix}`,
      },
    });
    expect(antwort.ok(), `Registrieren ${antwort.status()}`).toBeTruthy();
    return (await antwort.json()) as { accessToken: string; user: { id: string } };
  };
  const anna = await konto('wanna');
  const bodo = await konto('wbodo');
  const kopf = (wer: { accessToken: string }) => ({ authorization: `Bearer ${wer.accessToken}` });
  const katalog = await (
    await http.get(`${API}/sprache-zu-text/katalog`, { headers: kopf(bodo) })
  ).json();
  test.skip(!katalog.an, 'API mit SPRACHE_ZU_TEXT=aus');

  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(anna),
      data: { type: 'direct', memberIds: [bodo.user.id] },
    })
  ).json();
  const daten = readFileSync(TON);
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf(anna),
      data: { kind: 'audio', mime: 'audio/ogg', size: daten.length, fileName: 'sprache.ogg' },
    })
  ).json();
  const hoch = await http.post(`${API}/media/uploads/${upload.attachmentId}/data`, {
    headers: kopf(anna),
    multipart: { file: { name: 'sprache.ogg', mimeType: 'audio/ogg', buffer: daten } },
  });
  expect(hoch.ok(), `Hochladen ${hoch.status()}`).toBeTruthy();
  await http.post(`${API}/media/uploads/${upload.attachmentId}/complete`, {
    headers: kopf(anna),
    data: { durationMs: 11_000 },
  });
  const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
    headers: kopf(anna),
    data: { type: 'audio', attachmentIds: [upload.attachmentId] },
  });
  expect(gesendet.ok(), `Senden ${gesendet.status()}`).toBeTruthy();

  const wurzel = baseURL ?? 'http://localhost:5173';
  if (process.env.WHISPER_E2E_LOG) {
    page.on('console', (m) => console.log('[konsole]', m.type(), m.text().slice(0, 300)));
    page.on('pageerror', (e) => console.log('[seitenfehler]', e.message));
    page.on(
      'response',
      (a) => a.status() >= 400 && console.log('[status]', a.status(), a.url().slice(0, 120)),
    );
    page.on('requestfailed', (a) => console.log('[fehlgeschlagen]', a.url().slice(0, 120)));
  }
  const geholt = new Set<string>();
  page.on('request', (a) => {
    const m = a.url().match(/\/sprache-zu-text\/datei\/([0-9a-f]{64})/);
    if (m) geholt.add(m[1]);
  });
  const dateienVon = (id: string): string[] =>
    katalog.pakete
      .find((p: { id: string }) => p.id === id)
      .dateien.map((d: { sha256: string }) => d.sha256);

  await page.goto(wurzel);
  await page.evaluate(
    ({ werte, id }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
    },
    {
      werte: { accessToken: bodo.accessToken, expiresAt: Date.now() + 3_600_000 },
      id: bodo.user.id,
    },
  );

  // Das Decoder-Laden von Tiny bremsen, damit Fortschritt und Abbrechen zu
  // sehen sind; beim ersten Mal reisst es nach 8 MB ab.
  const tinyDecoder = katalog.pakete
    .find((p: { id: string }) => p.id === 'whisper-tiny')
    .dateien.find((d: { typ: string }) => d.typ === 'decoder').sha256;
  const bereiche: (string | null)[] = [];
  let abgerissen = false;
  await page.route(`**/sprache-zu-text/datei/${tinyDecoder}`, async (route) => {
    bereiche.push(route.request().headers().range ?? null);
    if (abgerissen) return route.continue();
    abgerissen = true;
    const antwort = await route.fetch();
    const teil = (await antwort.body()).subarray(0, 20_000_000);
    await route.fulfill({
      status: 200,
      headers: { ...antwort.headers(), 'content-length': String(teil.length) },
      body: teil,
    });
  });

  // Base kommt mit Verzögerung – so ist das Laden im Blatt sicher zu sehen.
  const baseDecoder = katalog.pakete
    .find((p: { id: string }) => p.id === 'whisper-base')
    .dateien.find((d: { typ: string }) => d.typ === 'decoder').sha256;
  await page.route(`**/sprache-zu-text/datei/${baseDecoder}`, async (route) => {
    await new Promise((fertig) => setTimeout(fertig, 3_000));
    await route.continue();
  });

  // 1. „Als Text“ öffnet das Blatt: alle Modelle mit Größe, Zustand und
  //    Empfehlung; nichts ist geladen, vorgewählt ist die Empfehlung.
  await page.goto(`${wurzel}/chats/${chat.id}`);
  const blase = page.locator('.media-bubble-audio').last();
  await blase.getByRole('button', { name: 'Sprachnachricht als Text anzeigen' }).click();
  const blatt = page.getByRole('dialog', { name: 'Sprachnachricht als Text' });
  await expect(blatt).toBeVisible();
  const wahl = (id: string) => blatt.locator(`[data-sprachmodell-wahl="${id}"]`);
  for (const id of ['whisper-tiny', 'whisper-base', 'whisper-small', 'whisper-large-v3-turbo']) {
    await expect(wahl(id)).toContainText(/MB/);
    await expect(wahl(id)).toContainText('nicht geladen');
  }
  // Headless ohne Grafikeinheit: Small ist die Empfehlung und vorgewählt;
  // Turbo warnt, bleibt aber wählbar.
  await expect(wahl('whisper-small')).toContainText('empfohlen für dieses Gerät');
  await expect(blatt.getByRole('radio', { name: /Whisper Small/ })).toBeChecked();
  await blatt.getByRole('radio', { name: /Whisper Large v3 Turbo/ }).check();
  await expect(blatt.getByRole('note').filter({ hasText: 'sehr langsam' })).toBeVisible();
  await expect(blatt.getByRole('button', { name: 'Modell laden und umwandeln' })).toBeEnabled();

  // 2. Tiny wählen: Größe und Hinweis, dann laden – es reisst ab.
  await blatt.getByRole('radio', { name: /Whisper Tiny/ }).check();
  await expect(blatt.getByRole('note').filter({ hasText: 'sehr langsam' })).toHaveCount(0);
  await expect(blatt.getByTestId('stt-modell-fehlt')).toContainText(/Whisper Tiny \(\d+.*MB/);
  await blatt.getByLabel('Gesprochene Sprache').selectOption('auto');
  await blatt.getByRole('button', { name: 'Modell laden und umwandeln' }).click();
  await expect(blatt.getByRole('alert')).toContainText(/abgerissen|Verbindung/, {
    timeout: 60_000,
  });
  await expect(wahl('whisper-tiny')).toContainText('halb geladen');

  // 3. Weiterladen: ab der Stelle (Range), dann geht das Blatt zu und die
  //    Blase wandelt um.
  await blatt.getByRole('button', { name: 'Weiterladen und umwandeln' }).click();
  await expect(blatt).toBeHidden({ timeout: 90_000 });
  const text = blase.getByTestId('stt-text');
  await expect(text).toContainText(new RegExp(ERWARTET, 'i'), { timeout: 120_000 });
  await expect(blase.getByTestId('stt-herkunft')).toContainText('Englisch · Whisper Tiny');
  expect(bereiche[0]).toBeNull();
  expect(bereiche[1]).toMatch(/^bytes=(\d+)-$/);
  for (const sha of dateienVon('whisper-tiny')) expect(geholt.has(sha)).toBe(true);
  const ersterText = await text.innerText();

  // Gemerkt: die Wahl gilt als zuletzt benutztes Modell.
  const einstellung = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('initiative.sprache-zu-text') ?? '{}'),
  );
  expect(einstellung.paket).toBe('whisper-tiny');

  // 4. „Nochmal mit anderem Modell“: Tiny ist nicht vorgewählt (davon stammt
  //    der Text). Base laden – der alte Text bleibt stehen, bis der neue da ist.
  await blase.getByRole('button', { name: 'Nochmal mit anderem Modell' }).click();
  const nochmal = page.getByRole('dialog', { name: 'Nochmal mit anderem Modell' });
  await expect(nochmal).toBeVisible();
  await expect(nochmal.locator('[data-sprachmodell-wahl="whisper-tiny"]')).toContainText(
    'davon stammt der jetzige Text',
  );
  await expect(nochmal.getByRole('radio', { name: /Whisper Tiny/ })).not.toBeChecked();
  await expect(nochmal.locator('[data-sprachmodell-wahl="whisper-tiny"] .stt-zustand')).toHaveText(
    'geladen',
  );
  await nochmal.getByRole('radio', { name: /Whisper Base/ }).check();
  await nochmal.getByLabel('Gesprochene Sprache').selectOption('en');
  await nochmal.getByRole('button', { name: 'Modell laden und umwandeln' }).click();
  await expect(nochmal.getByTestId('stt-modell-laedt')).toBeVisible();
  // Während Base lädt und umwandelt, steht der Tiny-Text weiter da.
  await expect(text).toHaveText(ersterText);
  await expect(nochmal).toBeHidden({ timeout: 90_000 });
  await expect(blase.getByTestId('stt-herkunft')).toContainText('Englisch · Whisper Base', {
    timeout: 120_000,
  });
  await expect(text).toContainText(new RegExp(ERWARTET, 'i'));
  for (const sha of dateienVon('whisper-base')) expect(geholt.has(sha)).toBe(true);

  // 5. Das nächste Blatt schlägt das zuletzt benutzte vor (Base), Tiny bleibt
  //    „geladen“ – und die Einstellungen verwalten beide.
  await blase.getByRole('button', { name: 'Andere Sprache' }).click();
  const sprache = page.getByRole('dialog', { name: 'In anderer Sprache umwandeln' });
  await expect(sprache.getByRole('radio', { name: /Whisper Base/ })).toBeChecked();
  await expect(sprache.getByLabel('Gesprochene Sprache')).toBeFocused();
  await sprache.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(sprache).toBeHidden();
  // Das Blatt nimmt beim Schliessen seinen Verlaufseintrag zurück
  // (`dialogVerlauf.ts`) – erst danach woandershin, sonst bricht das `goto` ab.
  await page.waitForFunction(
    () => !(history.state as Record<string, unknown> | null)?.initiativeDialog,
  );

  await page.goto(`${wurzel}/profil/einstellungen#sprache-zu-text`);
  const zeile = (id: string) => page.locator(`[data-sprachmodell="${id}"]`);
  await expect(zeile('whisper-base')).toContainText('wird benutzt');
  await expect(zeile('whisper-tiny')).toContainText('auf dem Gerät');
  await zeile('whisper-tiny').getByRole('button', { name: 'Whisper Tiny entfernen' }).click();
  await expect(
    zeile('whisper-tiny').getByRole('button', { name: /Whisper Tiny herunterladen/ }),
  ).toBeVisible();
  // Base teilt sich den Wortschatz mit Tiny – es bleibt ganz.
  await expect(zeile('whisper-base')).toContainText('wird benutzt');
});
