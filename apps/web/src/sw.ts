/// <reference lib="webworker" />
import { matchPrecache, precacheAndRoute } from 'workbox-precaching';
import type { PushPayload } from '@initiative/shared';
import { bereichLesen } from './lib/bereich.js';
import {
  MEDIEN_AUFRAEUMEN_ABSTAND_MS,
  ablegbar,
  gedrosselt,
  verdraengen,
  type VorratEintrag,
} from './lib/medienVorrat.js';
import { anhangAusPfad, medienPruefer, type Pruefer } from './lib/medienPruefung.js';
import { spracheSetzen, tr } from '@initiative/shared/sprache';
import { e2eKopfzeilen, e2eMedienOeffnen, PUSH_ENGLISCH, pushText } from './lib/e2e/pushOeffnen.js';
import {
  gelesenesSchliessen,
  istWeggewischt,
  nochUngelesen,
  weggewischtMerken,
  ZUSAMMEN_TAG,
  type OffeneNachricht,
  type PushNachweis,
} from './lib/gelesenMarken.js';
import { geleseneNachfragen, istUngelesen } from './lib/pushNachfrage.js';
import { bundFuer } from './lib/e2e/schluesselbund.js';
import {
  annehmenMerken,
  istRuhe,
  klingelnFuerArbeiter,
  ruheMerken,
} from './lib/klingelEinstellung.js';
import {
  anrufAusPush,
  klingelArt,
  klingelVibration,
  type AnrufMitteilung,
  type KlingelNachweis,
} from './lib/klingelPush.js';
import {
  istAppPfad,
  mitInstanz,
  ohneInstanzPfad,
  slugAusAdresse,
  SOFTWARE_NAME,
} from './lib/instanz.js';
import { fensterFuer, irgendeinFenster } from './lib/pushFenster.js';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: { url: string; revision: string | null }[];
};

const MEDIA_CACHE = 'initiative-media-v1';
/**
 * Die Freistell-Modelle und ihre WASM-Laufzeit. Eigener Speicher, weil sie
 * anders altern als Bilder: Sie werden einmal geladen und dann jahrelang
 * unveraendert benutzt. Beim Aufraeumen bleibt dieser Speicher erhalten,
 * damit ein Update nicht 22 MB erneut ueber das Mobilfunknetz zieht.
 */
const MODEL_CACHE = 'initiative-models-v1';
const KEEP_CACHES = [MEDIA_CACHE, MODEL_CACHE];

/**
 * Modelle, die es nicht mehr gibt – und die aus dem Speicher müssen.
 *
 * Der Modellspeicher überlebt jedes Update mit Absicht: Er soll nicht bei
 * jeder Fassung 80 MB über das Mobilfunknetz nachladen. Genau das macht ihn
 * aber zur Falle, wenn ein Modell ersetzt wird. Wer die 1024er Fassung von
 * „Hohe Qualität“ einmal geladen hatte, behielte 114 MB, die nie wieder
 * jemand anfragt – und lüde die neue Datei zusätzlich.
 *
 * Deshalb hier eine ausdrückliche Liste. Sie wächst nur, wenn ein Modell
 * wirklich verschwindet, und sie ist billig: ein Löschversuch je Eintrag beim
 * Aktivieren.
 */
const ABGELEGTE_MODELLE = ['/models/birefnet-lite-1024.onnx'];
const SHELL_FALLBACK = 'index.html';
/** So lange darf eine Seite aufs Netz warten, bevor der Vorrat einspringt. */
const NETZ_GEDULD_MS = 5_000;

/*
 * Kein `cleanupOutdatedCaches()`: Es löscht jeden Vorrat, dessen Name den
 * eigenen Bereich ENTHÄLT – der Arbeiter unter `/` räumte damit die der
 * Instanzen (`/i/<slug>/`) weg. Nötig war es nur für Workbox vor Fassung 4.
 *
 * `/` beantwortet der Vorrat nicht (`directoryIndex`): Eine vor den Instanzen
 * installierte App startet dort und bekam sonst bei jedem Start erst die alte
 * Fassung. Sie geht wie alle anderen Seiten zuerst ins Netz.
 */
precacheAndRoute(self.__WB_MANIFEST, { directoryIndex: '' });

self.addEventListener('install', () => {
  // The app prompts before applying an update, so do not skip waiting here.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('initiative-') && !KEEP_CACHES.includes(key))
          .map((key) => caches.delete(key)),
      );

      // Ausgemusterte Modelle wegräumen. Der Speicher selbst bleibt – nur die
      // Einträge, die keiner mehr anfragt, gehen.
      if (ABGELEGTE_MODELLE.length > 0) {
        const modelle = await caches.open(MODEL_CACHE);
        await Promise.all(
          ABGELEGTE_MODELLE.map((pfad) => modelle.delete(pfad, { ignoreVary: true })),
        );
      }

      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | undefined)?.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
  // Kommt an den ALTEN Arbeiter: Eine neue Fassung wartet, und der Browser
  // lässt sie erst ran, wenn hier nichts mehr läuft. Ein Video in der zweiten
  // installierten App hielt das minutenlang auf.
  if ((event.data as { type?: string } | undefined)?.type === 'LOSLASSEN') loslassen.abort();
});

/** Bricht laufende Medienabrufe ab, wenn eine neue Fassung übernimmt. */
const loslassen = new AbortController();

/** Mit dem Abbruch von oben – neben dem der Seite, nicht statt seiner. */
function abbrechbar(request: Request): RequestInit | undefined {
  if (request.mode === 'navigate' || !('any' in AbortSignal)) return undefined;
  return { signal: AbortSignal.any([request.signal, loslassen.signal]) };
}

/**
 * Einen Ausschnitt (`Range`) vom Server holen.
 *
 * `<video>` und `<audio>` fragen mit `mode: 'no-cors'`. Baut man daraus eine
 * neue Anfrage – und das tut schon `fetch(anfrage, { signal })` –, streicht
 * der Browser den `Range`-Kopf (Fetch-Standard: „privileged no-CORS
 * request-header“). Der Server schickte dann die ganze Datei statt des
 * Ausschnitts: Videos blieben schwarz, Sprachnachrichten brachen ab. Hier
 * deshalb eine eigene Anfrage an den eigenen Ursprung, die ihn behält.
 */
async function bereichHolen(request: Request, bereich: string): Promise<Response> {
  const signale = abbrechbar(request) ?? { signal: request.signal };
  try {
    return await fetch(request.url, {
      ...signale,
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { range: bereich },
    });
  } catch (fehler) {
    if (request.signal.aborted || loslassen.signal.aborted) throw fehler;
    // Der Server leitet in einen fremden Objektspeicher um: dorthin darf nur
    // die unveränderte Anfrage des Players.
    return fetch(request);
  }
}

