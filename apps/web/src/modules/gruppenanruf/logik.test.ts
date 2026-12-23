import { describe, expect, it } from 'vitest';
import {
  aufnahme,
  codecWahl,
  dauer,
  endeGrund,
  hauptkachel,
  istMobil,
  istSafari,
  namensliste,
  raster,
  verbindungsgute,
  type KachelInfo,
} from './logik.js';
import { medienSchluessel } from './schluessel.js';

const chrome = { safari: false, vp9: true, av1: true, mobil: false, kerne: 8, e2ee: false };

describe('codecWahl', () => {
  it('nimmt auf starken Rechnern AV1 mit SVC und VP8 als Rückfall', () => {
    expect(codecWahl(chrome)).toEqual({
      videoCodec: 'av1',
      backupCodec: { codec: 'vp8' },
      scalabilityMode: 'L3T3_KEY',
    });
  });

  it('nimmt am Handy VP9 statt AV1 (Akku, Wärme)', () => {
    expect(codecWahl({ ...chrome, mobil: true }).videoCodec).toBe('vp9');
    expect(codecWahl({ ...chrome, kerne: 4 }).videoCodec).toBe('vp9');
  });

  it('nimmt auf dem iPhone und in Safari H.264 (Hardware)', () => {
    expect(codecWahl({ ...chrome, safari: true, mobil: true })).toEqual({
      videoCodec: 'h264',
      backupCodec: false,
    });
  });

  it('bleibt bei Verschlüsselung bei VP8 bzw. H.264 mit Simulcast', () => {
    expect(codecWahl({ ...chrome, e2ee: true })).toEqual({ videoCodec: 'vp8', backupCodec: false });
    expect(codecWahl({ ...chrome, e2ee: true, safari: true }).videoCodec).toBe('h264');
  });

  it('fällt ohne VP9/AV1 auf VP8 zurück', () => {
    expect(codecWahl({ ...chrome, vp9: false, av1: false }).videoCodec).toBe('vp8');
  });
});

describe('aufnahme', () => {
  it('nimmt am Rechner 1080p, am Handy 720p, immer 30 Bilder je Sekunde', () => {
    expect(aufnahme(false)).toMatchObject({ breite: 1920, hoehe: 1080, bildrate: 30 });
    expect(aufnahme(true)).toMatchObject({ breite: 1280, hoehe: 720, bildrate: 30 });
  });

  it('hat drei Stufen, aufsteigend', () => {
    for (const a of [aufnahme(false), aufnahme(true)]) {
      const hoehen = [...a.stufen.map((s) => s.hoehe), a.hoehe];
      expect(hoehen).toHaveLength(3);
      expect([...hoehen].sort((x, y) => x - y)).toEqual(hoehen);
      const raten = [...a.stufen.map((s) => s.bitrate), a.bitrate];
      expect([...raten].sort((x, y) => x - y)).toEqual(raten);
    }
  });
});

describe('Geräte erkennen', () => {
  const iphone =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
  const android =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
  const ipad =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
  const crios =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0 Mobile/15E148 Safari/604.1';

  it('iPhone und iPad (auch als „Mac“) sind mobil und WebKit', () => {
    expect(istMobil(iphone, 5)).toBe(true);
    expect(istSafari(iphone, 5)).toBe(true);
    expect(istMobil(ipad, 5)).toBe(true);
    expect(istSafari(ipad, 5)).toBe(true);
    // Chrome auf dem iPhone ist trotzdem WebKit.
    expect(istSafari(crios, 5)).toBe(true);
  });

  it('Android-Chrome ist mobil, aber kein Safari', () => {
    expect(istMobil(android, 5)).toBe(true);
    expect(istSafari(android, 5)).toBe(false);
  });

  it('der Mac ohne Touch ist ein Rechner', () => {
    expect(istMobil(ipad, 0)).toBe(false);
  });
});

function k(schluessel: string, mehr: Partial<KachelInfo> = {}): KachelInfo {
  return {
    schluessel,
    userId: schluessel.split(':')[0]!,
    lokal: false,
    bildschirm: false,
    spricht: false,
    zuletztGesprochen: 0,
    ...mehr,
  };
}

