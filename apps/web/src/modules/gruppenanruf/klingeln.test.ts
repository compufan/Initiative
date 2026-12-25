import { describe, expect, it } from 'vitest';
import type { GruppenanrufKlingeltDto } from '@initiative/shared';
import { kontoErzeugen, oeffentlich, zufall } from '../../lib/e2e/krypto.js';
import { klingelndAufnehmen, klingelnder } from './logik.js';
import {
  anrufSchluesselAuspacken,
  anrufSchluesselVerpacken,
  medienSchluessel,
} from './schluessel.js';

const dto = (anrufId: string, teil: Partial<GruppenanrufKlingeltDto> = {}) => ({
  anrufId,
  conversationId: 'c',
  titel: 'Runde',
  von: 'a',
  vonName: 'Anna',
  video: false,
  verschluesselt: false,
  persoenlich: false,
  nochS: 45,
  ...teil,
});

describe('Was klingelt', () => {
  const frei = { jetzt: 1000, belegt: false, gruppen: true };

  it('klingelt bis zum Ablauf, nicht während eines Gesprächs', () => {
    const liste = klingelndAufnehmen([], dto('1'), 1000);
    expect(klingelnder(liste, frei)?.anrufId).toBe('1');
    expect(klingelnder(liste, { ...frei, belegt: true })).toBeNull();
    expect(klingelnder(liste, { ...frei, jetzt: 46_001 })).toBeNull();
  });

  it('„Gruppenanrufe klingeln“ aus: nur wer einzeln dazugeholt wird', () => {
    const liste = klingelndAufnehmen(
      klingelndAufnehmen([], dto('1'), 0),
      dto('2', { persoenlich: true }),
      0,
    );
    expect(klingelnder(liste, { ...frei, gruppen: false })?.anrufId).toBe('2');
  });

  it('derselbe Anruf ersetzt sich, Abgelaufenes verschwindet', () => {
    const liste = klingelndAufnehmen([], dto('1', { nochS: 1 }), 0);
    const neu = klingelndAufnehmen(klingelndAufnehmen(liste, dto('2'), 5000), dto('2'), 6000);
    expect(neu.map((k) => [k.anrufId, k.bis])).toEqual([['2', 51_000]]);
  });
});

describe('Eigener Schlüssel eines Anrufs', () => {
  it('kommt nur bei der richtigen Person an, und nur mit echter Unterschrift', async () => {
    const [anna, gast, fremd] = await Promise.all([
      kontoErzeugen(),
      kontoErzeugen(),
      kontoErzeugen(),
    ]);
    const annaPub = await oeffentlich(anna);
    const gastPub = await oeffentlich(gast);
    const fremdPub = await oeffentlich(fremd);
    const roh = zufall(32);
    const [paket] = await anrufSchluesselVerpacken(
      roh,
      'anruf-1',
      [{ userId: 'gast', ecdhPublic: gastPub.ecdhPublic }],
      anna.ecdsa.privateKey,
    );
    const oeffnen = (
      p = paket!,
      anruf = 'anruf-1',
      absender = annaPub.ecdsaPublic,
      wer = gast.ecdh.privateKey,
    ) => anrufSchluesselAuspacken(p, anruf, absender, wer);

    expect(await oeffnen()).toEqual(roh);
    // Fremder Schlüssel, falscher Absender, anderer Anruf, umgehängter Empfänger.
    expect(await oeffnen(paket, 'anruf-1', annaPub.ecdsaPublic, fremd.ecdh.privateKey)).toBeNull();
    expect(await oeffnen(paket, 'anruf-1', fremdPub.ecdsaPublic)).toBeNull();
    expect(await oeffnen(paket, 'anruf-2')).toBeNull();
    expect(await oeffnen({ ...paket!, userId: 'fremd' })).toBeNull();
    expect(paket!.verpackt.length).toBeLessThan(4096);
  });

  it('der Medienschlüssel hängt am Anruf', async () => {
    const roh = zufall(32);
    const a = new Uint8Array(await medienSchluessel(roh, '1'));
    const b = new Uint8Array(await medienSchluessel(roh, '2'));
    expect(a).not.toEqual(b);
  });
});
