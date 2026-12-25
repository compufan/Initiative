import { createHash } from 'node:crypto';
import { expect, request, test, type Browser, type Page } from '@playwright/test';
import { chatAnlegen, geraet, konto, type Sitzung } from './hilfen/anruf.js';
import { dialogZu } from './hilfen/dialog.js';

/**
 * Untertitel und Protokoll im Anruf, zwischen echten Browsern über die echte
 * Leitung (Datenkanal bzw. Medienserver). Nur das Sprachmodell ist eine
 * Attrappe: Sie macht aus jedem Abschnitt „Satz n von NAME“. Der Ton davor –
 * Mikrofon, Pausen erkennen, umtasten – ist echt; gesprochen wird mit einem
 * eingespeisten Ton (`sprechen`).
 *
 * Alles, was ein Gerät hinausschickt, wird mitgelesen: Vor der Zustimmung
 * darf darin kein Satz stehen, und an den Server darf nie einer gehen.
 *
 * Mit Medienserver (`E2E_LIVEKIT=1`) auch Konferenz mit Gast und
 * verschlüsselter Gruppenanruf.
 */
const MIT_LIVEKIT = process.env.E2E_LIVEKIT === '1';
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const MODELL = ['encoder', 'decoder', 'vocab'].map((typ) => ({
  typ,
  name: `${typ}.bin`,
  groesse: typ.length,
  sha256: sha(typ),
}));
const PAKET = {
  id: 'whisper-base',
  name: 'Whisper Base',
  hinweis: '',
  schichten: 6,
  koepfe: 8,
  kopfgroesse: 64,
  fuer: 'schwach',
  groesse: MODELL.reduce((n, d) => n + d.groesse, 0),
  dateien: MODELL,
};
const LIVE_DATEIEN = ['modell', 'vad'].map((typ) => ({
  typ,
  name: `${typ}.gz`,
  groesse: typ.length,
  sha256: sha(typ),
}));
const LIVE = { id: 'tinyasr-fr-de', sprachen: ['fr', 'de'], groesse: 9, dateien: LIVE_DATEIEN };
const WORTE = 'worte';
const SPRACHPAKETE = [
  {
    von: 'de',
    nach: 'en',
    groesse: WORTE.length,
    dateien: [{ typ: 'model', name: 'm', groesse: WORTE.length, sha256: sha(WORTE) }],
  },
];

interface Mithoerer {
  __gesendet: string[];
  __abschnitte: number;
  __sprechen: (ms: number) => Promise<void>;
}

/** Was von hier an den Server ging (Anfragen und Echtzeit). */
const anServer = new WeakMap<Page, string[]>();

