import AxeBuilder from '@axe-core/playwright';
import {
  expect,
  request,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * Barrierefreiheit: axe-core über die Hauptbildschirme der App.
 *
 * Geprüft wird nach WCAG 2.2 A/AA. Rot wird der Test nur bei Verstössen der
 * Schwere „serious“ oder „critical“ – kleinere Funde (etwa „moderate“) stehen
 * als Anhang im Bericht, brechen aber nichts. Jeder Bildschirm läuft in hell
 * und dunkel, jeweils auf Telefon- und Desktopbreite.
 *
 * Gesammelt wird über alle Bildschirme, gemeldet am Ende einmal: Wer einen
 * Fund repariert, will die ganze Liste sehen und nicht nur den ersten.
 *
 * Die Verwaltung braucht eine API mit `ADMIN_PASSWORD` (Passwort in
 * `E2E_ADMIN_PASSWORT`, Vorgabe `admin-passwort-e2e`); ohne fehlt nur dieser
 * eine Bildschirm.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const ADMIN_PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8Dwn4GBgYEJRMAAAA' +
    'PsAQVj3vJTAAAAAElFTkSuQmCC',
  'base64',
);

interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string; username: string };
}

interface Welt {
  anna: Sitzung;
  ben: Sitzung;
  gruppe: string;
  admin: boolean;
}

async function registrieren(http: APIRequestContext, prefix: string): Promise<Sitzung> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${prefix}${suffix}`,
      password: 'passwort123',
      displayName: `${prefix[0]!.toUpperCase()}${prefix.slice(1)} ${suffix}`,
    },
  });
  expect(antwort.ok(), `Registrieren: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

async function weltAufbauen(): Promise<Welt> {
  const http = await request.newContext();
  const anna = await registrieren(http, 'anna');
  const ben = await registrieren(http, 'ben');
  const als = (s: Sitzung) => ({ authorization: `Bearer ${s.accessToken}` });

  const gruppe = await (
    await http.post(`${API}/conversations`, {
      headers: als(anna),
      data: { type: 'group', title: 'Barrierefrei', memberIds: [ben.user.id] },
    })
  ).json();

  for (const [wer, text] of [
    [anna, 'Hallo zusammen, wer kommt am Samstag?'],
    [ben, 'Ich bin dabei! 🎉'],
    [anna, 'Super, dann plane ich mit dir.'],
  ] as const) {
    await http.post(`${API}/conversations/${gruppe.id}/messages`, {
      headers: als(wer),
      data: { type: 'text', body: text },
    });
  }
  await http.post(`${API}/polls`, {
    headers: als(anna),
    data: {
      conversationId: gruppe.id,
      kind: 'choice',
      question: 'Pizza oder Pasta?',
      options: [{ label: 'Pizza' }, { label: 'Pasta' }],
      multiple: false,
    },
  });
  await http.post(`${API}/aufgaben`, {
    headers: als(anna),
    data: { conversationId: gruppe.id, titel: 'Getränke besorgen', zustaendig: [ben.user.id] },
  });
  const beginn = new Date(Date.now() + 2 * 86_400_000);
  beginn.setHours(18, 0, 0, 0);
  await http.post(`${API}/calendar/events`, {
    headers: als(anna),
    data: {
      conversationId: gruppe.id,
      title: 'Grillabend',
      startsAt: beginn.toISOString(),
      endsAt: new Date(beginn.getTime() + 7_200_000).toISOString(),
      attendeeIds: [ben.user.id],
    },
  });
  await http.post(`${API}/expenses`, {
    headers: als(anna),
    data: {
      conversationId: gruppe.id,
      title: 'Grillkohle',
      amountCents: 1800,
      paidBy: anna.user.id,
      shares: [{ userId: anna.user.id }, { userId: ben.user.id }],
    },
  });
  await http.post(`${API}/collections`, { headers: als(anna), data: { name: 'Urlaubsfotos' } });

  let admin = false;
  const stand = await (await http.get(`${API}/admin/status`, { headers: als(anna) })).json();
  if (stand.available) {
    const auf = await http.post(`${API}/admin/unlock`, {
      headers: als(anna),
      data: { password: ADMIN_PASSWORT },
    });
    admin = auf.ok();
  }
  return { anna, ben, gruppe: gruppe.id, admin };
}

/** Ein Fund, so knapp, dass ihn ein Mensch in einer Liste lesen kann. */
interface Fund {
  regel: string;
  schwere: string;
  hilfe: string;
  wo: string[];
  ziele: string[];
}

/*
 * Je Test gesammelt (nicht je Datei): Bricht ein Test ab, startet Playwright
 * einen frischen Arbeiter, und eine Sammlung auf Dateiebene wäre leer.
 */
let funde = new Map<string, Fund>();
let kleinere = new Map<string, Fund>();

