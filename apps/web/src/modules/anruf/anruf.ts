/**
 * 1:1-Anrufe per WebRTC – die Steuerung auf dem Gerät.
 *
 * Signalisierung über die vorhandene Echtzeit-Leitung (`anruf.*`); der Server
 * leitet nur zwischen den beiden Mitgliedern eines Direktchats weiter und
 * führt den Zustand (`apps/api/src/services/anrufe.rs`). Die SDPs holt das
 * Gegenüber über `GET /anrufe/{id}` (der Bus trägt keine grossen Ereignisse).
 *
 * Welche Zustände es gibt und was worauf folgt, steht rein in
 * `klingelZustand.ts`; hier hängen nur die Nebenwirkungen daran.
 */
import { create } from 'zustand';
import { uuidv7, type AnrufDto, type IceKonfigDto } from '@initiative/shared';
import { request } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';
import { annehmenAbholen, ruheMerken } from '../../lib/klingelEinstellung.js';
import { klingeltonAn, klingeltonAus } from './klingelton.js';
import {
  RUHE,
  istBelegt,
  qualitaet,
  uebergang,
  type AnrufZustand,
  type EndeGrund,
  type Ereignis,
} from './klingelZustand.js';
import {
  tonAnschliessen,
  tonBeenden,
  tonFreigeben as tonElementFreigeben,
  tonProblem,
  tonVorbereiten,
  type TonProblem,
} from './ton.js';
import {
  browserFilterSetzen,
  filterAbnehmen,
  gefiltert,
  istGefiltert,
  rauschfilterAn,
  rauschfilterMerken,
  rauschfilterVorladen,
  roheSpur,
  tonWunsch,
} from '../../lib/rauschfilter.js';
import { tr } from '../../lib/sprache.js';

export interface AnrufStore extends AnrufZustand {
  lokal: MediaStream | null;
  entfernt: MediaStream | null;
  stumm: boolean;
  kameraAus: boolean;
  frontKamera: boolean;
  /** Ausgabegerät für den Ton (nur wo `setSinkId` geht). */
  lautsprecher: boolean;
  qualitaet: 'gut' | 'mittel' | 'schlecht' | null;
  /** Die ICE-Verbindung wackelt („getrennt“, sucht neu). */
  wackelt: boolean;
  /** Mein geteilter Bildschirm (siehe `bildschirm.ts`), sonst `null`. */
  bildschirm: MediaStream | null;
  /** Das Gegenüber teilt gerade seinen Bildschirm (`anruf.bildschirm`). */
  fernTeilt: boolean;
  /** Warum das Teilen gerade nicht ging (kurz unter dem Status). */
  teilenHinweis: string | null;
  /** Zur Leiste verkleinert – die App darunter ist bedienbar. */
  klein: boolean;
  /** Der Browser hält den Ton zurück, bis jemand tippt. */
  tonGesperrt: boolean;
  /** Woran es liegt, wenn nichts zu hören ist (siehe `ton.ts`). */
  tonProblem: TonProblem;
  /** Lässt sich jemand dazuholen (Server mit Medienserver)? */
  konferenzMoeglich: boolean;
  /** Der Anruf zieht gerade in eine Konferenz um (`gruppenanruf/umzug.ts`). */
  umzug: boolean;
  /** Warum daraus nichts wurde – der Anruf läuft weiter. */
  umzugHinweis: string | null;
  /** Der Datenkanal zum Gegenüber steht (Untertitel, Protokoll). */
  datenBereit: boolean;
}

export const useAnruf = create<AnrufStore>(() => ({
  ...RUHE,
  lokal: null,
  entfernt: null,
  stumm: false,
  kameraAus: false,
  frontKamera: true,
  lautsprecher: false,
  qualitaet: null,
  wackelt: false,
  bildschirm: null,
  fernTeilt: false,
  teilenHinweis: null,
  klein: false,
  tonGesperrt: false,
  tonProblem: null,
  konferenzMoeglich: false,
  umzug: false,
  umzugHinweis: null,
  datenBereit: false,
}));

const api = {
  ice: () => request<IceKonfigDto>('GET', '/anrufe/ice'),
  anruf: (id: string) => request<AnrufDto>('GET', `/anrufe/${id}`),
};

