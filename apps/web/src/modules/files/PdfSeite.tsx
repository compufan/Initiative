import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import jbig2Url from 'pdfjs-dist/wasm/jbig2.wasm?url';
import openjpegUrl from 'pdfjs-dist/wasm/openjpeg.wasm?url';
import qcmsUrl from 'pdfjs-dist/wasm/qcms_bg.wasm?url';
import { Spinner } from '../../components/Feedback.js';
import { tr } from '../../lib/sprache.js';

const WASM: Record<string, string> = {
  'jbig2.wasm': jbig2Url,
  'openjpeg.wasm': openjpegUrl,
  'qcms_bg.wasm': qcmsUrl,
};
class Bausteine {
  async fetch({ filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = WASM[filename];
    if (!url) throw new Error(`Fehlt: ${filename}`);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
}

async function oeffnen(quelle: string) {
  // Ohne eigenen Worker: Es geht um einzelne Seiten, und so braucht die
  // Sicherheitsrichtlinie (CSP) keine Ausnahme.
  await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs' as string);
  const pdfjs = (await import(
    'pdfjs-dist/legacy/build/pdf.min.mjs' as string
  )) as typeof import('pdfjs-dist/legacy/build/pdf.mjs');
  const aufgabe = pdfjs.getDocument({
    url: quelle,
    withCredentials: true,
    BinaryDataFactory: Bausteine,
    useWorkerFetch: false,
    // Schriften als Formen zeichnen: `font-src` lässt eingebettete nicht zu.
    disableFontFace: true,
    useSystemFonts: false,
    maxImageSize: 60_000_000,
    wasmUrl: '/',
    verbosity: 0,
  } as Parameters<typeof pdfjs.getDocument>[0]);
  return { aufgabe, pdf: await aufgabe.promise };
}

/** Der Text der PDF für das Vorlesen, je Seite einer. */
export async function pdfText(quelle: string): Promise<string[]> {
  const { aufgabe, pdf } = await oeffnen(quelle);
  try {
    const aus: string[] = [];
    for (let nr = 1; nr <= Math.min(pdf.numPages, 300); nr += 1) {
      const { items } = await (await pdf.getPage(nr)).getTextContent();
      let text = '';
      for (const t of items) if ('str' in t) text += t.str + (t.hasEOL ? '\n' : '');
      // Zeilenumbrüche der Seite sind keine Satzenden; Trennstriche fallen weg.
      aus.push(
        text
          .replace(/(\p{Ll})-\n(?=\p{Ll})/gu, '$1')
          .replace(/\n(?!\n)/g, ' ')
          .trim(),
      );
    }
    return aus.filter(Boolean);
  } finally {
    void aufgabe.destroy();
  }
}

interface Marke {
  x: number;
  y: number;
  b: number;
  h: number;
}

/** Wo die gesuchten Wörter auf der Seite stehen (Anteile). */
async function marken(pdf: PDFDocumentProxy, nr: number, woerter: string[]): Promise<Marke[]> {
  if (woerter.length === 0) return [];
  const seite = await pdf.getPage(nr);
  const sicht = seite.getViewport({ scale: 1 });
  const raus: Marke[] = [];
  for (const teil of (await seite.getTextContent()).items) {
    if (!('str' in teil) || !teil.str) continue;
    const klein = teil.str.toLowerCase();
    // Genau stimmt es nur für Schriften mit gleich breiten Zeichen.
    const jeZeichen = teil.width / teil.str.length;
    const [, , , , x, y] = teil.transform as number[];
    for (const wort of woerter) {
      for (let i = klein.indexOf(wort); i >= 0; i = klein.indexOf(wort, i + wort.length)) {
        const [x0, y0] = sicht.convertToViewportPoint(
          x! + i * jeZeichen,
          y! - teil.height * 0.25,
        ) as [number, number];
        const [x1, y1] = sicht.convertToViewportPoint(
          x! + (i + wort.length) * jeZeichen,
          y! + teil.height,
        ) as [number, number];
        raus.push({
          x: Math.min(x0, x1) / sicht.width,
          y: Math.min(y0, y1) / sicht.height,
          b: Math.abs(x1 - x0) / sicht.width,
          h: Math.abs(y1 - y0) / sicht.height,
        });
      }
    }
  }
  return raus;
}

/** Eine Seite einer PDF, mit den gefundenen Wörtern hervorgehoben. */
export default function PdfSeite({
  quelle,
  von,
  bis,
  woerter,
  onZu,
}: {
  quelle: string;
  von: number;
  bis: number;
  woerter: string[];
  onZu: () => void;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [nr, setNr] = useState<number | null>(null);
  const [gelb, setGelb] = useState<Marke[]>([]);
  const [fertig, setFertig] = useState(false);
  const [fehler, setFehler] = useState(false);
  const leinwand = useRef<HTMLCanvasElement>(null);
  const rahmen = useRef<HTMLDivElement>(null);
  const suchworte = woerter.join(' ');

  useEffect(() => {
    let weg = false;
    let zu: (() => void) | null = null;
    setPdf(null);
    setFehler(false);
    oeffnen(quelle).then(
      (o) => {
        zu = () => void o.aufgabe.destroy();
        if (weg) zu();
        else setPdf(o.pdf);
      },
      () => !weg && setFehler(true),
    );
    return () => {
      weg = true;
      zu?.();
    };
  }, [quelle]);

  // Ein Textstück kann über mehrere Seiten gehen: die erste mit einem Treffer.
  useEffect(() => {
    if (!pdf) return undefined;
    let weg = false;
    void (async () => {
      const letzte = Math.min(bis, von + 10, pdf.numPages);
      for (let n = von; n < letzte; n += 1) {
        const da = await marken(pdf, n, suchworte.split(' ').filter(Boolean)).catch(() => []);
        if (weg) return;
        if (da.length > 0) return setNr(n);
        if (!suchworte) break;
      }
      if (!weg) setNr(suchworte ? letzte : Math.min(von, pdf.numPages));
    })();
    return () => {
      weg = true;
    };
  }, [pdf, von, bis, suchworte]);

  useEffect(() => {
    if (!pdf || nr == null) return undefined;
    let weg = false;
    let abbrechen: (() => void) | null = null;
    setFertig(false);
    setGelb([]);
    void (async () => {
      const seite = await pdf.getPage(nr);
      const c = leinwand.current;
      if (weg || !c) return;
      const eins = seite.getViewport({ scale: 1 });
      const breite = Math.min(rahmen.current?.clientWidth ?? 600, 900);
      const dichte = Math.min(window.devicePixelRatio || 1, 2);
      const sicht = seite.getViewport({ scale: (breite * dichte) / eins.width });
      c.width = Math.round(sicht.width);
      c.height = Math.round(sicht.height);
      const zeichnen = seite.render({ canvas: c, viewport: sicht });
      abbrechen = () => zeichnen.cancel();
      await zeichnen.promise;
      if (weg) return;
      setFertig(true);
      const da = await marken(pdf, nr, suchworte.split(' ').filter(Boolean)).catch(() => []);
      if (!weg) setGelb(da);
    })().catch(() => !weg && setFehler(true));
    return () => {
      weg = true;
      abbrechen?.();
    };
  }, [pdf, nr, suchworte]);

  return (
    <div className="fv-seite" data-testid="pdf-seite">
      <div className="fv-fund-zeile">
        <button type="button" className="btn btn-sm" onClick={onZu}>
          {tr('Ganze Datei')}
        </button>
        {pdf && nr != null && (
          <>
            <button
              type="button"
              className="btn btn-sm"
              aria-label={tr('Vorige Seite')}
              disabled={nr <= 1}
              onClick={() => setNr(nr - 1)}
            >
              ‹
            </button>
            <span className="fv-meta">
              {tr('Seite {nr} von {anzahl}', { nr, anzahl: pdf.numPages })}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              aria-label={tr('Nächste Seite')}
              disabled={nr >= pdf.numPages}
              onClick={() => setNr(nr + 1)}
            >
              ›
            </button>
          </>
        )}
      </div>
      {fehler ? (
        <p className="fv-hint" role="alert">
          {tr('Diese Seite lässt sich hier nicht anzeigen.')}
        </p>
      ) : (
        !fertig && <Spinner label={tr('Seite wird geladen …')} />
      )}
      <div className="fv-seite-blatt" ref={rahmen}>
        <div className="fv-seite-innen" hidden={!fertig || fehler}>
          <canvas ref={leinwand} role="img" aria-label={tr('Seite der PDF')} />
          {gelb.map((m, i) => (
            <span
              key={i}
              className="fv-seite-marke"
              data-testid="pdf-marke"
              style={{
                left: `${m.x * 100}%`,
                top: `${m.y * 100}%`,
                width: `${m.b * 100}%`,
                height: `${m.h * 100}%`,
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
