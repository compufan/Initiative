import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Fehlende Dateischlüssel nachreichen (`hintergrundDurchgang`): nur für den
 * Schlüssel, den das Gerät für die Person gemerkt hat. Nennt der Server einen
 * anderen, wird nichts verpackt – und gemeldet, für wen nicht.
 */

const ablage = new Map<string, unknown>();
vi.mock('./schluesselbund.js', () => ({
  lesen: async (k: string) => ablage.get(k),
  schreiben: async (k: string, v: unknown) => void ablage.set(k, v),
  geheimLesen: async (k: string) => ablage.get(`geheim:${k}`),
  geheimAblegen: async (k: string, v: unknown) => void ablage.set(`geheim:${k}`, v),
}));

const { kontoErzeugen, kontoGeheimnis, oeffentlich } = await import('./krypto.js');
const ich = await kontoErzeugen();
const bea = await kontoErzeugen();
const fremd = await kontoErzeugen();
const beaPub = await oeffentlich(bea);
const fremdPub = await oeffentlich(fremd);

let gemeldet = beaPub;
const nachgereicht = vi.fn();
vi.mock('./api.js', async (original) => {
  const echt = await original<typeof import('./api.js')>();
  return {
    ...echt,
    e2eApi: {
      dateiAufgaben: async () => ({
        ausstehend: [],
        fehlend: [
          { attachmentId: 'a1', wurzelId: 'w1', userId: 'bea', ecdhPublic: gemeldet.ecdhPublic },
        ],
      }),
      schluessel: async () =>
        [
          await echt.kontoGeprueft({
            userId: 'bea',
            ...gemeldet,
            fingerabdruck: 'vom-server',
            geaendertAt: '',
          }),
        ].filter(Boolean),
      dateiSchluesselNachreichen: (...args: unknown[]) => nachgereicht(...args),
    },
  };
});

const { hintergrundDurchgang } = await import('./dateiTausch.js');

beforeEach(async () => {
  ablage.clear();
  nachgereicht.mockClear();
  gemeldet = beaPub;
  ablage.set('geheim:konto', await kontoGeheimnis(ich));
  ablage.set(
    'geheim:dateimeta:a1',
    new TextEncoder().encode(
      JSON.stringify({ id: 'a1', k: 'AAAA', kind: 'file', mime: 'x', name: 'n', size: 1 }),
    ),
  );
});

describe('hintergrundDurchgang', () => {
  it('verpackt für den gemerkten Schlüssel', async () => {
    expect(await hintergrundDurchgang()).toEqual([]);
    expect(nachgereicht).toHaveBeenCalledTimes(1);
  });

  it('verpackt nicht für einen ausgetauschten Schlüssel und meldet es', async () => {
    await hintergrundDurchgang(); // Bea gemerkt
    nachgereicht.mockClear();
    gemeldet = fremdPub; // der Server nennt einen anderen
    expect(await hintergrundDurchgang()).toEqual(['bea']);
    expect(nachgereicht).not.toHaveBeenCalled();
    expect((ablage.get('kontakt:bea') as { gewechselt: boolean }).gewechselt).toBe(true);
    // Auch beim nächsten Durchgang nicht – bis die Sicherheitsnummer geprüft ist.
    expect(await hintergrundDurchgang()).toEqual(['bea']);
    expect(nachgereicht).not.toHaveBeenCalled();
  });
});
