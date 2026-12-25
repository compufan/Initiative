import type { GruppenanrufKlingeltDto } from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

/**
 * Gruppenanrufe – die reine Logik (ohne LiveKit, ohne DOM): Codec- und
 * Auflösungswahl, Anordnung der Kacheln, wer groß zu sehen ist, Texte.
 *
 * Leitlinie für die Bildqualität (Wunsch: hoch aufgelöst, ruckelfrei auch bei
 * schlechtem Netz – lieber kleiner als ruckelnd):
 *
 * * **Simulcast/SVC**: Jedes Gerät schickt sein Bild in drei Stufen (oder als
 *   SVC-Strom mit drei Schichten). LiveKit reicht jedem Empfänger die Stufe,
 *   die sein Netz und seine Kachelgröße tragen – wer groß zu sehen ist, kommt
 *   in voller Auflösung, die kleinen Kacheln niedrig (`adaptiveStream`).
 *   Schaut niemand eine Stufe an, hört der Sender auf, sie zu kodieren
 *   (`dynacast`) – das schont Akku und Upload.
 * * **`maintain-framerate`**: Reicht die Bandbreite nicht, senkt der Browser
 *   die Auflösung, nicht die Bildrate. Beim Bildschirm-Teilen umgekehrt
 *   (`maintain-resolution`) – Text muss scharf bleiben, flüssig muss er nicht.
 * * **Codec**: VP9 (SVC) oder auf starken Rechnern AV1 – beide deutlich
 *   effizienter als VP8, mit VP8 als Rückfall für Empfänger, die sie nicht
 *   dekodieren. Safari/iPhone: H.264 (Hardware-Kodierer, schont den Akku).
 *   Ende-zu-Ende verschlüsselt: VP8 bzw. H.264 mit Simulcast – die
 *   verlässlichste Verbindung von Verschlüsselung im Browser und Stufen.
 */

export type VideoCodecWahl = 'vp8' | 'h264' | 'vp9' | 'av1';

export interface CodecUmgebung {
  /** Safari oder irgendein Browser auf iOS (dort steckt immer WebKit drin). */
  safari: boolean;
  /** `supportsVP9()` aus livekit-client. */
  vp9: boolean;
  /** `supportsAV1()` aus livekit-client. */
  av1: boolean;
  mobil: boolean;
  /** `navigator.hardwareConcurrency`. */
  kerne: number;
  /** Medien Ende-zu-Ende verschlüsselt. */
  e2ee: boolean;
}

export interface CodecEinstellung {
  videoCodec: VideoCodecWahl;
  /** Zweiter Strom für Empfänger, die den ersten nicht dekodieren können. */
  backupCodec: false | { codec: 'vp8' | 'h264' };
  /** Nur bei SVC-Codecs: drei räumliche, drei zeitliche Schichten. */
  scalabilityMode?: 'L3T3_KEY';
}

export function codecWahl(u: CodecUmgebung): CodecEinstellung {
  if (u.e2ee) return { videoCodec: u.safari ? 'h264' : 'vp8', backupCodec: false };
  if (u.safari) return { videoCodec: 'h264', backupCodec: false };
  // AV1 kodiert ohne Hardware teuer – nur auf kräftigen Rechnern, nie am Handy.
  if (u.av1 && !u.mobil && u.kerne >= 8) {
    return { videoCodec: 'av1', backupCodec: { codec: 'vp8' }, scalabilityMode: 'L3T3_KEY' };
  }
  if (u.vp9) {
    return { videoCodec: 'vp9', backupCodec: { codec: 'vp8' }, scalabilityMode: 'L3T3_KEY' };
  }
  return { videoCodec: 'vp8', backupCodec: false };
}

export interface Aufnahme {
  breite: number;
  hoehe: number;
  bildrate: number;
  /** Höchstrate der obersten Stufe (bit/s). */
  bitrate: number;
  /** Die kleineren Simulcast-Stufen (Höhe in Pixeln, bit/s). */
  stufen: { hoehe: number; bitrate: number }[];
}

/**
 * Was die Kamera liefert: am Rechner 1080p, am Handy 720p (Upload im
 * Mobilfunk und Wärme – 1080p sieht in einer Handy-Kachel niemand). Das ist
 * die OBERSTE Stufe; das Netz entscheidet je Empfänger, was ankommt.
 */
