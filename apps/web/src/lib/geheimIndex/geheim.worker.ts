/**
 * Liest entschlüsselte Dateien im Hintergrund: Text aus PDFs und Dokumenten,
 * Schrift auf Scans und Fotos, Vektoren für die Suche nach Bedeutung. Alles
 * hier bleibt auf dem Gerät – der Worker hat keine Verbindung zur API und
 * lädt nur eigene Bestandteile der App (pdf.js, Tesseract, ONNX Runtime) und
 * die Modelle aus dem Cache Storage.
 *
 * Es läuft immer nur EIN Auftrag, und nur ein ONNX-Modell ist geladen: Text-
 * und Bildmodell zusammen wären auf einem Handy zu viel.
 *
 * Protokoll (`geraet.ts`): { id, art, … } → { geheim: 1, id, wert | fehler }.
 * (pdf.js schickt beim Laden selbst eine Meldung – deshalb die Kennung.)
 */

/// <reference lib="webworker" />

import type { InferenceSession } from 'onnxruntime-web';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import jbig2Url from 'pdfjs-dist/wasm/jbig2.wasm?url';
import openjpegUrl from 'pdfjs-dist/wasm/openjpeg.wasm?url';
import qcmsUrl from 'pdfjs-dist/wasm/qcms_bg.wasm?url';
import tesseractUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm?url';
import { dateiLesen } from '../spracheZuText/ablage.js';
import { bueroText, klartext, passagen, type DateiArt } from './dokument.js';
import type { Passage } from './inhalt.js';
import { Zerleger } from './zerleger.js';

/** So viele Seiten eines PDF je Stück … */
const SEITEN_JE_STUECK = 5;
/** … und so viele Passagen eines Dokuments ohne Seiten. */
const PASSAGEN_JE_STUECK = 20;
const SEITEN_MAX = 1000;
/** Weniger Zeichen auf einer Seite: vermutlich ein Scan. */
const SCAN_UNTER = 25;
const OCR_KANTE = 2200;
/** Wörter, bei denen Tesseract unsicher ist, zählen nicht (0…100). */
const OCR_SICHER = 60;

type PdfDokument = Awaited<
  ReturnType<typeof import('pdfjs-dist/legacy/build/pdf.mjs').getDocument>['promise']
>;

interface Offen {
  art: DateiArt;
  pdf?: PdfDokument;
  schliessen?: () => Promise<void>;
  texte?: string[];
  datei: Blob;
  gesamt: number;
}
let offen: Offen | null = null;

/* ---------- PDF ---------- */

class Leinwaende {
  create(breite: number, hoehe: number) {
    const canvas = new OffscreenCanvas(Math.max(1, breite), Math.max(1, hoehe));
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
  }
  reset(c: { canvas: OffscreenCanvas }, breite: number, hoehe: number) {
    c.canvas.width = Math.max(1, breite);
    c.canvas.height = Math.max(1, hoehe);
  }
  destroy(c: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (c.canvas) c.canvas.width = c.canvas.height = 0;
    c.canvas = null;
    c.context = null;
  }
  getNoAlphaContext(canvas: OffscreenCanvas) {
    return canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  }
}
class OhneFilter {
  addFilter = () => 'none';
  addHCMFilter = () => 'none';
  addAlphaFilter = () => 'none';
  addLuminosityFilter = () => 'none';
  addKnockoutFilter = () => 'none';
  addHighlightHCMFilter = () => 'none';
  addSelectionHCMFilter = () => 'none';
  addSelectionFilter = () => 'none';
  createSelectionStyle = () => null;
  destroy() {}
}
const PDF_WASM: Record<string, string> = {
  'jbig2.wasm': jbig2Url,
  'openjpeg.wasm': openjpegUrl,
  'qcms_bg.wasm': qcmsUrl,
};
class Bausteine {
  async fetch({ filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = PDF_WASM[filename];
    if (!url) throw new Error(`Fehlt: ${filename}`);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
}

async function pdfOeffnen(datei: Blob): Promise<Offen> {
  // Der Leser von pdf.js läuft hier mit – ein Worker im Worker geht nicht überall.
  await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs' as string);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.min.mjs' as string).then(
    (m) => m as typeof import('pdfjs-dist/legacy/build/pdf.mjs'),
  );
  const aufgabe = pdfjs.getDocument({
    data: new Uint8Array(await datei.arrayBuffer()),
    CanvasFactory: Leinwaende,
    FilterFactory: OhneFilter,
    BinaryDataFactory: Bausteine,
    useWorkerFetch: false,
    disableFontFace: true,
    useSystemFonts: false,
    isImageDecoderSupported: false,
    maxImageSize: 60_000_000,
    wasmUrl: '/',
    verbosity: 0,
  } as Parameters<typeof pdfjs.getDocument>[0]);
  const pdf = await aufgabe.promise;
  return {
    art: 'pdf',
    datei,
    pdf,
    schliessen: async () => aufgabe.destroy(),
    gesamt: Math.ceil(Math.min(pdf.numPages, SEITEN_MAX) / SEITEN_JE_STUECK),
  };
}

async function pdfStueck(o: Offen, nr: number): Promise<Passage[]> {
  const raus: Passage[] = [];
  const erste = nr * SEITEN_JE_STUECK + 1;
  const letzte = Math.min(o.pdf!.numPages, SEITEN_MAX, erste + SEITEN_JE_STUECK - 1);
  for (let s = erste; s <= letzte; s += 1) {
    const seite = await o.pdf!.getPage(s);
    const inhalt = await seite.getTextContent();
    let text = inhalt.items
      .map((i) => ('str' in i ? i.str + (i.hasEOL ? ' ' : '') : ''))
      .join('')
      .trim();
    if (text.replace(/\s/g, '').length < SCAN_UNTER) {
      const roh = seite.getViewport({ scale: 1 });
      const mass = Math.min(200 / 72, OCR_KANTE / Math.max(roh.width, roh.height));
      const viewport = seite.getViewport({ scale: mass });
      const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await seite.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: ctx as unknown as CanvasRenderingContext2D,
        viewport,
        intent: 'print',
      }).promise;
      text = `${text} ${await schriftLesen(ctx, canvas.width, canvas.height)}`.trim();
      canvas.width = canvas.height = 0;
    }
    seite.cleanup();
    for (const p of passagen(text)) raus.push({ von: s, bis: s, text: p });
  }
  return raus;
}

