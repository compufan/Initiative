import { beforeEach, describe, expect, it, vi } from 'vitest';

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
    expect(nachricht).toHaveBeenCalledWith('m1', 'en');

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
