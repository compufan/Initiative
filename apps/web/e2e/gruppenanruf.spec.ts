import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Gruppenanrufe (LiveKit) gegen den echten Stack.
 *
 * Zwei Fälle, je nachdem, wie die API gestartet ist:
 *
 *  - **Ohne Medienserver** (kein `LIVEKIT_*`): Der Knopf im Kopf der Gruppe
 *    sagt, dass ein Admin das erst einrichten muss.
 *  - **Mit Medienserver** (`E2E_LIVEKIT=1`, API mit `LIVEKIT_URL` auf einen
 *    laufenden `livekit-server`): Anna startet einen Videoanruf, bei Bodo
 *    klingelt es und er nimmt an, beide sehen sich (das Bild kommt dekodiert durch
 *    den Medienserver an), Anna entfernt Bodo, legt auf – und die Karte im
 *    Chat zeigt Dauer und Teilnehmer.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const MIT_LIVEKIT = process.env.E2E_LIVEKIT === '1';

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string; username: string };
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
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

async function seiteFuer(browser: Browser, sitzung: Sitzung, pfad: string): Promise<Page> {
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const page = await context.newPage();
  await page.goto('/chats');
  await page.evaluate(
    ({ werte, id }) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      // „Erste Schritte“ gilt als gesehen – hier geht es um den Anruf.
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
  await page.goto(pfad);
  return page;
}

async function gruppeAnlegen(http: APIRequestContext, von: Sitzung, andere: Sitzung[]) {
  const antwort = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${von.accessToken}` },
    data: { type: 'group', title: 'Anrufrunde', memberIds: andere.map((s) => s.user.id) },
  });
  expect(antwort.ok(), `Chat: ${antwort.status()}`).toBeTruthy();
  return (await antwort.json()).id as string;
}

test('ohne Medienserver: klarer Hinweis statt eines Knopfs ins Leere', async ({ browser }) => {
  test.skip(MIT_LIVEKIT, 'API läuft mit Medienserver – dieser Fall braucht eine ohne');
  const http = await request.newContext();
  const anna = await registrieren(http, 'gka');
  const bodo = await registrieren(http, 'gkb');
  const gruppe = await gruppeAnlegen(http, anna, [bodo]);
  const seite = await seiteFuer(browser, anna, `/chats/${gruppe}`);

  await seite.getByRole('button', { name: 'Gruppen-Videoanruf' }).click();
  await expect(seite.getByTestId('gruppenanruf-nicht-eingerichtet')).toContainText(
    'noch nicht eingerichtet',
  );
  // Es läuft nichts an: keine Oberfläche, keine Karte im Chat.
  await expect(seite.getByTestId('gruppenanruf')).toHaveCount(0);
  await expect(seite.getByTestId('gruppenanruf-karte')).toHaveCount(0);
});

/** Liefert eine Kachel ein dekodiertes Bild (Breite > 0)? */
async function fremdesBildLaeuft(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll('[data-testid="gruppenanruf-kachel"]:not([data-lokal]) video'),
    ].some((v) => (v as HTMLVideoElement).videoWidth > 0),
  );
}

test('mit Medienserver: starten, beitreten, sehen, entfernen, auflegen', async ({ browser }) => {
  test.skip(!MIT_LIVEKIT, 'kein livekit-server für diesen Lauf (E2E_LIVEKIT=1 setzen)');
  test.setTimeout(120_000);
  const http = await request.newContext();
  const anna = await registrieren(http, 'gla');
  const bodo = await registrieren(http, 'glb');
  const gruppe = await gruppeAnlegen(http, anna, [bodo]);
  const seiteA = await seiteFuer(browser, anna, `/chats/${gruppe}`);
  const seiteB = await seiteFuer(browser, bodo, '/chats');
  await expect(seiteB.getByRole('heading', { name: 'Chats' })).toBeVisible();

  // Anna startet.
  await seiteA.getByRole('button', { name: 'Gruppen-Videoanruf' }).click();
  await expect(seiteA.getByTestId('gruppenanruf')).toBeVisible();
  await expect(seiteA.getByTestId('gruppenanruf-status')).toContainText('Nur du', {
    timeout: 30_000,
  });

  // Bei Bodo klingelt es (Echtzeit); er nimmt an.
  const klingelt = seiteB.getByTestId('gruppenanruf-klingelt');
  await expect(klingelt).toContainText('Anrufrunde', { timeout: 20_000 });
  await klingelt.getByRole('button', { name: 'Annehmen' }).click();
  await expect(seiteB.getByTestId('gruppenanruf-status')).toContainText('2 dabei', {
    timeout: 30_000,
  });
  await expect(seiteA.getByTestId('gruppenanruf-status')).toContainText('2 dabei', {
    timeout: 30_000,
  });

  // Das Bild der anderen kommt an – durch den Medienserver, dekodiert.
  await expect.poll(() => fremdesBildLaeuft(seiteA), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => fremdesBildLaeuft(seiteB), { timeout: 30_000 }).toBe(true);

  // Die Karte im Chat: läuft, mit „Zum Anruf“ für wer dabei ist.
  await seiteA.getByRole('button', { name: 'Zur App' }).click();
  await expect(seiteA.getByTestId('gruppenanruf-leiste')).toBeVisible();
  const karte = seiteA.getByTestId('gruppenanruf-karte');
  await expect(karte).toContainText('läuft');
  await karte.getByRole('button', { name: 'Zum Anruf' }).click();
  await expect(seiteA.getByTestId('gruppenanruf')).toBeVisible();

  // Anna (Besitzerin) entfernt Bodo.
  await seiteA
    .getByRole('button', { name: new RegExp(`Mehr zu ${bodo.user.displayName}`) })
    .click();
  await seiteA.getByRole('menuitem', { name: 'Aus dem Anruf entfernen' }).click();
  await expect(seiteB.getByTestId('gruppenanruf-ende')).toContainText('entfernt', {
    timeout: 20_000,
  });
  await expect(seiteA.getByTestId('gruppenanruf-status')).toContainText('Nur du', {
    timeout: 20_000,
  });

  // Auflegen – niemand mehr da, der Anruf ist vorbei.
  await seiteA.getByRole('button', { name: 'Auflegen' }).click();
  await expect(seiteA.getByTestId('gruppenanruf')).toHaveCount(0);
  await expect(karte).toContainText('2 Teilnehmer', { timeout: 20_000 });
  await expect(karte.getByRole('button', { name: 'Beitreten' })).toHaveCount(0);
});

/** Schlüssel für die Ende-zu-Ende-Verschlüsselung einrichten (wie in verschluesselung.spec.ts). */
async function e2eEinrichten(page: Page): Promise<void> {
  await page.goto('/profil/einstellungen#verschluesselung');
  await page.getByRole('button', { name: 'Verschlüsselung einrichten' }).click();
  await expect(page.getByTestId('e2e-wiederherstellung')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Ich habe den Schlüssel sicher notiert.').check();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByTestId('e2e-bereit')).toBeVisible();
}

test('mit Medienserver: verschlüsselter Chat – Bild kommt nur mit dem Chat-Schlüssel an', async ({
  browser,
}) => {
  test.skip(!MIT_LIVEKIT, 'kein livekit-server für diesen Lauf (E2E_LIVEKIT=1 setzen)');
  test.setTimeout(180_000);
  const http = await request.newContext();
  const anna = await registrieren(http, 'gea');
  const bodo = await registrieren(http, 'geb');
  const gruppe = await gruppeAnlegen(http, anna, [bodo]);
  const seiteA = await seiteFuer(browser, anna, '/chats');
  const seiteB = await seiteFuer(browser, bodo, '/chats');
  await e2eEinrichten(seiteA);
  await e2eEinrichten(seiteB);

  await seiteA.goto(`/chats/${gruppe}`);
  await seiteA
    .getByRole('button', { name: /Chat-Info|Info/ })
    .first()
    .click();
  await seiteA.getByTestId('e2e-einschalten').click();
  await expect(seiteA.getByTestId('e2e-an')).toBeVisible({ timeout: 15_000 });
  await dialogZu(seiteA);
  await seiteA.goto(`/chats/${gruppe}`);
  await seiteB.goto(`/chats/${gruppe}`);

  await seiteA.getByRole('button', { name: 'Gruppen-Videoanruf' }).click();
  await expect(seiteA.getByTestId('gruppenanruf-status')).toContainText('Nur du', {
    timeout: 30_000,
  });
  await expect(seiteA.getByTestId('gruppenanruf-status')).toContainText('🔒');
  await seiteB
    .getByTestId('gruppenanruf-klingelt')
    .getByRole('button', { name: 'Annehmen' })
    .click({ timeout: 20_000 });
  await expect(seiteB.getByTestId('gruppenanruf-status')).toContainText('2 dabei', {
    timeout: 30_000,
  });
  await expect(seiteB.getByTestId('gruppenanruf-status')).toContainText('🔒');
  // Beide leiten denselben Schlüssel ab – sonst entstünde kein Bild.
  await expect.poll(() => fremdesBildLaeuft(seiteA), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => fremdesBildLaeuft(seiteB), { timeout: 30_000 }).toBe(true);
  await seiteB.getByRole('button', { name: 'Auflegen' }).click();
  await seiteA.getByRole('button', { name: 'Auflegen' }).click();
  await expect(seiteA.getByTestId('gruppenanruf-karte')).toContainText('2 Teilnehmer', {
    timeout: 20_000,
  });
});