async function geraetMitAttrappe(
  browser: Browser,
  s: Sitzung,
  pfad: string,
  { modell = true, handy = false, live = false } = {},
): Promise<Page> {
  const vorname = s.user.displayName.split(' ')[0];
  const liste: string[] = [];
  const seite = await geraet(
    browser,
    s,
    pfad,
    handy ? { width: 360, height: 640 } : undefined,
    async (context) => {
      await context.route('**/sprache-zu-text/katalog', (r) =>
        r.fulfill({
          json: {
            an: true,
            stand: 'test',
            lizenz: 'MIT',
            pakete: [PAKET],
            ...(live ? { live: [LIVE], liveLizenz: 'GPL-3.0-or-later' } : {}),
          },
        }),
      );
      await context.route('**/sprache-zu-text/datei/*', (r) => {
        const d = [...MODELL, ...LIVE_DATEIEN].find((m) => r.request().url().endsWith(m.sha256));
        return r.fulfill({ body: d?.typ ?? '' });
      });
      await context.route('**/uebersetzen/sprachen', (r) =>
        r.fulfill({
          json: { an: true, geraet: true, sprachen: [{ code: 'de', name: 'Deutsch' }] },
        }),
      );
      await context.route('**/uebersetzen/geraet/katalog', (r) =>
        r.fulfill({ json: { an: true, pakete: SPRACHPAKETE } }),
      );
      await context.route('**/uebersetzen/geraet/datei/*', (r) => r.fulfill({ body: WORTE }));
      const js = (body: string) => ({ contentType: 'text/javascript', body });
      await context.route(/whisper\.worker/, (r) =>
        r.fulfill(
          js(`let n = 0;
            self.onmessage = ({ data }) => {
              if (data.art !== 'start') return;
              const text = data.ton.length > 3200 ? 'Satz ' + ++n + ' von ${vorname}.' : '';
              setTimeout(() => self.postMessage(
                { id: data.id, art: 'fertig', text, sprache: 'de', sicher: 1 }), 50);
            };`),
        ),
      );
      // Schreibt beim Sprechen mit; nach einer Pause steht der Satz.
      await context.route(/tinyasr\.worker/, (r) =>
        r.fulfill(
          js(`let n = 0, laut = 0, still = 0, zeit = 0, von = 0;
            const wort = (text) => ({ text, start: von, end: zeit });
            self.onmessage = ({ data }) => {
              if (data.art === 'laden') return self.postMessage({ art: 'bereit' });
              if (data.art === 'neu') { laut = still = zeit = 0; return; }
              const ereignisse = [];
              const fertig = () => {
                if (laut) ereignisse.push({ type: 'commit',
                  words: [wort('Live ' + ++n), wort('von ${vorname}.')] });
                laut = still = 0;
              };
              if (data.art === 'ende') fertig();
              else {
                const da = data.ton.some((x) => Math.abs(x) > 0.05);
                if (da && !laut) von = zeit;
                zeit += data.ton.length / 16000;
                if (da) { laut++; still = 0;
                  ereignisse.push({ type: 'partial', open: [wort('Liv')], tail: [] }); }
                else if (laut && ++still > 2) fertig();
              }
              self.postMessage({ art: 'stand', sitzung: data.sitzung, ms: 1,
                samples: data.ton?.length ?? 0, ereignisse, ende: data.art === 'ende' });
            };`),
        ),
      );
      if (live) {
        await context.route('**/anrufe/*/mitschrift', (r) => {
          if (r.request().method() === 'GET')
            return r.fulfill({ json: { moeglich: true, sprachen: ['de'] } });
          liste.push(`TON ${r.request().postDataBuffer()?.length ?? 0}`);
          return r.fulfill({ json: { text: `Genauer von ${vorname}.` } });
        });
      }
      if (live) {
        await context.route('**/api/v1/zusammenfassung**', (r) => {
          const anfrage = r.request();
          if (anfrage.method() === 'POST') {
            liste.push(`KURZ ${anfrage.postData()}`);
            return r.fulfill({ status: 202, json: { id: 'k1' } });
          }
          if (anfrage.method() === 'DELETE') return r.fulfill({ status: 204, body: '' });
          return r.fulfill({
            json: anfrage.url().endsWith('/k1')
              ? { stand: 'fertig', text: 'Kurz: Beide haben geredet.' }
              : { an: true, hoechstens: 40000 },
          });
        });
      }
      await context.route(/bergamot\.worker/, (r) =>
        r.fulfill(
          js(`self.onmessage = ({ data }) => self.postMessage(
            { id: data.id, art: 'fertig', text: data.text.replace('Satz', 'Sentence'), entladen: [] });`),
        ),
      );
      await context.addInitScript(
        ({ dateien, da }) => {
          const w = window as unknown as Mithoerer;
          w.__gesendet = [];
          w.__abschnitte = 0;
          if (da && 'caches' in window) {
            void caches.open('sprachmodelle-v1').then((c) => {
              for (const d of dateien) {
                void c.put(`https://sprachmodelle.invalid/${d.sha256}`, new Response(d.typ));
              }
            });
          }
          // Mitlesen, was auf die Leitung zum Gegenüber bzw. Medienserver geht.
          const senden = RTCDataChannel.prototype.send;
          RTCDataChannel.prototype.send = function (this: RTCDataChannel, daten: never) {
            const d = daten as string | ArrayBuffer | ArrayBufferView;
            w.__gesendet.push(typeof d === 'string' ? d : new TextDecoder('latin1').decode(d));
            return senden.call(this, daten);
          } as typeof senden;
          // Zählen, was überhaupt umgewandelt wird.
          const post = Worker.prototype.postMessage;
          Worker.prototype.postMessage = function (this: Worker, ...a: never[]) {
            const m = a[0] as { art?: string; ton?: Float32Array } | undefined;
            if (m?.art === 'start' && (m.ton?.length ?? 0) > 3200) w.__abschnitte += 1;
            return (post as (...x: never[]) => void).apply(this, a);
          } as typeof post;
          // Ein Mikrofon, das genau dann etwas hört, wenn der Test „spricht“.
          const regler: GainNode[] = [];
          const medien = navigator.mediaDevices;
          const echt = medien.getUserMedia.bind(medien);
          medien.getUserMedia = async (wunsch) => {
            const strom = wunsch?.video ? await echt({ video: wunsch.video }) : new MediaStream();
            if (wunsch?.audio) {
              const k = new AudioContext();
              void k.resume();
              const laut = k.createGain();
              laut.gain.value = 0;
              const quelle = k.createOscillator();
              quelle.frequency.value = 300;
              const ziel = k.createMediaStreamDestination();
              quelle.connect(laut).connect(ziel);
              quelle.start();
              regler.push(laut);
              strom.addTrack(ziel.stream.getAudioTracks()[0]);
            }
            return strom;
          };
          w.__sprechen = async (ms) => {
            for (const r of regler) r.gain.value = 0.3;
            await new Promise((weiter) => setTimeout(weiter, ms));
            for (const r of regler) r.gain.value = 0;
            // Die Pause, an der geschnitten wird, und die Umwandlung.
            await new Promise((weiter) => setTimeout(weiter, 1500));
          };
        },
        { dateien: MODELL, da: modell },
      );
      context.on('page', (p) => {
        anServer.set(p, liste);
        p.on('request', (a) => liste.push(a.postData() ?? ''));
        p.on('websocket', (ws) => {
          if (!ws.url().includes('/rtc')) ws.on('framesent', (f) => liste.push(String(f.payload)));
        });
      });
    },
  );
  return seite;
}