let verbindung: RTCPeerConnection | null = null;
/** ICE-Kandidaten, die vor der Verbindung (oder der Gegenbeschreibung) kamen. */
let gepuffert: RTCIceCandidateInit[] = [];
/** Text zwischen den beiden Geräten – ohne Umweg über den Server. */
let datenkanal: RTCDataChannel | null = null;
let datenEmpfaenger: ((text: unknown) => void) | null = null;
let eigeneLeitung: string | null = null;
let statistik: number | null = null;
let zeitlimit: number | null = null;
let aufraeumen: number | null = null;

function zustand(): AnrufStore {
  return useAnruf.getState();
}

/** Ein Ereignis in die Maschine geben und die Folgen anstossen. */
function melden(ereignis: Ereignis): void {
  const vorher = zustand();
  const nachher = uebergang(vorher, ereignis);
  if (nachher === vorher) return;
  useAnruf.setState(nachher);
  folgen(vorher, nachher);
}

function folgen(vorher: AnrufZustand, nachher: AnrufZustand): void {
  if (vorher.phase === nachher.phase) return;
  // Klingeln: nur in den beiden Klingel-Phasen.
  if (nachher.phase === 'klingelt_ein') klingeltonAn('eingehend');
  else if (nachher.phase === 'klingelt_aus') klingeltonAn('ausgehend');
  else klingeltonAus();

  // Umgezogen: Die Konferenz sendet eigene Kopien der Spuren.
  if (nachher.phase === 'ruhe' && istBelegt(vorher)) abbauen();
  if (nachher.phase === 'vorbei') {
    abbauen();
    if (aufraeumen !== null) window.clearTimeout(aufraeumen);
    aufraeumen = window.setTimeout(() => melden({ typ: 'aufraeumen' }), 2500);
  }
  if (nachher.phase === 'verbunden') statistikStarten();
}

function abbauen(): void {
  if (zeitlimit !== null) window.clearTimeout(zeitlimit);
  zeitlimit = null;
  if (statistik !== null) window.clearInterval(statistik);
  statistik = null;
  gepuffert = [];
  try {
    verbindung?.close();
  } catch {
    /* schon zu */
  }
  verbindung = null;
  datenkanal = null;
  tonBeenden();
  zustand()
    .lokal?.getTracks()
    .forEach((spur) => spur.stop());
  zustand()
    .bildschirm?.getTracks()
    .forEach((spur) => spur.stop());
  useAnruf.setState({
    bildschirm: null,
    fernTeilt: false,
    teilenHinweis: null,
    lokal: null,
    entfernt: null,
    stumm: false,
    kameraAus: false,
    frontKamera: true,
    qualitaet: null,
    wackelt: false,
    tonGesperrt: false,
    tonProblem: null,
    umzug: false,
    umzugHinweis: null,
    datenBereit: false,
  });
}

/* ---------- Umzug in eine Konferenz ------------------------------------------ */

/**
 * Was der Umzug (`gruppenanruf/umzug.ts`) vom alten Anruf wissen muss. Ein
 * Haken statt eines Imports: Der Anruf zu zweit braucht den Medienserver nicht.
 */
interface UmzugHaken {
  /** Ich habe aufgelegt. */
  aufgelegt: () => void;
  /** Der alte Anruf ist vorbei. `true`: Die Konferenz übernimmt. */
  beendet: () => boolean;
}
let umzugHaken: UmzugHaken | null = null;

export function setzeUmzugHaken(haken: UmzugHaken | null): void {
  umzugHaken = haken;
}

export function umzugMelden(umzug: boolean, umzugHinweis: string | null): void {
  useAnruf.setState({ umzug, umzugHinweis });
}

/** Die Konferenz hat übernommen: die direkte Verbindung schliessen. */
export function umgezogen(anrufId: string): void {
  melden({ typ: 'umgezogen', anrufId });
}

/* ---------- Datenkanal -------------------------------------------------------- */

/**
 * Ein Kanal für Text in derselben, von Gerät zu Gerät verschlüsselten
 * Verbindung wie Bild und Ton (`mitschrift/`). Beide Seiten legen ihn mit
 * derselben Nummer an; hat das Gegenüber eine ältere Fassung, geht er nie auf.
 */
