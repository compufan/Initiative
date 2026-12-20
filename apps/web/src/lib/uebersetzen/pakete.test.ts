import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api.js', () => ({
  API_BASE: '',
  validAccessToken: async () => 'tok',
}));

const {
  benoetigtePaare,
  installiertePaare,
  paareEntfernen,
  paareLaden,
  passenderCode,
  speicherStand,
  sprachpakete,
  wegWaehlen,
} = await import('./pakete.js');
type Paar = import('./pakete.js').Paar;

const datei = (sha: string, groesse = 4) => ({
  typ: 'model' as const,
  name: `model.${sha}.intgemm.alphas.bin`,
  groesse,
  sha256: sha,
});
const paar = (von: string, nach: string, ...shas: string[]): Paar => ({
  von,
  nach,
  fassung: '2.1',
  groesse: shas.length * 4,
  dateien: shas.map((s) => datei(s)),
});

const KATALOG: Paar[] = [
  paar('en', 'de', 'ende'),
  paar('de', 'en', 'deen'),
  paar('en', 'el', 'enel'),
  paar('el', 'en', 'elen'),
  paar('en', 'ja', 'enja'), // Japanisch nur als Ziel
  paar('en', 'zh-Hans', 'enzh'),
];

describe('Sprachpakete', () => {
  it('fasst beide Richtungen je Sprache zusammen, Englisch ohne Paket', () => {
    const pakete = sprachpakete(KATALOG);
    expect(pakete.map((p) => p.code).sort()).toEqual(['de', 'el', 'ja', 'zh-Hans']);
    expect(pakete.find((p) => p.code === 'de')?.paare).toHaveLength(2);
    expect(pakete.find((p) => p.code === 'de')?.groesse).toBe(8);
    expect(pakete.find((p) => p.code === 'ja')?.paare).toHaveLength(1);
  });

  it('findet passende Codes', () => {
    const codes = ['de', 'pt', 'nb', 'zh-Hans', 'zh-Hant'];
    expect(passenderCode('de-AT', codes)).toBe('de');
    expect(passenderCode('pt-BR', codes)).toBe('pt');
    expect(passenderCode('no', codes)).toBe('nb');
    expect(passenderCode('zh-TW', codes)).toBe('zh-Hant');
    expect(passenderCode('zh', codes)).toBe('zh-Hans');
    expect(passenderCode('ga', codes)).toBeNull();
  });

  it('übersetzt über Englisch als Brücke', () => {
    expect(benoetigtePaare('de', 'el', KATALOG)?.map((p) => `${p.von}>${p.nach}`)).toEqual([
      'de>en',
      'en>el',
    ]);
    expect(benoetigtePaare('en', 'de', KATALOG)).toHaveLength(1);
    expect(benoetigtePaare('ja', 'de', KATALOG)).toBeNull();
  });
});

describe('wegWaehlen', () => {
  const lage = {
    quelle: 'el',
    ziel: 'de',
    geraetBereit: true,
    katalog: KATALOG,
    installiert: new Set(['el>en', 'en>de']),
    serverSprachen: ['de', 'en', 'ga', 'el'],
  };

  it('Gerät zuerst, wenn die Pakete da sind – auch wenn der Server es könnte', () => {
    const weg = wegWaehlen(lage);
    expect(weg.art).toBe('geraet');
  });

  it('fehlt ein Paket, wird es angeboten – nicht der Server', () => {
    const weg = wegWaehlen({ ...lage, installiert: new Set(['el>en']) });
    expect(weg).toMatchObject({ art: 'paket-fehlt', sprachen: ['de'], groesse: 4 });
  });

  it('Server nur für Sprachen, die das Gerät nicht kann', () => {
    expect(wegWaehlen({ ...lage, quelle: 'ga' })).toEqual({
      art: 'server',
      quelle: 'ga',
      ziel: 'de',
    });
    expect(wegWaehlen({ ...lage, quelle: 'ga', serverSprachen: [] }).art).toBe('keiner');
  });

  it('ohne Fähigkeit des Geräts übernimmt der Server, was er anbietet', () => {
    expect(wegWaehlen({ ...lage, geraetBereit: false }).art).toBe('server');
    expect(wegWaehlen({ ...lage, geraetBereit: false, serverSprachen: [] }).art).toBe('keiner');
  });

  it('nicht erkannt: Server erkennt selbst, sonst ehrlich nichts', () => {
    expect(wegWaehlen({ ...lage, quelle: null })).toEqual({
      art: 'server',
      quelle: null,
      ziel: 'de',
    });
    expect(wegWaehlen({ ...lage, quelle: null, serverSprachen: [] })).toMatchObject({
      art: 'keiner',
      grund: expect.stringContaining('nicht erkannt'),
    });
  });

  it('gleiche Sprache: nichts zu tun', () => {
    expect(wegWaehlen({ ...lage, quelle: 'de-AT' }).art).toBe('gleich');
  });
});

