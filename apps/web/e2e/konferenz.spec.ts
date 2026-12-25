import { expect, request, test, type Browser, type Page } from '@playwright/test';
import { chatAnlegen, geraet, konto, type Sitzung } from './hilfen/anruf.js';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Konferenz: Aus einem Anruf zu zweit wird einer zu dritt. Das Gegenüber
 * zieht von selbst mit um, stumm bleibt stumm, die Dazugeholte kommt nur in
 * den Anruf – und wer auflegt, geht allein.
 *
 * Braucht einen `livekit-server` (`E2E_LIVEKIT=1`, wie `gruppenanruf.spec.ts`).
 */
const MIT_LIVEKIT = process.env.E2E_LIVEKIT === '1';
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;
const HANDY = { width: 360, height: 640 };

test.skip(!MIT_LIVEKIT, 'kein livekit-server für diesen Lauf (E2E_LIVEKIT=1 setzen)');

/** Der lauteste Ausschlag, den ein hörbares Element in gut zwei Sekunden spielt. */
async function pegel(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const hoerbar = [...document.querySelectorAll<HTMLMediaElement>('audio, video')].filter(
      (el) => !el.paused && !el.muted && el.srcObject instanceof MediaStream,
    );
    const kontext = new AudioContext();
    await kontext.resume();
    let max = 0;
    const messer = hoerbar.flatMap((el) => {
      const strom = el.srcObject as MediaStream;
      if (strom.getAudioTracks().length === 0) return [];
      const analyse = kontext.createAnalyser();
      kontext.createMediaStreamSource(strom).connect(analyse);
      return [analyse];
    });
    const daten = new Float32Array(2048);
    for (let i = 0; i < 45; i += 1) {
      for (const m of messer) {
        m.getFloatTimeDomainData(daten);
        for (const w of daten) max = Math.max(max, Math.abs(w));
      }
      await new Promise((weiter) => setTimeout(weiter, 50));
    }
    await kontext.close();
    return max;
  });
}

async function anrufenUndAnnehmen(a: Page, b: Page): Promise<void> {
  await a.getByRole('button', { name: 'Anrufen', exact: true }).click();
  await b.getByRole('button', { name: 'Annehmen' }).click({ timeout: 20_000 });
  for (const seite of [a, b]) {
    await expect(seite.getByRole('button', { name: 'Person hinzufügen' })).toBeVisible({
      timeout: 20_000,
    });
  }
}

async function dazuholen(seite: Page, wen: Sitzung): Promise<void> {
  await seite.getByRole('button', { name: 'Person hinzufügen' }).click();
  const blatt = seite.getByTestId('dazuholen');
  await blatt.getByRole('searchbox').or(blatt.getByRole('textbox')).fill(wen.user.displayName);
  await blatt.getByText(wen.user.displayName).first().click();
  await blatt.getByRole('button', { name: 'Anrufen', exact: true }).click();
}

const dabei = (seite: Page, zahl: number) =>
  expect(seite.getByTestId('gruppenanruf-status')).toContainText(`${zahl} dabei`, {
    timeout: 30_000,
  });

async function zuDritt(browser: Browser) {
  const http = await request.newContext();
  const [anna, bodo, cleo] = await Promise.all([
    konto(http, 'Anna'),
    konto(http, 'Bodo'),
    konto(http, 'Cleo'),
  ]);
  const chat = await chatAnlegen(http, anna, [bodo]);
  const a = await geraet(browser, anna, `/chats/${chat}`, HANDY);
  const b = await geraet(browser, bodo, '/chats');
  const c = await geraet(browser, cleo, '/chats', HANDY);
  for (const seite of [b, c]) {
    await expect(seite.getByRole('heading', { name: 'Chats' })).toBeVisible();
  }
  return { http, anna, bodo, cleo, chat, a, b, c };
}

