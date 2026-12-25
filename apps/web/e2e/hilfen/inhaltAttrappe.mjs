/**
 * Nachgeahmter Inhaltsdienst (Schnittstelle wie deploy/inhalt) für die
 * Browser-Tests: „liest“ eine Datei, indem er ihre Bytes als Text nimmt, und
 * bettet Texte über Wortzahlen ein. Kein Modell, keine Abhängigkeiten.
 *
 *   node e2e/hilfen/inhaltAttrappe.mjs 5330
 *   INHALT_URL=http://127.0.0.1:5330 …API starten…
 */
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 5330);

function vektor(text) {
  const v = new Array(384).fill(0);
  for (const wort of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!wort) continue;
    let h = 0;
    for (const z of wort) h = (h * 31 + z.codePointAt(0)) % 384;
    v[h] += 1;
  }
  const laenge = Math.hypot(...v) || 1;
  return v.map((x) => x / laenge);
}

/** „Zu sehen“ ist, was als Wort in der Datei steht: ein Hut, ein Hund. */
function sicht(text, frage) {
  const v = new Array(768).fill(0);
  if (/\bhut\b/i.test(text)) v[0] = frage ? 1 : 0.1;
  if (/\bhund\b/i.test(text)) v[1] = frage ? 1 : 0.1;
  if (!frage) v[767] = 0.99;
  return v;
}

/** „GESICHTER paula fremd“ in der Datei: je Wort ein Gesicht, nebeneinander;
 * dasselbe Wort sieht immer gleich aus. */
function gesichter(text, bilder) {
  const worte = /GESICHTER ([a-z ]+)/.exec(text)?.[1].trim().split(/ +/) ?? [];
  return worte.map((wort, i) => {
    let h = 7;
    for (const z of wort) h = (h * 31 + z.codePointAt(0)) % 2147483647;
    const v = Array.from({ length: 128 }, () => {
      h = (h * 48271) % 2147483647;
      return h / 2147483647 - 0.5;
    });
    const laenge = Math.hypot(...v);
    return {
      kasten: [0.05 + 0.3 * i, 0.2, 0.2, 0.3],
      ...(bilder ? { bild: PUNKT } : { vektor: v.map((x) => x / laenge) }),
    };
  });
}

/** Ein Bildpunkt (PNG), wo der echte Dienst einen Ausschnitt schickt. */
const PUNKT =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

createServer((anfrage, antwort) => {
  const json = (status, daten) => {
    antwort.writeHead(status, { 'content-type': 'application/json' });
    antwort.end(JSON.stringify(daten));
  };
  const teile = [];
  anfrage.on('data', (stueck) => teile.push(stueck));
  anfrage.on('end', () => {
    const pfad = (anfrage.url ?? '').split('?')[0];
    const rumpf = Buffer.concat(teile);
    if (pfad === '/health') return json(200, { ok: true });
    if (pfad === '/status')
      return json(200, { ramMb: 30, textModell: 'Attrappe', modelle: [], ocr: false });
    if (pfad === '/ort') return json(200, {});
    if (pfad === '/extrahieren') {
      const text = rumpf.toString('latin1');
      return json(200, { stuecke: [{ von: 1, bis: 1, text }], seiten: 1, ocr: false });
    }
    if (pfad === '/gesichter') {
      const bilder = /[?&]bilder=1/.test(anfrage.url ?? '');
      return json(200, { gesichter: gesichter(rumpf.toString('latin1'), bilder) });
    }
    if (pfad === '/video/gesichter') return json(200, { bilder: [] });
    if (pfad === '/bild') {
      // Was zu sehen ist, steckt unten rechts – deutlicher als im Ganzen.
      const vektor = sicht(rumpf.toString('latin1'), false);
      const ausschnitte = Array.from({ length: 9 }, (_, i) =>
        i === 8 ? vektor.map((x, n) => (n < 767 ? x * 2 : x)) : sicht('', false),
      );
      return json(200, { modell: 'Bildattrappe', dim: 768, vektor, ausschnitte, text: '' });
    }
    if (pfad === '/wo') return json(200, { kasten: [0.6, 0.6, 0.3, 0.3], ganz: false, zeilen: [] });
    // Jedes Video: 12 s lang, ab Sekunde 7 ein Hund.
    if (pfad === '/video/info') return json(200, { dauerMs: 12000, lat: null, lon: null });
    if (pfad === '/video/bilder') {
      const bilder = [
        { ms: 0, vektor: sicht('', false) },
        { ms: 7000, vektor: sicht('hund', false) },
      ];
      return json(200, { modell: 'Bildattrappe', dim: 768, bilder });
    }
    // Jede Aufnahme: von 20 bis 40 s ein Satz, in dem „Kaffeemaschine“ fällt.
    if (pfad === '/ton') {
      const text = 'Am Samstag reparieren wir alle zusammen endlich die Kaffeemaschine im Hof.';
      const stuecke = [{ von: 20000, bis: 40000, text }];
      const rest = { sprache: 'auto', bisMs: 120000, ende: true };
      return json(200, { modell: 'Tonattrappe', stuecke, ...rest });
    }
    if (pfad === '/einbetten') {
      const { texte, stufe } = JSON.parse(rumpf.toString('utf8') || '{}');
      if (stufe === 'bild') {
        const vektoren = (texte ?? []).map((t) => sicht(t, true));
        return json(200, { modell: 'Bildattrappe', dim: 768, vektoren });
      }
      return json(200, { modell: 'Attrappe', dim: 384, vektoren: (texte ?? []).map(vektor) });
    }
    json(404, { fehler: 'unbekannt' });
  });
}).listen(port, '127.0.0.1');
