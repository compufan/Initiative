import { expect, request, test, type Browser, type Page } from '@playwright/test';
import { chatAnlegen, geraet, konto, type Sitzung } from './hilfen/anruf.js';

/**
 * Rauschfilter im Anruf: Rauschen kommt drüben kaum an, ausgeschaltet ganz –
 * und umgeschaltet wird mitten im Gespräch.
 */

function seite(browser: Browser, s: Sitzung, pfad: string): Promise<Page> {
  return geraet(browser, s, pfad, undefined, async (context) => {
    // Ein Mikrofon, das nur brummt wie ein Lüfter.
    await context.addInitScript(() => {
      const echt = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (wunsch) => {
        if (!wunsch?.audio) return echt(wunsch);
        const kontext = new AudioContext({ sampleRate: 48_000 });
        await kontext.resume();
        const puffer = kontext.createBuffer(1, 48_000 * 2, 48_000);
        const werte = puffer.getChannelData(0);
        let tief = 0;
        for (let i = 0; i < werte.length; i += 1) {
          tief = 0.98 * tief + 0.02 * (Math.random() * 2 - 1);
          werte[i] = tief;
        }
        const quelle = kontext.createBufferSource();
        quelle.buffer = puffer;
        quelle.loop = true;
        const ziel = kontext.createMediaStreamDestination();
        quelle.connect(ziel);
        quelle.start();
        return ziel.stream;
      };
    });
  });
}

/** Mittlere Lautstärke dessen, was hier vom anderen ankommt. */
async function lautstaerke(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const strom = [...document.querySelectorAll<HTMLMediaElement>('audio, video')]
      .filter((e) => !e.muted && e.srcObject instanceof MediaStream)
      .map((e) => e.srcObject as MediaStream)
      .find((s) => s.getAudioTracks().length > 0);
    if (!strom) return -1;
    const kontext = new AudioContext();
    await kontext.resume();
    const messer = kontext.createAnalyser();
    messer.fftSize = 2048;
    kontext.createMediaStreamSource(new MediaStream(strom.getAudioTracks())).connect(messer);
    const puffer = new Float32Array(2048);
    let summe = 0;
    let n = 0;
    const ende = performance.now() + 1500;
    while (performance.now() < ende) {
      messer.getFloatTimeDomainData(puffer);
      for (const w of puffer) summe += w * w;
      n += puffer.length;
      await new Promise((r) => setTimeout(r, 40));
    }
    await kontext.close();
    return Math.sqrt(summe / n);
  });
}

async function pruefen(a: Page, b: Page): Promise<void> {
  const knopf = a.getByRole('button', { name: 'Rauschfilter' });
  await expect(knopf).toHaveAttribute('aria-pressed', 'true');
  // RNNoise braucht einen Moment, bis es das Rauschen kennt.
  await expect.poll(() => lautstaerke(b), { timeout: 20_000 }).toBeLessThan(0.01);

  await knopf.click();
  await expect(knopf).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => lautstaerke(b), { timeout: 20_000 }).toBeGreaterThan(0.02);
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/rausch.png` });

  await knopf.click();
  await expect.poll(() => lautstaerke(b), { timeout: 20_000 }).toBeLessThan(0.01);

  // Stumm bleibt stumm, auch wenn dabei umgeschaltet wird.
  await a.getByRole('button', { name: 'Stumm' }).click();
  await knopf.click();
  await expect(knopf).toHaveAttribute('aria-pressed', 'false');
  await b.waitForTimeout(1000);
  expect(await lautstaerke(b)).toBeLessThan(0.001);
  await a.getByRole('button', { name: 'Stumm' }).click();
  await expect.poll(() => lautstaerke(b), { timeout: 20_000 }).toBeGreaterThan(0.02);
}

test('Anruf zu zweit: der Rauschfilter wirkt und lässt sich umschalten', async ({ browser }) => {
  test.setTimeout(120_000);
  const http = await request.newContext();
  const [anna, bodo] = [await konto(http, 'ra'), await konto(http, 'rb')];
  const id = await chatAnlegen(http, anna, [bodo]);
  const [a, b] = [await seite(browser, anna, `/chats/${id}`), await seite(browser, bodo, '/chats')];
  await expect(b.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await a.getByRole('button', { name: 'Anrufen' }).click();
  await b.getByRole('button', { name: 'Annehmen' }).click({ timeout: 20_000 });
  await expect(a.locator('#anruf-status')).toContainText('Verbunden', { timeout: 30_000 });
  await pruefen(a, b);
});

test('Gruppenanruf: der Rauschfilter wirkt und lässt sich umschalten', async ({ browser }) => {
  test.skip(process.env.E2E_LIVEKIT !== '1', 'kein livekit-server für diesen Lauf');
  test.setTimeout(120_000);
  const http = await request.newContext();
  const [anna, bodo] = [await konto(http, 'rc'), await konto(http, 'rd')];
  const id = await chatAnlegen(http, anna, [bodo], 'Rauschprobe');
  const [a, b] = [await seite(browser, anna, `/chats/${id}`), await seite(browser, bodo, '/chats')];
  await a.getByRole('button', { name: 'Gruppen-Videoanruf' }).click();
  await b
    .getByTestId('gruppenanruf-klingelt')
    .getByRole('button', { name: 'Annehmen' })
    .click({ timeout: 30_000 });
  await expect(a.getByTestId('gruppenanruf-status')).toContainText('2 dabei', { timeout: 30_000 });
  await pruefen(a, b);
});
