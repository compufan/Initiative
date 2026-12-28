import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Instanzen (`INSTANZEN=an`): Beitreten mit Code aus einem bestehenden Konto
 * („Anmelden und beitreten“), Marke je Instanz, Wechseln in den
 * Einstellungen, ein eigenes Manifest (eigene `id`) je Instanz – und ein
 * Instanz-Admin, der nichts Sicherheitskritisches sieht.
 *
 * # Umgebung
 *
 * Eine eigene API mit Instanzen und Admin-Passwort, App und API unter EINER
 * Herkunft (Vite leitet `/api` weiter), etwa:
 *
 *     INSTANZEN=an ADMIN_PASSWORD=admin-passwort-e2e RATE_LIMIT=false \
 *     MAIL_MODUS=senke PORT=8217 PUBLIC_APP_URL=http://localhost:5217 \
 *     PUBLIC_API_URL=http://localhost:5217 ./target/debug/initiative-api
 *     VITE_DEV_API_PROXY=http://localhost:8217 pnpm dev --port 5217
 *
 * und `E2E_API_URL`/`E2E_WEB_URL` darauf. Ohne Instanzen überspringt sich die
 * Reihe mit Grund (erkannt per `GET /instanz`, nicht per Schalter).
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;
const PASSWORT = process.env.E2E_ADMIN_PASSWORT ?? 'admin-passwort-e2e';
const KOPF = 'x-initiative-instanz';
const AKZENT = '#d6336c';

interface Welt {
  slug: string;
  name: string;
  id: number;
  code: string;
  adminToken: string;
  adminId: string;
  adminName: string;
  mitglied: { id: string; username: string; email: string; password: string };
}

let welt: Welt | null = null;
let grund: string | null = null;

async function json(antwort: Awaited<ReturnType<APIRequestContext['get']>>) {
  const text = await antwort.text();
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

async function anmelden(http: APIRequestContext, username: string, slug?: string) {
  const antwort = await http.post(`${API}/auth/login`, {
    headers: slug ? { [KOPF]: slug } : {},
    data: { username, password: 'passwort123' },
  });
  expect(antwort.ok(), `Anmelden ${username}: ${antwort.status()}`).toBeTruthy();
  return (await antwort.json()).accessToken as string;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const http = await request.newContext();
  try {
    const stand = await json(await http.get(`${API}/instanz`));
    if (stand.an !== true) {
      grund = `API unter ${API_URL} ohne INSTANZEN=an – siehe Kopf dieser Datei`;
      return;
    }
    const k = Math.random().toString(36).slice(2, 8);
    const admin = await http.post(`${API}/auth/register`, {
      data: { username: `iadm${k}`, password: 'passwort123', displayName: `Admin ${k}` },
    });
    if (!admin.ok()) {
      grund = `Registrieren geht nicht (${admin.status()})`;
      return;
    }
    const adminSitzung = await admin.json();
    const adminToken = adminSitzung.accessToken as string;
    const kopf = { authorization: `Bearer ${adminToken}` };
    const auf = await http.post(`${API}/admin/unlock`, {
      headers: kopf,
      data: { password: PASSWORT },
    });
    if (!auf.ok()) {
      grund = `ADMIN_PASSWORD der API ist nicht E2E_ADMIN_PASSWORT (${auf.status()})`;
      return;
    }
    const slug = `verein${k}`;
    const name = `Verein ${k}`;
    const neu = await http.post(`${API}/admin/instanzen`, { headers: kopf, data: { slug, name } });
    expect(neu.status(), JSON.stringify(await json(neu))).toBe(201);
    const id = (await neu.json()).id as number;

    // Als Admin der neuen Instanz: Farbe und ein Einladungscode.
    const inB = { authorization: `Bearer ${await anmelden(http, `iadm${k}`, slug)}`, [KOPF]: slug };
    const farbe = await http.patch(`${API}/instanz`, { headers: inB, data: { akzent: AKZENT } });
    expect(farbe.ok(), `Akzent: ${farbe.status()}`).toBeTruthy();
    const code = await http.post(`${API}/admin/invites`, { headers: inB, data: { maxUses: 3 } });
    expect(code.ok(), `Code: ${code.status()}`).toBeTruthy();

    // Jemand, der bisher nur in der ersten Instanz ist.
    const email = `imit${k}@example.test`;
    const mit = await http.post(`${API}/auth/register`, {
      data: { username: `imit${k}`, password: 'passwort123', displayName: `Mitglied ${k}`, email },
    });
    expect(mit.ok(), `Mitglied: ${mit.status()}`).toBeTruthy();
    welt = {
      slug,
      name,
      id,
      code: (await code.json()).code as string,
      adminToken,
      adminId: adminSitzung.user.id as string,
      adminName: `iadm${k}`,
      mitglied: {
        id: (await mit.json()).user.id as string,
        username: `imit${k}`,
        email,
        password: 'passwort123',
      },
    };
  } catch (fehler) {
    grund = `API unter ${API_URL} nicht erreichbar: ${String(fehler)}`;
  } finally {
    await http.dispose();
  }
});

