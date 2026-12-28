import { afterEach, expect, it, vi } from 'vitest';
import { geleseneNachfragen, geseheneSchliessen, zeigtAuf } from './pushNachfrage.js';

const nachweis = { person: 'p', nachweis: 'n' };
const mitteilung = (tag: string, data: unknown) => ({ tag, data, close: vi.fn() });
const registration = (alle: ReturnType<typeof mitteilung>[]) =>
  ({ getNotifications: async () => alle }) as unknown as ServiceWorkerRegistration;

afterEach(() => vi.unstubAllGlobals());

it('nimmt nur weg, was der Server als gelesen kennt', async () => {
  const gelesen = mitteilung('conversation:a', {
    url: '/i/orden/chat/a',
    nachricht: '1',
    pruefen: nachweis,
  });
  const offen = mitteilung('conversation:b', { url: '/chat/b', nachricht: '2', pruefen: nachweis });
  const alt = mitteilung('conversation:c', { url: '/chat/c', nachricht: '1' });
  const halb = mitteilung('neu-zusammen', {
    offen: [
      ['a', '1', nachweis],
      ['b', '2', nachweis],
    ],
  });
  const ganz = mitteilung('neu-zusammen', { offen: [['a', '1', nachweis]] });
  const fetch = vi.fn(async (_: string, init: RequestInit) => {
    const { nachricht } = JSON.parse(init.body as string) as { nachricht: string };
    return new Response(JSON.stringify({ ungelesen: nachricht !== '1' }));
  });
  vi.stubGlobal('fetch', fetch);
  await geleseneNachfragen(registration([gelesen, offen, alt, halb, ganz]));
  expect([gelesen, offen, alt, halb, ganz].map((m) => m.close.mock.calls.length)).toEqual([
    1, 0, 0, 0, 1,
  ]);
  expect((fetch.mock.calls[0][1].headers as Record<string, string>)['x-initiative-instanz']).toBe(
    'orden',
  );
});

it('ohne Netz bleibt alles stehen', async () => {
  vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
  const m = mitteilung('conversation:a', { nachricht: '1', pruefen: nachweis });
  await geleseneNachfragen(registration([m]));
  expect(m.close).not.toHaveBeenCalled();
});

it('schliesst Termin und Co. auf ihrer Seite, sonst nichts', async () => {
  const termin = mitteilung('termin:1', { url: '/i/orden/kalender/1?x=1' });
  const andere = mitteilung('termin:2', { url: '/i/orden/kalender/2' });
  const probe = mitteilung('system', { url: '/i/orden/kalender/1' });
  const chat = mitteilung('conversation:a', { url: '/i/orden/kalender/1', nachricht: '1' });
  await geseheneSchliessen(
    registration([termin, andere, probe, chat]),
    'https://x.de/i/orden/kalender/1',
    'orden',
  );
  expect([termin, andere, probe, chat].map((m) => m.close.mock.calls.length)).toEqual([1, 0, 0, 0]);
  expect(zeigtAuf('/i/family/kalender/1', '/i/orden/kalender/1', 'orden')).toBe(false);
  expect(zeigtAuf('/', '/', null)).toBe(false);
});