function datenkanalAnlegen(pc: RTCPeerConnection): void {
  let kanal: RTCDataChannel;
  try {
    kanal = pc.createDataChannel('mitschrift', { negotiated: true, id: 1 });
  } catch {
    return; // Der Anruf selbst braucht ihn nicht.
  }
  datenkanal = kanal;
  const gilt = () => datenkanal === kanal && verbindung === pc;
  kanal.onopen = () => {
    if (gilt()) useAnruf.setState({ datenBereit: true });
  };
  kanal.onclose = () => {
    if (gilt()) useAnruf.setState({ datenBereit: false });
  };
  kanal.onmessage = (ereignis) => {
    if (gilt()) datenEmpfaenger?.(ereignis.data);
  };
}

export function setzeDatenEmpfaenger(empfaenger: ((text: unknown) => void) | null): void {
  datenEmpfaenger = empfaenger;
}

/** `false`: ging nicht hinaus (kein Kanal). */
export function datenSenden(text: string): boolean {
  if (datenkanal?.readyState !== 'open') return false;
  try {
    datenkanal.send(text);
    return true;
  } catch {
    return false;
  }
}

/** In der Berührung (Anrufen/Annehmen): das Ton-Element freischalten. */
function tonStarten(): void {
  tonVorbereiten((tonGesperrt) => useAnruf.setState({ tonGesperrt }));
}

export function tonFreigeben(): void {
  tonElementFreigeben();
}

export function verkleinern(klein: boolean): void {
  useAnruf.setState({ klein });
}

function senden(ereignis: Parameters<typeof realtime.send>[0]): boolean {
  return realtime.send(ereignis);
}

async function medienHolen(video: boolean, vorne = true): Promise<MediaStream> {
  const filter = rauschfilterAn();
  if (filter) void rauschfilterVorladen().catch(() => {});
  const strom = await navigator.mediaDevices.getUserMedia({
    audio: tonWunsch(filter),
    video: video
      ? {
          facingMode: vorne ? 'user' : 'environment',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        }
      : false,
  });
  const roh = strom.getAudioTracks()[0];
  if (!filter || !roh) return strom;
  const spur = await gefiltert(roh);
  return spur === roh ? strom : new MediaStream([spur, ...strom.getVideoTracks()]);
}

let schaltetFilter = false;

/** Rauschfilter an/aus, mitten im Gespräch – ohne neu auszuhandeln. */
export async function rauschfilterSchalten(): Promise<void> {
  if (schaltetFilter) return;
  schaltetFilter = true;
  const an = !rauschfilterAn();
  rauschfilterMerken(an);
  try {
    const pc = verbindung;
    const alt = zustand().lokal?.getAudioTracks()[0];
    if (!pc || !alt || istGefiltert(alt) === an) return;
    const roh = roheSpur(alt);
    // Der Filter hört das Mikrofon nur, wenn es nicht selbst stumm ist.
    const war = roh.enabled;
    roh.enabled = true;
    await browserFilterSetzen(roh, !an);
    const neu = an ? await gefiltert(roh) : roh;
    neu.enabled = !zustand().stumm;
    const lokal = zustand().lokal;
    if (neu === alt) return;
    if (verbindung !== pc || !lokal?.getAudioTracks().includes(alt)) {
      if (neu !== roh) neu.stop();
      else roh.enabled = war;
      return;
    }
    await pc
      .getSenders()
      .find((s) => s.track === alt)
      ?.replaceTrack(neu);
    useAnruf.setState({ lokal: new MediaStream([neu, ...lokal.getVideoTracks()]) });
    if (!an) filterAbnehmen(alt);
  } finally {
    schaltetFilter = false;
  }
}

/** Läuft dieser Anruf noch (nicht aufgelegt, nicht von einem neuen abgelöst)? */
function nochAktuell(anrufId: string): boolean {
  const jetzt = zustand();
  return jetzt.anrufId === anrufId && istBelegt(jetzt);
}

/**
 * Eine Verbindung, deren Anruf inzwischen vorbei ist, schliessen – sie darf
 * weder als `verbindung` stehen bleiben noch noch etwas senden.
 */