test('aus zwei werden drei: umziehen, stumm bleiben, einzeln auflegen', async ({ browser }) => {
  test.setTimeout(180_000);
  const { http, cleo, chat, a, b, c } = await zuDritt(browser);
  await anrufenUndAnnehmen(a, b);
  // Bodo ist stumm – und bleibt es.
  await b.getByRole('button', { name: 'Stumm', exact: true }).click();
  for (const name of ['Person hinzufügen', 'Auflegen']) {
    await expect(a.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }

  await dazuholen(a, cleo);
  const klingelt = c.getByTestId('gruppenanruf-klingelt');
  await expect(klingelt).toContainText('Anna', { timeout: 20_000 });
  await expect(klingelt).toContainText('Konferenz');
  // Beide ziehen von selbst um, der alte Anruf ist zu.
  await dabei(a, 2);
  await dabei(b, 2);
  await expect(a.getByTestId('gruppenanruf-klingelt-bei')).toContainText('Cleo');
  await expect(a.getByTestId('anruf')).toHaveCount(0);
  await expect(b.getByTestId('anruf')).toHaveCount(0);
  await expect(b.getByRole('button', { name: 'Stumm', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(() => pegel(b), { timeout: 30_000 }).toBeGreaterThan(0.01);

  await klingelt.getByRole('button', { name: 'Annehmen' }).click();
  for (const seite of [a, b, c]) await dabei(seite, 3);
  await expect.poll(() => pegel(c), { timeout: 30_000 }).toBeGreaterThan(0.01);
  // Ein Gast holt niemanden dazu und kommt nicht in den Chat.
  await expect(c.getByRole('button', { name: 'Person hinzufügen' })).toHaveCount(0);
  const kopf = { authorization: `Bearer ${cleo.accessToken}` };
  for (const pfad of ['', '/messages']) {
    const antwort = await http.get(`${API}/conversations/${chat}${pfad}`, { headers: kopf });
    expect([403, 404]).toContain(antwort.status());
  }
  for (const name of ['Person hinzufügen', 'Auflegen']) {
    await expect(a.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }

  // Anna, die angerufen hat, legt auf: Die anderen sprechen weiter.
  await a.getByRole('button', { name: 'Auflegen' }).click();
  await expect(a.getByTestId('gruppenanruf')).toHaveCount(0);
  await dabei(b, 2);
  await dabei(c, 2);
  // Der Vorletzte geht: Allein telefoniert man nicht.
  await b.getByRole('button', { name: 'Auflegen' }).click();
  await expect(c.getByTestId('gruppenanruf-status')).toHaveCount(0, { timeout: 20_000 });
  await expect(a.getByTestId('gruppenanruf-karte')).toContainText('Konferenz', { timeout: 20_000 });
  await expect(a.getByTestId('gruppenanruf-karte')).toContainText('3 Teilnehmer');
  for (const seite of [a, b, c]) await seite.context().close();
});

test('klappt der Wechsel nicht, läuft der Anruf zu zweit weiter', async ({ browser }) => {
  test.setTimeout(180_000);
  const { cleo, a, b, c } = await zuDritt(browser);
  // Bodo erreicht den Medienserver nicht.
  await b.routeWebSocket(/\/rtc/, (ws) => void ws.close());
  await b.route(/\/rtc\//, (route) => route.abort());
  await b.reload();
  await expect(b.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await anrufenUndAnnehmen(a, b);
  await dazuholen(a, cleo);
  for (const seite of [a, b]) {
    await expect(seite.getByTestId('anruf-umzug')).toContainText('telefoniert weiter', {
      timeout: 60_000,
    });
    await expect(seite.getByTestId('gruppenanruf')).toHaveCount(0);
  }
  await expect.poll(() => pegel(a), { timeout: 30_000 }).toBeGreaterThan(0.01);
  await expect.poll(() => pegel(b), { timeout: 30_000 }).toBeGreaterThan(0.01);
  for (const seite of [a, b, c]) await seite.context().close();
});

async function e2eEinrichten(page: Page): Promise<void> {
  await page.goto('/profil/einstellungen#verschluesselung');
  await page.getByRole('button', { name: 'Verschlüsselung einrichten' }).click();
  await expect(page.getByTestId('e2e-wiederherstellung')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Ich habe den Schlüssel sicher notiert.').check();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('e2e-bereit')).toBeVisible();
}

test('verschlüsselt: nur mit Verschlüsselung dabei, mit eigenem Schlüssel hört man sich', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { cleo, chat, a, b, c } = await zuDritt(browser);
  await e2eEinrichten(a);
  await e2eEinrichten(b);
  await a.goto(`/chats/${chat}`);
  await a
    .getByRole('button', { name: /Chat-Info|Info/ })
    .first()
    .click();
  await a.getByTestId('e2e-einschalten').click();
  await expect(a.getByTestId('e2e-an')).toBeVisible({ timeout: 15_000 });
  await dialogZu(a);
  await a.goto(`/chats/${chat}`);
  await b.goto(`/chats/${chat}`);
  // Bodo ist vielleicht noch nicht wieder verbunden: Es klingelt trotzdem.
  await anrufenUndAnnehmen(a, b);

  // Cleo hat keine Verschlüsselung: klare Absage, nichts geschieht.
  await dazuholen(a, cleo);
  await expect(a.getByTestId('dazuholen').getByRole('alert')).toContainText(
    'noch keine Verschlüsselung eingerichtet',
  );
  await a.getByRole('button', { name: 'Schließen' }).last().click();
  await expect(b.getByTestId('gruppenanruf')).toHaveCount(0);

  await e2eEinrichten(c);
  await dazuholen(a, cleo);
  await c
    .getByTestId('gruppenanruf-klingelt')
    .getByRole('button', { name: 'Annehmen' })
    .click({ timeout: 20_000 });
  for (const seite of [a, b, c]) {
    await dabei(seite, 3);
    await expect(seite.getByTestId('gruppenanruf-status')).toContainText('🔒');
  }
  // Ohne denselben Schlüssel bliebe es still.
  for (const seite of [a, b, c]) {
    await expect.poll(() => pegel(seite), { timeout: 30_000 }).toBeGreaterThan(0.01);
  }
  for (const seite of [a, b, c]) await seite.context().close();
});
