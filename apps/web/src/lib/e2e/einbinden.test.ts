import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Senden in verschlüsselten Chats (`senden` in `einbinden.ts`):
 *  * Schaltet jemand die Verschlüsselung aus, während eine Nachricht
 *    unterwegs ist (`409 e2e_aus`), geht sie NICHT still im Klartext hinaus.
 *  * Standort, Kontaktkarte, Sticker und GIF stehen im Geheimtext; vom Standort
 *    bleibt beim Server nur `live`.
 */

let bereit: { epoche: number; schluessel: unknown } | null = { epoche: 1, schluessel: {} };
const verschluesselt = vi.fn(async (..._args: unknown[]) => ({
  e: 1,
  c: 'GEHEIM',
  i: 'k',
  s: 's',
}));

vi.mock('./chats.js', () => ({
  entschluesselnInhalt: vi.fn(),
  fuerSenden: async () => bereit,
  KeineSchluessel: class extends Error {},
  kennungQuelle: () => undefined,
  standLaden: async () => ({ an: bereit != null }),
  standVergessen: () => undefined,
  verschluesseln: (...args: unknown[]) => verschluesselt(...args),
}));
vi.mock('./konto.js', () => ({ kontoschluessel: async () => ({}) }));
vi.mock('./suche.js', () => ({
  blindeAnfrageFuer: async () => null,
  suchindexFuer: async () => [],
}));
vi.mock('./dateiTausch.js', () => ({
  dateiSichern: vi.fn(),
  hintergrundDurchgang: async () => [],
  kennungSetzen: () => undefined,
  SCHLUESSEL_FEHLT_TEXT: '…',
  schluesselHolen: async () => new Map(),
}));
vi.mock('./abwesenheit.js', () => ({ offeneAntwortenSchicken: async () => undefined }));
vi.mock('../../state/session.js', () => ({
  useSession: { getState: () => ({ user: { id: 'ich' } }), subscribe: () => () => {} },
}));

const { nachbearbeiten, senden } = await import('./einbinden.js');
const chats = await import('./chats.js');
const { E2eAusFehler } = await import('../e2eHaken.js');
const { ApiError } = await import('../api.js');

function e2eAus(): Error {
  return new ApiError(409, 'e2e_aus', 'Dieser Chat ist nicht (mehr) verschlüsselt');
}

beforeEach(() => {
  bereit = { epoche: 1, schluessel: {} };
  verschluesselt.mockClear();
});

describe('senden', () => {
  it('schickt nach „e2e_aus“ nichts im Klartext hinterher', async () => {
    const weiter = vi.fn(async (body: Record<string, unknown>) => {
      bereit = null; // inzwischen ausgeschaltet
      void body;
      throw e2eAus();
    });
    await expect(
      senden('c1', { type: 'text', body: 'geheim', metadata: {} }, weiter),
    ).rejects.toBeInstanceOf(E2eAusFehler);
    expect(weiter).toHaveBeenCalledTimes(1);
    expect(weiter.mock.calls[0]![0].body).toBeNull();
  });

  it('auch nicht, wenn der Chat schon vor dem ersten Versuch aus war (Outbox)', async () => {
    bereit = null;
    const weiter = vi.fn(async (b: Record<string, unknown>) => b);
    await expect(
      senden('c1', { type: 'text', body: 'geheim', metadata: {} }, weiter, {
        nurVerschluesselt: true,
      }),
    ).rejects.toBeInstanceOf(E2eAusFehler);
    expect(weiter).not.toHaveBeenCalled();
  });

  it('Klartext-Chat ohne Vorgeschichte: wie gehabt', async () => {
    bereit = null;
    const weiter = vi.fn(async (b: Record<string, unknown>) => b);
    await senden('c1', { type: 'text', body: 'hallo', metadata: {} }, weiter);
    expect(weiter.mock.calls[0]![0].body).toBe('hallo');
  });

  it('Standort: Punkt verschlüsselt, „live“ bleibt beim Server', async () => {
    const weiter = vi.fn(async (b: Record<string, unknown>) => b);
    await senden(
      'c1',
      {
        type: 'location',
        metadata: {
          standort: { lat: 48.1, lon: 11.5, adresse: 'Marienplatz', live: { minuten: 15 } },
        },
      },
      weiter,
    );
    const gesendet = weiter.mock.calls[0]![0].metadata as Record<string, unknown>;
    expect(gesendet.standort).toEqual({ live: { minuten: 15 } });
    expect(gesendet.e2e).toBeTruthy();
    const inhalt = verschluesselt.mock.calls[0]![3] as { meta: Record<string, unknown> };
    expect(inhalt.meta.standort).toEqual({ lat: 48.1, lon: 11.5, adresse: 'Marienplatz' });
  });

  it('Kontaktkarte, Sticker und GIF: nur im Geheimtext', async () => {
    const weiter = vi.fn(async (b: Record<string, unknown>) => b);
    await senden(
      'c1',
      {
        type: 'contact',
        metadata: { kontakt: { userId: 'u2' }, kontaktProfil: { displayName: 'Bea' } },
      },
      weiter,
    );
    await senden('c1', { type: 'sticker', metadata: { stickerId: 's1' } }, weiter);
    const gif = { id: 'abc', breite: 200, hoehe: 150, quelle: 'giphy', mp4: 'https://x' };
    await senden('c1', { type: 'gif', metadata: { gif } }, weiter);
    for (const [body] of weiter.mock.calls) {
      const m = body.metadata as Record<string, unknown>;
      expect(Object.keys(m)).toEqual(['e2e']);
    }
    expect(verschluesselt.mock.calls.at(-1)![3]).toEqual({ body: null, meta: { gif } });
  });
});