function verwerfen(pc: RTCPeerConnection): void {
  try {
    pc.close();
  } catch {
    /* schon zu */
  }
  if (verbindung === pc) verbindung = null;
}

class AnrufVorbei extends Error {}

async function verbindungBauen(anrufId: string): Promise<RTCPeerConnection> {
  let iceServers: RTCIceServer[] = [];
  try {
    const konfig = await api.ice();
    iceServers = konfig.iceServers as RTCIceServer[];
    useAnruf.setState({ konferenzMoeglich: konfig.konferenz === true });
  } catch {
    // Ohne ICE-Server geht es noch im selben Netz.
  }
  // Während der ICE-Abfrage aufgelegt: keine Verbindung mehr bauen – sie
  // bliebe sonst hinter dem abgebauten Anruf als `verbindung` hängen.
  if (!nochAktuell(anrufId)) throw new AnrufVorbei();
  const pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (ereignis) => {
    if (!ereignis.candidate) return;
    senden({ type: 'anruf.ice', payload: { anrufId, candidate: ereignis.candidate.toJSON() } });
  };
  pc.ontrack = (ereignis) => {
    // Alle Spuren von drüben in EINEM Strom sammeln: Die (anfangs leere)
    // Video-Leitung des Sprachanrufs gehört zu keinem Strom und würde den Ton
    // sonst verdrängen.
    const bisher = zustand().entfernt?.getTracks() ?? [];
    const spuren = [...bisher.filter((s) => s.id !== ereignis.track.id), ereignis.track];
    useAnruf.setState({ entfernt: new MediaStream(spuren) });
    tonAnschliessen(spuren);
  };
  pc.onconnectionstatechange = () => {
    const lage = pc.connectionState;
    if (lage === 'connected') {
      useAnruf.setState({ wackelt: false });
      melden({ typ: 'verbunden', anrufId, jetzt: Date.now() });
    } else if (lage === 'disconnected') {
      useAnruf.setState({ wackelt: true });
    } else if (lage === 'failed') {
      // Während des Umzugs: Das Gegenüber ist wohl schon drüben.
      if (zustand().umzug && umzugHaken?.beendet()) return;
      senden({ type: 'anruf.ende', payload: { anrufId } });
      melden({ typ: 'ende', anrufId, grund: 'getrennt' });
    }
  };
  verbindung = pc;
  datenkanalAnlegen(pc);
  return pc;
}

async function gepuffertAnwenden(): Promise<void> {
  const pc = verbindung;
  if (!pc || !pc.remoteDescription) return;
  const liste = gepuffert;
  gepuffert = [];
  for (const kandidat of liste) {
    try {
      await pc.addIceCandidate(kandidat);
    } catch {
      /* ein unbrauchbarer Kandidat hält die anderen nicht auf */
    }
  }
}

function statistikStarten(): void {
  if (statistik !== null) window.clearInterval(statistik);
  let vorher: { verloren: number; empfangen: number } | null = null;
  statistik = window.setInterval(async () => {
    const pc = verbindung;
    if (!pc) return;
    try {
      const bericht = await pc.getStats();
      let rtt: number | null = null;
      let verloren = 0;
      let empfangen = 0;
      const ton = {
        pakete: null as number | null,
        energie: null as number | null,
        eigene: null as number | null,
      };
      const zahl = (wert: unknown) => (typeof wert === 'number' ? wert : null);
      bericht.forEach((eintrag: RTCStats & Record<string, unknown>) => {
        if (eintrag.type === 'candidate-pair' && eintrag.state === 'succeeded') {
          const wert = eintrag.currentRoundTripTime;
          if (typeof wert === 'number') rtt = wert * 1000;
        }
        if (eintrag.type === 'inbound-rtp') {
          verloren += Number(eintrag.packetsLost ?? 0);
          empfangen += Number(eintrag.packetsReceived ?? 0);
          if (eintrag.kind === 'audio') {
            ton.pakete = zahl(eintrag.packetsReceived);
            ton.energie = zahl(eintrag.totalAudioEnergy);
          }
        }
        if (eintrag.type === 'media-source' && eintrag.kind === 'audio')
          ton.eigene = zahl(eintrag.totalAudioEnergy);
      });
      let anteil: number | null = null;
      if (vorher) {
        const v = verloren - vorher.verloren;
        const e = empfangen - vorher.empfangen;
        anteil = v + e > 0 ? Math.max(0, v) / (v + e) : 0;
      }
      vorher = { verloren, empfangen };
      const { verbundenSeit, stumm } = zustand();
      useAnruf.setState({
        qualitaet: qualitaet(rtt, anteil),
        tonProblem: tonProblem(ton, verbundenSeit ? (Date.now() - verbundenSeit) / 1000 : 0, stumm),
      });
    } catch {
      /* Statistik ist ein Zusatz */
    }
  }, 2000);
}

