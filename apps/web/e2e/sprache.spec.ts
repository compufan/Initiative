import { readFileSync } from 'node:fs';

import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';

import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Englische Oberfläche: in den Einstellungen umschalten, die Hauptbildschirme
 * auf Desktop- und Telefonbreite ablaufen (kein deutscher Text, nichts
 * abgeschnitten), eine englische Mail, zurück auf Deutsch.
 *
 * Gemessen wird am Wörterbuch selbst: Kein sichtbarer Text darf ein deutscher
 * Schlüssel sein, dessen Übersetzung anders lautet. Dazu eine Suche nach
 * eindeutig deutschen Wörtern – die Inhalte der Testwelt sind deshalb englisch.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const ADMIN_PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';

const EN = JSON.parse(
  readFileSync(new URL('../src/sprache/en.json', import.meta.url), 'utf8'),
) as Record<string, string>;
const ENGLISCH = new Set(Object.values(EN));
const DEUTSCH = new Set(
  Object.entries(EN)
    .map(([de, en]) => [de.split('##')[0]!, en] as const)
    .filter(([de, en]) => de !== en && !ENGLISCH.has(de) && !de.includes('{'))
    .map(([de]) => de),
);
const DEUTSCHE_WOERTER =
  /[äöüß]|(?<!\p{L})(und|oder|nicht|kein|keine|mit|für|von|der|das|dem|den|ein|eine|einen|ist|sind|wird|noch|alle|deine|dein|dich|Uhr|heute|gestern|morgen)(?!\p{L})/iu;
/**
 * Steht in beiden Sprachen so da: die Namen der Sprachen, die Befehle der Bots
 * und die Beispielnachricht eines Bots (sie geht so in den Chat).
 */
const ERLAUBT = /^(Sprache \/ Language|Deutsch)$|\/würfeln|Jeden Montag: Wer ist beim Training/;

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