/* ---------- Schrift auf Bildern (Tesseract) ---------- */

interface TessApi {
  Init(pfad: string | null, sprache: string, modus: number): number;
  SetPageSegMode(modus: number): void;
  SetImage(pix: unknown): void;
  SetImageFile?(exif: number, winkel: number): number;
  Recognize(monitor: null): number;
  GetTSVText(seite: number): string;
  Clear(): void;
  End(): void;
}
interface TessModul {
  FS: { writeFile(name: string, daten: Uint8Array): void; unlink(name: string): void };
  TessBaseAPI: new () => TessApi;
}
let tess: Promise<{ modul: TessModul; api: TessApi }> | null = null;

function tesseract() {
  tess ??= (async () => {
    const { default: kern } = (await import('tesseract.js-core/tesseract-core-simd-lstm.js')) as {
      default: (o: object) => Promise<TessModul>;
    };
    const modul = await kern({
      locateFile: () => tesseractUrl,
      print: () => undefined,
      printErr: () => undefined,
    });
    const antwort = await fetch('/models/deu.traineddata');
    const daten = new Uint8Array(await antwort.arrayBuffer());
    // Fehlt die Datei, antwortet mancher Server mit der Startseite der App.
    if (!antwort.ok || daten.length < 1_000_000) {
      throw new Error('Die Texterkennung ließ sich nicht laden.');
    }
    modul.FS.writeFile('deu.traineddata', daten);
    const api = new modul.TessBaseAPI();
    if (api.Init(null, 'deu', 1) !== 0) throw new Error('Die Texterkennung startet nicht.');
    return { modul, api };
  })();
  tess.catch(() => (tess = null));
  return tess;
}

async function schriftLesen(
  ctx: OffscreenCanvasRenderingContext2D,
  breite: number,
  hoehe: number,
): Promise<string> {
  const { modul, api } = await tesseract();
  const { data } = ctx.getImageData(0, 0, breite, hoehe);
  const kopf = new TextEncoder().encode(`P5\n${breite} ${hoehe}\n255\n`);
  const pgm = new Uint8Array(kopf.length + breite * hoehe);
  pgm.set(kopf);
  for (let i = 0, j = kopf.length; j < pgm.length; i += 4, j += 1) {
    pgm[j] = (data[i]! * 77 + data[i + 1]! * 150 + data[i + 2]! * 29) >> 8;
  }
  modul.FS.writeFile('/input', pgm);
  // 3: Seite selbst gliedern, ohne Drehung zu raten.
  api.SetPageSegMode(3);
  if (api.SetImageFile!(1, 0) === 1) return '';
  api.Recognize(null);
  const zeilen = api.GetTSVText(0).split('\n');
  api.Clear();
  modul.FS.unlink('/input');
  return zeilen
    .map((z) => z.split('\t'))
    .filter((z) => z[0] === '5' && Number(z[10]) >= OCR_SICHER && /[\p{L}\p{N}]/u.test(z[11] ?? ''))
    .map((z) => z[11]!.trim())
    .join(' ');
}