function isMediaRequest(url: URL): boolean {
  // Auch `/bytes` und `/download`: Ohne die liesse sich eine Datei, die man
  // gerade offline vor Augen hat, weder bearbeiten noch speichern – der
  // Anker am Ende des Musters schloss beide bisher aus.
  //
  // Nur vom eigenen Server: GIFs von GIPHY liegen ebenfalls unter `/media/`
  // (media1.giphy.com/media/…), und GIPHY verbietet, sie abzulegen.
  if (url.origin !== self.location.origin) return false;
  return (
    /\/api\/v1\/media\/[0-9a-f-]{36}(\/(bytes|download))?$/.test(url.pathname) ||
    url.pathname.startsWith('/media/')
  );
}

/**
 * Pfade, für die der Workbox-Precache schon selbst antwortet.
 *
 * Nur die Wurzel und die Schale selbst stehen im Manifest; alle anderen Pfade
 * der App (`/chats`, `/kalender`, …) sind Client-Routen und kommen dort nicht
 * vor. Für die beiden hier darf dieser Arbeiter nicht auch noch antworten.
 */
function precacheAntwortet(url: URL): boolean {
  return url.pathname === '/index.html';
}

/** Die Freistell-Bausteine: unter /mediapipe/ und /models/. */
function isModelRequest(url: URL): boolean {
  return (
    url.pathname.startsWith('/mediapipe/') ||
    url.pathname.startsWith('/models/') ||
    // Das Schachmodell: Ohne Ablage ginge die Partie gegen den Computer nicht offline.
    /^\/assets\/stockfish-[^/]+\.wasm$/.test(url.pathname)
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Web Share Target: files shared from the OS land here as a POST.
  if (request.method === 'POST' && ohneInstanzPfad(url.pathname) === '/teilen') {
    event.respondWith(handleShareTarget(event));
    return;
  }

  if (request.method !== 'GET') return;

  // Dateien aus verschlüsselten Chats: Geheimtext über den Medienspeicher
  // holen, hier auf dem Gerät entschlüsseln (lib/e2e/dateien.ts).
  if (url.origin === self.location.origin && url.pathname.startsWith('/e2e-medien/')) {
    event.respondWith(e2eMedienAusliefern(request, url));
    return;
  }

  // Media is immutable once uploaded – cache first, then network.
  if (isMediaRequest(url)) {
    /*
     * `waitUntil` hier, synchron im Ereignis – nicht erst aus `cacheFirst`
     * heraus. Später gerufen wirft Chromium „event handler is already
     * finished", und das risse die Antwort mit: Das Bild bliebe leer.
     */
    const stand: { ablage: Promise<void> | null } = { ablage: null };
    const antwort = medienAusliefern(request, url, (abgelegt) => {
      medienZugriffe.set(request.url, Date.now());
      stand.ablage = abgelegt ?? null;
    });
    event.respondWith(antwort);
    event.waitUntil(
      antwort.then(
        () => (stand.ablage ? stand.ablage.then(() => medienAufraeumen()) : undefined),
        () => {},
      ),
    );
    return;
  }

  // Modelle und WASM-Laufzeit: einmal laden, dann fuer immer aus dem Gerät.
  if (isModelRequest(url)) {
    event.respondWith(cacheFirst(request, MODEL_CACHE));
    return;
  }

  /*
   * Die App-Schale für Navigationen, damit die PWA offline aufgeht.
   *
   * Zwei Dinge waren hier falsch, und beide zeigten sich erst ohne Netz.
   *
   * **Der Rückfall traf nie.** `caches.match('/index.html')` sucht genau
   * diese Adresse. Der Workbox-Precache legt die Datei aber unter ihrem
   * Cache-SCHLÜSSEL ab – `index.html?__WB_REVISION__=<hash>`, im gebauten
   * `sw.js` nachzulesen. Der Treffer war damit unmöglich, und übrig blieb
   * `Response.error()`: Offline führte jeder Verweis auf `/chats`,
   * `/kalender` oder `/spiele` – also genau die Verknüpfungen aus dem
   * Manifest – auf eine kaputte Seite. `matchPrecache` schlägt über den
   * Schlüssel nach und trifft.
   *
   * **Zweimal geantwortet.** `precacheAndRoute` hängt seinen eigenen
   * fetch-Behandler an, und zwar VOR diesem. Für `/` greift dort die Regel
   * für das Verzeichnis (`directoryIndex: 'index.html'`), der Precache
   * antwortet – und dieser Behandler rief danach ein zweites Mal
   * `respondWith`, was im Arbeiter einen `InvalidStateError` wirft. Bei
   * jedem Aufruf der Startseite. Deshalb überlassen wir `/` jetzt dem
   * Precache und kümmern uns nur um die Pfade, die er nicht kennt.
   * (Inzwischen kennt er auch `/` nicht mehr, siehe `precacheAndRoute`.)
   *
   * Bei hängendem Netz nicht ewig warten: nach `NETZ_GEDULD_MS` die Schale
   * aus dem Vorrat.
   */
  if (request.mode === 'navigate' && !precacheAntwortet(url)) {
    event.respondWith(
      (async () => {
        const netz = fetch(request);
        const vorrat = () => matchPrecache(SHELL_FALLBACK);
        const geduld = new Promise<Response | undefined>((fertig) => {
          setTimeout(() => void vorrat().then(fertig, () => fertig(undefined)), NETZ_GEDULD_MS);
        });
        try {
          if (!istAppPfad(url.pathname)) return await netz;
          return (await Promise.race([netz, geduld])) ?? (await netz);
        } catch {
          return (await vorrat()) ?? Response.error();
        }
      })(),
    );
  }
});

/**
 * Aus einer abgelegten ganzen Antwort einen Ausschnitt schneiden.
 *
 * Die Cache-API vergleicht beim Nachschlagen nur die Adresse und ignoriert den
 * `Range`-Kopf: Eine Teilanfrage bekam deshalb die GANZE Datei mit Status 200.
 * Für `<video>` und `<audio>` ist das die falsche Antwort – WebKit verlangt
 * eine 206 und bricht sonst ab. Ein Video, das vollständig im Gerät lag, blieb
 * schwarz.
 *
 * `null` heisst „nicht erfüllbar oder nicht verstanden" – dann geht die ganze
 * Antwort hinaus, so wie bisher.
 */