const sprechen = (seite: Page, ms = 1200) =>
  seite.evaluate((dauer) => (window as unknown as Mithoerer).__sprechen(dauer), ms);
const gesendet = (seite: Page) =>
  seite.evaluate(() => (window as unknown as Mithoerer).__gesendet.join('\n'));
const abschnitte = (seite: Page) =>
  seite.evaluate(() => (window as unknown as Mithoerer).__abschnitte);
const saetzeAnServer = (seite: Page) =>
  (anServer.get(seite) ?? []).filter((t) => /Satz \d/.test(t)).length;

const blatt = (seite: Page) => seite.getByTestId('mitschrift-blatt');
async function blattAuf(seite: Page): Promise<void> {
  if (await blatt(seite).isVisible()) return;
  await seite.getByTestId('mitschrift-knopf').click();
  await expect(blatt(seite)).toBeVisible();
}
async function blattZu(seite: Page): Promise<void> {
  await dialogZu(seite);
  await expect(blatt(seite)).toHaveCount(0);
}
const untertitel = (seite: Page, text: string | RegExp) =>
  seite.getByTestId('untertitel').filter({ hasText: text });
const anzeige = (seite: Page) => seite.getByTestId('protokoll-anzeige');
const laeuft = (seite: Page) =>
  expect(anzeige(seite)).toHaveAttribute('data-status', 'laeuft', { timeout: 15_000 });

async function protokollVorschlagen(seite: Page): Promise<void> {
  await blattAuf(seite);
  await blatt(seite).getByRole('button', { name: 'Alle um Zustimmung bitten' }).click();
  await blattZu(seite);
}

async function zuZweit(browser: Browser, optionen: { modellB?: boolean; live?: boolean } = {}) {
  const { live } = optionen;
  const http = await request.newContext();
  const [anna, bodo] = await Promise.all([konto(http, 'Anna'), konto(http, 'Bodo')]);
  const chat = await chatAnlegen(http, anna, [bodo]);
  const a = await geraetMitAttrappe(browser, anna, `/chats/${chat}`, { handy: true, live });
  const b = await geraetMitAttrappe(browser, bodo, '/chats', {
    modell: optionen.modellB,
    live,
  });
  await expect(b.getByRole('heading', { name: 'Chats' })).toBeVisible();
  return { http, anna, bodo, chat, a, b };
}

async function anrufen(a: Page, b: Page): Promise<void> {
  await a.getByRole('button', { name: 'Anrufen', exact: true }).click();
  await b.getByRole('button', { name: 'Annehmen' }).click({ timeout: 20_000 });
  for (const seite of [a, b]) {
    await expect(seite.getByTestId('mitschrift-knopf')).toBeVisible({ timeout: 20_000 });
  }
}

