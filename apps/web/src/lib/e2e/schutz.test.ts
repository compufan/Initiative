/**
 * Was ein böswilliger Server oder Absender NICHT können darf:
 *  * einen ausgetauschten Schlüssel mit dem alten Fingerabdruck tarnen,
 *  * über den Typ einer verschlüsselten Datei Skript im Ursprung der App laufen lassen.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../api.js', () => ({ request: vi.fn() }));

import { request } from '../api.js';
import { e2eApi, kontoGeprueft, type KontoDto } from './api.js';
import { fingerabdruck, kontoErzeugen, oeffentlich } from './krypto.js';
import { e2eAnzeigbar, e2eKopfzeilen } from './pushOeffnen.js';

async function konto(userId: string): Promise<KontoDto> {
  const pub = await oeffentlich(await kontoErzeugen());
  return {
    userId,
    ...pub,
    fingerabdruck: await fingerabdruck(pub),
    geaendertAt: '2026-01-01T00:00:00Z',
  };
}

describe('Fingerabdruck vom Gerät gerechnet', () => {
  it('ein ausgetauschter Schlüssel behält nicht den alten Fingerabdruck', async () => {
    const echt = await konto('a');
    const fremd = await konto('a');
    // Der Server schickt fremde Schlüssel unter dem echten Fingerabdruck.
    const getarnt = { ...fremd, fingerabdruck: echt.fingerabdruck };
    const geprueft = await kontoGeprueft(getarnt);
    expect(geprueft?.fingerabdruck).toBe(fremd.fingerabdruck);
    expect(geprueft?.fingerabdruck).not.toBe(echt.fingerabdruck);
  });

  it('unlesbare Schlüssel fallen weg', async () => {
    expect(await kontoGeprueft({ ...(await konto('a')), ecdhPublic: '***' })).toBeNull();
  });

  it('gilt für Chat-Mitglieder und die Schlüsselliste', async () => {
    const echt = await konto('a');
    const fremd = await konto('a');
    const getarnt = { ...fremd, fingerabdruck: echt.fingerabdruck };
    vi.mocked(request).mockResolvedValueOnce({ mitglieder: [getarnt] });
    const stand = await e2eApi.chat('c');
    expect(stand.mitglieder[0]!.fingerabdruck).toBe(fremd.fingerabdruck);
    vi.mocked(request).mockResolvedValueOnce([getarnt]);
    const liste = await e2eApi.schluessel(['a']);
    expect(liste[0]!.fingerabdruck).toBe(fremd.fingerabdruck);
  });
});

describe('Entschlüsselte Dateien im Ursprung der App', () => {
  it('Bilder, Videos, Ton und PDF werden angezeigt, SVG und HTML nicht', () => {
    for (const typ of ['image/jpeg', 'image/png', 'video/mp4', 'audio/mpeg', 'application/pdf']) {
      expect(e2eAnzeigbar(typ)).toBe(true);
    }
    for (const typ of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', '']) {
      expect(e2eAnzeigbar(typ)).toBe(false);
    }
  });

  it('HTML wird heruntergeladen, in einer Sandbox und ohne Typraten', () => {
    const k = e2eKopfzeilen('text/html', 10);
    expect(k.get('content-disposition')).toBe('attachment');
    expect(k.get('content-security-policy')).toContain('sandbox');
    expect(k.get('x-content-type-options')).toBe('nosniff');
    expect(k.get('content-length')).toBe('10');
  });

  it('ein Bild wird angezeigt, bleibt aber in der Sandbox', () => {
    const k = e2eKopfzeilen('image/png', 3);
    expect(k.get('content-disposition')).toBeNull();
    expect(k.get('content-security-policy')).toContain('sandbox');
  });
});
