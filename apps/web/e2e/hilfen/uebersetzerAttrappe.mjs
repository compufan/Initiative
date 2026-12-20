/**
 * Nachgeahmter Übersetzer-Dienst (Schnittstelle wie deploy/uebersetzer) für
 * die Browser-Tests: kann nur Deutsch, Englisch und Irisch und antwortet
 * mit `[quelle>ziel] text`. Kein echtes Modell, keine Abhängigkeiten.
 *
 *   node e2e/hilfen/uebersetzerAttrappe.mjs 5094
 *   UEBERSETZEN_URL=http://127.0.0.1:5094 …API starten…
 */
import { createServer } from 'node:http';

const SPRACHEN = ['de', 'en', 'ga'];
const port = Number(process.argv[2] ?? 5094);

createServer((anfrage, antwort) => {
  const json = (status, daten) => {
    antwort.writeHead(status, { 'content-type': 'application/json' });
    antwort.end(JSON.stringify(daten));
  };
  if (anfrage.method === 'GET' && anfrage.url === '/languages') {
    return json(
      200,
      SPRACHEN.map((code) => ({ code, name: code, targets: SPRACHEN.filter((z) => z !== code) })),
    );
  }
  if (anfrage.method === 'GET' && anfrage.url === '/health') return json(200, { ok: true });
  if (anfrage.method === 'POST' && anfrage.url === '/translate') {
    let rumpf = '';
    anfrage.on('data', (stueck) => (rumpf += stueck));
    anfrage.on('end', () => {
      const { q, source, target } = JSON.parse(rumpf || '{}');
      const quelle = source === 'auto' ? 'en' : source;
      json(200, {
        translatedText: `[${quelle}>${target}] ${q}`,
        ...(source === 'auto' ? { detectedLanguage: { language: 'en', confidence: 0 } } : {}),
      });
    });
    return;
  }
  json(404, { error: 'Not found' });
}).listen(port, '127.0.0.1', () => console.log(`Übersetzer-Attrappe auf ${port}`));