export function aufnahme(mobil: boolean): Aufnahme {
  if (mobil) {
    return {
      breite: 1280,
      hoehe: 720,
      bildrate: 30,
      bitrate: 1_700_000,
      stufen: [
        { hoehe: 180, bitrate: 160_000 },
        { hoehe: 360, bitrate: 450_000 },
      ],
    };
  }
  return {
    breite: 1920,
    hoehe: 1080,
    bildrate: 30,
    bitrate: 3_000_000,
    stufen: [
      { hoehe: 180, bitrate: 160_000 },
      { hoehe: 540, bitrate: 800_000 },
    ],
  };
}

/** Handy oder Tablet? (Das iPad meldet sich als Mac, verrät sich aber am Touch.) */
export function istMobil(
  userAgent: string,
  beruehrpunkte: number,
  mobilHinweis?: boolean,
): boolean {
  if (mobilHinweis === true) return true;
  const ipad = /Macintosh/.test(userAgent) && beruehrpunkte > 1;
  return ipad || /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
}

export function istSafari(userAgent: string, beruehrpunkte: number): boolean {
  const ios =
    /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && beruehrpunkte > 1);
  const safari =
    /Safari/.test(userAgent) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|Android/.test(userAgent);
  return ios || safari;
}

/* ---------- Kacheln ---------------------------------------------------------- */

export interface KachelInfo {
  schluessel: string;
  userId: string;
  lokal: boolean;
  bildschirm: boolean;
  spricht: boolean;
  /** Zeitpunkt des letzten Sprechens (ms), 0 = nie. */
  zuletztGesprochen: number;
}

/**
 * Wer in der Sprecheransicht groß zu sehen ist: angeheftet vor geteiltem
 * Bildschirm vor der Person, die gerade spricht (bzw. zuletzt sprach), vor
 * irgendwem anderem – das eigene Bild nur, wenn sonst niemand da ist.
 */
export function hauptkachel(kacheln: KachelInfo[], angeheftet: string | null): string | null {
  if (angeheftet && kacheln.some((k) => k.schluessel === angeheftet)) return angeheftet;
  const fremd = kacheln.filter((k) => !k.lokal);
  const fremdTeilt = fremd.find((k) => k.bildschirm);
  if (fremdTeilt) return fremdTeilt.schluessel;
  const eigenerBildschirm = kacheln.find((k) => k.lokal && k.bildschirm);
  const sprecher = fremd
    .filter((k) => !k.bildschirm)
    .sort(
      (a, b) => Number(b.spricht) - Number(a.spricht) || b.zuletztGesprochen - a.zuletztGesprochen,
    );
  if (sprecher[0]) return sprecher[0].schluessel;
  if (eigenerBildschirm) return eigenerBildschirm.schluessel;
  return kacheln[0]?.schluessel ?? null;
}

/**
 * Das Raster: so viele Spalten, dass die Kacheln (16:9) auf der Fläche am
 * grössten werden.
 */
export function raster(
  anzahl: number,
  breite: number,
  hoehe: number,
): { spalten: number; zeilen: number } {
  if (anzahl <= 1) return { spalten: 1, zeilen: 1 };
  let beste = { spalten: 1, zeilen: anzahl, flaeche: 0 };
  for (let spalten = 1; spalten <= anzahl; spalten += 1) {
    const zeilen = Math.ceil(anzahl / spalten);
    const kachelBreite = Math.min(breite / spalten, ((hoehe / zeilen) * 16) / 9);
    const flaeche = kachelBreite * ((kachelBreite * 9) / 16);
    // Gleich gross: im Querformat lieber breiter (mehr Spalten).
    const besser =
      flaeche > beste.flaeche + 0.5 || (flaeche > beste.flaeche - 0.5 && breite >= hoehe);
    if (besser) beste = { spalten, zeilen, flaeche };
  }
  return { spalten: beste.spalten, zeilen: beste.zeilen };
}

/** Ab so vielen Kacheln ist die Sprecheransicht die Vorgabe. */
export const SPRECHER_AB = 7;

/* ---------- Texte ------------------------------------------------------------ */

export type Verbindungsgute = 'gut' | 'mittel' | 'schlecht' | 'weg' | null;