describe('nachbearbeiten', () => {
  function nachricht(type: string, metadata: Record<string, unknown>, attachments: unknown[] = []) {
    return {
      id: `n-${type}`,
      conversationId: 'c1',
      senderId: 'bea',
      type,
      body: null,
      createdAt: '2026-12-22T10:00:00Z',
      metadata: { e2e: { e: 1, c: `GEHEIM${type}` }, ...metadata },
      attachments,
    } as Record<string, unknown> & { metadata: Record<string, unknown>; sticker?: unknown };
  }

  it('setzt Standort (Punkt aus dem Geheimtext, „live“ vom Server), Karte und Sticker ein', async () => {
    const inhalte: Record<string, unknown> = {
      GEHEIMlocation: {
        body: null,
        meta: { standort: { lat: 1, lon: 2, live: { bis: '2099-01-01T00:00:00Z' } } },
      },
      GEHEIMcontact: {
        body: null,
        meta: { kontakt: { userId: 'u9' }, kontaktProfil: { id: 'falsch', displayName: 'Cem' } },
      },
      GEHEIMsticker: {
        body: null,
        meta: {
          sticker: { id: 's1', packName: 'Tiere', emoji: '🐱' },
          e2eDateien: [
            { id: 'a1', k: 'AAAA', kind: 'image', mime: 'image/webp', name: 'x', size: 3 },
          ],
        },
      },
    };
    vi.mocked(chats.entschluesselnInhalt).mockImplementation(
      async (_c, _s, e2e) => inhalte[e2e.c] as never,
    );
    const ort = nachricht('location', {
      standort: { live: { minuten: 15, bis: '2026-12-22T10:15:00Z' } },
    });
    const karte = nachricht('contact', {});
    const sticker = nachricht('sticker', {}, [
      {
        id: 'a1',
        kind: 'file',
        mime: 'application/octet-stream',
        fileName: 'verschluesselt.bin',
        url: '/api/v1/media/a1',
        size: 31,
      },
    ]);
    await nachbearbeiten({ items: [ort, karte, sticker] });

    // Das Ende der Live-Freigabe bestimmt der Server, nicht der Absender.
    expect(ort.metadata.standort).toEqual({
      lat: 1,
      lon: 2,
      live: { minuten: 15, bis: '2026-12-22T10:15:00Z' },
    });
    // Die Kennung der Karte gewinnt; ein Profilbild gibt es nicht.
    expect(karte.metadata.kontaktProfil).toMatchObject({
      id: 'u9',
      displayName: 'Cem',
      avatarUrl: null,
    });
    expect(sticker.sticker).toMatchObject({ id: 's1', emoji: '🐱', tonUrl: null });
    expect((sticker.sticker as { url: string }).url).toMatch(/^\/e2e-medien\/a1\?/);
  });
});
