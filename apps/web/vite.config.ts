import { defaultClientConditions, defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fernsehblattFuerAlteGeraete } from './scripts/fernsehblatt.js';

/**
 * Die Adressen der App-Symbole – mit Inhaltskennung im Namen.
 *
 * # Warum die Kennung nötig ist
 *
 * Der Anwender meldete zweimal: „Das Logo ist immer noch nicht das App
 * Icon." Gebaut wurden die Symbole korrekt, nachgemessen liegen sie im
 * `dist` und stehen im Manifest. Der Fehler liegt hinter der Auslieferung:
 * Die Adressen waren FEST, ein neues Logo ergab also neue Bytes unter
 * derselben Adresse. Caddy gab `/icons/*` sieben Tage lang aus dem Cache,
 * Chrome prüft ein Manifest höchstens einmal in 24 Stunden und holt die
 * WebAPK nur, wenn sich darin etwas geändert hat – und da stand überall
 * dasselbe. iOS erneuert das Symbol einer abgelegten Web-App ohnehin nie.
 *
 * Mit einer Kennung im Dateinamen ist die Änderung im Manifest unübersehbar,
 * und der Cache kann die alten Bytes gar nicht mehr vorhalten: Ihre Adresse
 * gibt es nicht mehr.
 *
 * # Warum es hier einen Rückfall gibt und keinen Abbruch
 *
 * Weil `pnpm build` erst `prebuild` laufen lässt und die Karte dann da ist –
 * wer aber `vite build` oder `vite` direkt aufruft, und das tut früher oder
 * später jeder, bekäme statt einer App eine Fehlermeldung. Ohne Karte gelten
 * die schlichten Namen; dass die Kennung fehlt, steht dann in der Ausgabe.
 */
const SYMBOL_ROLLEN = [
  'icon-192.png',
  'icon-512.png',
  'maskable-192.png',
  'maskable-512.png',
  'apple-touch-icon.png',
  'favicon-32.png',
  'favicon-64.png',
  'badge-96.png',
] as const;

type SymbolRolle = (typeof SYMBOL_ROLLEN)[number];

function symbolAdressen(): { adressen: Record<SymbolRolle, string>; mitKarte: boolean } {
  const schlicht = Object.fromEntries(
    SYMBOL_ROLLEN.map((rolle) => [rolle, `/icons/${rolle}`]),
  ) as Record<SymbolRolle, string>;
  const karte = fileURLToPath(new URL('./.marke/symbole.json', import.meta.url));
  if (!existsSync(karte)) {
    console.warn(
      '[marke] .marke/symbole.json fehlt – die Symbole laufen ohne Inhaltskennung. ' +
        'Einmal `pnpm --filter @initiative/web marke` aufrufen.',
    );
    return { adressen: schlicht, mitKarte: false };
  }
  const gelesen = JSON.parse(readFileSync(karte, 'utf8')) as Record<string, string>;
  return {
    adressen: Object.fromEntries(
      SYMBOL_ROLLEN.map((rolle) => [rolle, gelesen[rolle] ?? schlicht[rolle]]),
    ) as Record<SymbolRolle, string>,
    mitKarte: true,
  };
}

/**
 * Schreibt die Symboladressen in `index.html` und prüft sie am Ende.
 *
 * Der zweite Teil ist der wichtigere: Ein Manifest, das auf Adressen zeigt,
 * die es nicht gibt, ist schlimmer als ein altes Symbol – dann hat der
 * Anwender gar keines. Geprüft wird deshalb am fertigen Bündel und nicht in
 * einem Test: `vitest` läuft ohne Bau und schliesst `dist` ausdrücklich aus.
 */