/** Jemanden im Direktchat anrufen. */
export async function anrufen(
  conversationId: string,
  gegenueber: string,
  video: boolean,
): Promise<void> {
  if (istBelegt(zustand())) return;
  const anrufId = uuidv7();
  melden({ typ: 'anrufen', anrufId, conversationId, gegenueber, video });
  useAnruf.setState({ klein: false });
  tonStarten();
  try {
    const lokal = await medienHolen(video);
    // Auch „vorbei“ zählt: Wer auflegt, während die Kamera-Freigabe offen ist,
    // hat dieselbe Kennung – das Mikrofon bliebe sonst an.
    if (!nochAktuell(anrufId)) {
      lokal.getTracks().forEach((spur) => spur.stop());
      return;
    }
    useAnruf.setState({ lokal });
    const pc = await verbindungBauen(anrufId);
    lokal.getTracks().forEach((spur) => pc.addTrack(spur, lokal));
    // Auch im Sprachanruf eine (leere) Video-Leitung: Darüber geht später der
    // geteilte Bildschirm, ohne neu auszuhandeln.
    if (!video) pc.addTransceiver?.('video', { direction: 'sendrecv', streams: [lokal] });
    const angebot = await pc.createOffer();
    await pc.setLocalDescription(angebot);
    // Inzwischen aufgelegt: das Angebot NICHT mehr schicken – drüben würde es
    // sonst für einen Anruf klingeln, den es hier nicht mehr gibt.
    if (!nochAktuell(anrufId)) {
      verwerfen(pc);
      return;
    }
    const ok = senden({
      type: 'anruf.angebot',
      payload: { anrufId, conversationId, video, sdp: angebot.sdp ?? '' },
    });
    if (!ok) {
      melden({ typ: 'ende', anrufId, grund: 'fehler', hinweis: tr('Keine Verbindung zum Server') });
      return;
    }
    melden({ typ: 'gesendet', anrufId });
    // Rückfall, falls das Ende vom Server nicht ankommt.
    zeitlimit = window.setTimeout(() => {
      if (zustand().anrufId === anrufId && zustand().phase === 'klingelt_aus') {
        senden({ type: 'anruf.ende', payload: { anrufId } });
        melden({ typ: 'ende', anrufId, grund: 'zeitlimit' });
      }
    }, 50_000);
  } catch (fehler) {
    if (fehler instanceof AnrufVorbei) return;
    const name = fehler instanceof Error ? fehler.name : '';
    melden({
      typ: 'ende',
      anrufId,
      grund: 'fehler',
      hinweis:
        name === 'NotAllowedError'
          ? tr('Mikrofon/Kamera nicht erlaubt')
          : tr('Mikrofon oder Kamera nicht verfügbar'),
    });
  }
}

