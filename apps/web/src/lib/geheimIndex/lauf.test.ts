import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  b64,
  dateischluessel,
  dateiVerschluesseln,
  epochenschluessel,
  zufall,
} from '../e2e/krypto.js';
import type { GeraeteAuftrag } from './netz.js';

/**
 * Was beim Erfassen das Gerät verlässt: JEDE Anfrage wird mitgeschrieben und
 * nach dem Klartext durchsucht. Dazu Fortsetzen, Pause und knapper Speicher.
 */

const GEHEIM = 'Der Kassenbericht nennt Zitronenfalter und Fehlbetrag';
const dateiRoh = zufall(32);
const epoche = epochenschluessel(zufall(32));

const anfragen: { methode: string; pfad: string; body: unknown }[] = [];
let auftraege: GeraeteAuftrag[] = [];
let vorStueck: (nr: number) => void = () => undefined;

vi.mock('../api.js', () => ({
  ApiError: class {},
  API_BASE: '',
  validAccessToken: async () => 'token',
  request: async (methode: string, pfad: string, o: { body?: unknown; query?: unknown } = {}) => {
    anfragen.push({ methode, pfad, body: o.body ?? o.query });
    if (pfad.endsWith('/modelle')) return { pakete: [] };
    if (pfad.endsWith('/stand')) return { gesamt: 1, fertig: 0, hier: 1 };
    if (pfad.endsWith('/anspruch')) return auftraege.shift() ?? null;
    if (pfad.endsWith('/fertig')) return { fehlend: [] };
    if (pfad.endsWith('/nachtrag')) return [];
    return undefined;
  },
}));
vi.mock('../../state/session.js', () => ({
  useSession: { getState: () => ({ user: { id: 'ich' } }), subscribe: () => () => undefined },
}));
vi.mock('../e2e/dateiTausch.js', () => ({
  schluesselEiner: async () => ({
    id: 'a1',
    k: b64(dateiRoh),
    kind: 'file',
    mime: 'text/plain',
    name: 'geheimer-name.txt',
    size: 100,
  }),
}));
vi.mock('../e2e/sammlungen.js', () => ({ schluesselFuer: async () => epoche }));
vi.mock('../e2e/chats.js', () => ({ schluesselFuer: async () => epoche }));
vi.mock('../spracheZuText.js', () => ({
  useSpracheZuText: { getState: () => ({ katalog: { an: false, pakete: [] } }) },
  aktivesPaket: () => null,
  katalogLaden: async () => undefined,
}));
vi.mock('../spracheZuText/geraet.js', () => ({
  sttFaehigkeit: () => ({ bereit: false }),
  umwandeln: async () => ({ text: '' }),
}));
vi.mock('../spracheZuText/ablage.js', () => ({ speicher: async () => null }));
vi.mock('./zustand.js', async (echt) => ({
  ...(await echt<typeof import('./zustand.js')>()),
  kannErfassen: () => null,
}));
vi.mock('./geraet.js', () => {
  class SpeicherFehler extends Error {}
  return {
    SpeicherFehler,
    workerBeenden: vi.fn(),
    geraet: {
      oeffnen: async (datei: Blob) => {
        expect(await datei.text()).toBe(GEHEIM);
        return 3;
      },
      stueck: async (nr: number) => {
        vorStueck(nr);
        return [{ von: nr, bis: nr, text: `${GEHEIM} ${nr}` }];
      },
      schliessen: async () => null,
    },
  };
});

const { anstossen } = await import('./lauf.js');
const { einstellen, useGeheimIndex } = await import('./zustand.js');
const { SpeicherFehler } = await import('./geraet.js');
const { inhaltEntschluesseln } = await import('./inhalt.js');

const auftrag = (stuecke: number[]): GeraeteAuftrag => ({
  wurzelId: 'w1',
  attachmentId: 'a1',
  url: '/medien/a1',
  stufe: 'text',
  stuecke,
  orte: [{ ortId: 's1', art: 'sammlung', epoche: 1 }],
});
const abgelegt = () =>
  anfragen.filter((a) => a.methode === 'PUT').map((a) => Number(a.pfad.split('/').pop()));

beforeEach(async () => {
  anfragen.length = 0;
  vorStueck = () => undefined;
  const geheim = await dateiVerschluesseln(await dateischluessel(dateiRoh), new Blob([GEHEIM]));
  vi.stubGlobal('fetch', async () => new Response(geheim));
  einstellen({ an: true, pause: false, grund: null });
});

describe('Erfassen auf dem Gerät', () => {
  it('schickt nur blinde Token und verschlüsselte Stücke', async () => {
    auftraege = [auftrag([])];
    await anstossen();
    expect(abgelegt()).toEqual([0, 1, 2]);
    const alles = JSON.stringify(anfragen).toLowerCase();
    for (const wort of ['kassenbericht', 'zitronenfalter', 'fehlbetrag', 'geheimer-name']) {
      expect(alles).not.toContain(wort);
      expect(alles).not.toContain(
        Buffer.from(wort).toString('base64url').slice(0, -2).toLowerCase(),
      );
    }
    expect(alles).not.toContain(b64(dateiRoh).toLowerCase());
    const [erstes] = anfragen.filter((a) => a.methode === 'PUT');
    const rumpf = erstes!.body as { blob: string; token: { token: string[] }[] };
    expect(Object.keys(rumpf).sort()).toEqual(['blob', 'token']);
    expect(rumpf.token[0]!.token.every((t) => /^[0-9a-f]{32}$/.test(t))).toBe(true);
    // Mit dem Dateischlüssel geht der Blob auf.
    const inhalt = await inhaltEntschluesseln(b64(dateiRoh), 'w1', 'text', 0, rumpf.blob);
    expect(inhalt.passagen[0]!.text).toBe(`${GEHEIM} 0`);
  });

  it('macht beim nächsten fehlenden Stück weiter', async () => {
    auftraege = [auftrag([0, 2])];
    await anstossen();
    expect(abgelegt()).toEqual([1]);
  });

  it('hört bei Pause nach dem Stück auf und gibt den Anspruch zurück', async () => {
    auftraege = [auftrag([])];
    vorStueck = (nr) => nr === 1 && einstellen({ pause: true });
    await anstossen();
    expect(abgelegt()).toEqual([0]);
    expect(anfragen.at(-1)).toMatchObject({
      pfad: '/inhalt/geraet/w1/text/freigeben',
      body: { spaeter: false },
    });
  });

  it('hält bei zu wenig Arbeitsspeicher von selbst an und sagt warum', async () => {
    auftraege = [auftrag([])];
    vorStueck = () => {
      throw new SpeicherFehler();
    };
    await anstossen();
    expect(useGeheimIndex.getState()).toMatchObject({ pause: true, laeuft: false });
    expect(useGeheimIndex.getState().grund).toContain('Arbeitsspeicher');
    // Ohne „Weiter“ tut es nichts mehr.
    anfragen.length = 0;
    await anstossen();
    expect(anfragen).toEqual([]);
  });
});
