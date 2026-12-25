import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, request, test } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Videos und Töne laufen durch den Service Worker – und der muss den
 * `Range`-Kopf des Players weiterreichen.
 *
 * Er verlor ihn: `fetch(anfrage, { signal })` baut aus der `no-cors`-Anfrage
 * eines `<video>` eine neue und streicht ihn dabei. Der Server schickte die
 * ganze Datei; ein Video mit dem Inhaltsverzeichnis am Ende (so nehmen viele
 * Handys auf) blieb schwarz.
 */
const API = `${process.env.E2E_API_URL ?? 'http://localhost:8080'}/api/v1`;

/** Zwölf Megabyte mit `moov` am Ende – mehr, als der Browser auf Verdacht liest. */
function video(): Buffer {
  const ziel = join(mkdtempSync(join(tmpdir(), 'ausschnitt-')), 'v.mp4');
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=640x360:d=8:r=15'],
    ...['-vf', 'geq=random(1)*255:128:128', '-c:v', 'libx264', '-preset', 'ultrafast'],
    ...['-b:v', '12M', '-pix_fmt', 'yuv420p', ziel],
  ]);
  return readFileSync(ziel);
}

test('Ein Video mit Verzeichnis am Ende lädt und spult durch den Service Worker', async ({
  page,
  context,
}) => {
  const http = await request.newContext();
  const k = Math.random().toString(36).slice(2, 8);
  const sitzung = await (
    await http.post(`${API}/auth/register`, {
      data: {
        username: `aus${k}`,
        password: 'passwort123',
        displayName: 'Ausschnitt',
        email: `aus${k}@example.org`,
      },
    })
  ).json();
  const kopf = { authorization: `Bearer ${sitzung.accessToken}` };
  const daten = video();
  const upload = await (
    await http.post(`${API}/media/uploads`, {
      headers: kopf,
      data: { kind: 'video', mime: 'video/mp4', size: daten.length, fileName: 'v.mp4' },
    })
  ).json();
  const id = upload.attachmentId as string;
  const hoch = await http.post(`${API}/media/uploads/${id}/data`, {
    headers: kopf,
    multipart: { file: { name: 'v.mp4', mimeType: 'video/mp4', buffer: daten } },
  });
  expect(hoch.ok(), `Hochladen: ${hoch.status()}`).toBeTruthy();
  const fertig = await http.post(`${API}/media/uploads/${id}/complete`, {
    headers: kopf,
    data: {},
  });
  expect(fertig.ok(), `Abschliessen: ${fertig.status()}`).toBeTruthy();

  await page.goto('/');
  await ersteSchritteGesehen(page);
  // Im Browser anmelden: Medien brauchen den Keks, den die Antwort setzt.
  await page.evaluate(async (username) => {
    const antwort = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: 'passwort123' }),
    });
    const s = (await antwort.json()) as { accessToken: string; expiresIn: number };
    localStorage.setItem(
      'initiative.tokens',
      JSON.stringify({ accessToken: s.accessToken, expiresAt: Date.now() + s.expiresIn * 1000 }),
    );
  }, `aus${k}`);
  await page.goto('/dateien');
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 30_000 })
    .toBe(true);

  const status: number[] = [];
  context.on('response', (antwort) => {
    if (antwort.request().serviceWorker() && antwort.url().includes(id)) {
      status.push(antwort.status());
    }
  });
  const stand = await page.evaluate(async (adresse) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = adresse;
    document.body.append(v);
    const auf = (name: string) =>
      new Promise<string>((fertig) => {
        v.addEventListener(name, () => fertig(name), { once: true });
        v.addEventListener('error', () => fertig(`Fehler ${v.error?.message}`), { once: true });
        setTimeout(() => fertig(`kein ${name}`), 15_000);
      });
    const geladen = await auf('loadedmetadata');
    const gespult = auf('seeked');
    v.currentTime = 6;
    return { geladen, gespult: await gespult, dauer: v.duration, zeit: v.currentTime };
  }, `/api/v1/media/${id}`);
  console.log(JSON.stringify({ stand, status }));
  expect(stand).toMatchObject({ geladen: 'loadedmetadata', gespult: 'seeked' });
  expect(stand.zeit).toBeCloseTo(6, 0);
  expect(status.length).toBeGreaterThan(0);
  expect(status.every((s) => s === 206)).toBe(true);
});