async function pruefen(page: Page, wo: string): Promise<void> {
  // Animationen ausklingen lassen: Ein halb eingeblendetes Blatt hat noch
  // durchsichtige Schrift, und axe misst dann einen Kontrast, den es nie gibt.
  await page.waitForTimeout(400);
  const ergebnis = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  for (const verstoss of ergebnis.violations) {
    const ernst = verstoss.impact === 'serious' || verstoss.impact === 'critical';
    const ziel = ernst ? funde : kleinere;
    for (const knoten of verstoss.nodes) {
      const selektor = knoten.target.join(' ');
      const schluessel = `${verstoss.id} ${selektor}`;
      const fund = ziel.get(schluessel) ?? {
        regel: verstoss.id,
        schwere: verstoss.impact ?? '?',
        hilfe: knoten.failureSummary?.split('\n').slice(0, 2).join(' ') ?? verstoss.help,
        wo: [],
        ziele: [selektor],
      };
      if (!fund.wo.includes(wo)) fund.wo.push(wo);
      ziel.set(schluessel, fund);
    }
  }
}

async function seiteFuer(
  browser: Browser,
  sitzung: Sitzung,
  breite: 'mobil' | 'desktop',
  schema: 'light' | 'dark',
): Promise<Page> {
  const context = await browser.newContext({
    viewport: breite === 'mobil' ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    isMobile: breite === 'mobil',
    hasTouch: breite === 'mobil',
    colorScheme: schema,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  // Je Browser eine eigene Anmeldung: Eine geteilte Sitzung würde beim
  // ersten Erneuern ihr Gegenstück entwerten (Wiederverwendung des
  // Erneuerungsschlüssels gilt als Diebstahl).
  const http = await request.newContext();
  const antwort = await http.post(`${API}/auth/login`, {
    data: { username: sitzung.user.username, password: 'passwort123' },
  });
  expect(antwort.ok(), `Anmelden: ${antwort.status()}`).toBeTruthy();
  const frisch = (await antwort.json()) as Sitzung;
  await gehe(page, '/chats');
  await page.evaluate(
    (werte) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem('initiative.theme', 'system');
    },
    {
      accessToken: frisch.accessToken,
      refreshToken: frisch.refreshToken,
      expiresAt: Date.now() + 600_000,
    },
  );
  await gehe(page, '/chats');
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible({ timeout: 20_000 });
  return page;
}

/**
 * Navigieren, auch wenn gerade ein Blatt zugeht.
 *
 * Esc schliesst ein Blatt über `history.back()` (lib/dialogVerlauf.ts); ein
 * `goto` im selben Augenblick wird vom Browser als ERR_ABORTED abgebrochen.
 */
async function gehe(page: Page, pfad: string): Promise<void> {
  try {
    await page.goto(pfad);
  } catch {
    await page.waitForTimeout(300);
    await page.goto(pfad);
  }
}

function bericht(liste: Map<string, Fund>): string {
  return [...liste.values()]
    .map(
      (f) =>
        `[${f.schwere}] ${f.regel}: ${f.ziele.join(', ')}\n    ${f.hilfe}\n    in: ${f.wo.join(', ')}`,
    )
    .join('\n');
}

let welt: Welt;

test.beforeAll(async () => {
  welt = await weltAufbauen();
});

test.beforeEach(async ({}, testInfo) => {
  funde = new Map();
  kleinere = new Map();
  test.skip(
    testInfo.project.name !== 'chromium',
    'Breiten und Schemata stellt der Test selbst ein',
  );
});

for (const breite of ['mobil', 'desktop'] as const) {
  for (const schema of ['light', 'dark'] as const) {
    test(`axe: Hauptbildschirme (${breite}, ${schema})`, async ({ browser }) => {
      test.setTimeout(240_000);
      const tag = `${breite}/${schema}`;
      const page = await seiteFuer(browser, welt.anna, breite, schema);

      // ---- Chatliste -------------------------------------------------------
      await expect(page.getByText('Barrierefrei').first()).toBeVisible();
      await pruefen(page, `Chatliste ${tag}`);

      // ---- Chat mit Text, Umfrage, Aufgabe, Termin- und Ausgabenkarte -----
      await gehe(page, `/chats/${welt.gruppe}`);
      await expect(page.getByText('Pizza oder Pasta?').first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('Getränke besorgen').first()).toBeVisible();
      await pruefen(page, `Chat ${tag}`);

      // ---- Chat-Info ---------------------------------------------------------
      await page.getByRole('button', { name: 'Chat-Info öffnen' }).click();
      const info = page.getByRole('dialog', { name: 'Chat-Info' });
      await expect(info).toBeVisible();
      await pruefen(page, `Chat-Info ${tag}`);

      // ---- Bots-Editor (nur einmal je Breite, er ist lang) -------------------
      if (schema === 'dark') {
        await info.getByRole('button', { name: /Bots/ }).click();
        const bots = page.getByRole('dialog', { name: 'Bots' });
        await bots.getByRole('button', { name: /Bot hinzufügen/ }).click();
        const galerie = page.getByRole('dialog', { name: 'Bot hinzufügen' });
        await galerie.getByRole('listitem').first().click();
        await expect(page.getByRole('dialog', { name: 'Neuer Bot' })).toBeVisible();
        await pruefen(page, `Bot-Editor ${tag}`);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      }
      await page.keyboard.press('Escape');

      // ---- Fotoeditor ------------------------------------------------------
      if (schema === 'light') {
        await gehe(page, `/chats/${welt.gruppe}`);
        await page.getByRole('button', { name: 'Mehr hinzufügen' }).click();
        await page.getByText('Foto/Video').click();
        await page
          .locator('input[type=file]')
          .setInputFiles({ name: 'probe.png', mimeType: 'image/png', buffer: PNG });
        await page.locator('.media-tile-knopf').first().click();
        await expect(page.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
        await pruefen(page, `Fotoeditor ${tag}`);
      }

      // ---- Profil und Einstellungen (inkl. Verschlüsselung, Privatsphäre) ---
      await gehe(page, '/profil');
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await pruefen(page, `Profil ${tag}`);
      await gehe(page, '/profil/einstellungen');
      await expect(page.getByRole('heading', { name: 'Darstellung' })).toBeVisible();
      await pruefen(page, `Einstellungen ${tag}`);

      // ---- Dateien / Sammlungen -------------------------------------------
      await gehe(page, '/dateien');
      await expect(page.getByText('Urlaubsfotos').first()).toBeVisible({ timeout: 15_000 });
      await pruefen(page, `Dateien ${tag}`);

      // ---- Kalender --------------------------------------------------------
      await gehe(page, '/kalender');
      await expect(page.getByRole('region', { name: 'Monatsansicht' })).toBeVisible();
      await pruefen(page, `Kalender Monat ${tag}`);
      await page.getByRole('tab', { name: 'Agenda' }).click();
      await expect(page.getByText('Grillabend').first()).toBeVisible({ timeout: 15_000 });
      await pruefen(page, `Kalender Agenda ${tag}`);

      // ---- Ausgaben / Kasse ------------------------------------------------
      await gehe(page, '/ausgaben');
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await page.waitForTimeout(800);
      await pruefen(page, `Ausgaben ${tag}`);

      // ---- Spiele ----------------------------------------------------------
      await gehe(page, '/spiele');
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await pruefen(page, `Spiele ${tag}`);

      // ---- Verwaltung ------------------------------------------------------
      if (welt.admin) {
        await gehe(page, '/verwaltung');
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        await page.waitForTimeout(1000);
        await pruefen(page, `Verwaltung ${tag}`);
      }

      await page.context().close();
      // `AXE_BERICHT=1`: auch die kleineren Funde auf die Konsole.
      if (process.env.AXE_BERICHT && kleinere.size > 0) console.log(bericht(kleinere));
      if (kleinere.size > 0) {
        await test.info().attach('axe-kleinere-funde.txt', {
          body: bericht(kleinere),
          contentType: 'text/plain',
        });
      }
      expect(funde.size, `Ernste Verstösse:\n${bericht(funde)}`).toBe(0);
    });
  }
}

/**
 * Sehr große Schrift auf 320 CSS-Pixeln (WCAG 1.4.4 und 1.4.10): Die Seite
 * darf nicht seitwärts scrollen, und die Einstellung „Schriftgröße“ wirkt.
 * 320 px bei Stufe „Sehr groß“ entspricht grob 400 % Zoom auf 1280 px Breite
 * nach den Massstäben der Richtlinie – strenger als die verlangten 200 %.
 */
test('Schriftgröße „Sehr groß“: kein seitliches Scrollen auf schmalem Schirm', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await seiteFuer(browser, welt.anna, 'mobil', 'light');
  await page.setViewportSize({ width: 320, height: 640 });

  await gehe(page, '/profil/einstellungen');
  const gruppe = page.getByRole('group', { name: 'Schriftgröße' });
  await gruppe.getByRole('button', { name: 'Sehr groß' }).click();
  await expect(gruppe.getByRole('button', { name: 'Sehr groß' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect
    .poll(async () =>
      parseFloat(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)),
    )
    .toBeGreaterThan(20);

  const ueberstand: string[] = [];
  for (const pfad of [
    '/chats',
    `/chats/${welt.gruppe}`,
    '/profil',
    '/profil/einstellungen',
    '/dateien',
    '/kalender',
    '/ausgaben',
    '/spiele',
  ]) {
    await gehe(page, pfad);
    await page.waitForTimeout(1200);
    const breite = await page.evaluate(() => ({
      inhalt: document.documentElement.scrollWidth,
      fenster: document.documentElement.clientWidth,
    }));
    if (breite.inhalt > breite.fenster + 1) {
      ueberstand.push(`${pfad}: ${breite.inhalt}px statt ${breite.fenster}px`);
    }
  }
  expect(ueberstand, ueberstand.join('\n')).toEqual([]);

  // Zurück auf Standard und bleibt gemerkt (nur auf diesem Gerät).
  await gehe(page, '/profil/einstellungen');
  await page
    .getByRole('group', { name: 'Schriftgröße' })
    .getByRole('button', { name: 'Standard' })
    .click();
  expect(await page.evaluate(() => localStorage.getItem('initiative.schrift'))).toBe('standard');
  await page.context().close();
});
