import { describe, expect, it } from 'vitest';
import { koppelAdresse } from './klingelApp.js';
import { annehmenAusAdresse } from './klingelEinstellung.js';

const ANRUF = '01a03dcd-7ceb-7461-9219-40a0f23da7f7';

describe('Klingel-App', () => {
  it('die Koppel-Adresse trägt alles, was die App braucht', () => {
    const roh = koppelAdresse('a-b_c', 'BV+/=', 'https://chat.example');
    expect(roh).toMatch(/^initiativeklingel:\/\/koppeln\?/);
    expect(roh).not.toContain('+');
    const daten = new URLSearchParams(roh.split('?')[1]);
    expect(daten.get('server')).toBe('https://chat.example');
    expect(daten.get('code')).toBe('a-b_c');
    expect(daten.get('vapid')).toBe('BV+/=');
  });

  it('angenommen wird nur, was der Server bestätigt', async () => {
    const gefragt: unknown[] = [];
    const ja = async (n: unknown) => (gefragt.push(n), true);
    expect(await annehmenAusAdresse(`?anruf=x&annehmen=${ANRUF}.Ab_-9`, 'ich', ja)).toBe(ANRUF);
    expect(gefragt).toEqual([{ person: 'ich', anruf: ANRUF, nachweis: 'Ab_-9' }]);
    expect(await annehmenAusAdresse(`?annehmen=${ANRUF}.x`, 'ich', async () => false)).toBeNull();
    const fehler = () => Promise.reject(new Error('403'));
    expect(await annehmenAusAdresse(`?annehmen=${ANRUF}.x`, 'ich', fehler)).toBeNull();
  });

  it('ohne Nachweis wird gar nicht erst gefragt', async () => {
    const nie = () => Promise.reject(new Error('gefragt'));
    for (const suche of ['', `?anruf=${ANRUF}`, `?annehmen=${ANRUF}`, '?annehmen=1.x'])
      expect(await annehmenAusAdresse(suche, 'ich', nie)).toBeNull();
  });
});