async function teilAntwort(gespeichert: Response, kopf: string | null): Promise<Response | null> {
  // Als Blob, nicht als ArrayBuffer: Ein Blob aus dem Cache liegt auf der
  // Platte, `slice` kopiert nichts. Vorher wurde für JEDE Teilanfrage die
  // ganze Datei (bis 50 MB) in den Speicher des Arbeiters gelesen – und ein
  // Video stellt beim Spulen Dutzende davon.
  const daten = await gespeichert.clone().blob();
  const bereich = bereichLesen(kopf, daten.size);
  if (!bereich) return null;
  const stueck = daten.slice(bereich.start, bereich.ende + 1, daten.type);
  const kopfzeilen = new Headers(gespeichert.headers);
  kopfzeilen.set('content-range', `bytes ${bereich.start}-${bereich.ende}/${daten.size}`);
  kopfzeilen.set('content-length', String(stueck.size));
  kopfzeilen.set('accept-ranges', 'bytes');
  return new Response(stueck, {
    status: 206,
    statusText: 'Partial Content',
    headers: kopfzeilen,
  });
}

/*
 * ---------- Entzogene Rechte ----------
 *
 * „Einmal hochgeladen, nie geändert" stimmt für die Bytes, nicht für das
 * Recht, sie zu sehen: Wer aus einem Gespräch austritt, wem der Besitzer ein
 * Bild aus einer Sammlung nimmt oder wer gesperrt wird, verliert es. Aus dem
 * Speicher sah er es trotzdem weiter, bis zum Abmelden.
 *
 * Deshalb fragt der Arbeiter vor dem Ausliefern nach, sobald das letzte Ja
 * des Servers älter als ein paar Minuten ist – gebündelt für alles, was gerade
 * angezeigt wird (`lib/medienPruefung.ts`, Server: `POST /media/entzogen`).
 * Die Prüfzeiten liegen im selben Speicher (`MEDIEN_PRUEFUNG`), damit ein
 * aufgewachter Arbeiter nicht jedes Bild neu erfragt.
 */
const MEDIEN_PRUEFUNG = new URL('/__medienpruefung.json', self.location.origin).href;
const ENTZUG_ADRESSE = new URL('/api/v1/media/entzogen', self.location.origin).href;

/*
 * Je Instanz ein eigener Prüfer: Jede hat ihre eigenen Dateien und ihren
 * eigenen Medien-Keks. Ohne Angabe antwortete die erste – sie kennt die Bilder
 * der anderen nicht, meldete sie alle als entzogen, und sie verschwanden aus
 * dem Speicher, kaum dass sie fünf Minuten alt waren.
 */
const prueferJeInstanz = new Map<string, Promise<Pruefer>>();

function prueferFuer(slug: string | null): Promise<Pruefer> {
  const schon = prueferJeInstanz.get(slug ?? '');
  if (schon) return schon;
  const neu = prueferAnlegen(slug);
  prueferJeInstanz.set(slug ?? '', neu);
  return neu;
}