/** Den klingelnden Anruf annehmen. */
export async function annehmen(): Promise<void> {
  const jetzt = zustand();
  if (jetzt.phase !== 'klingelt_ein' || !jetzt.anrufId) return;
  const anrufId = jetzt.anrufId;
  melden({ typ: 'annehmen', anrufId });
  tonStarten();
  try {
    // `allSettled`, nicht `all`: Scheitert die Abfrage, kommt das Mikrofon
    // trotzdem noch – und bliebe ohne Besitzer an.
    const [datenErgebnis, lokalErgebnis] = await Promise.allSettled([
      api.anruf(anrufId),
      medienHolen(jetzt.video),
    ]);
    if (datenErgebnis.status === 'rejected') {
      if (lokalErgebnis.status === 'fulfilled')
        lokalErgebnis.value.getTracks().forEach((spur) => spur.stop());
      throw datenErgebnis.reason;
    }
    if (lokalErgebnis.status === 'rejected') throw lokalErgebnis.reason;
    const daten = datenErgebnis.value;
    const lokal = lokalErgebnis.value;
    if (zustand().anrufId !== anrufId || zustand().phase !== 'verbindet') {
      lokal.getTracks().forEach((spur) => spur.stop());
      return;
    }
    if (!daten.angebotSdp || daten.status !== 'klingelt') {
      lokal.getTracks().forEach((spur) => spur.stop());
      melden({ typ: 'ende', anrufId, grund: 'abgebrochen' });
      return;
    }
    useAnruf.setState({ lokal });
    const pc = await verbindungBauen(anrufId);
    await pc.setRemoteDescription({ type: 'offer', sdp: daten.angebotSdp });
    lokal.getTracks().forEach((spur) => pc.addTrack(spur, lokal));
    // Die leere Video-Leitung des Sprachanrufs in beide Richtungen öffnen,
    // damit auch von hier ein Bildschirm geteilt werden kann.
    for (const leitung of pc.getTransceivers?.() ?? []) {
      if (leitung.receiver.track?.kind !== 'video' || leitung.sender.track) continue;
      leitung.direction = 'sendrecv';
      leitung.sender.setStreams?.(lokal);
    }
    const antwort = await pc.createAnswer();
    await pc.setLocalDescription(antwort);
    await gepuffertAnwenden();
    if (!nochAktuell(anrufId)) {
      verwerfen(pc);
      return;
    }
    senden({ type: 'anruf.antwort', payload: { anrufId, sdp: antwort.sdp ?? '' } });
  } catch (fehler) {
    if (fehler instanceof AnrufVorbei) return;
    senden({ type: 'anruf.ende', payload: { anrufId } });
    const name = fehler instanceof Error ? fehler.name : '';
    melden({
      typ: 'ende',
      anrufId,
      grund: 'fehler',
      hinweis: name === 'NotAllowedError' ? tr('Mikrofon/Kamera nicht erlaubt') : undefined,
    });
  }
}

export function ablehnen(): void {
  const { anrufId, phase } = zustand();
  if (!anrufId || phase !== 'klingelt_ein') return;
  void ruheMerken(anrufId);
  senden({ type: 'anruf.abgelehnt', payload: { anrufId } });
  melden({ typ: 'ende', anrufId, grund: 'abgelehnt' });
}

export function auflegen(): void {
  const { anrufId, phase, richtung } = zustand();
  if (!anrufId || !istBelegt(zustand())) return;
  if (zustand().umzug) umzugHaken?.aufgelegt();
  senden({ type: 'anruf.ende', payload: { anrufId } });
  const grund: EndeGrund =
    phase === 'verbunden' || phase === 'verbindet'
      ? 'aufgelegt'
      : richtung === 'aus'
        ? 'abgebrochen'
        : 'abgelehnt';
  melden({ typ: 'ende', anrufId, grund });
}

export function stummSchalten(): void {
  const stumm = !zustand().stumm;
  zustand()
    .lokal?.getAudioTracks()
    .forEach((spur) => (spur.enabled = !stumm));
  useAnruf.setState({ stumm });
}

export function kameraSchalten(): void {
  const kameraAus = !zustand().kameraAus;
  zustand()
    .lokal?.getVideoTracks()
    .forEach((spur) => (spur.enabled = !kameraAus));
  useAnruf.setState({ kameraAus });
}

/** Vorne/hinten: neue Videospur holen und in der Verbindung austauschen. */
export async function kameraWechseln(): Promise<void> {
  const { lokal, frontKamera } = zustand();
  const pc = verbindung;
  if (!lokal || !pc) return;
  try {
    const neu = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: frontKamera ? 'environment' : 'user' },
    });
    const spur = neu.getVideoTracks()[0];
    if (!spur) return;
    const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
    // Während geteilt wird, läuft über die Leitung der Bildschirm – die neue
    // Kamera kommt erst beim Beenden wieder hinein.
    if (!zustand().bildschirm) await sender?.replaceTrack(spur);
    lokal.getVideoTracks().forEach((alt) => {
      alt.stop();
      lokal.removeTrack(alt);
    });
    lokal.addTrack(spur);
    spur.enabled = !zustand().kameraAus;
    useAnruf.setState({ frontKamera: !frontKamera, lokal: new MediaStream(lokal.getTracks()) });
  } catch {
    /* Eine zweite Kamera gibt es nicht überall. */
  }
}

