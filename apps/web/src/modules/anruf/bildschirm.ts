import { tr } from '../../lib/sprache.js';

/**
 * Bildschirm teilen im 1:1-Anruf – die reine Logik (ohne WebRTC).
 *
 * Technisch ersetzt das Teilen die Videospur, die schon in der Verbindung
 * steckt (`RTCRtpSender.replaceTrack`), statt eine zweite Spur auszuhandeln:
 * Die Signalisierung kennt nur Angebot und Antwort zu Beginn, eine spätere
 * Neuverhandlung gibt es nicht. Damit das auch im Sprachanruf geht, hat jede
 * Verbindung eine (anfangs leere) Video-Leitung. Ob drüben gerade ein
 * Bildschirm kommt, sagt `anruf.bildschirm` über die Echtzeit-Leitung – am
 * Videobild selbst sieht man das nicht.
 */

export interface TeilenUmgebung {
  /** `navigator.mediaDevices.getDisplayMedia` gibt es. */
  getDisplayMedia: boolean;
  userAgent: string;
  /** `navigator.userAgentData?.mobile`, wo es das gibt. */
  mobil?: boolean;
  /** `navigator.maxTouchPoints` – das iPad meldet sich sonst als Mac. */
  beruehrpunkte?: number;
}

export type TeilenMoeglich = { moeglich: true } | { moeglich: false; grund: string };

const GRUND_MOBIL = tr(
  'Bildschirm teilen geht auf Handy und Tablet im Browser nicht – bitte am Computer teilen.',
);
const GRUND_BROWSER = tr('Dieser Browser kann den Bildschirm nicht teilen.');

/**
 * Kann dieses Gerät den Bildschirm teilen? Auf iOS fehlt `getDisplayMedia`
 * ganz, Android-Browser haben die Funktion teils, lehnen aber jeden Aufruf ab
 * – dort ist der Knopf deshalb ebenfalls aus.
 */
export function teilenMoeglich(u: TeilenUmgebung): TeilenMoeglich {
  const ipad = /Macintosh/.test(u.userAgent) && (u.beruehrpunkte ?? 0) > 1;
  const mobil = u.mobil === true || ipad || /Android|iPhone|iPad|iPod|Mobile/i.test(u.userAgent);
  if (mobil) return { moeglich: false, grund: GRUND_MOBIL };
  if (!u.getDisplayMedia) return { moeglich: false, grund: GRUND_BROWSER };
  return { moeglich: true };
}

/** Die Umgebung aus dem echten Browser lesen. */
export function browserUmgebung(): TeilenUmgebung {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  const daten = (nav as (Navigator & { userAgentData?: { mobile?: boolean } }) | undefined)
    ?.userAgentData;
  return {
    getDisplayMedia: typeof nav?.mediaDevices?.getDisplayMedia === 'function',
    userAgent: nav?.userAgent ?? '',
    mobil: daten?.mobile,
    beruehrpunkte: nav?.maxTouchPoints ?? 0,
  };
}

export interface AnsichtEingabe {
  /** Als Videoanruf begonnen. */
  video: boolean;
  /** Ich teile gerade meinen Bildschirm. */
  teile: boolean;
  /** Das Gegenüber teilt gerade seinen Bildschirm. */
  fernTeilt: boolean;
  imGespraech: boolean;
}

export interface Ansicht {
  /** Vollbild-Video statt Avatar. */
  zeigeVideo: boolean;
  /** Groß: das Bild von drüben – Kamera oder (eingepasst, nicht beschnitten) Bildschirm. */
  gross: 'kamera' | 'bildschirm' | null;
  /** Klein in der Ecke: die eigene Kamera oder die Vorschau des eigenen Bildschirms. */
  klein: 'kamera' | 'bildschirm' | null;
}

/**
 * Was wo zu sehen ist. Teilt drüben jemand, ist sein Bildschirm groß und die
 * eigene Kamera (im Videoanruf) klein; teile ich, sehe ich klein, was ich
 * zeige. Im Sprachanruf bleibt der Avatar, bis jemand teilt.
 */
export function ansicht(e: AnsichtEingabe): Ansicht {
  if (!e.imGespraech) return { zeigeVideo: false, gross: null, klein: null };
  const zeigeVideo = e.video || e.fernTeilt || e.teile;
  if (!zeigeVideo) return { zeigeVideo, gross: null, klein: null };
  const gross = e.fernTeilt ? 'bildschirm' : e.video ? 'kamera' : null;
  const klein = e.teile ? 'bildschirm' : e.video ? 'kamera' : null;
  return { zeigeVideo, gross, klein };
}