async function prueferAnlegen(slug: string | null): Promise<Pruefer> {
  let geprueft: Record<string, number> = {};
  try {
    const gelesen = await (await caches.open(MEDIA_CACHE)).match(MEDIEN_PRUEFUNG);
    if (gelesen) geprueft = (await gelesen.json()) as Record<string, number>;
  } catch {
    // Kaputt oder fehlt: dann wird eben einmal mehr gefragt.
  }
  return medienPruefer({
    geprueft,
    abfrage: async (ids) => {
      const antwort = await fetch(mitInstanz(ENTZUG_ADRESSE, slug), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      if (!antwort.ok) return null;
      const daten = (await antwort.json()) as { ids?: unknown };
      return Array.isArray(daten.ids) ? daten.ids.filter((id) => typeof id === 'string') : null;
    },
  });
}

const pruefungAblegen = gedrosselt(async () => {
  // Kennungen sind über alle Instanzen eindeutig – ein Verzeichnis genügt.
  // Was abgelegt, aber in diesem Lauf nicht gefragt wurde, bleibt stehen.
  const alle = [prueferFuer(null), ...prueferJeInstanz.values()];
  const stand: Record<string, number> = {};
  for (const p of await Promise.all(alle)) Object.assign(stand, p.stand());
  await (
    await caches.open(MEDIA_CACHE)
  ).put(
    MEDIEN_PRUEFUNG,
    new Response(JSON.stringify(stand), { headers: { 'content-type': 'application/json' } }),
  );
}, MEDIEN_AUFRAEUMEN_ABSTAND_MS);

/** Alles zu diesen Anhängen aus dem Speicher – und den Fenstern Bescheid geben. */
async function entzogeneEntfernen(ids: Set<string>): Promise<void> {
  const cache = await caches.open(MEDIA_CACHE);
  for (const anfrage of await cache.keys()) {
    const id = anhangAusPfad(new URL(anfrage.url).pathname);
    if (id && ids.has(id)) await cache.delete(anfrage, { ignoreVary: true });
  }
  const fenster = await self.clients.matchAll({ type: 'window' });
  for (const client of fenster) client.postMessage({ type: 'medien-entzogen', ids: [...ids] });
}

function nichtGefunden(): Response {
  return new Response(null, { status: 404, statusText: 'Not Found' });
}

/** `/e2e-medien/<id>?q=<Medienadresse>&t=<Typ>` – entschlüsselt ausliefern. */
async function e2eMedienAusliefern(request: Request, url: URL): Promise<Response> {
  const id = url.pathname.split('/')[2] ?? '';
  const quelle = new URL(url.searchParams.get('q') ?? '', self.location.origin);
  const typ = url.searchParams.get('t') ?? 'application/octet-stream';
  if (quelle.origin !== self.location.origin || !isMediaRequest(quelle)) {
    return new Response('Nicht gefunden', { status: 404 });
  }
  const geheim = await medienAusliefern(
    new Request(quelle.href, { credentials: 'include', signal: request.signal }),
    quelle,
    () => {},
  );
  if (!geheim.ok) return geheim;
  // Mit Instanzen trägt die Medienadresse ihre Instanz – und damit den Bund.
  const bund = bundFuer(slugAusAdresse(quelle.href));
  let klar = await e2eMedienOeffnen(id, await geheim.blob(), typ, bund).catch(() => null);
  if (!klar) {
    // Erst nachträglich verschlüsselt (Stufe 3): Unter derselben Adresse kann
    // im Cache noch der Klartext von vorher liegen. Weg damit, neu laden.
    await (await caches.open(MEDIA_CACHE)).delete(quelle.href, { ignoreVary: true });
    const frisch = await fetch(quelle.href, { credentials: 'include', cache: 'reload' }).catch(
      () => null,
    );
    if (frisch?.ok) {
      klar = await e2eMedienOeffnen(id, await frisch.blob(), typ, bund).catch(() => null);
    }
  }
  if (!klar) return new Response('Schlüssel fehlt', { status: 403 });
  // Der Typ kommt vom Absender (Geheimtext) – nie ungeschützt im Ursprung der App.
  let koepfe: Headers;
  try {
    koepfe = e2eKopfzeilen(typ, klar.size);
  } catch {
    koepfe = e2eKopfzeilen('application/octet-stream', klar.size);
  }
  const antwort = new Response(klar, { headers: koepfe });
  // Spulen und Safari verlangen auch hier einen Ausschnitt.
  const bereich = request.headers.get('range');
  return (bereich && (await teilAntwort(antwort, bereich))) || antwort;
}

async function medienAusliefern(
  request: Request,
  url: URL,
  gebraucht: (abgelegt?: Promise<void>) => void,
): Promise<Response> {
  const id = anhangAusPfad(url.pathname);
  if (!id) return cacheFirst(request, MEDIA_CACHE, gebraucht);
  const p = await prueferFuer(slugAusAdresse(url.href));
  if (p.frisch(id)) return cacheFirst(request, MEDIA_CACHE, gebraucht);

  const cache = await caches.open(MEDIA_CACHE);
  const abgelegt = await cache.match(request, { ignoreVary: true });
  if (abgelegt) {
    // Offline nicht fragen: Die Antwort käme nicht, und das Bild soll bleiben.
    if (self.navigator.onLine !== false && (await p.entzogen(id))) {
      await entzogeneEntfernen(new Set([id]));
      return nichtGefunden();
    }
    void pruefungAblegen();
    return cacheFirst(request, MEDIA_CACHE, gebraucht);
  }
  /*
   * Nicht im Speicher: zum Server – und zwar wirklich. Die Antwort trägt
   * `immutable` für ein Jahr, ohne `no-store` käme sie aus dem HTTP-Speicher
   * des Browsers, und die Rechteprüfung fiele genauso aus wie oben.
   */
  const antwort = await cacheFirst(request, MEDIA_CACHE, gebraucht, 'no-store');
  if (antwort.ok) {
    p.vermerken(id);
    void pruefungAblegen();
  }
  return antwort;
}

/**
 * Die Anfrage fürs Netz, auf Wunsch am HTTP-Speicher vorbei. Eine Navigation
 * (Herunterladen-Anker) lässt sich nicht umbauen – `new Request` wirft bei
 * `mode: 'navigate'` –, also dann eine neue mit denselben Kopfzeilen.
 */
function netzAnfrage(request: Request, netzCache?: RequestCache): Request {
  if (!netzCache) return request;
  if (request.mode === 'navigate') {
    return new Request(request.url, {
      headers: request.headers,
      credentials: 'same-origin',
      cache: netzCache,
    });
  }
  return new Request(request, { cache: netzCache });
}

async function cacheFirst(
  request: Request,
  cacheName: string,
  /**
   * Nur der Medienspeicher führt Buch (Grenze, siehe `medienAufraeumen`).
   * Bei einem Treffer ohne Argument, beim Ablegen mit dem Ablegen selbst.
   * Aufgeräumt wird nur danach – nur dann kann der Speicher wachsen, und
   * `waitUntil` im Abruf hält den Arbeiter bis zum gedrosselten Lauf wach.
   */
  gebraucht?: (abgelegt?: Promise<void>) => void,
  /** Für den Weg zum Netz; `no-store` umgeht den HTTP-Speicher. */
  netzCache?: RequestCache,
): Promise<Response> {
  const cache = await caches.open(cacheName);
  const bereichKopf = request.headers.get('range');
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) {
    gebraucht?.();
    if (!bereichKopf) return cached;
    // Eine abgelegte 206 gibt es nicht (unten wird nur bei 200 abgelegt), also
    // ist das Geschnittene immer aus der vollen Datei.
    const teil = await teilAntwort(cached, bereichKopf);
    return teil ?? cached;
  }
  try {
    const response = bereichKopf
      ? await bereichHolen(request, bereichKopf)
      : await fetch(netzAnfrage(request, netzCache), abbrechbar(request));
    // Nur der Medienspeicher kennt die Einzelgrenze; Modelle (bis 94 MB)
    // sollen weiter abgelegt werden.
    const zuGross = gebraucht !== undefined && !ablegbar(response.headers.get('content-length'));
    if (response.ok && response.status === 200 && !zuGross) {
      // Fehlschlagen darf das: Das groesste Modell ist knapp 94 MB, und auf
      // einem iPhone mit knappem Speicherkontingent lehnt der Browser die
      // Ablage ab. Dann wird eben beim naechsten Mal wieder geladen – das ist
      // besser, als das Freistellen an einer vollen Ablage scheitern zu lassen.
      // Erst ablegen, dann melden – getrennt, weil `gebraucht?.(…)` sein
      // Argument gar nicht auswertet, wenn niemand Buch führt (Modelle).
      const abgelegt = cache.put(request, response.clone()).catch(() => {});
      gebraucht?.(abgelegt);
    }
    return response;
  } catch (error) {
    const fallback = await cache.match(request, { ignoreVary: true });
    if (fallback) {
      if (!bereichKopf) return fallback;
      const teil = await teilAntwort(fallback, bereichKopf);
      return teil ?? fallback;
    }
    throw error;
  }
}

/*
 * ---------- Grenze des Medienspeichers ----------
 *
 * Was ausgewählt wird, steht in `lib/medienVorrat.ts`; hier nur die
 * Buchführung. Die Cache-API kennt weder Grösse noch letzten Zugriff eines
 * Eintrags. Beides steht deshalb in einem kleinen Verzeichnis IM selben
 * Speicher (`MEDIEN_VERZEICHNIS`) – so verschwindet es mit ihm, und es gibt
 * keinen zweiten Ort, der aus dem Takt geraten kann.
 *
 * Zugriffe landen erst im Arbeitsspeicher (`medienZugriffe`) und werden beim
 * nächsten Aufräumen eingetragen. Geht der Arbeiter vorher schlafen, fehlen
 * ein paar Zeitstempel – dann ist die Reihenfolge eben etwas ungenauer. Das
 * ist billiger als ein Schreibvorgang bei jedem angezeigten Bild.
 */
const MEDIEN_VERZEICHNIS = new URL('/__medienvorrat.json', self.location.origin).href;

type MedienVerzeichnis = Record<string, { bytes: number; zuletzt: number }>;

const medienZugriffe = new Map<string, number>();

