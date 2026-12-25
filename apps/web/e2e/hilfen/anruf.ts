import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/** Konten, Chats und Fenster für die Anruf-Tests. */
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

export interface Sitzung {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string };
}

export async function konto(http: APIRequestContext, name: string): Promise<Sitzung> {
  const zusatz = Math.random().toString(36).slice(2, 9);
  const antwort = await http.post(`${API}/auth/register`, {
    data: {
      username: `${name.toLowerCase()}${zusatz}`,
      password: 'passwort123',
      displayName: `${name} ${zusatz}`,
    },
  });
  expect(antwort.ok(), `Registrierung: ${antwort.status()}`).toBeTruthy();
  return antwort.json();
}

export async function chatAnlegen(
  http: APIRequestContext,
  von: Sitzung,
  mit: Sitzung[],
  titel?: string,
): Promise<string> {
  const antwort = await http.post(`${API}/conversations`, {
    headers: { authorization: `Bearer ${von.accessToken}` },
    data: {
      type: titel ? 'group' : 'direct',
      memberIds: mit.map((s) => s.user.id),
      ...(titel ? { title: titel } : {}),
    },
  });
  expect(antwort.ok(), `Chat: ${antwort.status()}`).toBeTruthy();
  return (await antwort.json()).id as string;
}

/** Ein eigenes Gerät, angemeldet, mit Kamera, Mikrofon und Mitteilungen. */
export async function geraet(
  browser: Browser,
  s: Sitzung,
  pfad: string,
  viewport?: { width: number; height: number },
  /** Attrappen einhängen, bevor die erste Seite lädt. */
  vorher?: (context: BrowserContext) => Promise<void>,
): Promise<Page> {
  const context = await browser.newContext({
    permissions: ['camera', 'microphone', 'notifications'],
    ...(viewport ? { viewport } : {}),
  });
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
  await vorher?.(context);
  const page = await context.newPage();
  await page.goto(pfad);
  return page;
}