function markeAdressen(adressen: Record<SymbolRolle, string>, mitKarte: boolean): Plugin {
  /*
   * Das tatsächliche Ausgabeverzeichnis.
   *
   * Fest `./dist` stand hier vorher – ein `vite build --outDir anderswo` (etwa
   * zum Messen der Bündelgrössen, ohne das echte `dist` anzufassen) brach dann
   * am Ende mit „liegen nicht in dist" ab, obwohl alles richtig gebaut war.
   */
  let ausgabe = fileURLToPath(new URL('./dist', import.meta.url));
  return {
    name: 'initiative-marke-adressen',
    configResolved(config) {
      ausgabe = resolve(config.root, config.build.outDir);
    },
    /*
     * Die Karte beobachten, damit ein neuer Bausatz im laufenden Betrieb
     * ankommt.
     *
     * `symbolAdressen()` läuft genau einmal, beim Laden dieser Datei. Wer
     * `marke` bei laufendem Entwicklungsserver aufruft, löscht dabei die
     * alten Symboldateien (`rmSync` in `scripts/marke.mjs`) – und die Seite
     * zeigt weiter auf Adressen, die es nicht mehr gibt. Der Server
     * antwortet darauf nicht einmal mit 404, sondern mit `index.html`, weil
     * alles Unbekannte dorthin fällt. Ein Neustart holt die neue Karte.
     */
    configureServer(server) {
      const karte = fileURLToPath(new URL('./.marke/symbole.json', import.meta.url));
      server.watcher.add(karte);
      server.watcher.on('change', (pfad) => {
        if (pfad === karte) void server.restart();
      });
      server.watcher.on('add', (pfad) => {
        if (pfad === karte) void server.restart();
      });
    },
    transformIndexHtml(html) {
      let raus = html;
      for (const rolle of SYMBOL_ROLLEN) {
        raus = raus.split(`/icons/${rolle}`).join(adressen[rolle]);
      }
      return raus;
    },
    closeBundle() {
      const dist = ausgabe;
      const fehlend = SYMBOL_ROLLEN.filter((rolle) => !existsSync(`${dist}${adressen[rolle]}`)).map(
        (rolle) => adressen[rolle],
      );
      if (fehlend.length > 0) {
        throw new Error(
          `[marke] Diese Symboladressen stehen im Manifest, liegen aber nicht in dist: ${fehlend.join(', ')}. ` +
            (mitKarte
              ? 'Die Symbole sind offenbar nach dem Lesen der Karte neu gebaut worden.'
              : 'Es gibt keine .marke/symbole.json – der Bausatz ist nie gelaufen. ' +
                'Einmal `pnpm --filter @initiative/web marke` aufrufen, oder gleich `pnpm build`, ' +
                'das ruft ihn als `prebuild` selbst auf.'),
        );
      }
    },
  };
}

/**
 * `main.tsx` lädt erst die Sprache und dann die App (`start.tsx`). Damit der
 * Browser die App nicht erst findet, wenn `main` gelaufen ist, steht sie samt
 * allem, was sie fest einbindet, als `modulepreload` im Kopf der Seite.
 */