/** Die Video-Leitung der Verbindung (im Sprachanruf anfangs ohne Spur). */
function videoSender(pc: RTCPeerConnection): RTCRtpSender | null {
  const leitung = (pc.getTransceivers?.() ?? []).find(
    (t) =>
      (t.sender.track?.kind === 'video' || t.receiver.track?.kind === 'video') &&
      (t.direction === 'sendrecv' || t.direction === 'sendonly'),
  );
  return leitung?.sender ?? pc.getSenders().find((s) => s.track?.kind === 'video') ?? null;
}

/**
 * Den eigenen Bildschirm teilen: `getDisplayMedia` (der Browser fragt, was
 * geteilt wird) und die Spur in die Video-Leitung setzen. Endet von selbst,
 * wenn man im Browser auf „Freigabe beenden“ drückt.
 */
export async function bildschirmTeilen(): Promise<void> {
  const { anrufId, phase, bildschirm } = zustand();
  const pc = verbindung;
  if (!anrufId || phase !== 'verbunden' || !pc || bildschirm) return;
  const sender = videoSender(pc);
  if (!sender) {
    useAnruf.setState({
      teilenHinweis: tr('Das Gegenüber nutzt eine ältere Version – Teilen geht hier nicht.'),
    });
    return;
  }
  let strom: MediaStream;
  try {
    strom = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch {
    return; // abgebrochen oder nicht erlaubt – der Anruf läuft weiter
  }
  const spur = strom.getVideoTracks()[0];
  if (!spur || !nochAktuell(anrufId) || verbindung !== pc || zustand().bildschirm) {
    strom.getTracks().forEach((s) => s.stop());
    return;
  }
  spur.contentHint = 'detail';
  try {
    await sender.replaceTrack(spur);
  } catch {
    strom.getTracks().forEach((s) => s.stop());
    return;
  }
  spur.addEventListener('ended', () => {
    if (zustand().bildschirm === strom) void bildschirmBeenden();
  });
  useAnruf.setState({ bildschirm: strom, teilenHinweis: null });
  senden({ type: 'anruf.bildschirm', payload: { anrufId, an: true } });
}

/** Teilen beenden: wieder die Kamera (Videoanruf) bzw. nichts (Sprachanruf). */
export async function bildschirmBeenden(): Promise<void> {
  const { anrufId, bildschirm, lokal } = zustand();
  if (!bildschirm) return;
  useAnruf.setState({ bildschirm: null });
  const pc = verbindung;
  if (pc) {
    const sender = videoSender(pc);
    try {
      await sender?.replaceTrack(lokal?.getVideoTracks()[0] ?? null);
    } catch {
      /* Verbindung schon zu */
    }
  }
  bildschirm.getTracks().forEach((s) => s.stop());
  if (anrufId && istBelegt(zustand()))
    senden({ type: 'anruf.bildschirm', payload: { anrufId, an: false } });
}

/** Kann dieser Browser das Ausgabegerät wählen? */
export function lautsprecherWaehlbar(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}

export function lautsprecherUmschalten(): void {
  useAnruf.setState({ lautsprecher: !zustand().lautsprecher });
}

/* ---------- Echtzeit ------------------------------------------------------ */

async function angebotErhalten(p: {
  anrufId: string;
  conversationId: string;
  von: string;
  video: boolean;
}): Promise<void> {
  if (!istBelegt(zustand())) useAnruf.setState({ klein: false });
  melden({ typ: 'angebot', ...p });
}

/** Wurde schon in der Mitteilung auf „Annehmen“ getippt? */
async function ausMitteilung(anrufId: string): Promise<void> {
  if ((await annehmenAbholen()) === anrufId) await annehmen();
}

/** Ein Anruf, der klingelte, bevor die App offen war (aus der Mitteilung). */
export async function nachholen(anrufId: string): Promise<void> {
  if (istBelegt(zustand())) {
    // Die App lief im Hintergrund und klingelt schon; „Annehmen“ kommt aus
    // der Mitteilung.
    const { phase } = zustand();
    if (zustand().anrufId === anrufId && phase === 'klingelt_ein') await ausMitteilung(anrufId);
    return;
  }
  try {
    const daten = await api.anruf(anrufId);
    if (daten.status !== 'klingelt' || !daten.anruferId) return;
    await angebotErhalten({
      anrufId,
      conversationId: daten.conversationId,
      von: daten.anruferId,
      video: daten.video,
    });
    await ausMitteilung(anrufId);
  } catch {
    /* vorbei oder nicht meiner */
  }
}

export function verdrahten(): () => void {
  const aus = [
    realtime.on('hello', (p) => {
      eigeneLeitung = p.connectionId;
    }),
    realtime.on('anruf.angebot', (p) => void angebotErhalten(p)),
    realtime.on('anruf.antwort', async (p) => {
      const pc = verbindung;
      if (!pc || zustand().anrufId !== p.anrufId) return;
      try {
        const daten = await api.anruf(p.anrufId);
        if (!daten.antwortSdp) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: daten.antwortSdp });
        if (zeitlimit !== null) window.clearTimeout(zeitlimit);
        zeitlimit = null;
        melden({ typ: 'antwort', anrufId: p.anrufId });
        await gepuffertAnwenden();
      } catch {
        senden({ type: 'anruf.ende', payload: { anrufId: p.anrufId } });
        melden({ typ: 'ende', anrufId: p.anrufId, grund: 'fehler' });
      }
    }),
    realtime.on('anruf.angenommen', (p) => {
      if (p.verbindung === eigeneLeitung) return;
      melden({ typ: 'angenommen_anderswo', anrufId: p.anrufId });
    }),
    realtime.on('anruf.ice', async (p) => {
      if (zustand().anrufId !== p.anrufId) return;
      const pc = verbindung;
      if (!pc || !pc.remoteDescription) {
        gepuffert.push(p.candidate as RTCIceCandidateInit);
        return;
      }
      try {
        await pc.addIceCandidate(p.candidate as RTCIceCandidateInit);
      } catch {
        /* siehe gepuffertAnwenden */
      }
    }),
    realtime.on('anruf.bildschirm', (p) => {
      if (zustand().anrufId !== p.anrufId || !istBelegt(zustand())) return;
      useAnruf.setState({ fernTeilt: p.an });
    }),
    realtime.on('anruf.ende', (p) => {
      if (zustand().anrufId === p.anrufId && zustand().umzug && umzugHaken?.beendet()) return;
      melden({
        typ: 'ende',
        anrufId: p.anrufId,
        grund: p.grund === 'konferenz' ? 'aufgelegt' : p.grund,
      });
    }),
    realtime.on('anruf.abgelehnt', (p) => {
      melden({ typ: 'ende', anrufId: p.anrufId, grund: 'abgelehnt' });
    }),
    realtime.on('anruf.besetzt', (p) => {
      melden({ typ: 'ende', anrufId: p.anrufId, grund: 'besetzt' });
    }),
    realtime.on('anruf.fehler', (p) => {
      if (p.anrufId && p.anrufId !== zustand().anrufId) return;
      melden({ typ: 'ende', anrufId: p.anrufId, grund: 'fehler', hinweis: p.text });
    }),
  ];
  // Wer die Seite schliesst, legt auf – sonst klingelt es drüben weiter.
  // Ein Anruf, der hier nur klingelt, ist damit nicht abgelehnt: Die Seite lädt
  // vielleicht neu (Mitteilung, Klingel-App), und andere Geräte klingeln noch.
  const weg = () => {
    if (istBelegt(zustand()) && zustand().phase !== 'klingelt_ein') auflegen();
  };
  window.addEventListener('pagehide', weg);
  return () => {
    aus.forEach((abmelden) => abmelden());
    window.removeEventListener('pagehide', weg);
    if (istBelegt(zustand())) auflegen();
  };
}