const medienAufraeumen = gedrosselt(async () => {
  const cache = await caches.open(MEDIA_CACHE);
  const gelesen = await cache.match(MEDIEN_VERZEICHNIS);
  const verzeichnis: MedienVerzeichnis = gelesen
    ? ((await gelesen.json().catch(() => ({}))) as MedienVerzeichnis)
    : {};
  const zugriffe = new Map(medienZugriffe);
  medienZugriffe.clear();

  const eintraege: VorratEintrag[] = [];
  const neu: MedienVerzeichnis = {};
  for (const anfrage of await cache.keys()) {
    const url = anfrage.url;
    if (url === MEDIEN_VERZEICHNIS || url === MEDIEN_PRUEFUNG) continue;
    let bekannt = verzeichnis[url];
    if (!bekannt) {
      // Altbestand von vor dieser Grenze, oder ein Eintrag, dessen Buchung
      // verloren ging: Grösse einmal nachmessen, Zeit unbekannt (0) – damit
      // geht er als einer der ersten.
      const antwort = await cache.match(anfrage, { ignoreVary: true });
      const laenge = Number(antwort?.headers.get('content-length'));
      const bytes =
        Number.isFinite(laenge) && laenge > 0 ? laenge : ((await antwort?.blob())?.size ?? 0);
      bekannt = { bytes, zuletzt: 0 };
    }
    const zuletzt = Math.max(bekannt.zuletzt, zugriffe.get(url) ?? 0);
    neu[url] = { bytes: bekannt.bytes, zuletzt };
    eintraege.push({ url, bytes: bekannt.bytes, zuletzt });
  }

  for (const url of verdraengen(eintraege)) {
    await cache.delete(url, { ignoreVary: true });
    delete neu[url];
  }
  await cache.put(
    MEDIEN_VERZEICHNIS,
    new Response(JSON.stringify(neu), { headers: { 'content-type': 'application/json' } }),
  );
}, MEDIEN_AUFRAEUMEN_ABSTAND_MS);

const shareCache = new Map<string, { title: string; text: string; url: string; files: File[] }>();

async function handleShareTarget(event: FetchEvent): Promise<Response> {
  try {
    const form = await event.request.formData();
    const files = form.getAll('files').filter((entry): entry is File => entry instanceof File);
    const id = Math.random().toString(36).slice(2);
    shareCache.set(id, {
      title: String(form.get('title') ?? ''),
      text: String(form.get('text') ?? ''),
      url: String(form.get('url') ?? ''),
      files,
    });
    // Die Instanz aus dem Manifest bleibt in der Adresse stehen.
    const slug = slugAusAdresse(event.request.url);
    return Response.redirect(mitInstanz(`/teilen?share=${id}`, slug), 303);
  } catch {
    return Response.redirect('/', 303);
  }
}

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string; id?: string } | undefined;
  if (data?.type === 'GET_SHARE' && data.id) {
    const payload = shareCache.get(data.id);
    shareCache.delete(data.id);
    event.ports[0]?.postMessage(payload ?? null);
  }
});

/*
 * Die Symboladressen – mit einem Rückfall für den Entwicklungsbetrieb.
 *
 * `define` aus `vite.config.ts` ersetzt diese Kennungen nur im BAU:
 * Vites `vite:define` bricht für den Client ab, solange nicht gebaut wird,
 * und der Service Worker bekommt auch keine Umgebung eingespritzt.
 * Nachgemessen liefert `dev-sw.js` deshalb wörtlich `__SYMBOL_ICON__`, und
 * jede Benachrichtigung endete dort in einem `ReferenceError` – also in gar
 * keiner Benachrichtigung.
 *
 * `typeof` auf eine unbekannte Kennung ist die einzige Abfrage, die nicht
 * selbst wirft. Im Entwicklungsbetrieb steht dann der schlichte Name da; die
 * Datei gibt es dort zwar nicht, aber eine Benachrichtigung ohne Bild ist
 * unendlich viel besser als keine.
 */
const SYMBOL_ICON = typeof __SYMBOL_ICON__ === 'string' ? __SYMBOL_ICON__ : '/icons/icon-192.png';
const SYMBOL_BADGE =
  typeof __SYMBOL_BADGE__ === 'string' ? __SYMBOL_BADGE__ : '/icons/badge-96.png';

/** Liest die Nutzlast – auch eine leere oder kaputte ergibt eine Mitteilung. */
function nutzlastLesen(data: PushMessageData | null): PushPayload {
  const rueckfall: PushPayload = {
    title: SOFTWARE_NAME,
    body: /^de/i.test(self.navigator.language || 'de') ? 'Neue Nachricht' : 'New message',
    url: '/',
    kind: 'system',
  };
  if (!data) return rueckfall;
  try {
    return { ...rueckfall, ...(data.json() as PushPayload) };
  } catch {
    const text = data.text();
    return text ? { ...rueckfall, body: text } : rueckfall;
  }
}

async function fensterHolen(): Promise<readonly WindowClient[]> {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
}

/*
 * Jedes push-Ereignis zeigt eine Mitteilung.
 *
 * Safari (iOS) verlangt das ausnahmslos: Ein push ohne sichtbare Mitteilung
 * zählt als Verstoss gegen `userVisibleOnly`, und nach wenigen solchen
 * entzieht Safari das Abo – danach kommt auf dem iPhone nie wieder etwas an,
 * ohne dass es jemand merkt. Hier gab es zwei solche Wege: ein push ohne
 * Daten (`return`) und der offene, sichtbare Chat (nur `postMessage`). Beim
 * offenen Chat wird jetzt trotzdem gezeigt – leise, und gleich wieder
 * geschlossen, wo der Browser das zulässt.
 *
 * Und jedes push sagt den offenen Fenstern Bescheid. Auf dem iPhone friert die
 * App im Hintergrund ein, die Echtzeitleitung stirbt ohne `close`, und die
 * Chatliste zeigte nach der Rückkehr nicht, dass jemand geantwortet hat. Die
 * Botschaft wartet, bis das Fenster wieder läuft, und löst dort das Nachholen
 * aus (`state/chat.ts`).
 */
/** Was eine Mitteilung mitträgt. */
interface MitteilungDaten {
  url: string;
  /** Die Nachricht, um die es geht (UUIDv7, zeitlich geordnet). */
  nachricht?: string;
  /** Damit fragt das Gerät später nach, ob sie gelesen ist. */
  pruefen?: PushNachweis;
  /** Nur Sammelmitteilung: ungelesene Nachrichten dahinter … */
  offen?: OffeneNachricht[];
  /** … und Neuigkeiten, die keine Nachricht sind. */
  weitere?: number;
  /** Klingelnder Anruf: seine Kennung und der Nachweis zum Ablehnen. */
  anruf?: string;
  nachweis?: KlingelNachweis | null;
}

/** Nacheinander: Gleichzeitige pushes zählten sonst beide vom selben Stand. */
let pushSchlange: Promise<unknown> = Promise.resolve();

