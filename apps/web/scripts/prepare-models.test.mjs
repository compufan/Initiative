import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MODELLE,
  gzAbgleichen,
  gzPruefsumme,
  laden,
  modulAbleiten,
  vorkomprimieren,
} from './prepare-models.mjs';

/** Lizenzen, unter denen ein Modell mit der App ausgeliefert werden darf. */
const ERLAUBT = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause']);
// MPL-2.0 nur mit Namen (Bergamot, Übersetzen auf dem Gerät) – Copyleft je
// Datei, siehe GEDULDET in scripts/lizenzen.mjs.
const GEDULDET_MPL = new Set(['bergamot-translator.js', 'bergamot-translator.wasm']);

describe('MODELLE', () => {
  it.each(MODELLE.map((m) => [m.name, m]))('%s ist festgenagelt und geprüft', (_, modell) => {
    // Eine Prüfsumme für JEDEN Download: Auch eine Adresse mit Fassungsnummer
    // im Pfad lässt sich auf dem Server neu belegen.
    expect(modell.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(
      ERLAUBT.has(modell.lizenz) || (modell.lizenz === 'MPL-2.0' && GEDULDET_MPL.has(modell.name)),
    ).toBe(true);
    expect(modell.url.startsWith('https://')).toBe(true);
    // Kein beweglicher Verweis: `main`, `latest` oder ein Zweig statt eines Commits.
    expect(modell.url).not.toMatch(/\/(main|master|latest)\//);
    if (modell.url.includes('raw.githubusercontent.com')) {
      expect(modell.url).toMatch(/githubusercontent\.com\/[^/]+\/[^/]+\/[0-9a-f]{40}\//);
    }
    if (modell.url.includes('huggingface.co')) {
      expect(modell.url).toMatch(/\/resolve\/[0-9a-f]{40}\//);
    }
  });
});

const ordner = [];
async function frischerOrdner() {
  const pfad = await mkdtemp(join(tmpdir(), 'modelle-'));
  ordner.push(pfad);
  return pfad;
}

afterEach(async () => {
  for (const pfad of ordner.splice(0)) await rm(pfad, { recursive: true, force: true });
});

const gibtEs = (pfad) =>
  stat(pfad).then(
    () => true,
    () => false,
  );

describe('vorkomprimieren', () => {
  it('ersetzt eine alte .gz durch die der aktuellen Datei', async () => {
    const pfad = join(await frischerOrdner(), 'm.onnx');
    const inhalt = Buffer.alloc(1024 * 1024 + 7, 3);
    await writeFile(pfad, inhalt);
    await writeFile(`${pfad}.gz`, 'alt');
    await vorkomprimieren(pfad, inhalt.length);
    expect(gunzipSync(await readFile(`${pfad}.gz`)).equals(inhalt)).toBe(true);
    expect(await gibtEs(`${pfad}.gz.teil`)).toBe(false);
  });

  it('lässt nach einem Fehlschlag keine .gz zurück, die Caddy ausliefern würde', async () => {
    const pfad = join(await frischerOrdner(), 'fehlt.onnx');
    await writeFile(`${pfad}.gz`, 'alt');
    await vorkomprimieren(pfad, 2 * 1024 * 1024);
    expect(await gibtEs(`${pfad}.gz`)).toBe(false);
    expect(await gibtEs(`${pfad}.gz.teil`)).toBe(false);
  });
});

describe('laden', () => {
  it('lässt nach einem abgerissenen Download keine halbe Datei liegen', async () => {
    const server = createServer((_, antwort) => {
      antwort.writeHead(200, { 'content-length': '1000000' });
      antwort.write(Buffer.alloc(1000, 1));
      setTimeout(() => antwort.destroy(), 20);
    });
    await new Promise((fertig) => server.listen(0, '127.0.0.1', fertig));
    try {
      const { port } = server.address();
      const pfad = join(await frischerOrdner(), 'halb.onnx');
      await expect(laden(`http://127.0.0.1:${port}/m`, pfad)).rejects.toThrow();
      expect(await gibtEs(pfad)).toBe(false);
    } finally {
      server.close();
    }
  });
});

describe('gzAbgleichen', () => {
  const summe = (puffer) => createHash('sha256').update(puffer).digest('hex');
  const groesse = 1024 * 1024 + 11;

  it('erzeugt eine .gz neu, die zu einer anderen Datei gehört', async () => {
    const pfad = join(await frischerOrdner(), 'm.onnx');
    const inhalt = Buffer.alloc(groesse, 5);
    await writeFile(pfad, inhalt);
    // Eine gültige .gz – aber vom Modell von gestern.
    await writeFile(`${pfad}.gz`, gzipSync(Buffer.alloc(groesse, 4)));
    expect(await gzAbgleichen(pfad, summe(inhalt))).toBe(true);
    expect(gunzipSync(await readFile(`${pfad}.gz`)).equals(inhalt)).toBe(true);
  });

  it('erzeugt eine abgeschnittene .gz neu', async () => {
    const pfad = join(await frischerOrdner(), 'm.onnx');
    const inhalt = Buffer.alloc(groesse, 6);
    await writeFile(pfad, inhalt);
    const ganz = gzipSync(inhalt);
    await writeFile(`${pfad}.gz`, ganz.subarray(0, ganz.length >> 1));
    expect(await gzPruefsumme(`${pfad}.gz`)).toBeNull();
    expect(await gzAbgleichen(pfad, summe(inhalt))).toBe(true);
    expect(gunzipSync(await readFile(`${pfad}.gz`)).equals(inhalt)).toBe(true);
  });

  it('lässt eine passende .gz unangetastet', async () => {
    const pfad = join(await frischerOrdner(), 'm.onnx');
    const inhalt = Buffer.alloc(groesse, 7);
    await writeFile(pfad, inhalt);
    // Andere Stufe als `vorkomprimieren` – ein Neuschreiben sähe man an den Bytes.
    const vorhandene = gzipSync(inhalt, { level: 1 });
    await writeFile(`${pfad}.gz`, vorhandene);
    expect(await gzAbgleichen(pfad, summe(inhalt))).toBe(false);
    expect((await readFile(`${pfad}.gz`)).equals(vorhandene)).toBe(true);
  });

  it('legt eine fehlende .gz an', async () => {
    const pfad = join(await frischerOrdner(), 'm.onnx');
    const inhalt = Buffer.alloc(groesse, 8);
    await writeFile(pfad, inhalt);
    expect(await gzAbgleichen(pfad, summe(inhalt))).toBe(true);
    expect(gunzipSync(await readFile(`${pfad}.gz`)).equals(inhalt)).toBe(true);
  });
});

describe('modulAbleiten', () => {
  it('macht den Klebecode strikt-tauglich und hängt den Export an', async () => {
    const pfad = await frischerOrdner();
    await writeFile(
      join(pfad, 'k.js'),
      'function loadBergamot(M) { var global_object = this; return M; }',
    );
    await modulAbleiten(join(pfad, 'k.js'), join(pfad, 'k.mjs'));
    expect(await readFile(join(pfad, 'k.mjs'), 'utf8')).toBe(
      'function loadBergamot(M) { var global_object = globalThis; return M; }\nexport default loadBergamot;\n',
    );
  });

  it('bricht ab, wenn die erwartete Stelle fehlt', async () => {
    const pfad = await frischerOrdner();
    await writeFile(join(pfad, 'k.js'), 'function loadBergamot(M) { return M; }');
    await expect(modulAbleiten(join(pfad, 'k.js'), join(pfad, 'k.mjs'))).rejects.toThrow(
      'nicht genau einmal',
    );
  });
});
