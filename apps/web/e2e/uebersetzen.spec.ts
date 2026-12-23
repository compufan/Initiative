import { createHash } from 'node:crypto';
import { expect, request, test, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Übersetzen auf zwei Wegen:
 *
 * - **Gerät**: Bergamot im Worker mit Sprachpaketen. Katalog und Modelldateien
 *   kommen hier von einem im Browser nachgeahmten Server, die Engine ist eine
 *   Attrappe mit derselben Schnittstelle wie Bergamot (echte Modelle braucht
 *   es nicht). Geprüft wird: fehlendes Paket wird angeboten, nach dem
 *   Herunterladen übersetzt das Gerät, und KEIN Text geht an den Server.
 * - **Server**: nur für Sprachen, die das Gerät nicht kann (Irisch). Braucht
 *   eine API mit `UEBERSETZEN_URL` auf `e2e/hilfen/uebersetzerAttrappe.mjs`;
 *   ohne überspringt sich der Test mit Grund.
 */
const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const API = `${API_URL}/api/v1`;

test.use({ serviceWorkers: 'block' });

const sha = (daten: Buffer) => createHash('sha256').update(daten).digest('hex');
const DATEIEN = new Map<string, Buffer>();
function paar(von: string, nach: string) {
  const dateien = (['model', 'lex', 'vocab'] as const).map((typ) => {
    const daten = Buffer.from(`${typ}-${von}${nach}-attrappe`);
    const summe = sha(daten);
    DATEIEN.set(summe, daten);
    const name =
      typ === 'model' ? `model.${von}${nach}.intgemm.alphas.bin` : `${typ}.${von}${nach}.bin`;
    return { typ, name, groesse: daten.length, sha256: summe };
  });
  return {
    von,
    nach,
    fassung: '2.1',
    groesse: dateien.reduce((s, d) => s + d.groesse, 0),
    dateien,
  };
}
const KATALOG = { an: true, stand: 'test', pakete: [paar('en', 'de'), paar('de', 'en')] };

/** Dieselbe Schnittstelle wie bergamot-translator.mjs – ohne Übersetzung. */
const ENGINE = `
export default function loadBergamot(Module) {
  class AlignedMemory { constructor(n) { this.b = new Uint8Array(n); } getByteArrayView() { return this.b; } }
  class Vec { constructor() { this.a = []; } push_back(x) { this.a.push(x); } size() { return this.a.length; } get(i) { return this.a[i]; } delete() {} }
  class TranslationModel {
    constructor(von, nach, cfg, model, lex, vocab) {
      if (!cfg.includes('gemm-precision: int8shiftAlphaAll')) throw new Error('Konfiguration');
      if (!model.getByteArrayView().length || vocab.size() !== 1) throw new Error('Dateien');
      this.von = von; this.nach = nach;
    }
    delete() {}
  }
  const antworten = (praefix, t) => { const r = new Vec(); t.a.forEach((s) => r.push_back({ getTranslatedText: () => praefix + s })); return r; };
  class BlockingService {
    translate(m, t) { return antworten('[' + m.von + '>' + m.nach + '] ', t); }
    translateViaPivoting(a, b, t) { return antworten('[' + a.von + '>' + b.nach + '] ', t); }
  }
  const modul = { AlignedMemory, AlignedMemoryList: Vec, VectorString: Vec, VectorResponseOptions: Vec, TranslationModel, BlockingService };
  setTimeout(() => Module.onRuntimeInitialized(), 0);
  return modul;
}`;

async function geraetNachahmen(page: Page) {
  const zaehler = { dateien: 0, serverUebersetzungen: 0 };
  await page.route('**/api/v1/uebersetzen/geraet/katalog', (route) =>
    route.fulfill({ json: KATALOG }),
  );
  await page.route('**/api/v1/uebersetzen/geraet/datei/*', (route) => {
    zaehler.dateien++;
    const daten = DATEIEN.get(route.request().url().split('/').pop() ?? '');
    return daten
      ? route.fulfill({ body: daten, contentType: 'application/octet-stream' })
      : route.fulfill({ status: 404, json: { error: { message: 'Unbekannte Modelldatei' } } });
  });
  await page.route('**/models/bergamot-translator.mjs', (route) =>
    route.fulfill({ body: ENGINE, contentType: 'text/javascript' }),
  );
  await page.route('**/models/bergamot-translator.wasm', (route) =>
    route.fulfill({ body: Buffer.from([0, 97, 115, 109]), contentType: 'application/wasm' }),
  );
  page.on('request', (anfrage) => {
    if (anfrage.method() === 'POST' && /\/messages\/[^/]+\/uebersetzen/.test(anfrage.url())) {
      zaehler.serverUebersetzungen++;
    }
  });
  return zaehler;
}

test('Gerät zuerst, Server nur für Irisch; Sprachpakete verwalten', async ({ page, baseURL }) => {
  const http = await request.newContext();
  const suffix = Math.random().toString(36).slice(2, 8);
  const konto = async (vorne: string) => {
    const antwort = await http.post(`${API}/auth/register`, {
      data: {
        username: `${vorne}${suffix}`,
        password: 'passwort123',
        displayName: `${vorne} ${suffix}`,
      },
    });
    expect(antwort.ok(), `Registrieren ${antwort.status()}`).toBeTruthy();
    return (await antwort.json()) as { accessToken: string; user: { id: string } };
  };
  const anna = await konto('uanna');
  const bodo = await konto('ubodo');
  const kopf = (wer: { accessToken: string }) => ({ authorization: `Bearer ${wer.accessToken}` });
  const stand = await (
    await http.get(`${API}/uebersetzen/sprachen`, { headers: kopf(bodo) })
  ).json();
  test.skip(!stand.an || stand.sprachen.length === 0, 'API ohne UEBERSETZEN_URL');
  expect(stand.geraet).toBe(true);

  const chat = await (
    await http.post(`${API}/conversations`, {
      headers: kopf(anna),
      data: { type: 'direct', memberIds: [bodo.user.id] },
    })
  ).json();
  for (const body of [
    'Dia duit, conas atá tú?',
    '*Good* morning, how are you? Thanks for the message.',
  ]) {
    const gesendet = await http.post(`${API}/conversations/${chat.id}/messages`, {
      headers: kopf(anna),
      data: { type: 'text', body },
    });
    expect(gesendet.ok()).toBeTruthy();
  }

  const zaehler = await geraetNachahmen(page);
  const wurzel = baseURL ?? 'http://localhost:5173';
  await page.goto(wurzel);
  await ersteSchritteGesehen(page);
  await page.evaluate(
    (werte) => {
      localStorage.setItem('initiative.tokens', JSON.stringify(werte));
      localStorage.setItem('initiative.uebersetzen-ziel', 'de');
    },
    { accessToken: bodo.accessToken, expiresAt: Date.now() + 3_600_000 },
  );
  await page.goto(`${wurzel}/chats/${chat.id}`);

  // Irisch kann das Gerät nicht – der eigene Server übersetzt.
  const irisch = page.locator('.msg-row').filter({ hasText: 'Dia duit' }).last();
  await irisch.getByRole('button', { name: 'Nachrichtenoptionen' }).click();
  await page.getByRole('button', { name: 'Übersetzen' }).click();
  // Erst die Wahl: von (automatisch) nach (zuletzt gewählt), und der Weg.
  const wahl = page.getByTestId('uebersetzen-wahl');
  await expect(wahl.getByLabel('Von')).toHaveValue('');
  await expect(wahl.getByLabel('Nach')).toHaveValue('de');
  // Suche: ein eindeutiger Treffer wird gleich gewählt.
  await wahl.getByLabel('Zielsprache suchen').fill('englisch');
  await expect(wahl.getByLabel('Nach')).toHaveValue('en');
  await wahl.getByLabel('Zielsprache suchen').fill('deutsch');
  await expect(wahl.getByLabel('Nach')).toHaveValue('de');
  await expect(wahl.getByText(/an euren eigenen Server/)).toBeVisible();
  await wahl.getByRole('button', { name: 'Über den Server übersetzen' }).click();
  await expect(irisch.locator('.msg-uebersetzung-text')).toHaveText(
    '[ga>de] Dia duit, conas atá tú?',
  );
  await expect(irisch.getByText('Übersetzt aus Irisch ·')).toBeVisible();
  expect(zaehler.serverUebersetzungen).toBe(1);

  // Englisch kann das Gerät – erst fehlt das Paket, der Text bleibt hier.
  const englisch = page.locator('.msg-row').filter({ hasText: 'morning' }).last();
  await englisch.getByRole('button', { name: 'Nachrichtenoptionen' }).click();
  await page.getByRole('button', { name: 'Übersetzen' }).click();
  await expect(page.getByLabel('Von').locator('option:checked')).toHaveText(
    'Automatisch erkennen (Englisch)',
  );
  await expect(page.getByText(/fehlt auf diesem Gerät das Sprachpaket Deutsch/)).toBeVisible();
  // Der Knopf ist die Bestätigung – erst jetzt wird geladen.
  expect(zaehler.dateien).toBe(0);
  await page.getByRole('button', { name: 'Sprachpaket laden und übersetzen' }).click();
  await expect(englisch.locator('.msg-uebersetzung-text')).toHaveText(
    '[en>de] Good morning, how are you? Thanks for the message.',
  );
  await expect(englisch.getByText('Übersetzt aus Englisch auf diesem Gerät')).toBeVisible();
  // Nur die drei Dateien von en>de, und kein Text an den Server.
  expect(zaehler.dateien).toBe(3);
  expect(zaehler.serverUebersetzungen).toBe(1);

  // Einstellungen: Paket unvollständig (de>en fehlt), entfernen, neu laden.
  await page.goto(`${wurzel}/profil/einstellungen#uebersetzen`);
  const deutsch = page.locator('[data-sprachpaket="de"]');
  await expect(deutsch).toContainText('unvollständig');
  await expect(page.getByText(/Belegt:/)).toBeVisible();
  await expect(page.getByText(/Nur über den eigenen Server: .*Irisch/)).toBeVisible();
  await deutsch.getByRole('button', { name: 'Deutsch entfernen' }).click();
  await deutsch.getByRole('button', { name: 'Deutsch herunterladen' }).click();
  await expect(deutsch).toContainText('auf dem Gerät');
  expect(zaehler.dateien).toBe(9);
  await expect(page.getByLabel('Übersetzen in').locator('option[value="ga"]')).toHaveCount(1);
});