self.addEventListener('push', (event) => {
  const payload = nutzlastLesen(event.data);
  spracheSetzen(payload.sprache ?? 'de', payload.sprache === 'en' ? PUSH_ENGLISCH : {});

  // Hängt oder scheitert eine, darf sie weder sich noch die nächsten verschlucken.
  const zeigen = pushSchlange
    .then(() => mitFrist(pushZeigen(payload), ZEIGEN_HOECHSTENS_MS))
    .catch(() => schlichtZeigen(payload));
  pushSchlange = zeigen.catch(() => {});
  event.waitUntil(
    zeigen.finally(() => geleseneNachfragen(self.registration).catch(() => undefined)),
  );
});

const ZEIGEN_HOECHSTENS_MS = 9_000;

function mitFrist<T>(arbeit: Promise<T>, ms: number): Promise<T> {
  return new Promise((ja, nein) => {
    const wecker = setTimeout(() => nein(new Error('Frist')), ms);
    arbeit.then(ja, nein).finally(() => clearTimeout(wecker));
  });
}

/** Der Notnagel: ohne Nachfragen, ohne Entschlüsseln. */
async function schlichtZeigen(payload: PushPayload): Promise<void> {
  if (payload.kind === 'anruf-ende') return;
  const tag = payload.tag ?? payload.kind;
  const steht = (await self.registration.getNotifications({ tag })).some(
    (m) => payload.messageId && (m.data as MitteilungDaten | null)?.nachricht === payload.messageId,
  );
  if (steht) return;
  await self.registration.showNotification(payload.title, {
    body: payload.body.startsWith('e2e1:') ? tr('Neue Nachricht') : payload.body,
    icon: payload.icon ?? SYMBOL_ICON,
    badge: payload.badge ?? SYMBOL_BADGE,
    tag,
    silent: payload.kind === 'message-leise',
    data: {
      url: zielMitInstanz(payload.url ?? '/', instanzDerNachricht(payload)),
      ...(payload.messageId ? { nachricht: payload.messageId } : {}),
    },
  });
}

async function pushZeigen(payload: PushPayload): Promise<void> {
  const fenster = await fensterHolen();
  for (const client of fenster) client.postMessage({ type: 'push', payload });

  const imChat = fenster.some(
    (client) =>
      // Nur „sichtbar“, nicht „fokussiert“: Der Server schickt für einen
      // sichtbaren Chat ohnehin nichts mehr (`chat.sichtbar`); das hier ist
      // der Rückfall für einen Push, der der Meldung zuvorkam. Auf dem
      // iPhone ist `focused` in der installierten App nicht verlässlich.
      client.visibilityState === 'visible' &&
      Boolean(payload.conversationId) &&
      client.url.includes(payload.conversationId as string),
  );
  const tag = payload.tag ?? payload.kind;
  // „Ohne Ton senden“: Die Mitteilung kommt, aber ohne Ton und Vibration
  // (`notify_new_message_mit` im Server).
  const leise = payload.kind === 'message-leise';
  const anruf = anrufAusPush(payload);
  if (anruf) return anrufZeigen(payload, anruf, fenster);
  const still = imChat || leise;

  const nachricht: OffeneNachricht | null =
    payload.kind.startsWith('message') && payload.conversationId && payload.messageId
      ? [payload.conversationId, payload.messageId, nachweisAus(payload)]
      : null;
  /*
   * Schon gelesen: Die Mitteilung war noch unterwegs, als der Chat gelesen
   * wurde (`lib/gelesenMarken.ts`). Gezeigt werden muss sie wegen Safari
   * trotzdem – leise, unter eigenem `tag`, damit sie keine gültige ersetzt,
   * und sofort wieder weg. Überall sonst erscheint gar nichts.
   */
  if (
    nachricht &&
    ((await nochUngelesen([nachricht])).length === 0 ||
      // Weggewischt, und jetzt kommt sie doppelt oder eine ältere nach.
      (await istWeggewischt(nachricht[0], nachricht[1])) ||
      (await istUngelesen(nachricht, instanzDerNachricht(payload), NACHFRAGE_MS)) === false)
  ) {
    // Was zu diesem Chat noch steht und nicht neuer ist, ist auch erledigt.
    for (const m of await self.registration.getNotifications({
      tag: `conversation:${nachricht[0]}`,
    })) {
      const steht = (m.data as MitteilungDaten | null)?.nachricht;
      if (typeof steht === 'string' && steht <= nachricht[1]) m.close();
    }
    if (!mussZeigen()) return;
    const kurz = 'gelesen';
    await self.registration.showNotification(payload.title, {
      body: payload.body.startsWith('e2e1:') ? '' : payload.body,
      icon: payload.icon ?? SYMBOL_ICON,
      badge: payload.badge ?? SYMBOL_BADGE,
      tag: kurz,
      silent: true,
    });
    for (const m of await self.registration.getNotifications({ tag: kurz })) m.close();
    return;
  }

  const daten: MitteilungDaten = {
    // Mit Instanzen: Der Tipp öffnet die Instanz, aus der die Nachricht kam.
    url: zielMitInstanz(payload.url ?? '/', instanzDerNachricht(payload)),
    ...(payload.messageId ? { nachricht: payload.messageId } : {}),
    ...(nachricht?.[2] ? { pruefen: nachricht[2] } : {}),
  };

  // Mehrere Nachrichten kommen in beliebiger Reihenfolge an: Die ältere darf
  // die neuere nicht verdrängen. Die neuere bleibt stehen, leise erneuert –
  // ebenso dieselbe, wenn der Push-Dienst sie zweimal zustellt.
  if (nachricht && tag !== ZUSAMMEN_TAG && !imChat) {
    const neuere = (await self.registration.getNotifications({ tag })).find((m) => {
      const steht = (m.data as MitteilungDaten | null)?.nachricht;
      return typeof steht === 'string' && steht >= nachricht[1];
    });
    if (neuere) {
      await self.registration.showNotification(neuere.title, {
        body: neuere.body,
        icon: neuere.icon || SYMBOL_ICON,
        badge: neuere.badge || SYMBOL_BADGE,
        tag,
        silent: true,
        data: neuere.data as unknown,
      });
      await gelesenesSchliessenWennGelesen(nachricht);
      return;
    }
  }

  // „Inhalt in Mitteilungen: Nichts“ (`push/inhalt.rs`): alle teilen sich
  // einen `tag` – eine Mitteilung, die mitzählt, statt einer je Nachricht.
  // Gezählt wird nur, was noch ungelesen ist.
  let zusammenBody: string | null = null;
  if (tag === ZUSAMMEN_TAG) {
    const bisher = (await self.registration.getNotifications({ tag: ZUSAMMEN_TAG })).map(
      (m) => m.data as (MitteilungDaten & { anzahl?: number }) | null,
    );
    const offen = await nochUngelesen(bisher.flatMap((d) => d?.offen ?? []));
    if (nachricht && !offen.some(([, id]) => id === nachricht[1])) offen.push(nachricht);
    // `anzahl` ohne `offen`: noch von einer älteren Fassung gezeigt.
    const weitere =
      bisher.reduce((n, d) => n + (d?.weitere ?? (d?.offen ? 0 : (d?.anzahl ?? 1))), 0) +
      (nachricht ? 0 : 1);
    daten.offen = offen;
    daten.weitere = weitere;
    const anzahl = offen.length + weitere;
    zusammenBody = anzahl > 1 ? `${payload.body} (${anzahl})` : payload.body;
  }

  await self.registration.showNotification(payload.title, {
    // Verschlüsselte Chats: hier, auf dem Gerät, geöffnet.
    body:
      zusammenBody ??
      (await pushText(
        payload.body,
        payload.conversationId ?? undefined,
        bundFuer(instanzDerNachricht(payload)),
      )),
    icon: payload.icon ?? SYMBOL_ICON,
    badge: payload.badge ?? SYMBOL_BADGE,
    tag,
    renotify: Boolean(payload.tag) && !still,
    silent: still,
    data: daten,
  } as NotificationOptions);

  // Wer den Chat vor Augen hat, braucht die Meldung nicht: gezeigt (für
  // Safari), aber sofort wieder weg.
  if (imChat) {
    const gezeigt = await self.registration.getNotifications({ tag });
    for (const mitteilung of gezeigt) mitteilung.close();
  }
  // Während des Zeigens gelesen? Dann gleich wieder weg.
  if (nachricht) await gelesenesSchliessenWennGelesen(nachricht);
}