/* ---------- Ablage mit einem nachgebauten Cache Storage ---------- */

class Ablage {
  daten = new Map<string, ArrayBuffer>();
  async keys() {
    return [...this.daten.keys()].map((url) => ({ url }));
  }
  async match(url: string) {
    const d = this.daten.get(url);
    return d ? new Response(d.slice(0)) : undefined;
  }
  async put(url: string, antwort: Response) {
    this.daten.set(url, await antwort.arrayBuffer());
  }
  async delete(url: string) {
    return this.daten.delete(url);
  }
}

async function sha(text: string) {
  const summe = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(summe)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('Paketverwaltung', () => {
  let ablage: Ablage;
  let abrufe: string[];
  let inhalt: Map<string, string>;

  beforeEach(() => {
    ablage = new Ablage();
    abrufe = [];
    inhalt = new Map();
    vi.stubGlobal('caches', { open: async () => ablage });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      abrufe.push(url);
      expect((init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
      const sha256 = url.split('/').pop()!;
      const text = inhalt.get(sha256);
      if (!text)
        return new Response('{"error":{"message":"Unbekannte Modelldatei"}}', { status: 404 });
      return new Response(text);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  async function echtesPaar(von: string, nach: string, text: string): Promise<Paar> {
    const summe = await sha(text);
    inhalt.set(summe, text);
    return {
      von,
      nach,
      fassung: '1',
      groesse: text.length,
      dateien: [{ typ: 'model', name: 'model.x.bin', groesse: text.length, sha256: summe }],
    };
  }

  it('lädt, prüft, legt ab, zählt Fortschritt – und lädt nichts doppelt', async () => {
    const p = await echtesPaar('ga', 'en', 'irisch');
    const stand: number[] = [];
    await paareLaden([p], (geladen) => stand.push(geladen));
    expect(abrufe).toEqual([`/api/v1/uebersetzen/geraet/datei/${p.dateien[0].sha256}`]);
    expect(stand.at(-1)).toBe(6);
    expect(await installiertePaare([p])).toEqual(new Set(['ga>en']));
    await paareLaden([p]);
    expect(abrufe).toHaveLength(1);
    expect((await speicherStand([p], new Set(['ga>en']))).belegt).toBe(6);
  });

  it('verwirft eine Datei mit falscher Prüfsumme', async () => {
    const p = await echtesPaar('ga', 'en', 'irisch');
    inhalt.set(p.dateien[0].sha256, 'Irisch'); // gleiche Länge, anderer Inhalt
    await expect(paareLaden([p])).rejects.toThrow('beschädigt');
    expect(await installiertePaare([p])).toEqual(new Set());
  });

  it('gibt die Meldung des Servers weiter', async () => {
    const p = paar('ga', 'en', 'f'.repeat(64));
    await expect(paareLaden([p])).rejects.toThrow('Unbekannte Modelldatei');
  });

  it('entfernt nur, was kein behaltenes Paar mehr braucht', async () => {
    const a = await echtesPaar('ga', 'en', 'eins');
    const b = await echtesPaar('en', 'ga', 'zwei');
    const geteilt = { ...b, von: 'en', nach: 'de', dateien: [...b.dateien] };
    await paareLaden([a, b]);
    await paareEntfernen([a, b], [geteilt]);
    expect(await installiertePaare([a, b])).toEqual(new Set(['en>ga']));
  });
});
