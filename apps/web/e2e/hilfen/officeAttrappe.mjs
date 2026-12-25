/**
 * Nachgeahmter Office-Editor (Schnittstelle wie Collabora Online) für die
 * Browser-Tests: eine Seite mit einem Textfeld, die die Datei über WOPI holt
 * und speichert. Keine Abhängigkeiten.
 *
 *   node e2e/hilfen/officeAttrappe.mjs 5340
 *   OFFICE_URL=http://127.0.0.1:5340 OFFICE_ADRESSE=http://localhost:5340
 *   OFFICE_WOPI=http://127.0.0.1:8080  …API starten…
 */
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 5340);

const koerper = async (anfrage) => {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString('utf8');
};

createServer(async (anfrage, antwort) => {
  const adresse = new URL(anfrage.url, 'http://x');
  const quelle = adresse.searchParams.get('WOPISrc');
  try {
    if (adresse.pathname === '/hosting/discovery') {
      const zeilen = ['docx', 'xlsx', 'pptx'].map(
        (e) => `<action ext="${e}" name="edit" urlsrc="http://x/browser/attrappe/cool.html?"/>`,
      );
      return antwort.end(`<wopi-discovery>${zeilen.join('')}</wopi-discovery>`);
    }
    if (adresse.pathname === '/browser/attrappe/cool.html') {
      const ausweis = /name="access_token"\r\n\r\n([^\r]+)/.exec(await koerper(anfrage))?.[1] ?? '';
      const info = await (await fetch(`${quelle}?access_token=${ausweis}`)).json();
      antwort.setHeader('content-type', 'text/html; charset=utf-8');
      return antwort.end(`<!doctype html><meta charset="utf-8"><title>Editor</title>
<p id="wer">${info.UserFriendlyName}</p><textarea aria-label="Text" ${info.UserCanWrite ? '' : 'readonly'}></textarea>
<button id="s">Speichern</button><button id="z">Zu</button><output id="o"></output>
<script>
const wopi = ${JSON.stringify(`/speichern?WOPISrc=${encodeURIComponent(quelle)}&a=${ausweis}`)};
const melden = (m) => parent.postMessage(JSON.stringify(m), ${JSON.stringify(info.PostMessageOrigin)});
s.onclick = async () => { o.value = (await fetch(wopi, { method: 'POST', body: document.querySelector('textarea').value })).status; };
z.onclick = () => melden({ MessageId: 'UI_Close' });
melden({ MessageId: 'App_LoadingStatus', Values: { Status: 'Document_Loaded' } });
</script>`);
    }
    if (adresse.pathname === '/speichern') {
      const da = await fetch(`${quelle}/contents?access_token=${adresse.searchParams.get('a')}`, {
        method: 'POST',
        body: await koerper(anfrage),
      });
      antwort.statusCode = da.status;
      return antwort.end();
    }
    antwort.statusCode = 404;
    return antwort.end();
  } catch (fehler) {
    antwort.statusCode = 500;
    return antwort.end(String(fehler));
  }
}).listen(port);
