import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Schlüsselbund im Speicher – Node hat kein IndexedDB. */
const ablage = new Map<string, unknown>();
vi.mock('./schluesselbund.js', () => ({
  lesen: async (k: string) => ablage.get(k),
  schreiben: async (k: string, v: unknown) => void ablage.set(k, v),
  geheimLesen: async () => undefined,
  geheimAblegen: async () => undefined,
}));

const { absenderPruefen, absenderQuelle, absenderVergessen, warnen } =
  await import('./absender.js');
const { pushAbsenderEcht } = await import('./pushOeffnen.js');
const { absenderText, fingerabdruck, kontoErzeugen, oeffentlich, signieren, gueltigeKennung } =
  await import('./krypto.js');

/**
 * Stufe 6: Unterschrift je Absender. Der Text, den der Absender
 * unterschreibt, bindet Chat, Epoche, Absender, Bot und Nachrichtenkennung –
 * eine Unterschrift passt nur zu genau einer Nachricht.
 */

const CHAT = '0192f0a8-6a4c-7c3e-8b1a-000000000001';
const ANDERER_CHAT = '0192f0a8-6a4c-7c3e-8b1a-000000000002';
const ALICE = '0192f0a8-6a4c-7c3e-8b1a-00000000000a';
const BOB = '0192f0a8-6a4c-7c3e-8b1a-00000000000b';
const BOT = '0192f0a8-6a4c-7c3e-8b1a-0000000000b0';

const alice = await kontoErzeugen();
const bob = await kontoErzeugen();
const bot = await kontoErzeugen();
const alicePub = (await oeffentlich(alice)).ecdsaPublic;
const aliceDh = (await oeffentlich(alice)).ecdhPublic;
const bobPub = (await oeffentlich(bob)).ecdsaPublic;
const bobDh = (await oeffentlich(bob)).ecdhPublic;
/** Was der Server zusätzlich nennt (frühere Schlüssel, Austausch). */
let extra: {
  userId: string;
  ecdsaPublic: string;
  ecdhPublic?: string | null;
  fingerabdruck: string;
  bis: string | null;
  signiertSeit: string | null;
}[] = [];
let aliceAktuell: { ecdsaPublic: string; ecdhPublic: string } | null = null;
const botPub = (await oeffentlich(bot)).ecdsaPublic;

let signiertSeit: string | null = '2026-12-01T00:00:00Z';
const holen = vi.fn(async (_chat: string, ids: string[]) => ({
  personen: [
    {
      userId: ALICE,
      ecdsaPublic: aliceAktuell?.ecdsaPublic ?? alicePub,
      ecdhPublic: aliceAktuell?.ecdhPublic ?? aliceDh,
      fingerabdruck: 'a',
      bis: null,
      signiertSeit,
    },
    {
      userId: BOB,
      ecdsaPublic: bobPub,
      ecdhPublic: bobDh,
      fingerabdruck: 'b',
      bis: null,
      signiertSeit: null,
    },
    ...extra,
  ].filter((p) => ids.includes(p.userId)),
  bots: ids.includes(BOT)
    ? [{ botId: BOT, name: 'Wächter', erstellerId: BOB, ecdsaPublic: botPub }]
    : [],
}));
absenderQuelle.holen = holen;

let zaehler = 0;
async function nachricht(o: {
  von?: CryptoKey;
  chat?: string;
  senderId?: string | null;
  botId?: string | null;
  i?: string;
  c?: string;
  clientId?: string | null;
  createdAt?: string;
}) {
  zaehler += 1;
  const chat = o.chat ?? CHAT;
  const senderId = o.senderId === undefined ? ALICE : o.senderId;
  const i = o.i ?? `kennung-${zaehler}`;
  const c = o.c ?? `geheimtext${zaehler}`;
  const s = o.von
    ? await signieren(
        o.von,
        absenderText({ conversationId: chat, epoche: 3, senderId, botId: o.botId ?? null, i, c }),
      )
    : undefined;
  return {
    id: `nachricht-${zaehler}`,
    conversationId: chat,
    senderId,
    clientId: o.clientId === undefined ? i : o.clientId,
    createdAt: o.createdAt ?? '2026-12-22T10:00:00Z',
    metadata: {
      e2e: { e: 3, c, ...(s ? { i, s } : {}), ...(o.botId ? { b: o.botId } : {}) },
    } as Record<string, unknown> & {
      e2e: { e: number; c: string; i?: string; s?: string; b?: string };
    },
  };
}

beforeEach(() => {
  absenderVergessen();
  signiertSeit = '2026-12-01T00:00:00Z';
  extra = [];
  aliceAktuell = null;
});