const nachrichten = async (
  http: Awaited<ReturnType<typeof request.newContext>>,
  wer: Sitzung,
  chat: string,
): Promise<string> =>
  (
    await http.get(`${API}/conversations/${chat}/messages`, {
      headers: { authorization: `Bearer ${wer.accessToken}` },
    })
  ).text();

test('Untertitel: nur die eigene Stimme, nur wenn eingeschaltet, nie über den Server', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { a, b } = await zuZweit(browser, { modellB: false });
  await anrufen(a, b);

  // Nichts eingeschaltet: Es wird weder umgewandelt noch gesendet.
  await sprechen(a);
  expect(await abschnitte(a)).toBe(0);

  // Bodo bittet darum; Anna wird gefragt und schaltet ein.
  await blattAuf(b);
  await blatt(b).getByRole('button', { name: 'Um Untertitel bitten' }).click();
  await blattZu(b);
  const frage = a.getByTestId('untertitel-bitte');
  await expect(frage).toContainText('möchte Untertitel');
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/bitte.png` });
  await frage.getByRole('button', { name: 'Einschalten' }).click();
  await blattAuf(a);
  await expect(a.getByTestId('untertitel-laeuft')).toBeVisible();
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/blatt.png` });
  await blattZu(a);
  await sprechen(a);
  await expect(untertitel(b, 'Satz 1 von Anna.')).toContainText(/^Anna/);
  await expect(untertitel(a, 'Satz 1 von Anna.')).toContainText('Du');
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/untertitel.png` });
  await expect(a.getByRole('button', { name: 'Auflegen' })).toBeInViewport({ ratio: 1 });
  // Bodo hört Anna, schreibt sie aber nicht mit.
  expect(await abschnitte(b)).toBe(0);

  // Stumm: nichts.
  const vorher = await abschnitte(a);
  await a.getByRole('button', { name: 'Stumm', exact: true }).click();
  await sprechen(a);
  expect(await abschnitte(a)).toBe(vorher);
  await a.getByRole('button', { name: 'Stumm', exact: true }).click();
  await sprechen(a);
  await expect(untertitel(b, 'Satz 2 von Anna.')).toBeVisible();

  // Lesen auf Englisch: Das Paket fehlt, wird angeboten, übersetzt wird hier.
  await blattAuf(b);
  await blatt(b).getByLabel('Lesen auf').selectOption('en');
  await blattZu(b);
  await sprechen(a);
  await b.getByRole('button', { name: /^Herunterladen/ }).click();
  await expect(untertitel(b, 'Sentence 3 von Anna.')).toBeVisible();

  // Anna bittet Bodo, der will nicht – und wird nicht noch einmal gefragt.
  await blattAuf(a);
  await blatt(a).getByRole('button', { name: 'Um Untertitel bitten' }).click();
  await b.getByTestId('untertitel-bitte').getByRole('button', { name: 'Nein' }).click();
  await expect(blatt(a)).toContainText('Möchte nicht: Bodo');
  await expect(blatt(a).getByRole('button', { name: 'Um Untertitel bitten' })).toHaveCount(0);

  // Ausschalten gilt sofort.
  await blatt(a).getByLabel('Untertitel für meine Stimme').uncheck();
  const aus = await abschnitte(a);
  await sprechen(a);
  expect(await abschnitte(a)).toBe(aus);

  // Bodo hat das Modell nicht: Es wird mit Grösse angeboten und geladen.
  await blattAuf(b);
  await blatt(b).getByLabel('Untertitel für meine Stimme').check();
  await expect(b.getByTestId('mitschrift-modell-fehlt')).toContainText('Whisper Base');
  await b
    .getByTestId('mitschrift-modell-fehlt')
    .getByRole('button', { name: /Herunterladen/ })
    .click();
  await expect(b.getByTestId('untertitel-laeuft')).toBeVisible();
  await sprechen(b);
  await expect(untertitel(a, 'Satz 1 von Bodo.')).toHaveCount(1);

  for (const seite of [a, b]) {
    expect(saetzeAnServer(seite)).toBe(0);
    await seite.context().close();
  }
});

test('Protokoll zu zweit: erst mit Zustimmung, Entwurf ändern, in den Chat stellen', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { http, anna, chat, a, b } = await zuZweit(browser);
  await anrufen(a, b);
  await protokollVorschlagen(a);
  await expect(anzeige(a)).toContainText('wartet auf Zustimmung');
  const frage = b.getByTestId('protokoll-frage');
  await expect(frage).toContainText('in euren Chat');
  await expect(frage).toContainText('§ 201 StGB');
  if (process.env.BILDER) await b.screenshot({ path: `${process.env.BILDER}/frage.png` });

  // Vor dem Ja: niemand schreibt mit, nichts geht hinaus – auch nicht nach
  // dem Wegwischen, das keine Antwort ist.
  await Promise.all([sprechen(a), sprechen(b)]);
  await b.keyboard.press('Escape');
  await expect(frage).toHaveCount(0);
  await expect(anzeige(b)).toContainText('Antworten');
  await Promise.all([sprechen(a), sprechen(b)]);
  for (const seite of [a, b]) {
    expect(await abschnitte(seite)).toBe(0);
    expect(await gesendet(seite)).not.toContain('Satz');
  }

  await anzeige(b).click();
  await frage.getByRole('button', { name: 'Ich stimme zu' }).click();
  for (const seite of [a, b]) await laeuft(seite);
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/laeuft.png` });
  // Auch verkleinert ist es zu sehen.
  await b.getByRole('button', { name: 'Zur App' }).click();
  await expect(b.getByTestId('anruf-leiste')).toContainText('Protokoll läuft');
  await sprechen(b);
  await sprechen(a);
  // Ein Protokoll sind keine Untertitel: Eingeblendet wird nichts.
  await expect(a.getByTestId('untertitel')).toHaveCount(0);

  await blattAuf(a);
  await blatt(a).getByRole('button', { name: 'Protokoll beenden' }).click();
  const entwurf = a.getByTestId('protokoll-entwurf');
  const zeilen = entwurf.getByRole('textbox');
  await expect(zeilen).toHaveCount(2);
  await expect(zeilen.nth(0)).toHaveValue('Satz 1 von Bodo.');
  await expect(zeilen.nth(1)).toHaveValue('Satz 1 von Anna.');
  await zeilen.nth(0).fill('Bodo sagt guten Tag.');
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/entwurf.png` });
  expect(await nachrichten(http, anna, chat)).not.toContain('Protokoll');
  expect(saetzeAnServer(a) + saetzeAnServer(b)).toBe(0);

  await a.getByRole('button', { name: 'In den Chat stellen' }).click();
  await expect(entwurf).toHaveCount(0);
  await expect.poll(() => nachrichten(http, anna, chat)).toContain('Protokoll des Anrufs');
  const text = await nachrichten(http, anna, chat);
  for (const teil of ['Bodo sagt guten Tag.', 'Satz 1 von Anna.', 'dem Mitschreiben zugestimmt']) {
    expect(text).toContain(teil);
  }
  await expect(anzeige(a)).toHaveCount(0);

  // Ein zweites: Bodo zieht zurück und lässt seine Zeilen löschen.
  await b
    .getByRole('button', { name: /Zurück zum Anruf/ })
    .first()
    .click();
  await protokollVorschlagen(a);
  await b.getByRole('button', { name: 'Ich stimme zu' }).click();
  for (const seite of [a, b]) await laeuft(seite);
  await sprechen(b);
  await sprechen(a);
  await blattAuf(b);
  await blatt(b).getByRole('button', { name: 'Zurückziehen und meine Zeilen löschen' }).click();
  await expect(entwurf).toContainText('Zustimmung zurückgezogen');
  await expect(zeilen).toHaveCount(1);
  await expect(zeilen).toHaveValue('Satz 2 von Anna.');
  await expect(b.getByText('Deine Zeilen sind aus dem Entwurf gelöscht.')).toBeVisible();
  await blattZu(b);
  const stand = await Promise.all([a, b].map(abschnitte));
  await Promise.all([sprechen(a), sprechen(b)]);
  expect(await Promise.all([a, b].map(abschnitte))).toEqual(stand);
  await a.getByRole('button', { name: 'Verwerfen' }).click();
  await a.getByRole('button', { name: 'Wirklich verwerfen?' }).click();
  await expect(entwurf).toHaveCount(0);

  // Ein drittes: Bodo sagt Nein – es kommt nicht zustande.
  await protokollVorschlagen(a);
  await b.getByRole('button', { name: 'Nein, kein Protokoll' }).click();
  await expect(a.getByText('Nicht alle im Anruf sind einverstanden')).toBeVisible();
  await expect(anzeige(a)).toHaveCount(0);
  await expect(anzeige(b)).toHaveCount(0);
  expect(await nachrichten(http, anna, chat)).not.toContain('Satz 2 von Anna.');
  for (const seite of [a, b]) await seite.context().close();
});

test('Protokoll: aufgelegt – der Entwurf bleibt bei dem, der es führt', async ({ browser }) => {
  test.setTimeout(90_000);
  const { a, b } = await zuZweit(browser);
  await anrufen(a, b);
  await protokollVorschlagen(a);
  await b.getByRole('button', { name: 'Ich stimme zu' }).click();
  await laeuft(a);
  await sprechen(a);
  await b.getByRole('button', { name: 'Auflegen' }).click();
  await expect(a.getByTestId('protokoll-entwurf').getByRole('textbox')).toHaveValue(
    'Satz 1 von Anna.',
  );
  await expect(b.getByTestId('protokoll-entwurf')).toHaveCount(0);
  for (const seite of [a, b]) await seite.context().close();
});

test('live: Wörter schon beim Sprechen; Ton an den Server nur, wenn alle das wollen', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { http, anna, chat, a, b } = await zuZweit(browser, { live: true });
  await anrufen(a, b);
  const toene = (seite: Page) => (anServer.get(seite) ?? []).filter((t) => /^TON /.test(t)).length;

  // Das neue Modell wird angeboten, auch wenn Whisper schon da ist.
  for (const seite of [a, b]) {
    await blattAuf(seite);
    await blatt(seite).getByLabel('Untertitel für meine Stimme').check();
    const fehlt = seite.getByTestId('mitschrift-modell-fehlt');
    await expect(fehlt).toContainText('Live-Erkennung Deutsch');
    await fehlt.getByRole('button', { name: /Herunterladen/ }).click();
    await expect(seite.getByTestId('untertitel-laeuft')).toContainText('während du sprichst');
    if (process.env.BILDER)
      await seite.screenshot({ path: `${process.env.BILDER}/live-blatt.png` });
    await blattZu(seite);
  }
  const spricht = sprechen(a, 2500);
  await expect(b.getByTestId('untertitel-teil')).toContainText('Liv');
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/live-teil.png` });
  await spricht;
  await expect(untertitel(b, 'Live 1 von Anna.')).toHaveCount(1);
  await expect(b.getByTestId('untertitel-teil')).toHaveCount(0);

  // Anna möchte den Server, Bodo nur die Geräte: Es läuft, aber ohne Server.
  await blattAuf(a);
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/server-wahl.png` });
  await blatt(a).getByRole('button', { name: 'Mit dem Server: alle fragen' }).click();
  await blattZu(a);
  await expect(b.getByTestId('protokoll-server-frage')).toBeVisible();
  await expect(b.getByTestId('protokoll-kurz-hinweis')).toBeVisible();
  if (process.env.BILDER) await b.screenshot({ path: `${process.env.BILDER}/server-frage.png` });
  await b.getByRole('button', { name: 'Ja, aber nur auf den Geräten' }).click();
  for (const seite of [a, b]) await laeuft(seite);
  await expect(anzeige(a)).not.toContainText('mit Server');
  await Promise.all([sprechen(a), sprechen(b)]);
  expect(toene(a) + toene(b)).toBe(0);
  await blattAuf(a);
  await blatt(a).getByRole('button', { name: 'Protokoll beenden' }).click();
  const entwurf = a.getByTestId('protokoll-entwurf');
  await expect(entwurf.getByRole('textbox')).toHaveCount(2);
  await a.getByRole('button', { name: 'Verwerfen' }).click();
  await a.getByRole('button', { name: 'Wirklich verwerfen?' }).click();

  // Beide wollen es: Jedes Gerät schickt nur die eigene Stimme.
  await blattAuf(a);
  await blatt(a).getByRole('button', { name: 'Mit dem Server: alle fragen' }).click();
  await blattZu(a);
  await sprechen(a);
  expect(toene(a)).toBe(0);
  await b.getByRole('button', { name: 'Ja, auch mit dem Server' }).click();
  for (const seite of [a, b]) await laeuft(seite);
  await expect(anzeige(b)).toContainText('mit Server');
  await sprechen(b);
  expect([toene(a), toene(b)]).toEqual([0, 1]);
  await sprechen(a);
  expect([toene(a), toene(b)]).toEqual([1, 1]);
  await blattAuf(a);
  await blatt(a).getByRole('button', { name: 'Protokoll beenden' }).click();
  const zeilen = entwurf.getByRole('textbox');
  await expect(zeilen).toHaveCount(2);
  await expect(zeilen.nth(0)).toHaveValue('Genauer von Bodo.');
  await expect(zeilen.nth(1)).toHaveValue('Genauer von Anna.');
  // Zusammenfassen: Alle wurden beim Zustimmen darauf hingewiesen.
  await a.getByRole('button', { name: /Zusammenfassen \(Test\)/ }).click();
  const kurz = a.getByLabel('Zusammenfassung – bitte prüfen');
  await expect(kurz).toHaveValue('Kurz: Beide haben geredet.');
  expect((anServer.get(a) ?? []).find((t) => t.startsWith('KURZ'))).toContain('Genauer von Bodo.');
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/kurz.png` });
  await kurz.fill('Kurz: Von Hand verbessert.');
  await a.getByRole('button', { name: 'In den Chat stellen' }).click();
  await expect.poll(() => nachrichten(http, anna, chat)).toContain('Kurz: Von Hand verbessert.');
  await expect
    .poll(() => nachrichten(http, anna, chat))
    .toContain('mit Hilfe unseres Servers; der Ton wurde nicht gespeichert');
  for (const seite of [a, b]) await seite.context().close();
});