describe('hauptkachel', () => {
  it('zeigt groß, wer gerade spricht – nicht sich selbst', () => {
    const kacheln = [
      k('ich:kamera', { lokal: true, spricht: true, zuletztGesprochen: 9 }),
      k('anna:kamera', { zuletztGesprochen: 5 }),
      k('bodo:kamera', { spricht: true, zuletztGesprochen: 7 }),
    ];
    expect(hauptkachel(kacheln, null)).toBe('bodo:kamera');
  });

  it('bleibt bei der Person, die zuletzt sprach, wenn gerade niemand spricht', () => {
    const kacheln = [
      k('anna:kamera', { zuletztGesprochen: 5 }),
      k('bodo:kamera', { zuletztGesprochen: 7 }),
    ];
    expect(hauptkachel(kacheln, null)).toBe('bodo:kamera');
  });

  it('ein geteilter Bildschirm geht vor, angeheftet geht vor allem', () => {
    const kacheln = [
      k('anna:kamera', { spricht: true }),
      k('bodo:kamera'),
      k('bodo:bildschirm', { bildschirm: true }),
    ];
    expect(hauptkachel(kacheln, null)).toBe('bodo:bildschirm');
    expect(hauptkachel(kacheln, 'anna:kamera')).toBe('anna:kamera');
    // Angeheftetes, das es nicht mehr gibt, zählt nicht.
    expect(hauptkachel(kacheln, 'weg:kamera')).toBe('bodo:bildschirm');
  });

  it('allein: das eigene Bild', () => {
    expect(hauptkachel([k('ich:kamera', { lokal: true })], null)).toBe('ich:kamera');
    expect(hauptkachel([], null)).toBeNull();
  });
});

describe('raster', () => {
  it('teilt die Fläche so, dass die Kacheln am grössten werden', () => {
    expect(raster(1, 1000, 600)).toEqual({ spalten: 1, zeilen: 1 });
    expect(raster(2, 1600, 600)).toEqual({ spalten: 2, zeilen: 1 });
    expect(raster(2, 400, 800)).toEqual({ spalten: 1, zeilen: 2 });
    expect(raster(4, 1600, 900)).toEqual({ spalten: 2, zeilen: 2 });
    expect(raster(10, 1600, 900)).toEqual({ spalten: 4, zeilen: 3 });
  });
});

describe('Texte', () => {
  it('Dauer wie im 1:1-Anruf', () => {
    expect(dauer(0)).toBe('0:00');
    expect(dauer(723)).toBe('12:03');
    expect(dauer(3723)).toBe('1:02:03');
  });

  it('Namensliste kürzt ab', () => {
    expect(namensliste(['Anna'])).toBe('Anna');
    expect(namensliste(['Anna', 'Bodo'])).toBe('Anna und Bodo');
    expect(namensliste(['Anna', 'Bodo', 'Cem', 'Dora'])).toBe('Anna, Bodo und 2 weitere');
  });

  it('Verbindungsgüte und Endegründe', () => {
    expect(verbindungsgute('excellent')).toBe('gut');
    expect(verbindungsgute('poor')).toBe('schlecht');
    expect(verbindungsgute('unknown')).toBeNull();
    expect(endeGrund('PARTICIPANT_REMOVED')).toContain('entfernt');
    expect(endeGrund('CLIENT_INITIATED')).toBeNull();
  });
});

describe('medienSchluessel', () => {
  it('ist je Anruf verschieden, gleich für alle Geräte und 32 Bytes lang', async () => {
    const epoche = new Uint8Array(32).fill(7);
    const a = new Uint8Array(await medienSchluessel(epoche, 'anruf-1'));
    const b = new Uint8Array(await medienSchluessel(epoche, 'anruf-1'));
    const c = new Uint8Array(await medienSchluessel(epoche, 'anruf-2'));
    const d = new Uint8Array(await medienSchluessel(new Uint8Array(32).fill(8), 'anruf-1'));
    expect(a).toHaveLength(32);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a).not.toEqual(d);
    // Nicht der Epochenschlüssel selbst.
    expect(a).not.toEqual(epoche);
  });
});
