/**
 * Bergamot im Web Worker – übersetzt auf dem Gerät, nichts geht ins Netz.
 *
 * Die Laufzeit (`/models/bergamot-translator.mjs` + `.wasm`) kommt von der
 * eigenen Domain, gelegt von `scripts/prepare-models.mjs` (feste Fassung,
 * sha256). Die Sprachmodelle schickt die Seite als ArrayBuffer herüber; der
 * Worker hält höchstens {@link MAX_MODELLE} davon im WebAssembly-Speicher.
 *
 * Protokoll (siehe `geraet.ts`):
 *   → { art: 'uebersetzen', id, text, paare: [{ schluessel, von, nach, dateien? }] }
 *   ← { id, art: 'fertig', text, entladen } | { id, art: 'fehlt', schluessel }
 *     | { id, art: 'fehler', meldung, speicher }
 *
 * WARUM die Konfiguration genau so: Sie ist die von Firefox Translations
 * (toolkit/components/translations/content/translations-engine.worker.js) –
 * mit ihr sind die Modelle gemessen und freigegeben.
 */

/// <reference lib="webworker" />

interface Datei {
  typ: string;
  name: string;
  daten: ArrayBuffer;
}

interface PaarAnfrage {
  schluessel: string;
  von: string;
  nach: string;
  dateien?: Datei[];
}

interface Anfrage {
  art: 'uebersetzen';
  id: number;
  text: string;
  paare: PaarAnfrage[];
}

/* Die Teile von Bergamot, die hier gebraucht werden (Emscripten/embind). */
interface Vektor<T> {
  push_back(wert: T): void;
  size(): number;
  get(i: number): T;
  delete(): void;
}
interface AlignedMemory {
  getByteArrayView(): Uint8Array;
}
interface Antwort {
  getTranslatedText(): string;
}
interface Modell {
  delete(): void;
}
interface Bergamot {
  AlignedMemory: new (groesse: number, ausrichtung: number) => AlignedMemory;
  AlignedMemoryList: new () => Vektor<AlignedMemory>;
  VectorString: new () => Vektor<string>;
  VectorResponseOptions: new () => Vektor<{
    qualityScores: boolean;
    alignment: boolean;
    html: boolean;
  }>;
  TranslationModel: new (
    von: string,
    nach: string,
    konfiguration: string,
    modell: AlignedMemory,
    lex: AlignedMemory | null,
    woerter: Vektor<AlignedMemory>,
    qualitaet: null,
  ) => Modell;
  BlockingService: new (optionen: { cacheSize: number }) => {
    translate(m: Modell, t: Vektor<string>, o: Vektor<unknown>): Vektor<Antwort>;
    translateViaPivoting(
      a: Modell,
      b: Modell,
      t: Vektor<string>,
      o: Vektor<unknown>,
    ): Vektor<Antwort>;
  };
}
type Lader = (modul: Record<string, unknown>) => Bergamot;

/** Zwei Paare für eine Übersetzung über Englisch, eins Reserve. */
const MAX_MODELLE = 3;
const AUSRICHTUNG: Record<string, number> = {
  model: 256,
  lex: 64,
  vocab: 64,
  srcvocab: 64,
  trgvocab: 64,
};

const arbeiter = self as unknown as DedicatedWorkerGlobalScope;
let bergamot: Promise<Bergamot> | null = null;
let dienst: InstanceType<Bergamot['BlockingService']> | null = null;
const modelle = new Map<string, { modell: Modell; zuletzt: number }>();

function laufzeit(): Promise<Bergamot> {
  bergamot ??= (async () => {
    const herkunft = arbeiter.location.origin;
    const [{ default: lader }, wasm] = await Promise.all([
      import(/* @vite-ignore */ `${herkunft}/models/bergamot-translator.mjs`) as Promise<{
        default: Lader;
      }>,
      fetch(`${herkunft}/models/bergamot-translator.wasm`).then((r) => {
        if (!r.ok) throw new Error('Übersetzungs-Laufzeit fehlt');
        return r.arrayBuffer();
      }),
    ]);
    return new Promise<Bergamot>((fertig, scheitern) => {
      const modul: Bergamot = lader({
        // Klein anfangen, der Speicher wächst nach Bedarf (Firefox: 40 MiB).
        INITIAL_MEMORY: 41_943_040,
        wasmBinary: wasm,
        print: () => {},
        printErr: () => {},
        onAbort: () => scheitern(new Error('Übersetzungs-Laufzeit abgebrochen')),
        onRuntimeInitialized: () => {
          // Erst nach einem Mikroschritt ist `modul` vollständig belegt.
          void Promise.resolve().then(() => fertig(modul));
        },
      });
    });
  })();
  bergamot.catch(() => {
    bergamot = null;
  });
  return bergamot;
}