const dabei = (seite: Page, zahl: number) =>
  expect(seite.getByTestId('gruppenanruf-status')).toContainText(`${zahl} dabei`, {
    timeout: 30_000,
  });

test('Konferenz: Wer dazukommt, hält das Protokoll an, bis er zustimmt – auch ein Gast', async ({
  browser,
}) => {
  test.skip(!MIT_LIVEKIT, 'kein livekit-server für diesen Lauf (E2E_LIVEKIT=1 setzen)');
  test.setTimeout(180_000);
  const { http, anna, chat, a, b } = await zuZweit(browser);
  const cleo = await konto(http, 'Cleo');
  const c = await geraetMitAttrappe(browser, cleo, '/chats', { handy: true });
  await expect(c.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await anrufen(a, b);
  await protokollVorschlagen(a);
  await b.getByRole('button', { name: 'Ich stimme zu' }).click();
  await laeuft(a);
  await sprechen(b);

  await a.getByRole('button', { name: 'Person hinzufügen' }).click();
  const wahl = a.getByTestId('dazuholen');
  await wahl.getByRole('searchbox').or(wahl.getByRole('textbox')).fill(cleo.user.displayName);
  await wahl.getByText(cleo.user.displayName).first().click();
  await wahl.getByRole('button', { name: 'Anrufen', exact: true }).click();
  await c
    .getByTestId('gruppenanruf-klingelt')
    .getByRole('button', { name: 'Annehmen' })
    .click({ timeout: 20_000 });
  for (const seite of [a, b, c]) await dabei(seite, 3);

  // Es ruht; Bodo wird nicht noch einmal gefragt, Cleo schon.
  const frage = c.getByTestId('protokoll-frage');
  await expect(frage).toContainText('NICHT BIST', { timeout: 20_000 });
  if (process.env.BILDER) await c.screenshot({ path: `${process.env.BILDER}/gast.png` });
  await expect(anzeige(a)).toContainText('ruht');
  await expect(anzeige(b)).toContainText('ruht');
  await expect(b.getByTestId('protokoll-frage')).toHaveCount(0);
  const stand = await Promise.all([a, b, c].map(abschnitte));
  await Promise.all([a, b, c].map((s) => sprechen(s)));
  expect(await Promise.all([a, b, c].map(abschnitte))).toEqual(stand);
  expect(await gesendet(c)).not.toContain('Satz');

  await frage.getByRole('button', { name: 'Ich stimme zu' }).click();
  for (const seite of [a, b, c]) await laeuft(seite);
  await sprechen(c);
  // Der Satz geht nur an Anna, die das Protokoll führt.
  expect(await gesendet(c)).toContain('Satz 1 von Cleo.');
  await expect(b.getByTestId('untertitel')).toHaveCount(0);
  if (process.env.BILDER) await a.screenshot({ path: `${process.env.BILDER}/konferenz.png` });
  for (const name of ['Person hinzufügen', 'Auflegen']) {
    await expect(a.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  }

  // Ein Gast kann keins beginnen, aber jederzeit zurückziehen: für alle vorbei.
  await blattAuf(c);
  await blatt(c).getByRole('button', { name: 'Zustimmung zurückziehen' }).click();
  const zeilen = a.getByTestId('protokoll-entwurf').getByRole('textbox');
  await expect(zeilen).toHaveCount(2);
  await expect(zeilen.nth(0)).toHaveValue('Satz 1 von Bodo.');
  await expect(zeilen.nth(1)).toHaveValue('Satz 1 von Cleo.');
  await expect(anzeige(b)).toHaveCount(0);
  // Auch nach dem Ende noch: meine Zeilen löschen.
  await blatt(c).getByRole('button', { name: 'Meine Zeilen löschen' }).click();
  await expect(zeilen).toHaveCount(1);
  await expect(blatt(c).getByRole('button', { name: 'Alle um Zustimmung bitten' })).toBeDisabled();
  await a.getByRole('button', { name: 'In den Chat stellen' }).click();
  await expect.poll(() => nachrichten(http, anna, chat)).toContain('Satz 1 von Bodo.');
  const text = await nachrichten(http, anna, chat);
  expect(text).toContain('Cleo');
  expect(text).not.toContain('Satz 1 von Cleo.');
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

test('verschlüsselter Gruppenanruf: Der Medienserver sieht keinen Satz, der Server auch nicht', async ({
  browser,
}) => {
  test.skip(!MIT_LIVEKIT, 'kein livekit-server für diesen Lauf (E2E_LIVEKIT=1 setzen)');
  test.setTimeout(180_000);
  const http = await request.newContext();
  const [anna, bodo] = await Promise.all([konto(http, 'Anna'), konto(http, 'Bodo')]);
  const chat = await chatAnlegen(http, anna, [bodo], 'Runde');
  const a = await geraetMitAttrappe(browser, anna, '/chats');
  const b = await geraetMitAttrappe(browser, bodo, '/chats');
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
  await a.getByRole('button', { name: 'Gruppen-Videoanruf' }).click();
  await b
    .getByTestId('gruppenanruf-klingelt')
    .getByRole('button', { name: 'Annehmen' })
    .click({ timeout: 30_000 });
  for (const seite of [a, b]) {
    await dabei(seite, 2);
    await expect(seite.getByTestId('gruppenanruf-status')).toContainText('🔒');
  }
  await blattAuf(a);
  await blatt(a).getByLabel('Untertitel für meine Stimme').check();
  await expect(a.getByTestId('untertitel-laeuft')).toBeVisible();
  await blattZu(a);
  await sprechen(a);
  await expect(untertitel(b, 'Satz 1 von Anna.')).toBeVisible();
  await protokollVorschlagen(a);
  await b.getByRole('button', { name: 'Ich stimme zu' }).click();
  await laeuft(a);
  await sprechen(b);
  for (const seite of [a, b]) {
    const roh = await gesendet(seite);
    expect(roh.length).toBeGreaterThan(100);
    expect(roh).not.toContain('Satz');
    expect(roh).not.toContain('"t":"');
  }
  await blattAuf(a);
  await blatt(a).getByRole('button', { name: 'Protokoll beenden' }).click();
  await a.getByRole('button', { name: 'In den Chat stellen' }).click();
  // Beim Gegenüber lesbar, auf dem Server nicht.
  await b.getByRole('button', { name: 'Zur App' }).click();
  await expect(b.locator('.msg-bubble').filter({ hasText: 'Satz 1 von Bodo.' })).toBeVisible({
    timeout: 20_000,
  });
  const text = await nachrichten(http, anna, chat);
  expect(text).not.toContain('Satz 1 von Bodo.');
  expect(text).not.toContain('Protokoll des Anrufs');
  expect(saetzeAnServer(a) + saetzeAnServer(b)).toBe(0);
  for (const seite of [a, b]) await seite.context().close();
});