describe('absenderText', () => {
  it('hat eine feste, kanonische Form (gleich wie der Server)', () => {
    expect(
      absenderText({
        conversationId: CHAT,
        epoche: 7,
        senderId: ALICE,
        botId: null,
        i: 'abc',
        c: 'XYZ',
      }),
    ).toBe(`initiative-e2e/absender|1|${CHAT}|7|${ALICE}||abc|XYZ`);
    expect(
      absenderText({ conversationId: CHAT, epoche: 1, senderId: null, botId: BOT, i: 'k', c: 'c' }),
    ).toBe(`initiative-e2e/absender|1|${CHAT}|1||${BOT}|k|c`);
  });

  it('nimmt nur Kennungen an, die auch der Server annimmt', () => {
    expect(gueltigeKennung('0192f0a8-6a4c-7c3e-8b1a-2f3e4d5c6b7a')).toBe(true);
    expect(gueltigeKennung('a|b')).toBe(false);
    expect(gueltigeKennung('karte:1')).toBe(false);
    expect(gueltigeKennung('x'.repeat(65))).toBe(false);
    expect(gueltigeKennung('')).toBe(false);
  });
});

describe('absenderPruefen', () => {
  it('bestätigt eine richtig unterschriebene Nachricht', async () => {
    const n = await nachricht({ von: alice.ecdsa.privateKey });
    expect((await absenderPruefen(n)).status).toBe('bestaetigt');
  });

  it('erkennt einen veränderten Geheimtext', async () => {
    const n = await nachricht({ von: alice.ecdsa.privateKey });
    n.metadata.e2e.c = `${n.metadata.e2e.c}A`;
    expect((await absenderPruefen(n)).status).toBe('ungueltig');
  });

  it('erkennt eine gefälschte Absenderangabe (Bob schreibt „als Alice“)', async () => {
    const n = await nachricht({ von: bob.ecdsa.privateKey, senderId: ALICE });
    expect((await absenderPruefen(n)).status).toBe('ungueltig');
  });

  it('lehnt eine Unterschrift ab, die in einen anderen Chat kopiert wurde', async () => {
    const n = await nachricht({ von: alice.ecdsa.privateKey });
    const kopie = { ...n, id: 'kopie-1', conversationId: ANDERER_CHAT };
    expect((await absenderPruefen(kopie)).status).toBe('ungueltig');
  });

  it('lehnt eine andere Epoche ab', async () => {
    const n = await nachricht({ von: alice.ecdsa.privateKey });
    n.metadata.e2e.e = 4;
    expect((await absenderPruefen(n)).status).toBe('ungueltig');
  });

  it('lehnt dieselbe Nachricht ein zweites Mal ab (Wiederholung)', async () => {
    const n = await nachricht({ von: alice.ecdsa.privateKey });
    expect((await absenderPruefen(n)).status).toBe('bestaetigt');
    // Dieselbe Fassung noch einmal (z. B. neu geladen) bleibt bestätigt …
    expect((await absenderPruefen(n)).status).toBe('bestaetigt');
    // … als neue Nachricht untergeschoben nicht.
    expect((await absenderPruefen({ ...n, id: 'wiederholt' })).status).toBe('ungueltig');
  });

  it('lehnt eine Unterschrift ab, deren Kennung nicht zur clientId passt', async () => {
    const n = await nachricht({ von: alice.ecdsa.privateKey, clientId: 'eine-andere' });
    expect((await absenderPruefen(n)).status).toBe('ungueltig');
  });

  it('fehlende Unterschrift: neutral vor dem Unterschreiben, Warnung danach', async () => {
    const alt = await nachricht({ createdAt: '2026-11-01T00:00:00Z' });
    expect((await absenderPruefen(alt)).status).toBe('alt');
    const neu = await nachricht({ createdAt: '2026-12-22T00:00:00Z' });
    expect((await absenderPruefen(neu)).status).toBe('fehlt');
    expect(warnen('fehlt')).toBe(true);
    // Bob unterschreibt (laut Server) noch nicht – keine Warnung.
    const vonBob = await nachricht({ senderId: BOB });
    expect((await absenderPruefen(vonBob)).status).toBe('alt');
  });

  it('merkt sich auf dem Gerät, wer schon unterschreibt – auch wenn der Server es verschweigt', async () => {
    signiertSeit = null;
    const echt = await nachricht({
      von: alice.ecdsa.privateKey,
      createdAt: '2026-12-22T09:00:00Z',
    });
    expect((await absenderPruefen(echt)).status).toBe('bestaetigt');
    const ohne = await nachricht({ createdAt: '2026-12-22T09:30:00Z' });
    expect((await absenderPruefen(ohne)).status).toBe('fehlt');
  });

  it('Bot-Unterschrift: als Bot gekennzeichnet, mit Ersteller', async () => {
    const n = await nachricht({ von: bot.ecdsa.privateKey, senderId: null, botId: BOT });
    n.metadata.bot = { id: BOT, name: 'Wächter' };
    const r = await absenderPruefen(n);
    expect(r.status).toBe('bot');
    expect(r.bot).toEqual({ id: BOT, name: 'Wächter', erstellerId: BOB });
  });

  it('ein Mensch kann sich nicht als Bot ausgeben', async () => {
    const n = await nachricht({ von: alice.ecdsa.privateKey, senderId: null, botId: BOT });
    expect((await absenderPruefen(n)).status).toBe('ungueltig');
  });

  it('fragt die Schlüssel gebündelt und nur einmal', async () => {
    holen.mockClear();
    const liste = await Promise.all(
      [1, 2, 3, 4].map(() => nachricht({ von: alice.ecdsa.privateKey })),
    );
    const r = await Promise.all(liste.map((n) => absenderPruefen(n)));
    expect(r.every((x) => x.status === 'bestaetigt')).toBe(true);
    expect(holen).toHaveBeenCalledTimes(1);
  });
});

