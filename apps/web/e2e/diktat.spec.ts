import { createHash } from 'node:crypto';
import { expect, request, test } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/** Diktieren in die Eingabezeile. Der Worker ist nachgebaut, Mikrofon und Weg sind echt. */

const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;
const DATEIEN = ['modell', 'vad'].map((typ) => ({
  typ,
  name: `${typ}.gz`,
  groesse: typ.length,
  sha256: createHash('sha256').update(typ).digest('hex'),
}));

test('Diktieren: Modell laden, Sätze landen an der Schreibmarke, Ton aus am Ende', async ({
  page,
  context,
}) => {
  const http = await request.newContext();
  const konten = [];
  for (const name of ['Anna', 'Bodo']) {
    const antwort = await http.post(`${API}/auth/register`, {
      data: {
        username: `dik${Math.random().toString(36).slice(2, 9)}`,
        password: 'passwort123',
        displayName: name,
      },
    });
    expect(antwort.ok()).toBeTruthy();
    konten.push(await antwort.json());
  }
  const [a, b] = konten;
  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: { authorization: `Bearer ${a.accessToken}` },
      data: { type: 'direct', memberIds: [b.user.id] },
    })
  ).json();

  await context.route('**/sprache-zu-text/katalog', (r) =>
    r.fulfill({
      json: {
        an: true,
        stand: 'test',
        lizenz: 'MIT',
        pakete: [],
        live: [{ id: 'live', sprachen: ['fr', 'de'], groesse: 9, dateien: DATEIEN }],
      },
    }),
  );
  await context.route('**/sprache-zu-text/datei/*', (r) =>
    r.fulfill({ body: DATEIEN.find((d) => r.request().url().endsWith(d.sha256))?.typ ?? '' }),
  );
  // Zwei Sätze auf einmal, dann nur noch eine Vorschau; der Rest kommt am Ende.
  await context.route(/tinyasr\.worker/, (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: `let n = 0;
        const satz = (text) => ({ type: 'commit', words: [{ text, start: 0, end: 1 }] });
        self.onmessage = ({ data }) => {
          if (data.art === 'laden') return self.postMessage({ art: 'bereit' });
          if (data.art === 'neu') { self.sprache = data.sprache; return; }
          const ereignisse = data.art === 'ende' ? [satz('Bis dann.')]
            : ++n === 3 ? [satz('Eins ' + self.sprache + '.'), satz('Zwei.')]
            : n > 3 ? [{ type: 'partial', open: [{ text: 'Bis', start: 0, end: 1 }], tail: [] }] : [];
          self.postMessage({ art: 'stand', sitzung: data.sitzung, ms: 1,
            samples: data.ton?.length ?? 0, ereignisse, ende: data.art === 'ende' });
        };`,
    }),
  );
  await context.addInitScript(() => {
    const echt = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (was) => {
      const strom = await echt(was);
      (window as unknown as { __strom: MediaStream }).__strom = strom;
      return strom;
    };
  });

  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.evaluate((werte) => localStorage.setItem('initiative.tokens', JSON.stringify(werte)), {
    accessToken: a.accessToken,
    refreshToken: a.refreshToken,
    expiresAt: Date.now() + 3_600_000,
  });
  await page.goto(`/chats/${chat.id}`);
  const feld = page.getByRole('combobox', { name: 'Nachricht schreiben' });
  await feld.fill('Hallo!');
  await page.getByRole('button', { name: 'Diktieren' }).click();
  const leiste = page.getByRole('region', { name: 'Diktieren' });
  await leiste.getByRole('button', { name: 'Herunterladen' }).click();
  await expect(feld).toHaveValue('Hallo! Eins de. Zwei.', { timeout: 15_000 });
  await expect(leiste.getByText('Bis', { exact: true })).toBeVisible();
  if (process.env.BILDER) await page.screenshot({ path: `${process.env.BILDER}/diktat.png` });
  await leiste.getByRole('button', { name: 'Fertig' }).click();
  await expect(feld).toHaveValue('Hallo! Eins de. Zwei. Bis dann.');
  await expect(leiste).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      (window as unknown as { __strom: MediaStream }).__strom
        .getTracks()
        .every((t) => t.readyState === 'ended'),
    ),
  ).toBe(true);
});
