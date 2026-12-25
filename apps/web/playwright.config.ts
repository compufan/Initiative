import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig, devices } from '@playwright/test';

/** Lädt die `.env` aus dem Repo-Wurzelverzeichnis, damit die API startklar ist. */
function rootEnv(): Record<string, string> {
  try {
    const raw = readFileSync(resolve(__dirname, '../../.env'), 'utf8');
    return Object.fromEntries(
      raw
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#') && line.includes('='))
        .map((line) => {
          const index = line.indexOf('=');
          return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
        }),
    );
  } catch {
    return {};
  }
}

/**
 * Browser-Tests gegen den echten Stack: Rust-API + PWA.
 *
 * Beide Dienste werden bei Bedarf gestartet; laufen sie schon, werden sie
 * wiederverwendet. Die API braucht eine erreichbare Postgres-Datenbank
 * (DATABASE_URL, siehe .env).
 */
/**
 * Chromium-Pfad.
 *
 * Manche CI-Images bringen Chromium schon mit (PLAYWRIGHT_BROWSERS_PATH); dann
 * passt die Build-Nummer nicht zwangsläufig zur Playwright-Version, weshalb der
 * Pfad hier direkt gesetzt wird. Ohne Fund lädt Playwright wie üblich selbst.
 */
function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!root || !existsSync(root)) return undefined;
  const candidate = readdirSync(root)
    .filter((entry) => entry.startsWith('chromium-'))
    .map((entry) => resolve(root, entry, 'chrome-linux/chrome'))
    .find((path) => existsSync(path));
  return candidate;
}

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:8080';
const WEB_URL = process.env.E2E_WEB_URL ?? 'http://localhost:5173';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  /*
   * Ein Arbeiter, keine Nebenläufigkeit – und damit EIN Browser für alles.
   *
   * Die Tests teilen sich eine API und eine Datenbank; nebenläufig wären sie
   * nicht mehr voneinander unabhängig. Der Preis dafür ist gemessen: Ab rund
   * hundertsechs Tests stirbt der Darstellungsprozess gelegentlich, und zwar
   * unabhängig davon, welcher Test gerade an der Reihe ist – zweimal
   * nacheinander traf es denselben Platz in der Reihenfolge, einmal mitten in
   * `page.evaluate`, einmal schon beim `goto`. Dieselben Dateien allein
   * laufen durch: Ein Ausschnitt von achtunddreissig Tests ab
   * `sticker.spec.ts` ist grün, die ganze Reihe nicht immer.
   *
   * Es liegt also an der Lebensdauer des Browsers, nicht an einem Test. Die
   * Reihe ist schwer: ONNX, WebGL, WebCodecs und mehrere hundert Megabyte
   * Modelle laufen alle in demselben Prozess. Mit einer Wiederholung ist sie
   * grün.
   *
   * Wer das wirklich lösen will, braucht mehrere Arbeiter – und dafür je
   * einen eigenen Datenbestand. Das ist ein eigener Umbau und keine Zeile
   * hier.
   */
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',

  use: {
    // Die Tests lesen die deutsche Oberfläche; „automatisch“ folgt dem Browser.
    locale: 'de-DE',
    baseURL: WEB_URL,
    // Die Karten der Einstellungen sind ab Werk zugeklappt (`KlappKarte.tsx`);
    // `einstellungenKlappen.spec.ts` prüft das ohne diese Vorgabe.
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(WEB_URL).origin,
          localStorage: [{ name: 'initiative.einstellungen.offen', value: '["*"]' }],
        },
      ],
    },
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    // Kamera und Mikrofon ohne Nachfrage, damit Aufnahme-Dialoge testbar sind.
    permissions: ['camera', 'microphone'],
    launchOptions: {
      executablePath: chromiumPath(),
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    },
  },

  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Ein echtes Mobilprofil – die App ist mobile first.
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],

  webServer: [
    {
      command: 'cargo run --manifest-path ../../apps/api/Cargo.toml --bin initiative-api',
      url: `${API_URL}/healthz`,
      // Die Ratenbremse muss hier aus. Die Testreihe legt zwei Dutzend Konten
      // in wenigen Minuten an, alle von derselben Adresse – für die Bremse
      // nicht von einem Angriff zu unterscheiden. Dass sie wirkt, prüft
      // `apps/api/tests/bremse.rs`, dort ist sie an. `process.env` steht
      // dahinter, damit man sie für einen gezielten Versuch wieder anschalten
      // kann.
      // `abo.test` zeigt auf den kleinen Kalender-Server aus
      // `aemterKalenderAbos.spec.ts` (in Produktion wirkt die Angabe nie).
      env: {
        RATE_LIMIT: 'false',
        KALENDER_ABO_TESTNAMEN: 'abo.test=127.0.0.1',
        // Der nachgeahmte Office-Editor von unten (`office.spec.ts`).
        OFFICE_URL: 'http://127.0.0.1:5340',
        OFFICE_ADRESSE: 'http://localhost:5340',
        OFFICE_WOPI: API_URL,
        ...rootEnv(),
        ...process.env,
      } as Record<string, string>,
      reuseExistingServer: true,
      timeout: 300_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command: 'node e2e/hilfen/officeAttrappe.mjs 5340',
      url: 'http://127.0.0.1:5340/hosting/discovery',
      reuseExistingServer: true,
    },
    {
      command: 'pnpm dev',
      url: WEB_URL,
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});
