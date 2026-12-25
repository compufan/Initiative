import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * Kommt beim Anruf auch TON an? Das Bild allein beweist es nicht: Die anderen
 * Anruftests waren grün, während drüben nichts zu hören war. Chromiums
 * Testmikrofon piept jede Sekunde – hier wird gemessen, ob ein laufendes,
 * nicht stummes Element diesen Ton spielt.
 */
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

async function konto(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${prefix}${Math.random().toString(36).slice(2, 9)}`,
      password: 'passwort123',
      displayName: `${prefix.toUpperCase()} Ton`,
    },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

async function chat(
  http: APIRequestContext,
  type: 'direct' | 'group',
  von: Sitzung,
  mit: Sitzung,
): Promise<string> {
  const antwort = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${von.accessToken}` },
    data: { type, memberIds: [mit.user.id], ...(type === 'group' ? { title: 'Tonprobe' } : {}) },
  });
  expect(antwort.ok(), `Chat: ${antwort.status()}`).toBeTruthy();
  return (await antwort.json()).id as string;
}

async function seite(browser: Browser, s: Sitzung, pfad: string): Promise<Page> {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  await context.addInitScript(
    ({ werte, id }) => {
      if (localStorage.getItem('initiative.tokens')) return;
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
    },
    {
      werte: {
        accessToken: s.accessToken,
        refreshToken: s.refreshToken,
        expiresAt: Date.now() + 3_600_000,
      },
      id: s.user.id,
    },
  );
  const page = await context.newPage();
  await page.goto(pfad);
  return page;
}

/** Der lauteste Ausschlag, den ein hörbares Element in gut zwei Sekunden spielt. */
async function pegel(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const hoerbar = [...document.querySelectorAll<HTMLMediaElement>('audio, video')].filter(
      (e) =>
        !e.muted &&
        !e.paused &&
        e.volume > 0 &&
        e.srcObject instanceof MediaStream &&
        e.srcObject.getAudioTracks().some((s) => s.enabled && !s.muted),
    );
    if (hoerbar.length === 0) return 0;
    const kontext = new AudioContext();
    await kontext.resume();
    const messer = hoerbar.map((e) => {
      const a = kontext.createAnalyser();
      a.fftSize = 2048;
      const toene = (e.srcObject as MediaStream).getAudioTracks();
      kontext.createMediaStreamSource(new MediaStream(toene)).connect(a);
      return a;
    });
    const puffer = new Float32Array(2048);
    let max = 0;
    const ende = performance.now() + 2300;
    while (performance.now() < ende) {
      for (const a of messer) {
        a.getFloatTimeDomainData(puffer);
        for (const w of puffer) max = Math.max(max, Math.abs(w));
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    await kontext.close();
    return max;
  });
}

async function beideHoeren(a: Page, b: Page): Promise<void> {
  await Promise.all(
    [a, b].map((p) => expect.poll(() => pegel(p), { timeout: 30_000 }).toBeGreaterThan(0.01)),
  );
}

for (const video of [true, false]) {
  test(`${video ? 'Videoanruf' : 'Sprachanruf'} zu zweit: beide hören sich`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const http = await request.newContext();
    const anna = await konto(http, 'ta');
    const bodo = await konto(http, 'tb');
    const id = await chat(http, 'direct', anna, bodo);
    const [a, b] = await Promise.all([
      seite(browser, anna, `/chats/${id}`),
      seite(browser, bodo, '/chats'),
    ]);
    await expect(b.getByRole('heading', { name: 'Chats' })).toBeVisible();
    await a.getByRole('button', { name: video ? 'Videoanruf' : 'Anrufen' }).click();
    await b.getByRole('button', { name: 'Annehmen' }).click({ timeout: 20_000 });
    await expect(a.locator('#anruf-status')).toContainText('Verbunden', { timeout: 30_000 });
    await beideHoeren(a, b);

    // Verkleinert: Der Anruf läuft hörbar weiter, die App ist bedienbar.
    await a.getByRole('button', { name: 'Zur App' }).click();
    const leiste = a.getByTestId('anruf-leiste');
    await expect(leiste).toBeVisible();
    await expect(a.getByRole('dialog')).toHaveCount(0);
    await a.getByPlaceholder('Nachricht schreiben').fill('Schreibe beim Telefonieren');
    await a.getByRole('button', { name: 'Senden' }).click();
    await expect(
      a.locator('.msg-bubble').filter({ hasText: 'Schreibe beim Telefonieren' }),
    ).toBeVisible();
    if (process.env.BILDER)
      await a.screenshot({ path: `${process.env.BILDER}/klein-${video}.png` });
    expect(await pegel(a)).toBeGreaterThan(0.01);
    await leiste.getByRole('button', { name: /Zurück zum Anruf/ }).click();
    await expect(a.locator('#anruf-status')).toContainText('Verbunden');
    if (process.env.BILDER)
      await a.screenshot({ path: `${process.env.BILDER}/gross-${video}.png` });

    await a.getByRole('button', { name: 'Zur App' }).click();
    // Das Ende steht drüben nur kurz da – beides zugleich beobachten.
    await Promise.all([
      expect(b.locator('#anruf-status')).toContainText('Anruf beendet', { timeout: 15_000 }),
      leiste.getByRole('button', { name: 'Auflegen' }).click(),
    ]);
    await expect(leiste).toHaveCount(0, { timeout: 10_000 });
  });
}

test('Gruppen-Videoanruf: beide hören sich', async ({ browser }) => {
  test.skip(process.env.E2E_LIVEKIT !== '1', 'kein livekit-server für diesen Lauf');
  test.setTimeout(90_000);
  const http = await request.newContext();
  const anna = await konto(http, 'tc');
  const bodo = await konto(http, 'td');
  const id = await chat(http, 'group', anna, bodo);
  const [a, b] = await Promise.all([
    seite(browser, anna, `/chats/${id}`),
    seite(browser, bodo, '/chats'),
  ]);
  await a.getByRole('button', { name: 'Gruppen-Videoanruf' }).click();
  await b
    .getByTestId('gruppenanruf-klingelt')
    .getByRole('button', { name: 'Annehmen' })
    .click({ timeout: 30_000 });
  await expect(a.getByTestId('gruppenanruf-status')).toContainText('2 dabei', { timeout: 30_000 });
  await beideHoeren(a, b);
});