/**
 * Anrufe (`services/anrufe.rs`, `services/konferenz.rs`).
 *
 * „Anruf von …“ und „Gruppenanruf läuft“ klingeln laut, bleiben stehen und
 * kommen alle zehn Sekunden wieder (gleicher `tag`, `renotify`) – ausser die
 * App ist offen, dann klingelt sie selbst. Eine Mitteilung kann verspätet
 * ankommen: Vorher wird hier (`istRuhe`) und beim Server gefragt, ob es noch
 * klingelt. „anruf-ende“ ersetzt die Klingel-Mitteilung und verschwindet
 * gleich wieder.
 *
 * Ton und Lautstärke bestimmt das Telefon (Mitteilungston, „Nicht stören“);
 * eine Web-App kann hier nur vibrieren lassen, wie es eingestellt ist.
 */
async function anrufZeigen(
  payload: PushPayload,
  anruf: AnrufMitteilung,
  fenster: readonly WindowClient[],
): Promise<void> {
  const instanz = instanzDerNachricht(payload);
  const tag = payload.tag as string;
  const grund = {
    body: payload.body,
    icon: payload.icon ?? SYMBOL_ICON,
    badge: payload.badge ?? SYMBOL_BADGE,
    tag,
  };
  const daten: MitteilungDaten = { url: zielMitInstanz(payload.url ?? '/', instanz) };
  const klingelnde = async () =>
    (await self.registration.getNotifications({ tag })).filter(
      (m) => (m.data as MitteilungDaten | null)?.anruf,
    );

  if (!anruf.klingelt) {
    // Vorbei – auch für eine Klingel-Mitteilung, die noch unterwegs ist.
    await ruheMerken(anruf.anrufId, instanz);
    const still = payload.kind === 'anruf-ende';
    await self.registration.showNotification(payload.title, {
      ...grund,
      silent: still,
      data: daten,
    });
    if (still) for (const m of await self.registration.getNotifications({ tag })) m.close();
    return;
  }

  const [einstellung, ruhe, sichtbar] = await Promise.all([
    klingelnFuerArbeiter(instanz),
    istRuhe(anruf.anrufId, instanz).then((r) => r || serverSagtVorbei(anruf, instanz)),
    // Nur ein Fenster DIESER Instanz klingelt selbst.
    Promise.all(
      fenster
        .filter((client) => client.visibilityState === 'visible')
        .map(async (client) => !instanz || (await instanzDesFensters(client)) === instanz),
    ),
  ]);
  const art = klingelArt({
    kind: payload.kind,
    vorbei: ruhe,
    appOffen: sichtbar.some(Boolean),
    steht: (await klingelnde()).length > 0,
    mussZeigen: mussZeigen(),
    einstellung,
  });
  if (art === 'nichts') {
    if (ruhe) for (const m of await klingelnde()) m.close();
    return;
  }
  if (art === 'still') {
    // Unter eigenem `tag`: Ein „Verpasster Anruf“ soll stehen bleiben.
    const kurz = `${tag}:still`;
    await self.registration.showNotification(payload.title, { ...grund, tag: kurz, silent: true });
    for (const m of await self.registration.getNotifications({ tag: kurz })) m.close();
    for (const m of await klingelnde()) m.close();
    return;
  }
  const laut = art === 'klingeln';
  await self.registration.showNotification(payload.title, {
    ...grund,
    renotify: true,
    silent: false,
    requireInteraction: laut,
    ...(laut ? { vibrate: klingelVibration(einstellung) } : {}),
    // Wo es Knöpfe gibt (nicht auf dem iPhone): gleich hier entscheiden.
    ...(laut
      ? {
          actions: [
            { action: 'annehmen', title: tr('Annehmen') },
            { action: 'ablehnen', title: tr('Ablehnen') },
          ],
        }
      : {}),
    data: { ...daten, anruf: anruf.anrufId, nachweis: anruf.nachweis },
  } as NotificationOptions);
  // Während des Zeigens beendet? Dann gleich wieder weg.
  if (await istRuhe(anruf.anrufId, instanz)) for (const m of await klingelnde()) m.close();
}

/** Klingelt es laut Server noch? Keine Antwort heisst ja: lieber einmal zu viel. */
async function serverSagtVorbei(anruf: AnrufMitteilung, instanz: string | null): Promise<boolean> {
  if (!anruf.nachweis) return false;
  const antwort = await anrufFragen('klingelt', anruf.nachweis, instanz);
  return (antwort as { klingelt?: unknown } | null)?.klingelt === false;
}

