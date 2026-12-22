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
 * Geprüft: erst fragen (Name + Grösse), dann laden; Text erscheint; nichts
 * davon geht an den Server; nach dem Neuladen ist der Text noch da;
 * Einstellungen zeigen das Modell und können es entfernen.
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
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: bodo.accessToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(`${wurzel}/chats/${chat.id}`);
  const blase = page.locator('.media-bubble-audio').last();
  await blase.getByRole('button', { name: 'Sprachnachricht als Text anzeigen' }).click();

  // Erst fragen: Name und Grösse, noch nichts geladen.
  const wahl = blase.getByTestId('stt-wahl');
  await expect(wahl).toContainText('Whisper Tiny');
  await expect(wahl).toContainText(/MB/);
  await expect(wahl.getByLabel('Gesprochene Sprache')).toHaveValue('de');
  expect(modellAnfragen).toBe(0);
  await wahl.getByLabel('Gesprochene Sprache').selectOption('auto');
  await wahl.getByRole('button', { name: 'Modell laden und umwandeln' }).click();

  const text = blase.getByTestId('stt-text');
  await expect(text).toContainText(new RegExp(ERWARTET, 'i'), { timeout: 150_000 });
  await expect(blase.getByText(/Auf diesem Gerät erkannt · Englisch/)).toBeVisible();
  expect(modellAnfragen).toBe(3);

  // Gemerkt auf dem Gerät: nach dem Neuladen sofort da, ohne neu zu laden.
  await page.reload();
  await expect(page.locator('.media-bubble-audio').last().getByTestId('stt-text')).toContainText(
    new RegExp(ERWARTET, 'i'),
  );
  expect(modellAnfragen).toBe(3);
  expect(fremd).toEqual([]);
  expect(geschrieben.filter((rumpf) => /country/i.test(rumpf))).toEqual([]);

  // Einstellungen: das Modell ist da und wird benutzt; entfernen geht.
  await page.goto(`${wurzel}/profil/einstellungen#sprache-zu-text`);
  const tiny = page.locator('[data-sprachmodell="whisper-tiny"]');
  await expect(tiny).toContainText('wird benutzt');
  await page.getByRole('switch', { name: /automatisch umwandeln/ }).click();
  await expect(page.getByRole('switch', { name: /automatisch umwandeln/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await tiny.getByRole('button', { name: 'Whisper Tiny entfernen' }).click();
  await expect(tiny.getByRole('button', { name: /Whisper Tiny herunterladen/ })).toBeVisible();
  await expect(page.getByRole('switch', { name: /automatisch umwandeln/ })).toBeDisabled();
});
