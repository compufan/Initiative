import { beforeEach, describe, expect, it, vi } from 'vitest';

// Die Zielsprache steht im localStorage – den gibt es unter Node nicht.
const ablage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => ablage.get(k) ?? null,
  setItem: (k: string, v: string) => void ablage.set(k, v),
  removeItem: (k: string) => void ablage.delete(k),
});

const nachricht = vi.fn();
const sprachen = vi.fn();
vi.mock('./api.js', () => ({
  api: {
    uebersetzen: { nachricht: (...a: unknown[]) => nachricht(...a), sprachen: () => sprachen() },
  },
}));

const {
  nachrichtUebersetzen,
  originalZeigen,
  schreibeZielEinstellung,
  sichtbareUebersetzung,
  sprachenLaden,
  uebersetzenMoeglich,
  useUebersetzen,
  zielSprache,
} = await import('./uebersetzen.js');

const SPRACHEN = [
  { code: 'de', name: 'German' },
  { code: 'en', name: 'English' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'zh-Hans', name: 'Chinese' },
];

describe('zielSprache', () => {
  it('nimmt die eigene Wahl, wenn der Server sie kann', () => {
    expect(zielSprache('en', ['de-DE'], SPRACHEN)).toBe('en');
  });
  it('fällt sonst auf die erste passende Browsersprache zurück', () => {
    expect(zielSprache('xx', ['fr-FR', 'pt-BR', 'de'], SPRACHEN)).toBe('pt');
    expect(zielSprache(null, ['zh-CN'], SPRACHEN)).toBe('zh-Hans');
  });
  it('und zuletzt auf Deutsch', () => {
    expect(zielSprache(null, ['fr'], SPRACHEN)).toBe('de');
    expect(zielSprache(null, [], [])).toBe('de');
  });
});

describe('Übersetzen im Zustand', () => {
  beforeEach(() => {
    useUebersetzen.setState(useUebersetzen.getInitialState(), true);
    nachricht.mockReset();
    sprachen.mockReset();
    schreibeZielEinstellung(null);
  });

  it('bietet die Aktion nur an, wenn der Server Sprachen meldet', async () => {
    sprachen.mockResolvedValueOnce({ an: false, sprachen: [] });
    await sprachenLaden();
    expect(uebersetzenMoeglich(useUebersetzen.getState())).toBe(false);
    // „aus“ wird nicht erneut gefragt.
    await sprachenLaden();
    expect(sprachen).toHaveBeenCalledTimes(1);

    useUebersetzen.setState(useUebersetzen.getInitialState(), true);
    sprachen.mockResolvedValueOnce({ an: true, sprachen: SPRACHEN });
    await sprachenLaden();
    expect(uebersetzenMoeglich(useUebersetzen.getState())).toBe(true);
  });

  it('zeigt die Übersetzung nur zum aktuellen Text, „Original zeigen“ blendet aus', async () => {
    useUebersetzen.setState({ an: true, sprachen: SPRACHEN });
    schreibeZielEinstellung('en');
    nachricht.mockResolvedValueOnce({ text: 'Hello', quelle: 'de', ziel: 'en' });
    await nachrichtUebersetzen('m1', '*Hallo*');
    // Ein Wort allein verrät die Sprache nicht („Hallo“ gibt es auch im
    // Niederländischen) – dann erkennt der Server selbst.
    expect(nachricht).toHaveBeenCalledWith('m1', 'en', null);

    let state = useUebersetzen.getState();
    expect(sichtbareUebersetzung(state, 'm1', '*Hallo*')?.text).toBe('Hello');
    // Nach einer Bearbeitung passt sie nicht mehr.
    expect(sichtbareUebersetzung(state, 'm1', 'Servus')).toBeNull();

    originalZeigen('m1', true);
    state = useUebersetzen.getState();
    expect(sichtbareUebersetzung(state, 'm1', '*Hallo*')).toBeNull();

    // Noch einmal „Übersetzen“: kein zweiter Weg zum Server, nur wieder einblenden.
    await nachrichtUebersetzen('m1', '*Hallo*');
    expect(nachricht).toHaveBeenCalledTimes(1);
    expect(sichtbareUebersetzung(useUebersetzen.getState(), 'm1', '*Hallo*')?.text).toBe('Hello');
  });

  it('gibt Fehler weiter und hinterlässt keinen Ladezustand', async () => {
    useUebersetzen.setState({ an: true, sprachen: SPRACHEN });
    nachricht.mockRejectedValueOnce(
      new Error('Der Übersetzungsdienst ist gerade nicht erreichbar.'),
    );
    await expect(nachrichtUebersetzen('m2', 'Hallo')).rejects.toThrow('nicht erreichbar');
    expect(useUebersetzen.getState().laeuft).toEqual({});
    expect(useUebersetzen.getState().fertig.m2).toBeUndefined();
  });
});

describe('Weg im Zustand', () => {
  beforeEach(() => {
    useUebersetzen.setState(useUebersetzen.getInitialState(), true);
    nachricht.mockReset();
    schreibeZielEinstellung('de');
  });

  it('meldet ein fehlendes Paket, statt den Text an den Server zu schicken', async () => {
    const { geraetAbschalten } = await import('./uebersetzen/geraet.js');
    geraetAbschalten(null);
    vi.stubGlobal('caches', { open: async () => ({ keys: async () => [] }) });
    vi.stubGlobal('Worker', class {});
    const paar = (von: string, nach: string) => ({
      von,
      nach,
      fassung: '1',
      groesse: 10,
      dateien: [{ typ: 'model' as const, name: 'm', groesse: 10, sha256: `${von}${nach}` }],
    });
    useUebersetzen.setState({
      an: true,
      sprachen: [
        { code: 'de', name: 'German' },
        { code: 'fr', name: 'French' },
      ],
      geraet: true,
      katalog: [paar('fr', 'en'), paar('en', 'de')],
    });
    await nachrichtUebersetzen('m3', 'Bonjour, merci beaucoup pour le message');
    expect(nachricht).not.toHaveBeenCalled();
    const fehlt = useUebersetzen.getState().fehlt.m3;
    expect(fehlt?.sprachen.sort()).toEqual(['de', 'fr']);
    expect(fehlt?.groesse).toBe(20);
    vi.stubGlobal('caches', undefined);
    vi.stubGlobal('Worker', undefined);
  });

  it('nimmt den Server für Sprachen, die das Gerät nicht kann', async () => {
    useUebersetzen.setState({
      an: true,
      sprachen: [
        { code: 'de', name: 'German' },
        { code: 'ga', name: 'Irish' },
      ],
      geraet: true,
      katalog: [],
    });
    nachricht.mockResolvedValueOnce({ text: 'Hallo', quelle: 'ga', ziel: 'de' });
    await nachrichtUebersetzen('m4', 'Dia duit, conas atá tú?');
    expect(nachricht).toHaveBeenCalledWith('m4', 'de', 'ga');
    expect(useUebersetzen.getState().fertig.m4?.weg).toBe('server');
  });
});
