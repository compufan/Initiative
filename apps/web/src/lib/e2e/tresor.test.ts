import { describe, expect, it, vi } from 'vitest';
import { unb64, zufall } from './krypto.js';
import {
  ableiten,
  AutoSperre,
  FalschesSchloss,
  HINTERGRUND_MS,
  huelleBauen,
  huelleOeffnen,
  PBKDF2_ITERATIONEN,
  passwortHuelle,
  passwortSchluessel,
  type Uhr,
} from './tresor.js';

describe('Tresor-Hüllen', () => {
  it('Passwort: PBKDF2-SHA256 mit ≥ 600 000 Runden und 16 Byte Zufallssalz', async () => {
    const roh = zufall(32);
    const spy = vi.spyOn(crypto.subtle, 'deriveKey');
    const h = await passwortHuelle(roh, 'richtig gutes Passwort');
    expect(h.iterationen).toBe(PBKDF2_ITERATIONEN);
    expect(PBKDF2_ITERATIONEN).toBeGreaterThanOrEqual(600_000);
    expect(unb64(h.salz)).toHaveLength(16);
    const algo = spy.mock.calls[0]![0] as Pbkdf2Params;
    expect(algo.name).toBe('PBKDF2');
    expect(algo.hash).toBe('SHA-256');
    expect(algo.iterations).toBe(600_000);
    spy.mockRestore();

    const zweite = await passwortHuelle(roh, 'richtig gutes Passwort');
    expect(zweite.salz).not.toBe(h.salz);

    const richtig = await passwortSchluessel(
      'richtig gutes Passwort',
      unb64(h.salz),
      h.iterationen,
    );
    expect(await huelleOeffnen(richtig, h.huelle, 'passwort')).toEqual(roh);
    const falsch = await passwortSchluessel('falsch', unb64(h.salz), h.iterationen);
    await expect(huelleOeffnen(falsch, h.huelle, 'passwort')).rejects.toThrow(FalschesSchloss);
    await expect(huelleOeffnen(falsch, h.huelle, 'passwort')).rejects.toThrow(
      'Das Passwort stimmt nicht.',
    );
  }, 30_000);

  it('verweigert zu wenige Runden', async () => {
    await expect(passwortSchluessel('x', zufall(16), 1000)).rejects.toThrow('Zu wenige Runden');
  });

  it('PRF: Hülle passt nur zu Ausgabe UND Salz, und nicht zu einem anderen Zweck', async () => {
    const roh = zufall(32);
    const prf = zufall(32);
    const salz = zufall(32);
    const h = await huelleBauen(await ableiten(prf, salz, 'passkey'), roh, 'passkey');
    expect(await huelleOeffnen(await ableiten(prf, salz, 'passkey'), h, 'passkey')).toEqual(roh);
    await expect(
      huelleOeffnen(await ableiten(zufall(32), salz, 'passkey'), h, 'passkey'),
    ).rejects.toThrow(FalschesSchloss);
    await expect(
      huelleOeffnen(await ableiten(prf, zufall(32), 'passkey'), h, 'passkey'),
    ).rejects.toThrow(FalschesSchloss);
    // Dieselben Bytes als Wiederherstellungsschlüssel öffnen die Passkey-Hülle nicht.
    await expect(
      huelleOeffnen(await ableiten(prf, salz, 'wiederherstellung'), h, 'wiederherstellung'),
    ).rejects.toThrow(FalschesSchloss);
  });
});

class TestUhr implements Uhr {
  jetzt = 0;
  private naechste = 1;
  private plan = new Map<number, { wann: number; f: () => void }>();
  setTimeout = (f: () => void, ms: number) => {
    const id = this.naechste++;
    this.plan.set(id, { wann: this.jetzt + ms, f });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.plan.delete(h as number);
  };
  vor(ms: number) {
    this.jetzt += ms;
    for (const [id, t] of [...this.plan]) {
      if (t.wann <= this.jetzt) {
        this.plan.delete(id);
        t.f();
      }
    }
  }
}

describe('AutoSperre', () => {
  function aufbauen() {
    const uhr = new TestUhr();
    let offen = true;
    const sperre = vi.fn(() => {
      offen = false;
    });
    const a = new AutoSperre(sperre, () => offen, uhr);
    return { uhr, sperre, a, oeffnen: () => (offen = true) };
  }

  it('sperrt nach der eingestellten Ruhezeit, Bedienung schiebt sie hinaus', () => {
    const { uhr, sperre, a } = aufbauen();
    a.minutenSetzen(5);
    uhr.vor(4 * 60_000);
    a.anfassen();
    uhr.vor(4 * 60_000);
    expect(sperre).not.toHaveBeenCalled();
    uhr.vor(60_000);
    expect(sperre).toHaveBeenCalledTimes(1);
  });

  it('begrenzt auf 1–60 Minuten', () => {
    const { uhr, sperre, a } = aufbauen();
    a.minutenSetzen(0);
    uhr.vor(60_000);
    expect(sperre).toHaveBeenCalledTimes(1);
    const b = aufbauen();
    b.a.minutenSetzen(500);
    b.uhr.vor(59 * 60_000);
    expect(b.sperre).not.toHaveBeenCalled();
    b.uhr.vor(60_000);
    expect(b.sperre).toHaveBeenCalledTimes(1);
  });

  it('Hintergrund sperrt nach kurzer Frist – kurzes Wegschalten nicht', () => {
    const { uhr, sperre, a } = aufbauen();
    a.minutenSetzen(30);
    a.versteckt();
    uhr.vor(HINTERGRUND_MS - 1000);
    a.sichtbar();
    uhr.vor(HINTERGRUND_MS);
    expect(sperre).not.toHaveBeenCalled();
    a.versteckt();
    uhr.vor(HINTERGRUND_MS);
    expect(sperre).toHaveBeenCalledTimes(1);
  });

  it('„Jetzt sperren“ sofort, und ein gesperrter Tresor plant nichts', () => {
    const { uhr, sperre, a } = aufbauen();
    a.jetzt();
    expect(sperre).toHaveBeenCalledTimes(1);
    a.anfassen();
    a.versteckt();
    uhr.vor(120 * 60_000);
    expect(sperre).toHaveBeenCalledTimes(1);
  });
});
