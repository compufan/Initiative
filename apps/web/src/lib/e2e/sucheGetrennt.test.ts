import type { MessageDto } from '@initiative/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api.js';
import { e2eHaken } from '../e2eHaken.js';
import { auffuellen, BLIND_BLOCK, type BlinderSatz } from './suche.js';
import { getrenntSuchen, type SuchSeite } from './sucheGetrennt.js';

/**
 * Stufe 2, Nachtrag: Suchbegriff und HMAC gehen NIE zusammen zum Server.
 * Die blinde Anfrage ist aufgefüllt (Vielfaches von 16), die Klartext-Anfrage
 * lässt sich abschalten – dann verlässt der Begriff das Gerät gar nicht.
 */

const n = (id: string): MessageDto => ({ id }) as MessageDto;

function satz(i: number, laenge = 3): BlinderSatz {
  return {
    b: 0,
    w: `w${i}`,
    p: `p${i}`,
    f: Array.from({ length: laenge }, (_, k) => `f${i}-${k}`),
  };
}

describe('auffuellen', () => {
  it('füllt auf ein Vielfaches von 16 auf und behält die echten Sätze', () => {
    for (const anzahl of [1, 3, 16, 17]) {
      const echt = Array.from({ length: anzahl }, (_, i) => satz(i));
      const voll = auffuellen(echt, 2);
      expect(voll.length % BLIND_BLOCK).toBe(0);
      expect(voll.length).toBeGreaterThanOrEqual(anzahl);
      for (const s of echt) expect(voll).toContainEqual(s);
      const lockvoegel = voll.filter((s) => !echt.includes(s));
      expect(lockvoegel).toHaveLength(voll.length - anzahl);
      // Lockvögel sehen aus wie echte: gleich lange Pflichtlisten, gültiger Begriff.
      for (const l of lockvoegel) {
        expect(l.f).toHaveLength(3);
        expect(l.b).toBeGreaterThanOrEqual(0);
        expect(l.b).toBeLessThan(2);
        expect(l.w).toMatch(/^[0-9a-f]{32}$/);
      }
    }
  });

  it('mischt – die echten Sätze stehen nicht immer vorn', () => {
    const echt = [satz(0)];
    const stellen = new Set<number>();
    for (let i = 0; i < 40; i += 1) stellen.add(auffuellen(echt, 1).indexOf(echt[0]!));
    expect(stellen.size).toBeGreaterThan(1);
  });

  it('schickt auch ohne echte Sätze einen vollen Block', () => {
    expect(auffuellen([], 1)).toHaveLength(BLIND_BLOCK);
  });
});

describe('getrenntSuchen', () => {
  it('mischt beide Ströme nach Relevanz, dann neuer zuerst', async () => {
    const klar = vi.fn(async (): Promise<SuchSeite> => ({
      items: [n('0003'), n('0001')],
      punkte: [5, 5],
      nextCursor: null,
    }));
    const blind = vi.fn(async (): Promise<SuchSeite> => ({
      items: [n('0004'), n('0002')],
      punkte: [9, 1],
      nextCursor: null,
    }));
    const seite = await getrenntSuchen({ limit: 10, sortierung: 'relevanz', klar, blind });
    expect(seite.items.map((m) => m.id)).toEqual(['0004', '0003', '0001', '0002']);
    expect(seite.nextCursor).toBeNull();
  });

  it('blättert je Strom weiter, ohne etwas zu verlieren', async () => {
    const klarDaten = ['0009', '0007', '0005', '0003', '0001'].map(n);
    const blindDaten = ['0008', '0006', '0004', '0002'].map(n);
    const seiteAus =
      (daten: MessageDto[]) =>
      async (cursor: string | undefined): Promise<SuchSeite> => {
        const ab = cursor ? daten.findIndex((m) => m.id < cursor) : 0;
        const rest = ab < 0 ? [] : daten.slice(ab);
        const items = rest.slice(0, 3);
        return { items, nextCursor: rest.length > 3 ? items[items.length - 1]!.id : null };
      };
    const gesehen: string[] = [];
    let cursor: string | undefined;
    for (let runde = 0; runde < 10; runde += 1) {
      const seite = await getrenntSuchen({
        cursor,
        limit: 3,
        sortierung: 'neu',
        klar: seiteAus(klarDaten),
        blind: seiteAus(blindDaten),
      });
      gesehen.push(...seite.items.map((m) => m.id));
      if (!seite.nextCursor) break;
      cursor = seite.nextCursor;
    }
    expect(gesehen).toEqual([
      '0009',
      '0008',
      '0007',
      '0006',
      '0005',
      '0004',
      '0003',
      '0002',
      '0001',
    ]);
  });

  it('ohne Klartext-Strom nur die blinden Treffer', async () => {
    const blind = vi.fn(async (): Promise<SuchSeite> => ({ items: [n('0002')], nextCursor: null }));
    const seite = await getrenntSuchen({ limit: 5, sortierung: 'neu', klar: null, blind });
    expect(seite.items.map((m) => m.id)).toEqual(['0002']);
  });
});

describe('api.messages.search', () => {
  const vorher = { suche: e2eHaken.suche, klar: e2eHaken.klarSucheErlaubt };
  afterEach(() => {
    e2eHaken.suche = vorher.suche;
    e2eHaken.klarSucheErlaubt = vorher.klar;
    vi.unstubAllGlobals();
  });

  function netz() {
    const aufrufe: { url: string; methode: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        aufrufe.push({
          url: String(url),
          methode: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    return aufrufe;
  }

  const blinde = {
    begriffe: 1,
    laengster: 0,
    blind: auffuellen([satz(1)], 1),
  };

  it('schickt Begriff und HMAC getrennt – der HMAC-Anfrage fehlt der Begriff', async () => {
    const aufrufe = netz();
    e2eHaken.suche = async () => blinde;
    e2eHaken.klarSucheErlaubt = () => true;
    await api.messages.search('urlaub');
    expect(aufrufe).toHaveLength(2);
    const post = aufrufe.find((a) => a.methode === 'POST')!;
    const get = aufrufe.find((a) => a.methode === 'GET')!;
    expect(JSON.stringify(post.body)).not.toContain('urlaub');
    expect((post.body as { blind: unknown[] }).blind.length % BLIND_BLOCK).toBe(0);
    expect(get.url).toContain('q=urlaub');
    expect(get.url).not.toContain('blind');
  });

  it('Einstellung aus: Der Begriff geht nie zum Server', async () => {
    const aufrufe = netz();
    e2eHaken.suche = async () => blinde;
    e2eHaken.klarSucheErlaubt = () => false;
    await api.messages.search('urlaub');
    expect(aufrufe).toHaveLength(1);
    expect(aufrufe[0]!.methode).toBe('POST');
    expect(aufrufe[0]!.url).not.toContain('urlaub');
    expect(JSON.stringify(aufrufe[0]!.body)).not.toContain('urlaub');
  });

  it('Einstellung aus und keine Schlüssel: gar keine Anfrage', async () => {
    const aufrufe = netz();
    e2eHaken.suche = async () => null;
    e2eHaken.klarSucheErlaubt = () => false;
    const seite = await api.messages.search('urlaub');
    expect(aufrufe).toHaveLength(0);
    expect(seite.items).toEqual([]);
  });
});