async function anrufFragen(
  was: 'klingelt' | 'ablehnen',
  nachweis: KlingelNachweis,
  instanz: string | null,
): Promise<unknown> {
  try {
    const antwort = await fetch(`/api/v1/push/${was}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(instanz ? { 'x-initiative-instanz': instanz } : {}),
      },
      body: JSON.stringify(nachweis),
      credentials: 'omit',
      signal: AbortSignal.timeout(was === 'klingelt' ? NACHFRAGE_MS : 15_000),
    });
    return antwort.ok ? await antwort.json() : null;
  } catch {
    return null;
  }
}

/**
 * Nur Safari (und damit jeder Browser auf iPhone und iPad) entzieht das Abo,
 * wenn ein push nichts zeigt. Chrome und Firefox lassen einzelne stille zu.
 */
function mussZeigen(): boolean {
  const ua = self.navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Safari\//.test(ua) && !/Chrom(e|ium)\//.test(ua));
}

/** Wie lange die Rückfrage dauern darf, bevor die Mitteilung einfach kommt. */
const NACHFRAGE_MS = 3_000;

function nachweisAus(payload: PushPayload): PushNachweis | undefined {
  const { pruefen } = payload as PushPayload & { pruefen?: Partial<PushNachweis> };
  return pruefen?.person && pruefen.nachweis ? (pruefen as PushNachweis) : undefined;
}

async function gelesenesSchliessenWennGelesen(nachricht: OffeneNachricht): Promise<void> {
  if ((await nochUngelesen([nachricht])).length === 0) {
    await gelesenesSchliessen(self.registration, nachricht[0]);
  }
}

/** Die Instanz einer Push-Nachricht (`instanz`, nur mit `INSTANZEN=an`). */
function instanzDerNachricht(payload: PushPayload): string | null {
  const roh = (payload as PushPayload & { instanz?: unknown }).instanz;
  return typeof roh === 'string' ? roh : null;
}

function zielMitInstanz(url: string, instanz: string | null): string {
  return instanz ? mitInstanz(url, instanz) : url;
}

/**
 * In welcher Instanz ein Fenster gerade ist: Es antwortet selbst
 * (`lib/instanz.ts`); schweigt es (eingefroren im Hintergrund), gilt die
 * Adresse (`/i/<slug>/…`).
 */
function instanzDesFensters(client: WindowClient): Promise<string> {
  const ausAdresse = slugAusAdresse(client.url) ?? 'haupt';
  return new Promise((fertig) => {
    const kanal = new MessageChannel();
    const frist = setTimeout(() => fertig(ausAdresse), 300);
    kanal.port1.onmessage = (antwort: MessageEvent) => {
      clearTimeout(frist);
      const instanz = (antwort.data as { instanz?: unknown } | undefined)?.instanz;
      fertig(typeof instanz === 'string' ? instanz : ausAdresse);
    };
    try {
      client.postMessage({ type: 'instanz-frage' }, [kanal.port2]);
    } catch {
      clearTimeout(frist);
      fertig(ausAdresse);
    }
  });
}

async function vorholen(client: WindowClient | null, ziel: string): Promise<boolean> {
  if (!client) return false;
  try {
    const vorn = await client.focus();
    vorn.postMessage({ type: 'navigate', url: ziel });
    return true;
  } catch {
    // `focus` ist ohne Nutzergeste verboten oder das Fenster ist weg.
    return false;
  }
}

/*
 * Der Tipp auf eine Mitteilung: zum Grund (Chat und Nachricht, Termin …) und
 * in die Instanz, aus der sie kam (`lib/pushFenster.ts`).
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const daten = event.notification.data as MitteilungDaten | undefined;
  const target = daten?.url ?? '/';
  const instanz = slugAusAdresse(target);
  if (event.action === 'ablehnen' && daten?.anruf) {
    event.waitUntil(
      Promise.all([
        ruheMerken(daten.anruf, instanz),
        daten.nachweis ? anrufFragen('ablehnen', daten.nachweis, instanz) : null,
      ]),
    );
    return;
  }
  event.waitUntil(
    (async () => {
      // Die App holt es ab, sobald sie den Anruf sieht (`annehmenAbholen`).
      if (event.action === 'annehmen' && daten?.anruf) await annehmenMerken(daten.anruf, instanz);
      const fenster = await fensterHolen();
      const lagen = await Promise.all(
        fenster.map(async (client) => ({
          fenster: client,
          instanz: instanz ? await instanzDesFensters(client) : null,
          sichtbar: client.visibilityState === 'visible',
        })),
      );
      if (await vorholen(fensterFuer(lagen, instanz), target)) return;
      const neu = await self.clients.openWindow(target).catch(() => null);
      if (neu) return;
      // Kein neues Fenster möglich: ein anderes nimmt und wechselt dorthin.
      await vorholen(irgendeinFenster(lagen), target);
    })(),
  );
});

/*
 * Eine Klingel-Mitteilung weggewischt: Die nächste Wiederholung soll nicht
 * wieder klingeln. Abgelehnt ist der Anruf damit nicht.
 */
self.addEventListener('notificationclose', (event) => {
  const daten = event.notification.data as MitteilungDaten | undefined;
  if (daten?.anruf) event.waitUntil(ruheMerken(daten.anruf, slugAusAdresse(daten.url)));
  const { tag } = event.notification;
  const weg: OffeneNachricht[] = tag.startsWith('conversation:')
    ? daten?.nachricht
      ? [[tag.slice('conversation:'.length), daten.nachricht]]
      : []
    : (daten?.offen ?? []);
  if (weg.length > 0) {
    event.waitUntil(Promise.all(weg.map(([chat, id]) => weggewischtMerken(chat, id))));
  }
});

/*
 * Der Browser hat das Abo ausgetauscht (abgelaufen, vom Dienst erneuert).
 *
 * Ohne Behandlung gingen alle Mitteilungen an die alte, tote Adresse, bis
 * jemand den Schalter in den Einstellungen von Hand neu umlegt. Hier wird mit
 * denselben Optionen neu abonniert; ANMELDEN kann der Service Worker das neue
 * Abo nicht (er hat kein Zugriffstoken) – das übernimmt die App, sobald sie
 * läuft (`aboAuffrischen` in `lib/push.ts`, beim Start und auf diese
 * Botschaft hin).
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  const aenderung = event as Event & {
    oldSubscription?: PushSubscription | null;
    newSubscription?: PushSubscription | null;
    waitUntil(promise: Promise<unknown>): void;
  };
  aenderung.waitUntil(
    (async () => {
      if (!aenderung.newSubscription) {
        const schluessel = aenderung.oldSubscription?.options?.applicationServerKey;
        if (schluessel) {
          await self.registration.pushManager
            .subscribe({ userVisibleOnly: true, applicationServerKey: schluessel })
            .catch(() => null);
        }
      }
      for (const client of await fensterHolen()) {
        client.postMessage({ type: 'push-abo-geaendert' });
      }
    })(),
  );
});