function startVorladen(): Plugin {
  return {
    name: 'initiative-start-vorladen',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, filename }) {
        if (!bundle || !filename.endsWith('index.html')) return;
        const stuecke = Object.values(bundle).filter((s) => s.type === 'chunk');
        const start = stuecke.find((s) => s.moduleIds.some((id) => id.endsWith('/src/start.tsx')));
        if (!start) throw new Error('[sprache] Das Stück zu src/start.tsx fehlt im Bau.');
        const noetig = new Set<string>();
        const sammeln = (datei: string): void => {
          if (noetig.has(datei)) return;
          noetig.add(datei);
          stuecke.find((s) => s.fileName === datei)?.imports.forEach(sammeln);
        };
        sammeln(start.fileName);
        return [...noetig].map((datei) => ({
          tag: 'link',
          attrs: { rel: 'modulepreload', crossorigin: true, href: `/${datei}` },
          injectTo: 'head' as const,
        }));
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.VITE_DEV_API_PROXY ?? 'http://localhost:8080';

  // Welcher Stand ist das hier? Vercel und GitHub legen den Commit als
  // Umgebungsvariable bereit; lokal steht schlicht "dev".
  const commit = (env.VERCEL_GIT_COMMIT_SHA || env.GITHUB_SHA || 'dev').slice(0, 7);
  const { adressen: symbole, mitKarte } = symbolAdressen();

  return {
    define: {
      /*
       * Der Service Worker zeigt diese beiden an jeder Benachrichtigung.
       * Fest eingetragen wären es nach dem Umbau zwei Adressen, die es nicht
       * mehr gibt – und eine Benachrichtigung ohne Bild.
       */
      __SYMBOL_ICON__: JSON.stringify(symbole['icon-192.png']),
      __SYMBOL_BADGE__: JSON.stringify(symbole['badge-96.png']),
    },
    /*
     * Arbeiter als ES-Module bauen.
     *
     * Vite baut sie voreingestellt als `iife`, und das verträgt sich nicht mit
     * `import()` – Rollup lehnt es ausdrücklich ab („UMD and IIFE output
     * formats are not supported for code-splitting builds"). Der
     * BiRefNet-Arbeiter lädt ONNX Runtime aber genau so, damit die 26 MB
     * Laufzeit erst beim ersten Freistellen geholt werden und nicht bei jedem
     * Start der App.
     *
     * Passt zu `new Worker(..., { type: 'module' })` an der Aufrufstelle.
     * Beides muss gemeinsam stimmen: Ein Modul-Arbeiter, der als iife gebaut
     * wird, lädt nicht – und ein klassischer Arbeiter aus ES-Modulcode auch
     * nicht.
     */
    worker: {
      format: 'es' as const,
    },
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
      // ONNX Runtime liefert zwei Fassungen aus. Ohne diese Bedingung nimmt
      // Vite die "bundle"-Fassung, die ihre 14-MB-WASM-Datei per
      // `new URL(...)` selbst mitzieht – dann liegt sie doppelt im Build,
      // einmal in assets/ und einmal in public/onnx/. Mit der Bedingung
      // greift die schlanke Fassung, und wir bestimmen den Pfad selbst.
      conditions: [...defaultClientConditions, 'onnxruntime-web-use-extern-wasm'],
    },
    server: {
      port: 5173,
      // Lets a phone on the same network open the dev build over http://<lan-ip>:5173
      host: true,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
        '/ws': { target: apiTarget, ws: true, changeOrigin: true },
        '/healthz': { target: apiTarget, changeOrigin: true },
      },
    },
    /*
     * Was erst später geladen wird: der Worker für verschlüsselte Dateien und
     * der Service Worker. Fände Vite es dabei zum ersten Mal, lüde es die
     * Seite mitten in der Arbeit neu (auch mitten in einem Browser-Test).
     */
    optimizeDeps: {
      include: [
        'workbox-window',
        'workbox-precaching',
        'pdfjs-dist/legacy/build/pdf.min.mjs',
        'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
        'tesseract.js-core/tesseract-core-simd-lstm.js',
      ],
    },
    build: {
      target: 'es2022',
      sourcemap: true,
      rollupOptions: {
        /*
         * Zwei Einstiegspunkte: die App und das Blatt für den Fernseher.
         *
         * `tv.html` ist bewusst KEINE Seite der App. In einem Fernseher steckt
         * selten ein aktueller Browser, und die App zieht React, den Wegweiser
         * und die Freistell-Bausteine mit sich. Das Blatt daneben lädt ein
         * paar Kilobyte und braucht keine einzige fremde Bibliothek.
         *
         * Dazu kommt, dass es OHNE Anmeldung laufen muss – ein Fernseher hat
         * kein Konto. In der App liegt alles hinter dem Anmeldeschirm, und das
         * soll so bleiben.
         */
        input: {
          index: fileURLToPath(new URL('./index.html', import.meta.url)),
          tv: fileURLToPath(new URL('./tv.html', import.meta.url)),
        },
        /*
         * Die Adresse ist `/tv`, die Datei heisst `tv.html`.
         *
         * Der Entwicklungsserver löst das von SELBST auf – nachgemessen: Ein
         * Einstiegspunkt namens `tv.html` beantwortet auch `/tv`. Ein eigenes
         * Zwischenstück dafür stand hier und war tote Arbeit.
         *
         * In der Auslieferung tut das niemand von selbst. Dort schreiben
         * `Caddyfile` und `vercel.json` `/tv` auf `tv.html` um, und weil der
         * Entwicklungsserver den Fehler nicht zeigen kann, hält
         * `e2e/fernsehen.spec.ts` beide Stellen ausdrücklich fest.
         */
        output: {
          manualChunks: {
            /*
             * Die Einstiege ausdrücklich nennen, nicht nur die Pakete.
             *
             * `react-dom` allein meint `react-dom/index.js` – den kleinen Teil.
             * Der eigentliche Renderer steckt hinter `react-dom/client` (mit
             * `scheduler` als Abhängigkeit), und den nennt nur `main.tsx`. Ohne
             * diese Einträge lagen gut 175 kB React im Start-Stück der App statt
             * im React-Stück, das sich zwischen zwei Fassungen fast nie ändert –
             * jede neue Fassung lud sie also neu. `scheduler` kommt als
             * Abhängigkeit von `react-dom/client` von selbst mit; es steht nicht
             * hier, weil es unter pnpm von `apps/web` aus nicht auflösbar ist.
             */
            react: [
              'react',
              'react/jsx-runtime',
              'react-dom',
              'react-dom/client',
              'react-router-dom',
            ],
            // Alles rund ums Freistellen in eigene Stuecke. Der Name ist
            // nicht nur Kosmetik: `chunkFileNames` legt sie darueber in
            // einen eigenen Ordner, den der Service Worker auslaesst.
            'cutout-mediapipe': ['@mediapipe/tasks-vision'],
            'cutout-onnx': ['onnxruntime-web/wasm'],
          },
          // Stockfish findet sein `.wasm` nur unter demselben Namen wie sein
          // `.js` (lib/stockfish/engine.ts). Neue Fassung = neuer Dateiname:
          // `/assets` gilt ein Jahr lang als unveränderlich.
          assetFileNames: (datei) =>
            datei.names.some((name) => name.startsWith('stockfish-'))
              ? 'assets/[name][extname]'
              : 'assets/[name]-[hash][extname]',
          chunkFileNames: (chunk) => {
            const freistellen =
              chunk.name.startsWith('cutout') ||
              chunk.facadeModuleId?.includes('/stickers/engines/');
            return freistellen ? 'assets/cutout/[name]-[hash].js' : 'assets/[name]-[hash].js';
          },
        },
      },
    },
    plugins: [
      react(),
      startVorladen(),
      markeAdressen(symbole, mitKarte),
      /*
       * Der Commit landet als eigene Datei neben der App, nicht im Bündel –
       * sonst sähe jeder Push wie eine neue App-Fassung aus (Begründung bei
       * `ladeAppStand`). `.txt` steht nicht in den globPatterns des Precache.
       */
      {
        name: 'stand-datei',
        apply: 'build',
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'stand.txt', source: `${commit}\n` });
        },
      },
      /*
       * Das Änderungsprotokoll (`src/modules/hilfe/aenderungen.ts`): Im
       * Deploy schreibt es ein eigener Schritt vorab nach `public/` (der
       * Bau-Kontext des Abbilds hat kein `.git`); sonst entsteht es hier.
       * Wie `stand.txt` nicht im Precache – kein Update nur deswegen.
       */
      {
        name: 'aenderungen-datei',
        apply: 'build',
        async generateBundle() {
          if (existsSync(fileURLToPath(new URL('./public/aenderungen.json', import.meta.url)))) {
            return;
          }
          const { commitsLesen } = await import('./scripts/aenderungen.mjs');
          this.emitFile({
            type: 'asset',
            fileName: 'aenderungen.json',
            source: JSON.stringify(commitsLesen()),
          });
        },
      },
      /*
       * Das Blatt für den Fernseher bekommt nach dem Bau ein älteres Ziel als
       * die App – `build.target` oben gilt für beide Einstiege zugleich. Die
       * Gründe und warum das der kleinste Eingriff ist, stehen im Stück selbst.
       */
      fernsehblattFuerAlteGeraete(),
      VitePWA({
        // A custom service worker so we can handle Web Push and notification
        // clicks ourselves; Workbox still injects the precache manifest.
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'prompt',
        injectRegister: null,
        injectManifest: {
          globPatterns: ['**/*.{js,css,html,svg,png,webp,woff2}'],
          // Die Freistell-Bausteine sind zusammen ueber 120 MB. Sie duerfen
          // NICHT beim Installieren mitgeladen werden – sonst zahlt jeder
          // den Preis, auch wer nie einen Sticker baut. Der Service Worker
          // legt sie stattdessen beim ersten Benutzen dauerhaft ab.
          // Achtung: `globIgnores` ersetzt die Voreinstellung, deshalb steht
          // node_modules hier wieder mit drin.
          globIgnores: [
            '**/node_modules/**/*',
            'mediapipe/**/*',
            'models/**/*',
            // Der Klebe-Code der Modelle – zusammen ueber 200 KB, die nur
            // braucht, wer wirklich einen Sticker freistellt.
            'assets/cutout/**/*',
            // Lesen verschlüsselter PDFs und Scans (lib/geheimIndex) – 1,8 MB,
            // nur für Geräte, die es eingeschaltet haben.
            'assets/pdf.*',
            'assets/tesseract-core*',
            'assets/geheim.worker*',
            /*
             * Das Logo liegt nicht mehr im Vorrat der installierten App.
             *
             * Ihr Hintergrund zeigt seit der Umrechnung `hintergrund.png` –
             * in beiden Themen, siehe `global.css`. `logo.png` braucht nur
             * noch `tv.html`, und das Fernsehblatt läuft ohnehin nie ohne
             * Netz: Es wird auf einem Fernseher geöffnet, der gerade eine
             * Verbindung zu dieser App hat. Beide Dateien vorzuhalten hiesse,
             * jeder Installation gut hundert Kilobyte aufzuladen, die sie nie
             * anfordert.
             */
            'marke/logo.png',
          ],
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        },
        devOptions: {
          enabled: true,
          type: 'module',
          navigateFallback: 'index.html',
        },
        manifest: {
          id: '/',
          name: 'Initiative',
          short_name: 'Initiative',
          description: 'Messenger, Kalender, Umfragen und Mini-Spiele – als PWA auf jedem Gerät.',
          lang: 'de',
          dir: 'ltr',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          display_override: ['window-controls-overlay', 'standalone', 'minimal-ui'],
          orientation: 'portrait',
          background_color: '#0b1020',
          theme_color: '#0b1020',
          categories: ['social', 'productivity'],
          /*
           * `id: '/'` bleibt, die Symboladressen wechseln.
           *
           * Das ist der ganze Trick: Eine geänderte `id` ergäbe eine ZWEITE
           * installierte App statt einer aktualisierten. Geänderte
           * Symboladressen sind dagegen genau die Änderung, auf die Chrome
           * beim Erneuern der WebAPK wartet.
           */
          icons: [
            {
              src: symbole['icon-192.png'],
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: symbole['icon-512.png'],
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: symbole['maskable-192.png'],
              sizes: '192x192',
              type: 'image/png',
              purpose: 'maskable',
            },
            {
              src: symbole['maskable-512.png'],
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
          shortcuts: [
            { name: 'Neuer Chat', url: '/chats?new=1' },
            { name: 'Kalender', url: '/kalender' },
            { name: 'Spiele', url: '/spiele' },
          ],
          share_target: {
            action: '/teilen',
            method: 'POST',
            enctype: 'multipart/form-data',
            params: {
              title: 'title',
              text: 'text',
              url: 'url',
              files: [{ name: 'files', accept: ['image/*', 'video/*', 'audio/*'] }],
            },
          },
        },
      }),
    ],
  };
});
