import { describe, expect, it, vi } from 'vitest';

vi.mock('../state/session.js', () => ({ useSession: {}, profilSichern: () => Promise.resolve() }));
vi.mock('./api.js', () => ({ api: {} }));
const { abgleichen } = await import('./spracheKonto.js');

const konto = (sprache: 'auto' | 'de' | 'en' | null, spracheGeraet: 'de' | 'en' = 'de') => ({
  id: 'ich',
  sprache,
  spracheGeraet,
});

describe('Sprachwahl zwischen Gerät und Konto', () => {
  it('lässt ein Konto ohne Wahl auf dem deutschen Gerät, wie es ist', () => {
    expect(abgleichen(konto(null), { wahl: 'auto', von: null, sprache: 'de' })).toEqual({
      wahl: 'auto',
      patch: {},
    });
  });

  it('meldet dem Konto ein anderssprachiges Gerät', () => {
    expect(abgleichen(konto(null), { wahl: 'auto', von: null, sprache: 'en' })).toEqual({
      wahl: 'auto',
      patch: { spracheGeraet: 'en' },
    });
  });

  it('übernimmt die Wahl von der Anmeldeseite ins Konto', () => {
    expect(abgleichen(konto('de'), { wahl: 'en', von: 'neu', sprache: 'de' })).toEqual({
      wahl: 'en',
      patch: { sprache: 'en' },
    });
  });

  it('folgt sonst dem Konto', () => {
    expect(abgleichen(konto('en'), { wahl: 'de', von: 'ich', sprache: 'de' }).wahl).toBe('en');
  });

  it('trägt die Wahl in die nächste Instanz, aber nicht zum nächsten Menschen', () => {
    const geraet = { wahl: 'en' as const, von: 'ich', sprache: 'de' as const };
    expect(abgleichen(konto(null), geraet)).toEqual({ wahl: 'en', patch: { sprache: 'en' } });
    expect(abgleichen({ ...konto(null), id: 'andere' }, geraet)).toEqual({
      wahl: 'auto',
      patch: {},
    });
  });
});
