import { describe, expect, it, vi } from 'vitest';
import {
  fortschritt,
  geraetErkennen,
  nieWieder,
  nieWiederSetzen,
  ruhigerMoment,
  schritteBewerten,
  vonAlleinZeigen,
  type FaktenEingabe,
} from './ersteSchritte.js';

const LEER: FaktenEingabe = {
  geraet: 'android',
  installiert: false,
  erlaubnis: 'default',
  hatAbo: false,
  user: { avatarUrl: null, spitzname: undefined, email: null, emailBestaetigt: false },
  passkeys: 0,
  zweiterFaktor: false,
  gesicht: null,
};

function erledigt(f: FaktenEingabe): Record<string, boolean> {
  return Object.fromEntries(schritteBewerten(f).map((s) => [s.key, s.erledigt]));
}

describe('Erste Schritte', () => {
  it('erkennt das Gerät', () => {
    expect(geraetErkennen('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('iphone');
    // iPadOS meldet sich als Mac – mit Touch.
    expect(geraetErkennen('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, 'MacIntel')).toBe(
      'iphone',
    );
    expect(geraetErkennen('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('android');
    expect(geraetErkennen('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
  });

  it('ein neues Konto hat alles offen', () => {
    const stand = erledigt(LEER);
    expect(Object.values(stand).every((wert) => !wert)).toBe(true);
    expect(fortschritt(schritteBewerten(LEER))).toEqual({ erledigt: 0, gesamt: 4, fertig: false });
  });

  it('hakt ab, was sich erkennen lässt', () => {
    const f: FaktenEingabe = {
      ...LEER,
      installiert: true,
      erlaubnis: 'granted',
      hatAbo: true,
      user: {
        avatarUrl: '/api/v1/media/x',
        spitzname: 'Tom',
        email: 'a@b.de',
        emailBestaetigt: true,
      },
      passkeys: 1,
    };
    expect(erledigt(f)).toEqual({
      installieren: true,
      mitteilungen: true,
      profilbild: true,
      spitzname: true,
      email: true,
      sicherheit: true,
    });
    expect(fortschritt(schritteBewerten(f)).fertig).toBe(true);
  });

  it('„Ich auf Fotos“ ist freiwillig und fehlt ohne Dienst', () => {
    expect(erledigt(LEER)).not.toHaveProperty('gesicht');
    const stand = (zugestimmt: boolean, vorlagen: number, durchAndere = false) => ({
      ...LEER,
      gesicht: { zugestimmt, vorlagen, durchAndere },
    });
    const nein = stand(false, 0);
    expect(schritteBewerten(nein).slice(-2)).toMatchObject([
      { key: 'gesicht', freiwillig: true, erledigt: false },
      { key: 'gesichtAndere', freiwillig: true, erledigt: false },
    ]);
    // Wer nicht einwilligt, hat trotzdem nichts Wichtiges offen.
    expect(fortschritt(schritteBewerten(nein)).gesamt).toBe(
      fortschritt(schritteBewerten(LEER)).gesamt,
    );
    expect(erledigt(stand(true, 0)).gesicht).toBe(false);
    expect(erledigt(stand(true, 1)).gesicht).toBe(true);
    expect(erledigt(stand(true, 1)).gesichtAndere).toBe(false);
    expect(erledigt(stand(true, 1, true)).gesichtAndere).toBe(true);
  });

  it('Erlaubnis ohne Abo ist nicht genug, unbestätigte Adresse auch nicht', () => {
    const f: FaktenEingabe = {
      ...LEER,
      erlaubnis: 'granted',
      hatAbo: false,
      user: { avatarUrl: null, spitzname: '  ', email: 'a@b.de', emailBestaetigt: false },
    };
    const stand = erledigt(f);
    expect(stand.mitteilungen).toBe(false);
    expect(stand.email).toBe(false);
    expect(stand.spitzname).toBe(false);
  });

  it('freiwillige Schritte zählen nicht für „fertig“', () => {
    const f: FaktenEingabe = {
      ...LEER,
      installiert: true,
      erlaubnis: 'granted',
      hatAbo: true,
      user: { avatarUrl: '/x', email: 'a@b.de', emailBestaetigt: true },
      passkeys: 0,
      zweiterFaktor: false,
    };
    expect(fortschritt(schritteBewerten(f))).toEqual({ erledigt: 4, gesamt: 4, fertig: true });
    // Ein zweiter Faktor allein reicht für den Sicherheits-Schritt.
    expect(erledigt({ ...f, zweiterFaktor: true }).sicherheit).toBe(true);
  });

  it('sagt dem iPhone im Tab, dass Mitteilungen die Installation brauchen', () => {
    const schritte = schritteBewerten({ ...LEER, geraet: 'iphone' });
    const mitteilungen = schritte.find((s) => s.key === 'mitteilungen');
    expect(mitteilungen?.hinweis).toMatch(/Home-Bildschirm/);
    const blockiert = schritteBewerten({ ...LEER, erlaubnis: 'denied' });
    expect(blockiert.find((s) => s.key === 'mitteilungen')?.hinweis).toMatch(/blockiert/);
  });

  it('geht bei jedem Start auf, bis es abgewählt ist', () => {
    expect(vonAlleinZeigen({ nieWieder: false, andererDialog: false })).toBe(true);
    expect(vonAlleinZeigen({ nieWieder: true, andererDialog: false })).toBe(false);
    expect(vonAlleinZeigen({ nieWieder: false, andererDialog: true })).toBe(false);
  });

  it('merkt sich nur die Abwahl – ein Datum von früher zählt nicht', () => {
    const ablage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => ablage.get(k) ?? null,
      setItem: (k: string, v: string) => ablage.set(k, v),
      removeItem: (k: string) => ablage.delete(k),
    });
    expect(nieWieder('u')).toBe(false);
    nieWiederSetzen('u', true);
    expect(nieWieder('u')).toBe(true);
    const [schluessel] = [...ablage.keys()];
    ablage.set(schluessel!, '2026-12-20T10:00:00.000Z');
    expect(nieWieder('u')).toBe(false);
    nieWiederSetzen('u', false);
    expect(ablage.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('geht nur in einem ruhigen Moment auf: Chatliste, nichts anderes offen', () => {
    expect(ruhigerMoment({ pfad: '/chats', dialogeOffen: 0 })).toBe(true);
    expect(ruhigerMoment({ pfad: '/chats/', dialogeOffen: 0 })).toBe(true);
    expect(ruhigerMoment({ pfad: '/', dialogeOffen: 0 })).toBe(true);
    // Mitten in etwas: ein Dialog offen, ein Chat aus der Mitteilung, das
    // Profil zum Abmelden, die Verwaltung.
    expect(ruhigerMoment({ pfad: '/chats', dialogeOffen: 1 })).toBe(false);
    expect(ruhigerMoment({ pfad: '/chats/0190a1b2-c3d4', dialogeOffen: 0 })).toBe(false);
    expect(ruhigerMoment({ pfad: '/profil', dialogeOffen: 0 })).toBe(false);
    expect(ruhigerMoment({ pfad: '/verwaltung', dialogeOffen: 0 })).toBe(false);
  });
});
