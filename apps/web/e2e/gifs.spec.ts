import { expect, request, test, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * GIF-Suche über GIPHY: suchen, senden, der Empfänger sieht das GIF mit
 * „GIPHY“-Marke.
 *
 * GIPHY selbst wird im Browser nachgeahmt (`page.route`): Die App fragt
 * GIPHY nach dessen Bedingungen direkt vom Gerät, nie über unseren Server.
 * Braucht eine API mit gesetztem `GIPHY_API_KEY` (irgendein Wert) – sonst
 * überspringt sich der Test mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

// 1×1-PNG – Browser erkennen das Format am Inhalt, nicht an der Endung.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function eintrag(id: string, titel: string) {
  const basis = `https://media1.giphy.com/media/${id}`;
  return {
    id,
    title: titel,
    images: {
      fixed_width: {
        url: `${basis}/200w.gif?cid=t&ct=g`,
        width: '200',
        height: '150',
        mp4: `${basis}/200w.mp4?cid=t&ct=g`,
        webp: `${basis}/200w.webp?cid=t&ct=g`,
      },
      fixed_width_still: { url: `${basis}/200w_s.gif?cid=t&ct=g` },
    },
  };
}

/** Nachgeahmtes GIPHY; merkt sich die Anfragen. */
async function giphyNachahmen(page: Page, anfragen: URL[]) {
  await page.route('https://api.giphy.com/**', async (route) => {
    const url = new URL(route.request().url());
    anfragen.push(url);
    const q = url.searchParams.get('q');
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const daten = q
      ? [eintrag('KatzeWinkt1', `Katze winkt (${offset})`), eintrag(`Katze${offset}x`, 'Katze 2')]
      : [eintrag('Trend1abc', 'Trend eins'), eintrag('Trend2abc', 'Trend zwei')];
    await route.fulfill({
      json: { data: daten, pagination: { total_count: q ? 4 : 2, count: 2, offset } },
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  await page.route('https://media1.giphy.com/**', (route) =>
    route.fulfill({ body: PIXEL, contentType: 'image/png' }),
  );
}

test('GIF suchen, senden – Empfänger sieht es mit GIPHY-Hinweis', async ({ page, browser, baseURL }) => {
  const http = await request.newContext();
  const suffix = Math.random().toString(36).slice(2, 8);
  const konto = async (vorne: string) => {
    const antwort = await http.post(`${API}/auth/register`, {
      data: { username: `${vorne}${suffix}`, password: 'passwort123', displayName: `${vorne} ${suffix}` },
    });
    expect(antwort.ok(), `Registrieren ${antwort.status()}`).toBeTruthy();
    return (await antwort.json()) as { accessToken: string; user: { id: string } };
  };
  const anna = await konto('ganna');
  const bodo = await konto('gbodo');
  const kopf = { authorization: `Bearer ${anna.accessToken}` };
  const stand = await (await http.get(`${API}/gifs/einstellungen`, { headers: kopf })).json();
  test.skip(!stand.an, 'API ohne GIPHY_API_KEY');

  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf,
      data: { type: 'direct', memberIds: [bodo.user.id] },
    })
  ).json();

  const wurzel = baseURL ?? 'http://localhost:5173';
  const anmelden = async (page: Page, wer: { accessToken: string }) => {
    await page.goto(wurzel);
    await ersteSchritteGesehen(page);
    await page.evaluate(
      (werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)),
      { accessToken: wer.accessToken, expiresAt: Date.now() + 3_600_000 },
    );
    await page.goto(`${wurzel}/chats/${chat.id}`);
  };

  // Anna sucht und sendet.
  const annaSeite = page;
  const anfragen: URL[] = [];
  await giphyNachahmen(annaSeite, anfragen);
  await anmelden(annaSeite, anna);
  await annaSeite.getByRole('button', { name: 'GIF senden' }).click();
  const blatt = annaSeite.getByRole('dialog', { name: 'GIF senden' });
  await expect(blatt.getByText('Powered by')).toBeVisible();
  await expect(blatt.getByRole('button', { name: 'GIF senden: Trend eins' })).toBeVisible();
  // Trends: Schlüssel und Altersfreigabe vom Server, kein Suchbegriff.
  expect(anfragen[0].pathname).toBe('/v1/gifs/trending');
  expect(anfragen[0].searchParams.get('api_key')).toBe(stand.schluessel);
  expect(anfragen[0].searchParams.get('rating')).toBe(stand.rating);

  await blatt.getByLabel('GIFs suchen').fill('Katze');
  const katze = blatt.getByRole('button', { name: 'GIF senden: Katze winkt (0)' });
  await expect(katze).toBeVisible();
  const suche = anfragen.find((a) => a.pathname === '/v1/gifs/search')!;
  expect(suche.searchParams.get('q')).toBe('Katze');
  expect(suche.searchParams.get('lang')).toBe('de');
  // Tastatur: Fokus auf die Kachel, Enter sendet.
  await katze.focus();
  await annaSeite.keyboard.press('Enter');
  await expect(blatt).toBeHidden();
  await expect(annaSeite.locator('.gif-blase img').last()).toBeVisible();

  // Bodo sieht das GIF mit Marke – geladen direkt von GIPHY (nachgeahmt).
  const bodoSeite = await (await browser.newContext()).newPage();
  await giphyNachahmen(bodoSeite, []);
  await anmelden(bodoSeite, bodo);
  const blase = bodoSeite.locator('.gif-blase').last();
  await expect(blase.getByRole('img', { name: 'Katze winkt (0)' })).toBeVisible();
  await expect(blase.getByText('GIPHY')).toBeVisible();
  const quelle = await blase.locator('img').getAttribute('src');
  expect(quelle).toBe('https://media1.giphy.com/media/KatzeWinkt1/200w.webp?cid=t&ct=g');

  // Server-Seite: eine Nachricht der Art „gif“ mit unveränderten Adressen.
  const verlauf = await (
    await http.get(`${API}/conversations/${chat.id}/messages`, { headers: kopf })
  ).json();
  const gif = verlauf.items.find((m: { type: string }) => m.type === 'gif');
  expect(gif.metadata.gif).toMatchObject({ id: 'KatzeWinkt1', quelle: 'giphy', breite: 200, hoehe: 150 });
});