describe('Signaturschlüssel an den Fingerabdruck gebunden', () => {
  it('ein ausgetauschter Signaturschlüssel meldet „Schlüssel geändert“', async () => {
    ablage.clear();
    const n = await nachricht({ von: alice.ecdsa.privateKey });
    expect((await absenderPruefen(n)).status).toBe('bestaetigt');
    const gemerkt = ablage.get(`kontakt:${ALICE}`) as {
      fingerabdruck: string;
      gewechselt: boolean;
    };
    expect(gemerkt.gewechselt).toBe(false);
    expect(gemerkt.fingerabdruck).toBe(await fingerabdruck(await oeffentlich(alice)));

    // Der Server tauscht nur den Signaturschlüssel (ECDH bleibt) …
    absenderVergessen();
    const falsch = await kontoErzeugen();
    aliceAktuell = { ecdsaPublic: (await oeffentlich(falsch)).ecdsaPublic, ecdhPublic: aliceDh };
    const gefaelscht = await nachricht({ von: falsch.ecdsa.privateKey });
    await absenderPruefen(gefaelscht);
    // … und der gemerkte Fingerabdruck verrät es.
    expect((ablage.get(`kontakt:${ALICE}`) as { gewechselt: boolean }).gewechselt).toBe(true);
  });

  it('ein früherer Schlüssel gilt nur, wenn das Gerät ihn schon kannte', async () => {
    ablage.clear();
    const frueher = await kontoErzeugen();
    const frueherPub = (await oeffentlich(frueher)).ecdsaPublic;
    extra = [
      {
        userId: ALICE,
        ecdsaPublic: frueherPub,
        fingerabdruck: 'alt',
        bis: '2026-12-10T00:00:00Z',
        signiertSeit: null,
      },
    ];
    const alt = await nachricht({ von: frueher.ecdsa.privateKey });
    // Nie gesehen: Der Server könnte ihn untergeschoben haben – neutral, nicht bestätigt.
    expect((await absenderPruefen(alt)).status).toBe('unbekannt');
    // Eine Unterschrift, die zu gar keinem Schlüssel passt, warnt weiter.
    const fremd = await kontoErzeugen();
    expect((await absenderPruefen(await nachricht({ von: fremd.ecdsa.privateKey }))).status).toBe(
      'ungueltig',
    );

    // Kannte das Gerät ihn (damals als aktuellen), bleibt die alte Nachricht prüfbar.
    absenderVergessen();
    ablage.set(`kontakt-signatur:${ALICE}`, [frueherPub]);
    expect((await absenderPruefen({ ...alt, id: 'alt-2' })).status).toBe('bestaetigt');
  });

  it('ohne gebundenen Schlüssel: unbekannt statt bestätigt', async () => {
    ablage.clear();
    extra = [];
    aliceAktuell = null;
    const holenVorher = absenderQuelle.holen;
    absenderQuelle.holen = async () => ({
      personen: [
        { userId: ALICE, ecdsaPublic: alicePub, fingerabdruck: 'a', bis: null, signiertSeit },
      ],
      bots: [],
    });
    try {
      const n = await nachricht({ von: alice.ecdsa.privateKey });
      expect((await absenderPruefen(n)).status).toBe('unbekannt');
    } finally {
      absenderQuelle.holen = holenVorher;
    }
  });
});

describe('Mitteilungen im Service Worker', () => {
  it('prüft mit dem abgelegten Schlüssel', async () => {
    ablage.clear();
    const n = await nachricht({ von: alice.ecdsa.privateKey });
    const t = {
      conversationId: CHAT,
      epoche: 3,
      sender: ALICE,
      c: n.metadata.e2e.c,
      i: n.metadata.e2e.i,
      s: n.metadata.e2e.s,
    };
    // Ohne abgelegten Schlüssel: nicht zu sagen.
    expect(await pushAbsenderEcht(t)).toBeNull();
    // Die App legt ihn beim Prüfen ab.
    await absenderPruefen(n);
    await new Promise((r) => setTimeout(r, 0));
    expect(await pushAbsenderEcht(t)).toBe(true);
    expect(await pushAbsenderEcht({ ...t, c: `${t.c}x` })).toBe(false);
    expect(await pushAbsenderEcht({ ...t, s: undefined, i: undefined })).toBe(false);
  });
});