/** Auf einem Foto zählt Schrift erst, wenn wenigstens zwei echte Wörter dastehen. */
function istText(text: string): boolean {
  return (text.match(/[\p{L}]{3,}/gu) ?? []).length >= 2;
}

async function fotoText(datei: Blob): Promise<Passage[]> {
  const bild = await createImageBitmap(datei);
  // Kleine Schrift braucht Auflösung, ein 12-Megapixel-Foto aber Minuten.
  const mass = Math.min(1, OCR_KANTE / Math.max(bild.width, bild.height));
  const b = Math.max(1, Math.round(bild.width * mass));
  const h = Math.max(1, Math.round(bild.height * mass));
  const canvas = new OffscreenCanvas(b, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, b, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bild, 0, 0, b, h);
  bild.close();
  const text = await schriftLesen(ctx, b, h);
  canvas.width = canvas.height = 0;
  return istText(text) ? passagen(text).map((p) => ({ text: p })) : [];
}

/* ---------- Vektoren ---------- */

let ort: Promise<typeof import('onnxruntime-web')> | null = null;
let modell: { sha: string; sitzung: InferenceSession } | null = null;
let zerleger: Zerleger | null = null;

function laufzeit() {
  ort ??= import('onnxruntime-web/wasm').then((o) => {
    o.env.wasm.wasmPaths = { wasm: ortWasmUrl, mjs: ortMjsUrl };
    // Ein Faden: Die App soll daneben flüssig bleiben.
    o.env.wasm.numThreads = 1;
    o.env.wasm.proxy = false;
    return o as unknown as typeof import('onnxruntime-web');
  });
  return ort;
}

async function sitzungFuer(sha: string): Promise<InferenceSession> {
  if (modell?.sha === sha) return modell.sitzung;
  const o = await laufzeit();
  await modell?.sitzung.release();
  modell = null;
  const daten = await dateiLesen({ sha256: sha });
  if (!daten) throw new Error('Das Suchmodell ist unvollständig. Bitte neu laden.');
  const sitzung = await o.InferenceSession.create(daten, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    enableCpuMemArena: false,
  });
  modell = { sha, sitzung };
  return sitzung;
}

function normieren(v: Float32Array): Float32Array {
  let summe = 0;
  for (const x of v) summe += x * x;
  const l = Math.sqrt(summe) || 1;
  return v.map((x) => x / l);
}

async function texteEinbetten(a: { modell: string; zerleger: string; texte: string[] }) {
  if (!zerleger) {
    const daten = await dateiLesen({ sha256: a.zerleger });
    if (!daten) throw new Error('Das Suchmodell ist unvollständig. Bitte neu laden.');
    zerleger = Zerleger.ausDatei(new TextDecoder().decode(daten));
  }
  const o = await laufzeit();
  const sitzung = await sitzungFuer(a.modell);
  const raus: Float32Array[] = [];
  for (const text of a.texte) {
    const ids = zerleger.zerlegen(text);
    const n = ids.length;
    const t = (f: (i: number) => bigint) =>
      new o.Tensor(
        'int64',
        BigInt64Array.from({ length: n }, (_, i) => f(i)),
        [1, n],
      );
    const alles: Record<string, InstanceType<typeof o.Tensor>> = {
      input_ids: t((i) => BigInt(ids[i]!)),
      attention_mask: t(() => 1n),
      token_type_ids: t(() => 0n),
    };
    const ergebnis = await sitzung.run(
      Object.fromEntries(sitzung.inputNames.map((name) => [name, alles[name]!])),
    );
    const aus = ergebnis[sitzung.outputNames[0]!]!;
    const werte = aus.data as Float32Array;
    const dim = aus.dims[aus.dims.length - 1]!;
    const mittel = new Float32Array(dim);
    for (let i = 0; i < n; i += 1) {
      for (let d = 0; d < dim; d += 1) mittel[d] = mittel[d]! + werte[i * dim + d]! / n;
    }
    raus.push(normieren(mittel));
  }
  return raus;
}

const KANTE = 224;

