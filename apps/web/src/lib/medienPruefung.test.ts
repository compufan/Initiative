import { describe, expect, it, vi } from 'vitest';
import {
  PRUEF_ABSTAND_MS,
  PRUEF_FRIST_MS,
  PRUEF_HOECHSTENS,
  anhangAusPfad,
  medienPruefer,
} from './medienPruefung.js';

const A = '0190a1b2-0000-7000-8000-00000000000a';
const B = '0190a1b2-0000-7000-8000-00000000000b';

/** Ein Planer, der erst auf Zuruf läuft – die Zeit steht still. */
function uhr() {
  let zeit = 1_000_000;
  const faellig: { fn: () => void; um: number }[] = [];
  return {
    jetzt: () => zeit,
    planen: (fn: () => void, ms: number) => void faellig.push({ fn, um: zeit + ms }),
    async vor(ms: number) {
      zeit += ms;
      for (const eintrag of faellig.splice(0).filter((e) => e.um <= zeit)) eintrag.fn();
      await Promise.resolve();
      await new Promise((fertig) => setTimeout(fertig, 0));
    },
  };
}

describe('anhangAusPfad', () => {
  it('erkennt alle drei Medienwege, sonst nichts', () => {
    expect(anhangAusPfad(`/api/v1/media/${A}`)).toBe(A);
    expect(anhangAusPfad(`/api/v1/media/${A}/bytes`)).toBe(A);
    expect(anhangAusPfad(`/api/v1/media/${A}/download`)).toBe(A);
    expect(anhangAusPfad(`/api/v1/media/${A}/miniatur`)).toBeNull();
    expect(anhangAusPfad('/media/irgendwas.png')).toBeNull();
  });
});

describe('medienPruefer', () => {
  it('bündelt alle Kennungen eines Augenblicks in eine Anfrage', async () => {
    const u = uhr();
    const abfrage = vi.fn(async (_ids: string[]) => [B]);
    const p = medienPruefer({ abfrage, jetzt: u.jetzt, planen: u.planen });
    const a = p.entzogen(A);
    const b = p.entzogen(B);
    const b2 = p.entzogen(B);
    await u.vor(50);
    expect(abfrage).toHaveBeenCalledTimes(1);
    expect(abfrage).toHaveBeenCalledWith([A, B]);
    await expect(a).resolves.toBe(false);
    await expect(b).resolves.toBe(true);
    await expect(b2).resolves.toBe(true);
  });

  it('fragt nach einem Ja erst wieder, wenn es veraltet ist', async () => {
    const u = uhr();
    const abfrage = vi.fn(async (_ids: string[]) => [] as string[]);
    const p = medienPruefer({ abfrage, jetzt: u.jetzt, planen: u.planen });
    const erst = p.entzogen(A);
    await u.vor(50);
    await expect(erst).resolves.toBe(false);
    expect(p.frisch(A)).toBe(true);
    await expect(p.entzogen(A)).resolves.toBe(false);
    expect(abfrage).toHaveBeenCalledTimes(1);

    await u.vor(PRUEF_ABSTAND_MS);
    expect(p.frisch(A)).toBe(false);
  });

  it('entscheidet ohne Auskunft nichts – das Bild bleibt', async () => {
    const u = uhr();
    const p = medienPruefer({ abfrage: async () => null, jetzt: u.jetzt, planen: u.planen });
    const r = p.entzogen(A);
    await u.vor(50);
    await expect(r).resolves.toBe(false);
    // Und vermerkt auch kein Ja: Beim nächsten Mal wird wieder gefragt.
    expect(p.frisch(A)).toBe(false);

    const fehler = medienPruefer({
      abfrage: () => Promise.reject(new Error('offline')),
      jetzt: u.jetzt,
      planen: u.planen,
    });
    const f = fehler.entzogen(A);
    await u.vor(50);
    await expect(f).resolves.toBe(false);
  });

  it('wartet nicht länger als die Frist', async () => {
    const u = uhr();
    const p = medienPruefer({
      abfrage: () => new Promise(() => {}),
      jetzt: u.jetzt,
      planen: u.planen,
    });
    const r = p.entzogen(A);
    await u.vor(50);
    await u.vor(PRUEF_FRIST_MS);
    await expect(r).resolves.toBe(false);
  });

  it('teilt grosse Mengen auf die Servergrenze auf', async () => {
    const u = uhr();
    const abfrage = vi.fn(async (_ids: string[]) => [] as string[]);
    const p = medienPruefer({ abfrage, jetzt: u.jetzt, planen: u.planen });
    const ids = Array.from(
      { length: PRUEF_HOECHSTENS + 5 },
      (_, i) => `0190a1b2-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    const alle = Promise.all(ids.map((id) => p.entzogen(id)));
    await u.vor(50);
    await u.vor(0);
    await alle;
    expect(abfrage).toHaveBeenCalledTimes(2);
    expect(abfrage.mock.calls[0][0]).toHaveLength(PRUEF_HOECHSTENS);
  });

  it('übernimmt abgelegte Prüfzeiten und legt nur gültige wieder ab', () => {
    const u = uhr();
    const p = medienPruefer({
      abfrage: async () => [],
      jetzt: u.jetzt,
      planen: u.planen,
      geprueft: { [A]: u.jetzt() - 1000, [B]: u.jetzt() - PRUEF_ABSTAND_MS - 1 },
    });
    expect(p.frisch(A)).toBe(true);
    expect(p.frisch(B)).toBe(false);
    expect(Object.keys(p.stand())).toEqual([A]);
    p.vermerken(B);
    expect(p.frisch(B)).toBe(true);
  });
});