/** LiveKits `ConnectionQuality` ('excellent' | 'good' | 'poor' | 'lost' | 'unknown'). */
export function verbindungsgute(qualitaet: string | undefined): Verbindungsgute {
  switch (qualitaet) {
    case 'excellent':
      return 'gut';
    case 'good':
      return 'mittel';
    case 'poor':
      return 'schlecht';
    case 'lost':
      return 'weg';
    default:
      return null;
  }
}

export const GUTE_TEXT: Record<Exclude<Verbindungsgute, null>, string> = {
  gut: tr('Verbindung gut'),
  mittel: tr('Verbindung mittel'),
  schlecht: tr('Verbindung schlecht – Bild wird kleiner'),
  weg: tr('Verbindung weg'),
};

/** „3:12“ bzw. „1:02:03“. */
export function dauer(sekunden: number): string {
  const s = Math.max(0, Math.floor(sekunden));
  const zwei = (n: number) => String(n).padStart(2, '0');
  if (s >= 3600)
    return `${Math.floor(s / 3600)}:${zwei(Math.floor((s % 3600) / 60))}:${zwei(s % 60)}`;
  return `${Math.floor(s / 60)}:${zwei(s % 60)}`;
}

/** „Anna“, „Anna und Bodo“, „Anna, Bodo und 3 weitere“. */
export function namensliste(namen: string[], hoechstens = 2): string {
  if (namen.length === 0) return '';
  if (namen.length === 1) return namen[0]!;
  if (namen.length <= hoechstens)
    return tr('{namen} und {namen2}', {
      namen: namen.slice(0, -1).join(', '),
      namen2: namen[namen.length - 1],
    });
  return tr('{namen} und {anzahl} weitere', {
    namen: namen.slice(0, hoechstens).join(', '),
    anzahl: namen.length - hoechstens,
  });
}

/** Warum die Verbindung endete – als Satz für die Oberfläche. */
export function endeGrund(grund: string | undefined): string | null {
  switch (grund) {
    case 'PARTICIPANT_REMOVED':
      return tr('Ein Admin hat dich aus dem Anruf entfernt.');
    case 'ROOM_DELETED':
      return tr('Der Anruf wurde beendet.');
    case 'DUPLICATE_IDENTITY':
      return tr('Du bist auf einem anderen Gerät beigetreten.');
    case 'CLIENT_INITIATED':
      return null;
    default:
      return tr('Die Verbindung zum Anruf ist abgebrochen.');
  }
}

export const HINWEIS_E2EE_FEHLT = tr(
  'Dieser Chat ist Ende-zu-Ende verschlüsselt, aber dieser Browser kann verschlüsselte Anrufe nicht. Bitte eine aktuelle Version von Chrome, Edge, Firefox oder Safari nehmen – unverschlüsselt wird hier nicht telefoniert.',
);
export const HINWEIS_KEIN_WEBRTC = tr('Dieser Browser kann keine Anrufe.');

/* ---------- Klingeln --------------------------------------------------------- */

/** Ein klingelnder Anruf mit der Uhrzeit (des Geräts), zu der er aufhört. */
export type Klingelnd = GruppenanrufKlingeltDto & { bis: number };

/**
 * Bei welchem Anruf klingelt die App gerade? Nicht, während man telefoniert –
 * und nicht für den Beginn eines Gruppenanrufs, wenn „Gruppenanrufe klingeln“
 * aus ist (dann steht nur das Banner). Wer einzeln dazugeholt wird, ist
 * gemeint: Das klingelt wie jeder Anruf.
 */
export function klingelnder(
  liste: Klingelnd[],
  lage: { jetzt: number; belegt: boolean; gruppen: boolean },
): Klingelnd | null {
  if (lage.belegt) return null;
  return liste.find((k) => k.bis > lage.jetzt && (k.persoenlich || lage.gruppen)) ?? null;
}

/** Neu Klingelndes aufnehmen (derselbe Anruf ersetzt sich), Abgelaufenes weg. */
export function klingelndAufnehmen(
  liste: Klingelnd[],
  neu: GruppenanrufKlingeltDto,
  jetzt: number,
): Klingelnd[] {
  return [
    ...liste.filter((k) => k.anrufId !== neu.anrufId && k.bis > jetzt),
    { ...neu, bis: jetzt + Math.max(0, neu.nochS) * 1000 },
  ];
}