async function registrieren(
  http: APIRequestContext,
  name: string,
  sprache: string,
  email?: string,
): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    headers: { 'accept-language': sprache },
    data: {
      username: `${name.toLowerCase()}${suffix}`,
      password: 'passwort123',
      displayName: `${name} ${suffix}`,
      email,
    },
  });
  expect(antwort.ok(), `Registrieren: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

const als = (s: Sitzung) => ({ authorization: `Bearer ${s.accessToken}` });

async function weltAufbauen(http: APIRequestContext) {
  const ich = await registrieren(http, 'Alice', 'de');
  const bob = await registrieren(http, 'Bob', 'de');
  const headers = als(ich);
  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers,
      data: { type: 'group', title: 'Rowing club', memberIds: [bob.user.id] },
    })
  ).json();
  const conversationId = gruppe.id as string;
  const post = async (pfad: string, data: object, wer = ich) => {
    const antwort = await http.post(`${API}${pfad}`, { headers: als(wer), data });
    expect(antwort.ok(), `${pfad}: ${antwort.status()}`).toBeTruthy();
    return antwort.json();
  };
  await post(`/conversations/${conversationId}/messages`, { type: 'text', body: 'Hello all!' });
  await post(`/conversations/${conversationId}/messages`, { type: 'text', body: 'Hi' }, bob);
  await post('/polls', {
    conversationId,
    kind: 'choice',
    question: 'Pizza or pasta?',
    options: [{ label: 'Pizza' }, { label: 'Pasta' }],
    multiple: false,
  });
  await post('/aufgaben', { conversationId, titel: 'Buy drinks', zustaendig: [bob.user.id] });
  const beginn = new Date(Date.now() + 2 * 86_400_000);
  beginn.setHours(18, 0, 0, 0);
  await post('/calendar/events', {
    conversationId,
    title: 'Summer party',
    startsAt: beginn.toISOString(),
    endsAt: new Date(beginn.getTime() + 7_200_000).toISOString(),
    attendeeIds: [bob.user.id],
  });
  await post('/expenses', {
    conversationId,
    title: 'Charcoal',
    amountCents: 123450,
    paidBy: ich.user.id,
    shares: [{ userId: ich.user.id }, { userId: bob.user.id }],
  });
  await post('/collections', { name: 'Holiday pictures' });
  const stand = await (await http.get(`${API}/admin/status`, { headers })).json();
  const admin =
    stand.available &&
    (await http.post(`${API}/admin/unlock`, { headers, data: { password: ADMIN_PASSWORT } })).ok();
  return { ich, gruppe: conversationId, admin };
}

async function anmelden(page: Page, sitzung: Sitzung): Promise<void> {
  await ersteSchritteGesehen(page);
  await page.goto('/');
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: sitzung.accessToken,
    refreshToken: sitzung.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto('/profil/einstellungen');
}

/**
 * Namen anderer Leute: Die Verwaltung zeigt alle Konten der Testdatenbank, und
 * andere Tests nennen ihre deutsch („Übersicht x1y2z3“).
 */
const fremdeNamen = new Set<string>();

function namenMerken(page: Page, eigene: string): void {
  const sammeln = (wert: unknown): void => {
    if (Array.isArray(wert)) wert.forEach(sammeln);
    else if (wert && typeof wert === 'object')
      for (const [feld, inhalt] of Object.entries(wert)) {
        if (typeof inhalt !== 'string') sammeln(inhalt);
        else if (/^(displayName|username)$/.test(feld) && inhalt !== eigene)
          fremdeNamen.add(inhalt.replace(/\s+/g, ' ').trim());
      }
  };
  page.on('response', (antwort) => {
    if (!antwort.url().includes('/api/v1/admin/')) return;
    void antwort
      .json()
      .then(sammeln)
      .catch(() => {});
  });
}

/** Alles, was jemand liest oder vorgelesen bekommt. */
async function pruefen(page: Page, wo: string, funde: string[]): Promise<void> {
  await page.waitForTimeout(700);
  const { texte, abgeschnitten, ueberstand } = await page.evaluate(() => {
    const sichtbar = (e: Element) =>
      e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const texte = new Set<string>();
    const lauf = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = lauf.nextNode(); n; n = lauf.nextNode()) {
      const eltern = n.parentElement;
      const text = n.nodeValue?.replace(/\s+/g, ' ').trim();
      // Das Änderungsprotokoll besteht aus den (deutschen) Texten der Commits.
      if (text && eltern && !eltern.closest('style,script,.hlf-neu-punkte') && sichtbar(eltern))
        texte.add(text);
    }
    for (const e of document.querySelectorAll('[aria-label],[placeholder],[title],[alt]'))
      if (sichtbar(e))
        for (const name of ['aria-label', 'placeholder', 'title', 'alt']) {
          const text = e.getAttribute(name)?.replace(/\s+/g, ' ').trim();
          if (text) texte.add(text);
        }
    const abgeschnitten: string[] = [];
    for (const e of document.querySelectorAll<HTMLElement>('button,[role=tab],a.btn')) {
      if (!sichtbar(e) || !e.innerText.trim() || e.closest('.hlf-band')) continue;
      const teile = [e, ...e.querySelectorAll<HTMLElement>('*')].filter((t) =>
        [...t.childNodes].some((k) => k.nodeType === 3 && k.nodeValue?.trim()),
      );
      for (const t of teile) {
        const stil = getComputedStyle(t);
        // Namen und Vorschauen kürzt die App mit Absicht.
        if (stil.webkitLineClamp !== 'none' || stil.display === 'inline') continue;
        if (stil.overflowX !== 'visible' && t.clientWidth > 1 && t.scrollWidth > t.clientWidth + 1)
          abgeschnitten.push(t.innerText.trim());
      }
    }
    const wurzel = document.documentElement;
    return {
      texte: [...texte],
      abgeschnitten,
      ueberstand: wurzel.scrollWidth - wurzel.clientWidth,
    };
  });
  for (const text of texte) {
    if (ERLAUBT.test(text) || fremdeNamen.has(text)) continue;
    // Namen von Paketen und Lizenzen („der-parser“, „MIT“) und Benutzernamen sind keine Wörter.
    const satz = wo.startsWith('Lizenzen') ? '' : text.replace(/\bMIT\b|@[\w.]+/g, '');
    if (DEUTSCH.has(text) || DEUTSCHE_WOERTER.test(satz)) funde.push(`${wo}: deutsch: ${text}`);
  }
  for (const text of abgeschnitten) funde.push(`${wo}: abgeschnitten: ${text}`);
  if (ueberstand > 1) funde.push(`${wo}: ${ueberstand}px breiter als das Fenster`);
}

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Breiten stellt der Test selbst ein');
});

test('Englisch: umschalten, Hauptbildschirme auf Desktop und Telefon, zurück', async ({ page }) => {
  test.setTimeout(300_000);
  const http = await request.newContext();
  const { ich, gruppe, admin } = await weltAufbauen(http);
  namenMerken(page, ich.user.displayName);
  await anmelden(page, ich);

  // Ausgangslage: Das Gerät spricht Deutsch, gewählt hat niemand etwas.
  await expect(page.getByRole('heading', { name: 'Darstellung' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  const karte = page.getByRole('group', { name: 'Sprache / Language' });
  await karte.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Display' })).toBeVisible({ timeout: 20_000 });
  const konto = await (await http.get(`${API}/auth/me`, { headers: als(ich) })).json();
  expect(konto.sprache).toBe('en');

  const funde: string[] = [];
  const wege: [string, string][] = [
    ['Chats', '/chats'],
    ['Chat', `/chats/${gruppe}`],
    ['Sitzungen', `/chats/${gruppe}/sitzungen`],
    ['Kalender', '/kalender'],
    ['Dateien', '/dateien'],
    ['Tresor', '/tresor'],
    ['Ausgaben', '/ausgaben'],
    ['Aufgaben', '/aufgaben'],
    ['Ausleihe', '/ausleihe'],
    ['Dienste', '/dienste'],
    ['Spiele', '/spiele'],
    ['Pressen', '/spiele/pressen/statistik'],
    ['Sticker', '/sticker'],
    ['Gespeichert', '/gespeichert'],
    ['Profil', '/profil'],
    ['Einstellungen', '/profil/einstellungen'],
    ['Lizenzen', '/profil/lizenzen'],
    ['Bot-Hilfe', '/hilfe/bots'],
  ];
  if (admin) wege.push(['Verwaltung', '/verwaltung']);

  for (const [tag, width, height] of [
    ['Desktop', 1280, 800],
    ['Telefon', 360, 740],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const [name, pfad] of wege) {
      await page.goto(pfad);
      await expect(page.locator('h1, h2, .chat-header').first()).toBeVisible({ timeout: 20_000 });
      await pruefen(page, `${name} ${tag}`, funde);
    }

    // Was sich erst auf Antippen zeigt.
    await page.goto('/kalender');
    await page.getByRole('tab', { name: 'Agenda' }).click();
    await pruefen(page, `Agenda ${tag}`, funde);
    await page.getByRole('button', { name: 'New event' }).first().click();
    await expect(page.getByRole('dialog').first()).toBeVisible();
    await pruefen(page, `Neuer Termin ${tag}`, funde);

    await page.goto(`/chats/${gruppe}`);
    await expect(page.getByText('Pizza or pasta?').first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Add more' }).click();
    await pruefen(page, `Anhängen ${tag}`, funde);
    await page.goto(`/chats/${gruppe}`);
    await page.getByRole('button', { name: 'Open chat info' }).click();
    const info = page.getByRole('dialog', { name: 'Chat info' });
    await expect(info).toBeVisible();
    await pruefen(page, `Chat-Info ${tag}`, funde);
    await info.getByRole('button', { name: /Bots/ }).click();
    await page.getByRole('button', { name: /Add bot/ }).click();
    const galerie = page.getByRole('dialog', { name: 'Add bot' });
    await expect(galerie).toBeVisible();
    await pruefen(page, `Bot-Galerie ${tag}`, funde);
    await galerie.getByRole('listitem').first().click();
    await expect(page.getByRole('dialog', { name: 'New bot' })).toBeVisible();
    await pruefen(page, `Bot-Editor ${tag}`, funde);
  }
  expect([...new Set(funde)], [...new Set(funde)].join('\n')).toEqual([]);

  // Zurück: wieder deutsch, auch nach dem Neuladen.
  await page.goto('/profil/einstellungen');
  await page
    .getByRole('group', { name: 'Sprache / Language' })
    .getByRole('button', { name: 'Deutsch' })
    .click();
  await expect(page.getByRole('heading', { name: 'Darstellung' })).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
});

test('Englisch: ein englisches Gerät ohne Wahl, Anmeldeseite und Mail', async ({ browser }) => {
  const context = await browser.newContext({
    locale: 'en-GB',
    viewport: { width: 360, height: 740 },
  });
  const page = await context.newPage();
  const funde: string[] = [];
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('button', { name: 'Sign in' }).first()).toBeVisible();
  await pruefen(page, 'Anmeldung', funde);
  await page.getByRole('combobox', { name: /Language/ }).selectOption('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page.getByRole('combobox', { name: /Language/ }).selectOption('auto');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(funde, funde.join('\n')).toEqual([]);

  const http = await request.newContext();
  const senke = await http.get(`${API}/test/mails?an=niemand@beispiel.de`);
  test.skip(!senke.ok(), 'API ohne Mail-Senke');
  const email = `en${Date.now()}@example.org`;
  await registrieren(http, 'Carol', 'en-GB,en;q=0.9', email);
  await expect
    .poll(
      async () => {
        const mails = await (await http.get(`${API}/test/mails?an=${email}`)).json();
        return mails[0]?.betreff ?? '';
      },
      { timeout: 30_000 },
    )
    .toMatch(/confirm/i);
  await context.close();
});

test('Englisch: startet auch ohne Netz (gebaute App)', async ({ page, context }) => {
  // Der Entwicklungsserver hat keinen Service Worker; gegen `vite preview` läuft es.
  const sw = await page.request.get('/sw.js');
  test.skip(!sw.headers()['content-type']?.includes('javascript'), 'nur gegen die gebaute App');
  const http = await request.newContext();
  const ich = await registrieren(http, 'Dave', 'de');
  await http.patch(`${API}/users/me`, { headers: als(ich), data: { sprache: 'en' } });
  await anmelden(page, ich);
  await expect(page.getByRole('heading', { name: 'Display' })).toBeVisible({ timeout: 30_000 });
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.goto('/chats');
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 30_000 })
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 20_000 });
  const funde: string[] = [];
  await pruefen(page, 'Offline', funde);
  expect(funde, funde.join('\n')).toEqual([]);
  await context.setOffline(false);
});
