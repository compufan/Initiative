import { describe, expect, it } from 'vitest';
import { ueberzaehlig, vorratSchluessel, vorratsfaehig, vorratStattFehler } from './lesevorrat.js';

const ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('Lesevorrat', () => {
  it('nimmt nur ausgewählte GETs', () => {
    expect(vorratsfaehig('GET', '/calendar/events')).toBe(true);
    expect(vorratsfaehig('GET', `/calendar/events/${ID}/notes`)).toBe(true);
    expect(vorratsfaehig('GET', `/collections/${ID}/items?cursor=x`)).toBe(true);
    expect(vorratsfaehig('GET', '/aufgaben/meine')).toBe(true);
    expect(vorratsfaehig('POST', '/calendar/events')).toBe(false);
    // Verwaltung, Anmeldung, Schlüssel, Tresor, Suche: nie auf die Platte.
    for (const pfad of [
      '/admin/members',
      '/auth/me',
      '/e2e/konto',
      '/tresor-sammlung',
      '/search/messages',
    ]) {
      expect(vorratsfaehig('GET', pfad)).toBe(false);
    }
  });

  it('trennt nach Konto', () => {
    expect(vorratSchluessel('a', '/x')).not.toBe(vorratSchluessel('b', '/x'));
  });

  it('greift nur bei Netz- und Serverfehlern', () => {
    expect([0, 500, 502, 503, 504].every(vorratStattFehler)).toBe(true);
    expect([401, 403, 404].some(vorratStattFehler)).toBe(false);
  });

  it('verdrängt die ältesten über der Grenze', () => {
    const e = [
      { schluessel: 'a', stand: 3 },
      { schluessel: 'b', stand: 1 },
      { schluessel: 'c', stand: 2 },
    ];
    expect(ueberzaehlig(e, 2)).toEqual(['b']);
    expect(ueberzaehlig(e, 5)).toEqual([]);
  });
});