function konfiguration(modellName: string): string {
  const werte: Record<string, string> = {
    'beam-size': '1',
    normalize: '1.0',
    'word-penalty': '0',
    'max-length-break': '128',
    'mini-batch-words': '1024',
    workspace: '128',
    'max-length-factor': '2.0',
    'skip-cost': 'true',
    'cpu-threads': '0',
    quiet: 'true',
    'quiet-translation': 'true',
    'gemm-precision': modellName.endsWith('intgemm8.bin') ? 'int8shiftAll' : 'int8shiftAlphaAll',
    alignment: 'soft',
  };
  // Marian liest YAML und verlangt diese Einrückung.
  const einzug = '            ';
  return `\n${Object.entries(werte)
    .map(([k, v]) => `${einzug}${k}: ${v}\n`)
    .join('')}${einzug}`;
}

function modellBauen(b: Bergamot, paar: PaarAnfrage): Modell {
  const speicher: Record<string, AlignedMemory> = {};
  let modellName = '';
  for (const datei of paar.dateien ?? []) {
    const bereich = new b.AlignedMemory(datei.daten.byteLength, AUSRICHTUNG[datei.typ] ?? 64);
    bereich.getByteArrayView().set(new Uint8Array(datei.daten));
    speicher[datei.typ] = bereich;
    if (datei.typ === 'model') modellName = datei.name;
  }
  const woerter = new b.AlignedMemoryList();
  if (speicher.vocab) woerter.push_back(speicher.vocab);
  else if (speicher.srcvocab && speicher.trgvocab) {
    woerter.push_back(speicher.srcvocab);
    woerter.push_back(speicher.trgvocab);
  } else throw new Error('Wortschatz fehlt im Sprachpaket');
  if (!speicher.model) throw new Error('Modell fehlt im Sprachpaket');
  return new b.TranslationModel(
    paar.von,
    paar.nach,
    konfiguration(modellName),
    speicher.model,
    speicher.lex ?? null,
    woerter,
    null,
  );
}

/** Wirft das am längsten unbenutzte Modell hinaus, das nicht gebraucht wird. */
function platzMachen(gebraucht: Set<string>): string[] {
  const weg: string[] = [];
  while (modelle.size > MAX_MODELLE) {
    const kandidaten = [...modelle.entries()].filter(([s]) => !gebraucht.has(s));
    if (kandidaten.length === 0) break;
    const [schluessel, eintrag] = kandidaten.sort((a, b) => a[1].zuletzt - b[1].zuletzt)[0];
    eintrag.modell.delete();
    modelle.delete(schluessel);
    weg.push(schluessel);
  }
  return weg;
}

async function uebersetzen(anfrage: Anfrage): Promise<void> {
  const b = await laufzeit();
  for (const paar of anfrage.paare) {
    if (modelle.has(paar.schluessel)) continue;
    if (!paar.dateien) {
      arbeiter.postMessage({ id: anfrage.id, art: 'fehlt', schluessel: paar.schluessel });
      return;
    }
    modelle.set(paar.schluessel, { modell: modellBauen(b, paar), zuletzt: Date.now() });
  }
  const entladen = platzMachen(new Set(anfrage.paare.map((p) => p.schluessel)));
  const benutzt = anfrage.paare.map((p) => {
    const eintrag = modelle.get(p.schluessel)!;
    eintrag.zuletzt = Date.now();
    return eintrag.modell;
  });
  dienst ??= new b.BlockingService({ cacheSize: 0 });

  // Zeile für Zeile, damit Zeilenumbrüche der Nachricht erhalten bleiben;
  // leere Zeilen bringen Bergamot aus dem Tritt und bleiben unberührt.
  const zeilen = anfrage.text.split('\n');
  const texte = new b.VectorString();
  const optionen = new b.VectorResponseOptions();
  const stellen: number[] = [];
  zeilen.forEach((zeile, i) => {
    if (!zeile.trim()) return;
    texte.push_back(zeile);
    optionen.push_back({ qualityScores: false, alignment: false, html: false });
    stellen.push(i);
  });
  try {
    if (stellen.length === 0) {
      arbeiter.postMessage({ id: anfrage.id, art: 'fertig', text: anfrage.text, entladen });
      return;
    }
    const antworten =
      benutzt.length === 1
        ? dienst.translate(benutzt[0], texte, optionen)
        : dienst.translateViaPivoting(benutzt[0], benutzt[1], texte, optionen);
    const fertig = [...zeilen];
    stellen.forEach((stelle, i) => {
      fertig[stelle] = antworten.get(i).getTranslatedText();
    });
    antworten.delete();
    arbeiter.postMessage({ id: anfrage.id, art: 'fertig', text: fertig.join('\n'), entladen });
  } finally {
    texte.delete();
    optionen.delete();
  }
}

arbeiter.onmessage = (event: MessageEvent<Anfrage>) => {
  const anfrage = event.data;
  if (anfrage?.art !== 'uebersetzen') return;
  uebersetzen(anfrage).catch((fehler: unknown) => {
    const meldung = fehler instanceof Error ? fehler.message : String(fehler);
    arbeiter.postMessage({
      id: anfrage.id,
      art: 'fehler',
      meldung,
      // Zu wenig Speicher ist kein Fehler der Nachricht, sondern des Geräts:
      // Die Seite schaltet den Geräte-Weg dann für diese Sitzung ab.
      speicher: fehler instanceof RangeError || /memory|speicher|abort/i.test(meldung),
    });
  });
};
