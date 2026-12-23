import { existsSync, readFileSync } from 'node:fs';
import { expect, request, test } from '@playwright/test';

/**
 * Sprachnachricht → Text, mit dem echten Whisper Tiny im Browser.
 *
 * Braucht zwei Dinge, die nicht im Repo liegen (das Modell sind 40 MB):
 * - eine API, deren `SPRACHE_ZU_TEXT_QUELLE` auf einen Spiegel mit den
 *   Dateien des Katalogs zeigt (Pfade wie bei Hugging Face), und
 * - `WHISPER_E2E_TON`: eine Sprachnachricht (OGG/Opus) mit den Worten aus
 *   `WHISPER_E2E_ERWARTET` (Vorgabe: „ask not what your country“, die
 *   Aufnahme `tests/jfk.flac` aus github.com/openai/whisper, MIT).
 * Fehlt beides, überspringt sich der Test mit Grund.
 *
 * Geprüft: Einstellungen zeigen alle Modelle mit Grösse, Tempo und der
 * Empfehlung für dieses Gerät; ein abgerissenes Herunterladen macht mit
 * „Weiterladen“ an derselben Stelle weiter (`Range`); die Blase wandelt bei
 * der Vorgabe „Deutsch“ eine englische Nachricht richtig um, wenn im Blatt
 * „Automatisch erkennen“ gewählt ist (die Sprache wird erkannt und für den
 * Absender gemerkt); nichts davon geht an den Server; nach dem Neuladen ist
 * der Text noch da; entfernen geht.
 *
 * Warum die Sprache im Blatt gewählt wird: Ohne Wahl gilt die Vorgabe mit
 * Horchen – gewechselt wird erst ab 0,9 Sicherheit (`SICHER_GENUG`). Tiny ist
 * sich bei dieser Aufnahme nur zu 0,84 sicher, dass es Englisch ist, und
 * bleibt daher bei Deutsch. Das war schon vor dem Wahlblatt so.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const TON = process.env.WHISPER_E2E_TON ?? '';
const ERWARTET = process.env.WHISPER_E2E_ERWARTET ?? 'ask not what your country';

test.use({ serviceWorkers: 'block' });

test('Sprachnachricht auf dem Gerät als Text', async ({ page, baseURL }) => {
  test.skip(!TON || !existsSync(TON), 'WHISPER_E2E_TON fehlt (Aufnahme + Modell-Spiegel)');
  test.setTimeout(180_000);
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
  const anna = await konto('sanna');
  const bodo = await konto('sbodo');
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

  // Was der Browser hinausschickt: keine fremde Adresse, kein Text.
  const wurzel = baseURL ?? 'http://localhost:5173';
  const fremd: string[] = [];
  const geschrieben: string[] = [];
  page.on('request', (anfrage) => {
    const u = anfrage.url();
    if (!u.startsWith(wurzel) && !u.startsWith(API_URL) && !/^(data|blob):/.test(u)) fremd.push(u);
    if (anfrage.method() !== 'GET') geschrieben.push(anfrage.postData() ?? '');
  });
  if (process.env.WHISPER_E2E_LOG) {
    page.on('console', (m) => console.log('[konsole]', m.type(), m.text().slice(0, 300)));
    page.on('pageerror', (e) => console.log('[seitenfehler]', e.message));
    page.on('crash', () => console.log('[absturz]'));
    page.on('requestfailed', (a) => console.log('[fehlgeschlagen]', a.url().slice(0, 120)));
    page.on('framenavigated', (f) => f === page.mainFrame() && console.log('[navigiert]', f.url()));
    page.on(
      'response',
      (a) => a.status() >= 400 && console.log('[status]', a.status(), a.url().slice(0, 120)),
    );
  }
  let modellAnfragen = 0;
  page.on('request', (a) => {
    if (a.url().includes('/sprache-zu-text/datei/')) modellAnfragen++;
  });

  await page.goto(wurzel);
  await page.evaluate(
    ({ werte, id }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      // „Erste Schritte“ gilt als gesehen – hier geht es um Sprachnachrichten.
      localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
    },
    {
      werte: { accessToken: bodo.accessToken, expiresAt: Date.now() + 3_600_000 },
      id: bodo.user.id,
    },
  );

  // Einstellungen: alle Modelle mit Grösse und Tempo; ohne Grafikeinheit
  // (Headless-Browser) ist Small die Empfehlung.
  await page.goto(`${wurzel}/profil/einstellungen#sprache-zu-text`);
  const zeile = (id: string) => page.locator(`[data-sprachmodell="${id}"]`);
  for (const id of ['whisper-tiny', 'whisper-base', 'whisper-small', 'whisper-large-v3-turbo']) {
    await expect(zeile(id)).toContainText(/MB/);
  }
  await expect(zeile('whisper-small').getByTestId('stt-empfohlen')).toBeVisible();
  await expect(zeile('whisper-large-v3-turbo')).toContainText(/Grafikeinheit/);

  // Tiny laden – die erste Antwort für den Decoder reisst nach 20 MB ab.
  const tiny = zeile('whisper-tiny');
  const bereiche: (string | null)[] = [];
  let abgerissen = false;
  await page.route('**/sprache-zu-text/datei/**', async (route) => {
    const decoder = katalog.pakete
      .find((p: { id: string }) => p.id === 'whisper-tiny')
      .dateien.find((d: { typ: string }) => d.typ === 'decoder');
    if (!route.request().url().endsWith(decoder.sha256)) return route.continue();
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
  await tiny.getByRole('button', { name: /Whisper Tiny herunterladen/ }).click();
  await expect(tiny).toContainText('halb geladen', { timeout: 60_000 });
  await tiny.getByRole('button', { name: /Whisper Tiny weiterladen/ }).click();
  await expect(tiny).toContainText('wird benutzt', { timeout: 60_000 });
  expect(bereiche[0]).toBeNull();
  expect(bereiche[1]).toMatch(/^bytes=(\d+)-$/);
  expect(Number(bereiche[1]!.match(/\d+/)![0])).toBeGreaterThanOrEqual(16 * 1024 * 1024);
  const nachLaden = modellAnfragen;

  // Die Blase: Vorgabe Deutsch, die Nachricht ist Englisch – im Blatt
  // „Automatisch erkennen“ gewählt, also erkannt.
  await page.goto(`${wurzel}/chats/${chat.id}`);
  const blase = page.locator('.media-bubble-audio').last();
  await blase.getByRole('button', { name: 'Sprachnachricht als Text anzeigen' }).click();
  // Das Blatt schlägt das geladene Modell vor; ohne Wahl gälte „Deutsch (wie
  // eingestellt)“.
  const blatt = page.getByRole('dialog', { name: 'Sprachnachricht als Text' });
  await expect(blatt.getByRole('radio', { name: /Whisper Tiny/ })).toBeChecked();
  const sprache = blatt.getByLabel('Gesprochene Sprache');
  await expect(sprache).toHaveValue('');
  await expect(sprache.locator('option:checked')).toHaveText('Deutsch (wie eingestellt)');
  await sprache.selectOption('auto');
  await blatt.getByRole('button', { name: 'Umwandeln' }).click();
  const text = blase.getByTestId('stt-text');
  await expect(text).toContainText(new RegExp(ERWARTET, 'i'), { timeout: 150_000 });
  await expect(blase.getByText(/Auf diesem Gerät erkannt · Englisch/)).toBeVisible();
  expect(modellAnfragen).toBe(nachLaden);
  const gemerkt = await page.evaluate(() => localStorage.getItem('initiative.stt-absender'));
  expect(JSON.parse(gemerkt ?? '{}')[anna.user.id]).toBe('en');

  // Gemerkt auf dem Gerät: nach dem Neuladen sofort da, ohne neu zu laden.
  await page.reload();
  await expect(page.locator('.media-bubble-audio').last().getByTestId('stt-text')).toContainText(
    new RegExp(ERWARTET, 'i'),
  );
  expect(modellAnfragen).toBe(nachLaden);
  expect(fremd).toEqual([]);
  expect(geschrieben.filter((rumpf) => new RegExp(ERWARTET, 'i').test(rumpf))).toEqual([]);

  // Einstellungen: entfernen geht.
  await page.goto(`${wurzel}/profil/einstellungen#sprache-zu-text`);
  await expect(tiny).toContainText('wird benutzt');
  await tiny.getByRole('button', { name: 'Whisper Tiny entfernen' }).click();
  await expect(tiny.getByRole('button', { name: /Whisper Tiny herunterladen/ })).toBeVisible();
  await expect(page.getByRole('switch', { name: /automatisch umwandeln/ })).toBeDisabled();
});