/** „Erste Schritte“ gilt als gesehen – in jeder Instanz; hier geht es um anderes. */
async function ersteSchritteGesehen(page: Page, ids: string[], slug: string) {
  await page.addInitScript(
    ([liste, s]) => {
      for (const id of liste as string[]) {
        localStorage.setItem(`initiative.ersteSchritte.${id}`, 'gesehen');
        localStorage.setItem(`initiative.ersteSchritte.${id}@${s as string}`, 'gesehen');
      }
    },
    [ids, slug] as const,
  );
}

function akzent(page: Page) {
  return page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  );
}

test('mit Code aus einem bestehenden Konto beitreten, Marke sehen und wechseln', async ({
  page,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  await ersteSchritteGesehen(page, [w.mitglied.id], w.slug);

  await test.step('Registrieren mit bekannter Adresse führt zu „Anmelden und beitreten“', async () => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Noch kein Konto? Registrieren' }).click();
    await page.locator('#email').fill(w.mitglied.email);
    await page.locator('#username').fill(`${w.mitglied.username}x`);
    await page.locator('#displayName').fill('Doppelt');
    await page.locator('#password').fill(w.mitglied.password);
    await page.locator('#invite').fill(w.code);
    await page.getByRole('button', { name: 'Konto erstellen' }).click();
    await expect(page.getByText('Zu dieser E-Mail-Adresse gibt es schon ein Konto')).toBeVisible();
    await expect(page.locator('#username')).toHaveValue(w.mitglied.email);
    await page.locator('#password').fill(w.mitglied.password);
    await page.getByRole('button', { name: 'Anmelden und beitreten' }).click();
  });

  await test.step('Danach in der neuen Instanz – mit ihrer Marke', async () => {
    await expect(page).toHaveURL(new RegExp(`/i/${w.slug}/`), { timeout: 20_000 });
    await expect(page).toHaveTitle(w.name);
    await expect.poll(() => akzent(page)).toBe(AKZENT);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.instanz))
      .toBe(w.slug);
  });

  await test.step('Einstellungen → Instanzen: in die erste wechseln und zurück', async () => {
    await page.goto(`/profil/einstellungen?instanz=${w.slug}`);
    const karte = page.locator('#instanzen');
    await expect(karte.getByText(`Du bist gerade in`)).toContainText(w.name);
    await karte.getByTestId('instanz-wechseln-haupt').click();
    await expect(page).toHaveURL(/\/i\/haupt\//);
    await expect.poll(() => akzent(page)).not.toBe(AKZENT);
    await page.goto('/profil/einstellungen');
    await expect(page.locator('#instanzen')).toContainText('Du bist gerade in Initiative');
    await page.locator('#instanzen').getByTestId(`instanz-wechseln-${w.slug}`).click();
    await expect(page).toHaveURL(new RegExp(`/i/${w.slug}/`));
    await expect.poll(() => akzent(page)).toBe(AKZENT);
  });
});