async function bildEinbetten(a: { modell: string; bild: Blob | ImageBitmap }) {
  const o = await laufzeit();
  const bild = a.bild instanceof Blob ? await createImageBitmap(a.bild) : a.bild;
  /*
   * In Halbschritten verkleinern: Der Server mittelt über Flächen
   * (INTER_AREA); ein einziger grosser Schritt liesse je nach Browser Punkte
   * aus und verschöbe den Vektor.
   */
  let quelle: CanvasImageSource = bild;
  let b = bild.width;
  let h = bild.height;
  let canvas: OffscreenCanvas;
  do {
    b = b >= KANTE * 2 ? Math.ceil(b / 2) : KANTE;
    h = h >= KANTE * 2 ? Math.ceil(h / 2) : KANTE;
    canvas = new OffscreenCanvas(b, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, b, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(quelle, 0, 0, b, h);
    quelle = canvas;
  } while (b !== KANTE || h !== KANTE);
  bild.close();
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, KANTE, KANTE);
  const ein = new Float32Array(3 * KANTE * KANTE);
  const n = KANTE * KANTE;
  for (let i = 0; i < n; i += 1) {
    for (let c = 0; c < 3; c += 1) ein[c * n + i] = data[i * 4 + c]! / 127.5 - 1;
  }
  const sitzung = await sitzungFuer(a.modell);
  const ergebnis = await sitzung.run({
    [sitzung.inputNames[0]!]: new o.Tensor('float32', ein, [1, 3, KANTE, KANTE]),
  });
  const aus = ergebnis['pooler_output'] ?? ergebnis[sitzung.outputNames.at(-1)!]!;
  return normieren(Float32Array.from(aus.data as Float32Array));
}

/* ---------- Aufträge ---------- */

export type Auftrag =
  | { art: 'oeffnen'; datei: Blob; dateiArt: DateiArt }
  | { art: 'stueck'; nr: number }
  | { art: 'schliessen' }
  | { art: 'texte'; modell: string; zerleger: string; texte: string[] }
  | { art: 'bild'; modell: string; bild: Blob | ImageBitmap };

async function erledigen(a: Auftrag): Promise<unknown> {
  switch (a.art) {
    case 'oeffnen': {
      await offen?.schliessen?.();
      offen = null;
      if (a.dateiArt === 'pdf') offen = await pdfOeffnen(a.datei);
      else if (a.dateiArt === 'bild') offen = { art: 'bild', datei: a.datei, gesamt: 1 };
      else {
        const bytes = new Uint8Array(await a.datei.arrayBuffer());
        const texte = passagen(
          a.dateiArt === 'buero' ? await bueroText(bytes) : await klartext(bytes),
        );
        offen = {
          art: a.dateiArt,
          datei: a.datei,
          texte,
          gesamt: Math.ceil(texte.length / PASSAGEN_JE_STUECK),
        };
      }
      return offen.gesamt;
    }
    case 'stueck': {
      if (!offen) throw new Error('Keine Datei offen');
      if (offen.art === 'pdf') return pdfStueck(offen, a.nr);
      if (offen.art === 'bild') return fotoText(offen.datei);
      return offen
        .texte!.slice(a.nr * PASSAGEN_JE_STUECK, (a.nr + 1) * PASSAGEN_JE_STUECK)
        .map((text) => ({ text }));
    }
    case 'schliessen':
      await offen?.schliessen?.();
      offen = null;
      return null;
    case 'texte':
      return texteEinbetten(a);
    case 'bild':
      return bildEinbetten(a);
  }
}

/** Ob ein Fehler nach zu wenig Arbeitsspeicher klingt. */
function speicherFehler(fehler: unknown): boolean {
  const text = fehler instanceof Error ? `${fehler.name} ${fehler.message}` : String(fehler);
  return (
    fehler instanceof RangeError || /out of memory|bad_alloc|allocat|memory access|OOM/i.test(text)
  );
}

let kette: Promise<unknown> = Promise.resolve();
self.addEventListener('message', (e: MessageEvent<{ id?: number } & Auftrag>) => {
  const a = e.data;
  if (typeof a?.id !== 'number') return;
  kette = kette.then(async () => {
    try {
      const wert = await erledigen(a);
      (self as unknown as Worker).postMessage({ geheim: 1, id: a.id, wert });
    } catch (fehler) {
      (self as unknown as Worker).postMessage({
        geheim: 1,
        id: a.id,
        fehler: fehler instanceof Error ? fehler.message : String(fehler),
        speicher: speicherFehler(fehler),
      });
    }
  });
});