test('installierte App der ersten Instanz: Mitteilung aus einer anderen ist nur ein Besuch', async ({
  page,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  await ersteSchritteGesehen(page, [w.adminId], w.slug);
  // Wie vom Startbildschirm geöffnet.
  await page.addInitScript(() => {
    const echt = window.matchMedia.bind(window);
    window.matchMedia = (q: string) =>
      q.includes('display-mode: standalone')
        ? ({
            ...echt('all'),
            matches: true,
            media: q,
            addEventListener() {},
            removeEventListener() {},
          } as MediaQueryList)
        : echt(q);
  });
  await page.goto('/');
  await page.locator('#username').fill(w.adminName);
  await page.locator('#password').fill('passwort123');
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.locator('.app-inhalt')).toBeVisible();
  await expect(page.getByTestId('besuch-leiste')).toHaveCount(0);

  // Android öffnet die Mitteilung in dieser App.
  await page.goto(`/chats?instanz=${w.slug}`);
  const leiste = page.getByTestId('besuch-leiste');
  // Dort (auf diesem Gerät) noch nicht angemeldet: auch dann ein Rückweg.
  await expect(leiste).toContainText(w.name);
  await page.evaluate((slug) => {
    const { accessToken } = JSON.parse(localStorage.getItem('initiative.tokens')!);
    localStorage.setItem(
      `initiative.tokens@${slug}`,
      JSON.stringify({ accessToken, expiresAt: 0 }),
    );
  }, w.slug);
  await page.reload();
  await expect(page.locator('.app-inhalt')).toBeVisible();
  await expect(leiste).toBeVisible();
  await leiste.getByRole('button', { name: /^Zurück zu/ }).click();
  await expect(page).toHaveURL(/\/i\/haupt\//);
  await expect(page.locator('.app-inhalt')).toBeVisible();
  await expect(leiste).toHaveCount(0);

  // Später wieder nach vorn geholt: von allein zurück.
  await page.goto(`/chats?instanz=${w.slug}`);
  await expect(leiste).toBeVisible();
  await page.evaluate(() => {
    const sicht = (zustand: string) => {
      Object.defineProperty(document, 'visibilityState', { value: zustand, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    sicht('hidden');
    const jetzt = Date.now();
    Date.now = () => jetzt + 60_000;
    sicht('visible');
  });
  await expect(page).toHaveURL(/\/i\/haupt\//, { timeout: 10_000 });
});

test('App von vor den eigenen Pfaden: Wer nur in einer anderen Instanz ist, bleibt angemeldet', async ({
  page,
  context,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  const name = `nur${w.mitglied.username}`;
  const neu = await context.request.post(`${API}/auth/register`, {
    headers: { [KOPF]: w.slug },
    data: { username: name, password: 'passwort123', displayName: 'Nur dort', inviteCode: w.code },
  });
  expect(neu.ok(), `Registrieren: ${neu.status()} ${await neu.text()}`).toBeTruthy();
  await context.clearCookies();
  await ersteSchritteGesehen(page, [(await neu.json()).user.id as string], w.slug);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
  });
  await page.goto('/');
  await page.locator('#username').fill(name);
  await page.locator('#password').fill('passwort123');
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/i/${w.slug}/`), { timeout: 20_000 });
  await expect(page.locator('.app-inhalt')).toBeVisible();

  // Neuer Start vom Symbol: eigenes Fenster, Adresse `/`.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(`/i/${w.slug}/`), { timeout: 20_000 });
  await expect(page.locator('.app-inhalt')).toBeVisible();
});

test('jede Instanz hat ihr eigenes Manifest, und dessen start_url öffnet sie', async ({
  page,
  browser,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;

  const appId = async (seite: Page, slug: string) => {
    await seite.goto(`/?instanz=${slug}`);
    await expect
      .poll(() =>
        seite.evaluate(
          () => document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.href ?? '',
        ),
      )
      .toContain('/api/v1/instanz/manifest.webmanifest');
    // Was Chromium selbst aus dem Manifest liest (wie beim Installieren).
    const cdp = await seite.context().newCDPSession(seite);
    await expect
      .poll(async () => (await cdp.send('Page.getAppManifest')).url)
      .toContain('/instanz/manifest.webmanifest');
    const manifest = await cdp.send('Page.getAppManifest');
    expect(manifest.errors, JSON.stringify(manifest.errors)).toEqual([]);
    const daten = JSON.parse(manifest.data ?? '{}') as {
      id: string;
      start_url: string;
      scope: string;
    };
    const { appId: id } = await cdp.send('Page.getAppId');
    return { id: id ?? daten.id, roh: daten };
  };

  const haupt = await appId(page, 'haupt');
  const zweite = await browser.newPage();
  const verein = await appId(zweite, w.slug);
  expect(haupt.id).toBeTruthy();
  expect(verein.id).toBeTruthy();
  expect(verein.id).not.toBe(haupt.id);
  expect(verein.id).toContain(`instanz=${w.slug}`);
  expect(verein.roh.start_url).toContain(`/i/${w.slug}/`);
  expect(verein.roh.scope).toBe(verein.roh.start_url);

  // Das App-Symbol öffnet start_url – frisch, ohne gemerkte Wahl.
  const frisch = await browser.newContext();
  const symbol = await frisch.newPage();
  await symbol.goto(verein.roh.start_url);
  await expect(symbol).toHaveTitle(w.name);
  await expect
    .poll(() => symbol.evaluate(() => document.documentElement.dataset.instanz))
    .toBe(w.slug);
  await frisch.close();
  await zweite.close();
});

test('ein Instanz-Admin verwaltet seine Instanz, aber nichts Sicherheitskritisches', async ({
  page,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  const http = await request.newContext();
  try {
    // Der globale Admin ernennt das Mitglied zum Admin der neuen Instanz.
    const ernennen = await http.put(`${API}/admin/instanzen/${w.id}/admins/${w.mitglied.id}`, {
      headers: { authorization: `Bearer ${w.adminToken}` },
    });
    expect(ernennen.ok(), `Ernennen: ${ernennen.status()}`).toBeTruthy();
    await ersteSchritteGesehen(page, [w.mitglied.id, w.adminId], w.slug);

    const token = await anmelden(http, w.mitglied.username, w.slug);
    const kopf = { authorization: `Bearer ${token}`, [KOPF]: w.slug };
    // Der Server lehnt das Sicherheitskritische ab …
    for (const [art, pfad] of [
      ['GET', '/admin/storage-check'],
      ['GET', '/admin/instanzen'],
    ] as const) {
      const antwort = await http.fetch(`${API}${pfad}`, { method: art, headers: kopf });
      expect(antwort.status(), `${art} ${pfad}`).toBe(403);
      expect((await antwort.json()).error.code).toBe('nur_global');
    }

    // … und die Oberfläche zeigt es gar nicht erst.
    await page.goto(`/?instanz=${w.slug}`);
    await page.evaluate(
      ([schluessel, wert]) => localStorage.setItem(schluessel, wert),
      [
        `initiative.tokens@${w.slug}`,
        JSON.stringify({ accessToken: token, expiresAt: Date.now() + 3_600_000 }),
      ],
    );
    await page.goto(`/verwaltung?instanz=${w.slug}`);
    await expect(page.locator('#adm-marke-title')).toContainText(w.name);
    await expect(page.locator('#adm-invite-title')).toBeVisible();
    for (const kritisch of ['#adm-storage-title', '#adm-kalt-title', '#adm-zf-title']) {
      await expect(page.locator(kritisch)).toHaveCount(0);
    }
    await expect(page.locator('#adm-instanzen-title')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Notfall-Code/ })).toHaveCount(0);

    // Der globale Admin dagegen sieht die Instanzen und legt eine an.
    await page.evaluate(() => localStorage.clear());
    await page.goto('/?instanz=haupt');
    await page.evaluate(
      (wert) => localStorage.setItem('initiative.tokens', wert),
      JSON.stringify({ accessToken: w.adminToken, expiresAt: Date.now() + 3_600_000 }),
    );
    await page.goto('/verwaltung?instanz=haupt');
    const liste = page.locator('#instanzen-verwaltung');
    await expect(liste).toContainText(w.name);
    await expect(page.locator('#adm-storage-title')).toBeVisible();
    const k = Math.random().toString(36).slice(2, 7);
    await liste.locator('#instanz-neu-name').fill(`Chor ${k}`);
    await liste.locator('#instanz-neu-slug').fill(`chor${k}`);
    await liste.getByRole('button', { name: 'Instanz anlegen' }).click();
    await expect(liste).toContainText(`Chor ${k}`);
  } finally {
    await http.dispose();
  }
});

test('weitere Instanz: Foto bearbeiten, Bild bleibt, Einladungslink und Fernseher gehen', async ({
  page,
}) => {
  test.skip(!!grund, grund ?? '');
  const w = welt!;
  const http = await request.newContext();
  try {
    await ersteSchritteGesehen(page, [w.adminId], w.slug);
    await page.goto(`/?instanz=${w.slug}`);
    // 32 × 32 aus der Leinwand – ein echtes PNG ohne Testdatei.
    const png = Buffer.from(
      await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = c.height = 32;
        c.getContext('2d')!.fillRect(4, 4, 20, 20);
        return c.toDataURL('image/png').split(',')[1]!;
      }),
      'base64',
    );
    const token = await anmelden(http, w.adminName, w.slug);
    const kopf = { authorization: `Bearer ${token}`, [KOPF]: w.slug };
    const upload = await json(
      await http.post(`${API}/media/uploads`, {
        headers: kopf,
        data: { kind: 'image', mime: 'image/png', size: png.length, fileName: 'fahrt.png' },
      }),
    );
    const id = upload.attachmentId as string;
    const hoch = await http.post(`${API}/media/uploads/${id}/data`, {
      headers: kopf,
      multipart: { file: { name: 'a.png', mimeType: 'image/png', buffer: png } },
    });
    expect(hoch.ok(), `Hochladen: ${hoch.status()}`).toBeTruthy();
    await http.post(`${API}/media/uploads/${id}/complete`, {
      headers: kopf,
      data: { width: 32, height: 32 },
    });
    const sammlung = await json(
      await http.post(`${API}/collections`, { headers: kopf, data: { name: 'Fahrt' } }),
    );
    await http.post(`${API}/collections/${sammlung.id}/items`, {
      headers: kopf,
      data: { attachmentId: id },
    });

    // Anmelden IM Browser: Bilder brauchen den Medien-Keks der Instanz.
    await page.evaluate(
      async ([slug, konto]) => {
        const antwort = await fetch('/api/v1/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-initiative-instanz': slug! },
          body: JSON.stringify({ username: konto, password: 'passwort123' }),
        });
        const { accessToken } = await antwort.json();
        localStorage.setItem(
          `initiative.tokens@${slug}`,
          JSON.stringify({ accessToken, expiresAt: Date.now() + 3_600_000 }),
        );
      },
      [w.slug, w.adminName],
    );
    const wege: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes(`/media/${id}`)) wege.push(r.url());
    });
    await page.goto(`/dateien/${sammlung.id}?instanz=${w.slug}`);
    await page.locator('.fil-tile-open').first().click();
    await page.getByRole('button', { name: 'Bild bearbeiten' }).click();
    await expect(page.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
    expect(wege.some((u) => u.includes(`/bytes?instanz=${w.slug}`))).toBe(true);
    expect(wege.some((u) => u.includes(`/miniatur?instanz=${w.slug}&kante=`))).toBe(true);

    // Nach Ablauf der Prüffrist (5 Minuten) fragt der Dienst-Arbeiter, ob das
    // Bild noch erlaubt ist – in SEINER Instanz. In der ersten gefragt, galt
    // es als entzogen und verschwand.
    const arbeiter = page.context().serviceWorkers()[0];
    expect(arbeiter, 'Dienst-Arbeiter').toBeTruthy();
    const adresse = `/api/v1/media/${id}?instanz=${w.slug}`;
    const holen = () => page.evaluate(async (u) => (await fetch(u)).status, adresse);
    expect(await holen()).toBe(200);
    await arbeiter!.evaluate(() => {
      const echt = Date.now;
      Date.now = () => echt() + 10 * 60_000;
    });
    expect(await holen()).toBe(200);

    // Einladungslink: trägt die Instanz, sonst kennt den Code niemand.
    const link = await page.evaluate(async () => {
      const weg = '/src/modules/messenger/GruppenVerwaltung.tsx';
      const modul = (await import(/* @vite-ignore */ weg)) as { linkAdresse(t: string): string };
      return modul.linkAdresse('abc');
    });
    expect(link).toContain(`/i/${w.slug}/join/abc`);

    // Fernseher: `/tv` weiss nichts von Instanzen, der Code gilt trotzdem.
    const tv = await page.context().browser()!.newPage();
    try {
      await tv.goto(new URL('/tv.html', page.url()).href);
      const code = tv.locator('#code');
      await expect(code).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      const r = await http.post(`${API}/tv/sitzungen/${await code.textContent()}/programm`, {
        headers: kopf,
        data: { attachmentIds: [id] },
      });
      expect(r.ok(), `Fernseher: ${r.status()}`).toBeTruthy();
      await expect(tv.locator('#buehne')).toBeVisible({ timeout: 15_000 });
      await expect(tv.locator('#anmeldung')).toBeHidden();
    } finally {
      await tv.close();
    }
  } finally {
    await http.dispose();
  }
});
