/**
 * Gruppenanrufe – die Steuerung auf dem Gerät (LiveKit).
 *
 * Ablauf beim Beitreten:
 *   1. Ist der Chat verschlüsselt: Kann der Browser verschlüsselte Medien?
 *      Nein → klarer Hinweis, KEIN unverschlüsselter Rückfall.
 *   2. Zugang vom Server holen (`POST /conversations/{id}/gruppenanruf`) –
 *      startet den Anruf, wenn noch keiner läuft.
 *   3. Verschlüsselt: Medienschlüssel aus dem Epochenschlüssel ableiten
 *      (`schluessel.ts`) und LiveKits E2EE einschalten.
 *   4. Verbinden, Mikrofon (und Kamera) senden, alle 15 s ein Lebenszeichen.
 *
 * Bricht das Netz ab, verbindet LiveKit von selbst neu (zuerst nur die
 * Medienwege, dann die ganze Sitzung) – der Anruf bleibt dabei stehen, die
 * Oberfläche zeigt „Verbindung wird gesucht …“.
 */
import { create } from 'zustand';
import type { GruppenanrufBeitrittDto, GruppenanrufDto } from '@initiative/shared';
import {
  AudioPresets,
  ConnectionState,
  DisconnectReason,
  ExternalE2EEKeyProvider,
  KeyProviderEvent,
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  VideoPreset,
  isE2EESupported,
  supportsAV1,
  supportsVP9,
  type E2EEOptions,
  type Participant,
  type RemoteTrack,
  type TrackPublishDefaults,
} from 'livekit-client';
import { ApiError } from '../../lib/api.js';
import { realtime } from '../../lib/realtime.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { gruppenanrufApi } from './api.js';
import {
  HINWEIS_E2EE_FEHLT,
  HINWEIS_KEIN_WEBRTC,
  aufnahme,
  codecWahl,
  endeGrund,
  istMobil,
  istSafari,
  verbindungsgute,
  type Verbindungsgute,
} from './logik.js';
import { eigenenSchluesselHolen } from './einladen.js';
import { datenSchluessel, entsiegeln, medienSchluessel, versiegeln } from './schluessel.js';
import {
  rauschfilterAn,
  rauschfilterMerken,
  rauschProzessor,
  tonWunsch,
} from '../../lib/rauschfilter.js';
import { tr } from '../../lib/sprache.js';

export type Phase = 'ruhe' | 'verbindet' | 'verbunden' | 'sucht' | 'vorbei';

/** Eine Kachel: eine Person mit Kamera – oder ein geteilter Bildschirm. */
export interface Kachel {
  schluessel: string;
  userId: string;
  name: string;
  lokal: boolean;
  bildschirm: boolean;
  /** Videospur, wenn sie läuft (nicht stumm, abonniert). */
  spur: Track | null;
  stumm: boolean;
  /** Sid der Mikrofonspur – für „Stummschalten“ durch einen Admin. */
  mikroSid: string | null;
  spricht: boolean;
  zuletztGesprochen: number;
  gute: Verbindungsgute;
}

export interface GruppenanrufStore {
  phase: Phase;
  conversationId: string | null;
  anrufId: string | null;
  video: boolean;
  verschluesselt: boolean;
  begonnenAt: string | null;
  /** Der Stand vom Server: wer dabei ist, bei wem es klingelt. */
  anruf: GruppenanrufDto | null;
  /** Dazugeholt, ohne im Chat zu sein. */
  gast: boolean;
  /**
   * Der Anruf zu zweit zieht gerade um: Der Raum wird schon aufgebaut, zu sehen
   * und zu hören ist noch der alte Anruf (`umzug.ts`).
   */
  hintergrund: boolean;
  /** Hinweis oder Fehler (unter dem Status bzw. nach dem Ende). */
  hinweis: string | null;
  kacheln: Kachel[];
  stumm: boolean;
  kameraAus: boolean;
  frontKamera: boolean;
  teile: boolean;
  /** Der Browser hält den Ton zurück, bis jemand tippt (iOS, Autoplay). */
  tonGesperrt: boolean;
  /** Die Überlagerung ist zur Leiste verkleinert (Chat lesen). */
  klein: boolean;
  /** Laufende Anrufe je Chat (Echtzeit) – für Knopf, Karte und Banner. */
  laufend: Record<string, GruppenanrufDto | null>;
  /** Ob der Server einen Medienserver hat (`null`: noch nicht gefragt). */
  eingerichtet: boolean | null;
  einrichtungsHinweis: string | null;
  /** Banner „Gruppenanruf läuft – beitreten“ weggeklickt (je Anruf). */
  bannerWeg: Record<string, true>;
}

const RUHE = {
  phase: 'ruhe' as Phase,
  conversationId: null,
  anrufId: null,
  video: false,
  verschluesselt: false,
  begonnenAt: null,
  anruf: null as GruppenanrufDto | null,
  gast: false,
  hintergrund: false,
  kacheln: [] as Kachel[],
  stumm: false,
  kameraAus: false,
  frontKamera: true,
  teile: false,
  tonGesperrt: false,
  klein: false,
};

export const useGruppenanruf = create<GruppenanrufStore>(() => ({
  ...RUHE,
  hinweis: null,
  laufend: {},
  eingerichtet: null,
  einrichtungsHinweis: null,
  bannerWeg: {},
}));

const set = useGruppenanruf.setState;
const get = useGruppenanruf.getState;

let raum: Room | null = null;
let puls: number | null = null;
/** Zählt mit jedem Beitreten und Auflegen – ein überholtes hört daran auf. */
let lauf = 0;
let tonBehaelter: HTMLDivElement | null = null;
let schliessen: number | null = null;
let schluesselgeber: Schluesselgeber | null = null;
/** Welcher Medienschlüssel gilt: der des Chats oder ein eigener des Anrufs. */
let eigenerAktiv = false;

/** Platz im Schlüsselring: der aus dem Chat abgeleitete bzw. der eigene. */
const PLATZ_CHAT = 0;
const PLATZ_EIGEN = 1;
/** So lange behalten alle den alten Schlüssel, bis jeder den neuen hat. */
const WECHSEL_MS = 2_000;
let schluesselNachreichen: (() => Promise<void>) | null = null;

/**
 * Ein gemeinsamer Schlüssel für alle, mit zwei Plätzen: Kommen Gäste in einen
 * laufenden Anruf, wechselt er vom Chat-Schlüssel auf den eigenen. Jeder
 * Rahmen nennt seinen Platz – wer schon beide hat, hört ohne Lücke weiter.
 */
class Schluesselgeber extends ExternalE2EEKeyProvider {
  /**
   * Dieselben Plätze für Text (`datenSenden`): LiveKit verschlüsselt mit
   * `e2ee` nur Bild und Ton und sagt beim Empfang nicht, ob ein Datenpaket
   * verschlüsselt war – darum versiegeln wir es selbst (`schluessel.ts`).
   */
  readonly daten = new Map<number, CryptoKey>();
  datenPlatz: number | null = null;

  private async material(roh: ArrayBuffer): Promise<CryptoKey> {
    return crypto.subtle.importKey('raw', roh, 'HKDF', false, ['deriveBits', 'deriveKey']);
  }

  async setzen(roh: ArrayBuffer, platz: number): Promise<void> {
    this.daten.set(platz, await datenSchluessel(roh));
    this.datenPlatz = platz;
    this.onSetEncryptionKey(await this.material(roh), undefined, platz);
  }

  /** Zum Entschlüsseln bereitlegen, noch nicht damit senden. */
  async bereitlegen(roh: ArrayBuffer, platz: number): Promise<void> {
    this.daten.set(platz, await datenSchluessel(roh));
    this.emit(KeyProviderEvent.SetKey, { key: await this.material(roh), keyIndex: platz }, false);
  }
}

/* ---------- Stand je Chat ---------------------------------------------------- */

export async function standLaden(conversationId: string): Promise<void> {
  try {
    const stand = await gruppenanrufApi.stand(conversationId);
    set((s) => ({
      eingerichtet: stand.eingerichtet,
      einrichtungsHinweis: stand.hinweis,
      laufend: { ...s.laufend, [conversationId]: stand.anruf },
    }));
  } catch {
    /* offline – der Knopf bleibt, beim Tippen kommt die Antwort */
  }
}

export function bannerWegklicken(anrufId: string): void {
  set((s) => ({ bannerWeg: { ...s.bannerWeg, [anrufId]: true } }));
}

export function kannAnrufen(): boolean {
  return typeof RTCPeerConnection !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

/* ---------- Beitreten -------------------------------------------------------- */

function umgebung() {
  const ua = navigator.userAgent;
  const punkte = navigator.maxTouchPoints ?? 0;
  const mobilHinweis = (navigator as Navigator & { userAgentData?: { mobile?: boolean } })
    .userAgentData?.mobile;
  return {
    mobil: istMobil(ua, punkte, mobilHinweis),
    safari: istSafari(ua, punkte),
    kerne: navigator.hardwareConcurrency ?? 4,
  };
}

/** Der verschlüsselte Chat: aktuelle Epoche (zum Starten). `null`: nicht verschlüsselt. */
async function aktuelleEpoche(conversationId: string): Promise<number | null> {
  const e2e = await import('../../lib/e2e/chats.js');
  const stand = e2e.standImSpeicher(conversationId) ?? (await e2e.standLaden(conversationId));
  if (!stand.an) return null;
  const bereit = await e2e.fuerSenden(conversationId);
  return bereit?.epoche ?? null;
}

async function epochenRoh(conversationId: string, epoche: number): Promise<Uint8Array | null> {
  const e2e = await import('../../lib/e2e/chats.js');
  const schluessel = await e2e.schluesselFuer(conversationId, epoche);
  return schluessel?.roh ?? null;
}

async function istVerschluesselt(conversationId: string): Promise<boolean> {
  const e2e = await import('../../lib/e2e/chats.js');
  const stand =
    e2e.standImSpeicher(conversationId) ??
    (await e2e.standLaden(conversationId).catch(() => undefined));
  return Boolean(stand?.an);
}

function fehlerText(fehler: unknown): string {
  if (fehler instanceof ApiError) return fehler.message;
  if (fehler instanceof DOMException && fehler.name === 'NotAllowedError') {
    return tr(
      'Kein Zugriff auf Mikrofon oder Kamera – bitte in den Einstellungen des Browsers erlauben.',
    );
  }
  if (fehler instanceof Error && fehler.message) return fehler.message;
  return tr('Der Anruf ließ sich nicht aufbauen.');
}

type Zugang = GruppenanrufBeitrittDto & { gast?: boolean };

/** Was beim Umzug aus dem Anruf zu zweit mitkommt. */
export interface Mitgebracht {
  /** Eigene Kopien der laufenden Spuren (sie gehören danach dem Raum). */
  mikrofon: MediaStreamTrack | null;
  kamera: MediaStreamTrack | null;
  bildschirm: MediaStreamTrack | null;
  frontKamera: boolean;
  klein: boolean;
}

/**
 * Starten oder beitreten. `video`: mit Kamera (sonst nur Ton – die Kamera
 * lässt sich später zuschalten).
 */
export async function beitreten(conversationId: string, video: boolean): Promise<void> {
  if (get().eingerichtet === false) {
    toast(get().einrichtungsHinweis ?? tr('Gruppenanrufe sind noch nicht eingerichtet.'), 'info');
    return;
  }
  await verbinden({ conversationId, video }, async () => {
    const verschluesselt = await istVerschluesselt(conversationId);
    if (verschluesselt && !isE2EESupported()) throw new Error(HINWEIS_E2EE_FEHLT);
    const startEpoche = verschluesselt ? await aktuelleEpoche(conversationId) : null;
    return gruppenanrufApi.beitreten(conversationId, video, startEpoche);
  });
}

/** Abheben, wenn es klingelt – als Mitglied oder als Gast. */
export async function abheben(klingelnd: {
  anrufId: string;
  conversationId: string | null;
  video: boolean;
  verschluesselt: boolean;
}): Promise<void> {
  await verbinden(
    { conversationId: klingelnd.conversationId, video: klingelnd.video },
    async () => {
      if (klingelnd.verschluesselt && !isE2EESupported()) {
        // Sonst klingelte es weiter, obwohl hier niemand abheben kann.
        void gruppenanrufApi.ablehnen(klingelnd.anrufId).catch(() => {});
        throw new Error(HINWEIS_E2EE_FEHLT);
      }
      return gruppenanrufApi.annehmen(klingelnd.anrufId);
    },
  );
}

/**
 * Den Raum einer Konferenz aufbauen, während der Anruf zu zweit weiterläuft.
 * `true`: verbunden, alles gesendet. Sichtbar wird es erst mit
 * [`inDenVordergrund`].
 */
export async function imHintergrundVerbinden(
  anrufId: string,
  conversationId: string,
  video: boolean,
  mit: Mitgebracht,
): Promise<{ ok: true } | { ok: false; grund: string }> {
  let grund = tr('Der Anruf ließ sich nicht aufbauen.');
  let vorbeiGewesen = false;
  const ok = await verbinden(
    { conversationId, video, mit },
    () =>
      gruppenanrufApi.annehmen(anrufId).catch((fehler: unknown) => {
        // Schon vorbei: Wer dazusollte, hat sofort abgelehnt.
        vorbeiGewesen = fehler instanceof ApiError && fehler.status === 410;
        throw fehler;
      }),
    (text) => {
      grund = vorbeiGewesen ? '' : text;
    },
  );
  return ok ? { ok } : { ok: false, grund };
}

/** Ist diese Person schon im Raum? */
export function istImRaum(userId: string): boolean {
  return raum?.remoteParticipants.has(userId) ?? false;
}

/** Der Umzug ist fertig: ab jetzt sieht und hört man die Konferenz. */
export function inDenVordergrund(): void {
  if (!get().hintergrund) return;
  set({ hintergrund: false });
  for (const person of raum?.remoteParticipants.values() ?? []) {
    for (const veroeffentlicht of person.audioTrackPublications.values()) {
      if (veroeffentlicht.track) tonAnhaengen(veroeffentlicht.track as RemoteTrack);
    }
  }
  set({ tonGesperrt: !(raum?.canPlaybackAudio ?? true) });
  auffrischen();
}

/** Umzug abgebrochen: den Raum verlassen, ohne dass man etwas davon sieht. */
export async function hintergrundVerlassen(): Promise<void> {
  if (!get().hintergrund) return;
  await auflegen();
}

/** Während des Umzugs stumm (oder Kamera aus) geschaltet: gilt auch im Raum. */
export async function angleichen(stumm: boolean, kameraAus: boolean): Promise<void> {
  const ich = raum?.localParticipant;
  if (!ich) return;
  const mikro = ich.getTrackPublication(Track.Source.Microphone);
  const kamera = ich.getTrackPublication(Track.Source.Camera);
  // Nur Vorhandenes schalten: Neue Spuren holt erst, wer im Raum einschaltet.
  if (mikro?.track) await (stumm ? mikro.mute() : mikro.unmute());
  if (kamera?.track) await (kameraAus ? kamera.mute() : kamera.unmute());
  auffrischen();
}

/** Der Medienschlüssel für diesen Anruf, samt Platz im Schlüsselring. */
async function schluesselFuerAnruf(
  anruf: GruppenanrufDto,
): Promise<{ roh: ArrayBuffer; platz: number } | null> {
  if (anruf.eigenerSchluessel) {
    const roh = await eigenenSchluesselHolen(anruf.id);
    return { roh: await medienSchluessel(roh, anruf.id), platz: PLATZ_EIGEN };
  }
  if (anruf.e2eEpoche == null) return null;
  const roh = anruf.conversationId ? await epochenRoh(anruf.conversationId, anruf.e2eEpoche) : null;
  if (!roh) {
    throw new Error(
      tr(
        'Dir fehlt der Schlüssel dieses verschlüsselten Chats für diesen Anruf (vielleicht bist du erst danach beigetreten). Beim nächsten Anruf klappt es.',
      ),
    );
  }
  return { roh: await medienSchluessel(roh, anruf.id), platz: PLATZ_CHAT };
}

/**
 * Es sind Gäste dazugekommen: vom Schlüssel des Chats auf den eigenen des
 * Anrufs wechseln. Erst bereitlegen, dann damit senden – so hat ihn jeder,
 * bevor der erste Rahmen damit kommt.
 */
async function schluesselWechseln(anruf: GruppenanrufDto): Promise<void> {
  const r = raum;
  const geber = schluesselgeber;
  if (!r || !geber || eigenerAktiv || !anruf.eigenerSchluessel) return;
  eigenerAktiv = true;
  try {
    const neu = await schluesselFuerAnruf(anruf);
    if (!neu || raum !== r) return;
    await geber.bereitlegen(neu.roh, neu.platz);
    await new Promise((weiter) => window.setTimeout(weiter, WECHSEL_MS));
    if (raum === r) await geber.setzen(neu.roh, neu.platz);
  } catch (fehler) {
    eigenerAktiv = false;
    if (raum === r) set({ hinweis: fehlerText(fehler) });
  }
}

/** Neuer Stand vom Server (Ereignis oder Lebenszeichen). */
function standUebernehmen(anruf: GruppenanrufDto): void {
  if (get().anrufId !== anruf.id) return;
  set({ anruf });
  void schluesselWechseln(anruf);
}

async function verbinden(
  ziel: { conversationId: string | null; video: boolean; mit?: Mitgebracht },
  zugangHolen: () => Promise<Zugang>,
  gescheitert?: (text: string) => void,
): Promise<boolean> {
  const { conversationId, video, mit } = ziel;
  if (get().phase !== 'ruhe' && get().phase !== 'vorbei') return false;
  if (!kannAnrufen()) {
    toast(HINWEIS_KEIN_WEBRTC, 'error');
    return false;
  }
  if (schliessen !== null) window.clearTimeout(schliessen);
  set({
    ...RUHE,
    phase: 'verbindet',
    conversationId,
    video,
    kameraAus: mit ? !mit.kamera : !video,
    stumm: mit ? !mit.mikrofon : false,
    frontKamera: mit?.frontKamera ?? true,
    klein: mit?.klein ?? false,
    hintergrund: mit !== undefined,
    hinweis: null,
  });

  const meiner = ++lauf;
  let neu: Room | null = null;
  try {
    // 1. Zugang (verschlüsselt, aber der Browser kann es nicht: gar nicht erst).
    const { anruf, zugang, gast } = await zugangHolen();
    if (lauf !== meiner) {
      // Schon wieder aufgelegt: Der Server hält mich noch für anwesend.
      void gruppenanrufApi.verlassen(anruf.id).catch(() => {});
      return false;
    }
    set((s) => ({
      anrufId: anruf.id,
      anruf,
      gast: gast ?? false,
      begonnenAt: anruf.begonnenAt,
      verschluesselt: anruf.e2eEpoche != null || anruf.eigenerSchluessel,
      laufend: conversationId ? { ...s.laufend, [conversationId]: anruf } : s.laufend,
    }));

    // 2. Medienschlüssel.
    let e2ee: E2EEOptions | undefined;
    eigenerAktiv = false;
    if (get().verschluesselt) {
      if (!isE2EESupported()) throw new Error(HINWEIS_E2EE_FEHLT);
      const schluessel = await schluesselFuerAnruf(anruf);
      if (lauf !== meiner) return false;
      if (!schluessel) throw new Error(tr('Der Anruf ließ sich nicht aufbauen.'));
      eigenerAktiv = anruf.eigenerSchluessel;
      const keyProvider = new Schluesselgeber();
      await keyProvider.setzen(schluessel.roh, schluessel.platz);
      if (lauf !== meiner) return false;
      schluesselgeber = keyProvider;
      e2ee = {
        keyProvider,
        worker: new Worker(new URL('livekit-client/e2ee-worker', import.meta.url), {
          type: 'module',
        }),
      };
      // Mit dem Raum richtet LiveKit den Schlüsselring neu ein und sendet
      // sonst vom ersten Platz – der ist bei einem Anruf mit Gästen leer.
      schluesselNachreichen = () => keyProvider.setzen(schluessel.roh, schluessel.platz);
    } else {
      schluesselNachreichen = null;
    }

    // 3. Verbinden.
    const u = umgebung();
    const codec = codecWahl({
      ...u,
      vp9: supportsVP9(),
      av1: supportsAV1(),
      e2ee: e2ee !== undefined,
    });
    const auf = aufnahme(u.mobil);
    const publishDefaults: TrackPublishDefaults = {
      simulcast: true,
      videoCodec: codec.videoCodec,
      backupCodec: codec.backupCodec,
      ...(codec.scalabilityMode ? { scalabilityMode: codec.scalabilityMode } : {}),
      degradationPreference: 'maintain-framerate',
      videoEncoding: { maxBitrate: auf.bitrate, maxFramerate: auf.bildrate, priority: 'high' },
      videoSimulcastLayers: auf.stufen.map(
        (stufe) =>
          new VideoPreset(
            Math.round((stufe.hoehe * 16) / 9),
            stufe.hoehe,
            stufe.bitrate,
            auf.bildrate,
          ),
      ),
      screenShareEncoding: ScreenSharePresets.h1080fps15.encoding,
      audioPreset: AudioPresets.speech,
      dtx: true,
      red: true,
    };
    neu = new Room({
      adaptiveStream: { pixelDensity: 'screen' },
      dynacast: true,
      videoCaptureDefaults: {
        resolution: { width: auf.breite, height: auf.hoehe, frameRate: auf.bildrate },
        facingMode: 'user',
      },
      audioCaptureDefaults: tonWunsch(rauschfilterAn()),
      publishDefaults,
      disconnectOnPageLeave: true,
      ...(e2ee ? { e2ee } : {}),
    });
    raum = neu;
    verdrahtenRaum(neu);
    if (e2ee) await neu.setE2EEEnabled(true);
    const iceServers = (zugang.iceServers ?? []) as RTCIceServer[];
    await neu.connect(zugang.url, zugang.token, {
      autoSubscribe: true,
      ...(iceServers.length > 0 ? { rtcConfig: { iceServers } } : {}),
    });
    if (raum !== neu) return false; // inzwischen aufgelegt
    await schluesselNachreichen?.();
    set({ phase: 'verbunden' });
    pulsStarten(anruf.id, zugang.pulsS);

    if (mit) {
      await mitgebrachtesSenden(neu, mit);
      if (raum !== neu) return false;
      void rauschfilterAbgleichen();
      auffrischen();
      return true;
    }

    // Senden. Scheitert die Kamera, bleibt man mit Ton dabei.
    try {
      await neu.localParticipant.setMicrophoneEnabled(true);
    } catch (fehler) {
      set({ stumm: true, hinweis: fehlerText(fehler) });
    }
    if (video) {
      try {
        await neu.localParticipant.setCameraEnabled(true);
      } catch (fehler) {
        set({ kameraAus: true, hinweis: fehlerText(fehler) });
      }
    }
    set({ tonGesperrt: !neu.canPlaybackAudio });
    auffrischen();
    void rauschfilterAbgleichen();
    // Während des Verbindens kann jemand dazugekommen sein.
    const stand = get().anruf;
    if (stand) void schluesselWechseln(stand);
    return true;
  } catch (fehler) {
    // Inzwischen aufgelegt und vielleicht schon wieder woanders: nichts anfassen.
    if (lauf !== meiner) return false;
    const text = fehlerText(fehler);
    const anrufId = get().anrufId;
    abbauen();
    if (anrufId) void gruppenanrufApi.verlassen(anrufId).catch(() => {});
    gescheitert?.(text);
    vorbei(mit ? null : text);
    return false;
  }
}

/** Mikrofon, Kamera und Bildschirm aus dem Anruf zu zweit – so, wie sie waren. */
async function mitgebrachtesSenden(r: Room, mit: Mitgebracht): Promise<void> {
  if (mit.mikrofon) {
    await r.localParticipant.publishTrack(new LocalAudioTrack(mit.mikrofon, undefined, false), {
      source: Track.Source.Microphone,
    });
  }
  if (mit.kamera) {
    await r.localParticipant.publishTrack(new LocalVideoTrack(mit.kamera, undefined, false), {
      source: Track.Source.Camera,
    });
  }
  if (mit.bildschirm) {
    await r.localParticipant.publishTrack(new LocalVideoTrack(mit.bildschirm, undefined, true), {
      source: Track.Source.ScreenShare,
    });
  }
}

function vorbei(hinweis: string | null): void {
  set({ ...RUHE, phase: hinweis ? 'vorbei' : 'ruhe', hinweis });
  if (hinweis) {
    schliessen = window.setTimeout(() => {
      if (get().phase === 'vorbei') set({ phase: 'ruhe', hinweis: null });
    }, 6000);
  }
}

function pulsStarten(anrufId: string, sekunden: number): void {
  if (puls !== null) window.clearInterval(puls);
  puls = window.setInterval(
    () => {
      gruppenanrufApi.puls(anrufId).then(
        ({ anruf }) => {
          const chat = get().conversationId;
          if (chat) set((s) => ({ laufend: { ...s.laufend, [chat]: anruf } }));
          standUebernehmen(anruf);
        },
        (fehler: unknown) => {
          // Nicht mehr Mitglied, entfernt oder vorbei: auflegen. Netzfehler
          // nicht – LiveKit verbindet neu, der nächste Puls kommt.
          if (fehler instanceof ApiError && [403, 404, 410].includes(fehler.status)) {
            abbauen();
            vorbei(fehler.status === 410 ? tr('Der Anruf ist vorbei.') : fehler.message);
          }
        },
      );
    },
    Math.max(5, sekunden) * 1000,
  );
}

/* ---------- Text an die anderen ------------------------------------------------ */

const DATEN_THEMA = 'mitschrift';
let eingang: Promise<void> = Promise.resolve();
let datenEmpfaenger: ((von: string, text: string) => void) | null = null;

export function setzeDatenEmpfaenger(
  empfaenger: ((von: string, text: string) => void) | null,
): void {
  datenEmpfaenger = empfaenger;
}

/** An alle im Raum oder nur an `an` – verschlüsselt, wenn der Anruf es ist. */
export async function datenSenden(text: string, an?: string): Promise<boolean> {
  const r = raum;
  if (!r || get().hintergrund) return false;
  try {
    let daten: Uint8Array<ArrayBuffer> = new TextEncoder().encode(text);
    if (get().verschluesselt) {
      const platz = schluesselgeber?.datenPlatz;
      const schluessel = platz == null ? undefined : schluesselgeber?.daten.get(platz);
      if (platz == null || !schluessel) return false; // nie im Klartext
      daten = await versiegeln(schluessel, platz, daten);
      if (raum !== r) return false;
    }
    await r.localParticipant.publishData(daten, {
      reliable: true,
      topic: DATEN_THEMA,
      ...(an ? { destinationIdentities: [an] } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/** Meine Mikrofonspur, wie sie gerade gesendet wird. */
export function mikrofonSpur(): MediaStreamTrack | null {
  const spur = raum?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
  return spur?.mediaStreamTrack ?? null;
}

/* ---------- Raum → Zustand --------------------------------------------------- */

function nameVon(p: Participant): string {
  if (p.isLocal) return tr('Du');
  return p.name || tr('Jemand');
}

/** Kacheln aus dem Raum neu berechnen (nach jedem Ereignis). */
function auffrischen(): void {
  const r = raum;
  if (!r) return;
  const kacheln: Kachel[] = [];
  const personen: Participant[] = [r.localParticipant, ...r.remoteParticipants.values()];
  for (const p of personen) {
    const kamera = p.getTrackPublication(Track.Source.Camera);
    const bildschirm = p.getTrackPublication(Track.Source.ScreenShare);
    const mikro = p.getTrackPublication(Track.Source.Microphone);
    const gemeinsam = {
      userId: p.identity,
      name: nameVon(p),
      lokal: p.isLocal,
      stumm: !mikro || mikro.isMuted,
      mikroSid: mikro?.trackSid ?? null,
      spricht: p.isSpeaking,
      zuletztGesprochen: p.lastSpokeAt?.getTime() ?? 0,
      gute: verbindungsgute(p.connectionQuality),
    };
    kacheln.push({
      ...gemeinsam,
      schluessel: `${p.identity}:kamera`,
      bildschirm: false,
      spur: kamera?.track && !kamera.isMuted ? kamera.track : null,
    });
    if (bildschirm?.track && !bildschirm.isMuted) {
      kacheln.push({
        ...gemeinsam,
        schluessel: `${p.identity}:bildschirm`,
        bildschirm: true,
        spur: bildschirm.track,
        spricht: false,
      });
    }
  }
  const ich = r.localParticipant;
  set({
    kacheln,
    stumm: !ich.isMicrophoneEnabled,
    kameraAus: !ich.isCameraEnabled,
    teile: ich.isScreenShareEnabled,
  });
}

function tonAnhaengen(spur: RemoteTrack): void {
  // Solange der Anruf zu zweit noch läuft, hört man ihn – nicht beide.
  if (spur.kind !== Track.Kind.Audio || get().hintergrund) return;
  if (spur.attachedElements.length > 0) return;
  if (!tonBehaelter) {
    tonBehaelter = document.createElement('div');
    tonBehaelter.hidden = true;
    tonBehaelter.dataset.gruppenanrufTon = '';
    document.body.appendChild(tonBehaelter);
  }
  tonBehaelter.appendChild(spur.attach());
}

function verdrahtenRaum(r: Room): void {
  const neu = () => auffrischen();
  r.on(RoomEvent.ParticipantConnected, neu)
    .on(RoomEvent.ParticipantDisconnected, neu)
    .on(RoomEvent.TrackSubscribed, (spur) => {
      tonAnhaengen(spur);
      auffrischen();
    })
    .on(RoomEvent.TrackUnsubscribed, (spur) => {
      spur.detach().forEach((element) => element.remove());
      auffrischen();
    })
    .on(RoomEvent.TrackMuted, neu)
    .on(RoomEvent.TrackUnmuted, neu)
    .on(RoomEvent.LocalTrackPublished, neu)
    .on(RoomEvent.LocalTrackUnpublished, neu)
    .on(RoomEvent.ActiveSpeakersChanged, neu)
    .on(RoomEvent.ConnectionQualityChanged, neu)
    .on(RoomEvent.ParticipantNameChanged, neu)
    .on(RoomEvent.AudioPlaybackStatusChanged, () => set({ tonGesperrt: !r.canPlaybackAudio }))
    // Das eigene Mikrofon ist an, liefert aber nur Stille (gesperrt, belegt).
    .on(RoomEvent.LocalAudioSilenceDetected, () =>
      set({
        hinweis: tr(
          'Dein Mikrofon liefert keinen Ton – ist es im Handy gesperrt oder von einer anderen App belegt?',
        ),
      }),
    )
    .on(RoomEvent.DataReceived, (daten, person, _art, thema) => {
      if (thema !== DATEN_THEMA || !person || raum !== r) return;
      const schluessel = schluesselgeber?.daten;
      const { verschluesselt } = get();
      // Der Reihe nach: Entsiegeln dauert, die Reihenfolge muss bleiben.
      eingang = eingang.then(async () => {
        // In einem verschlüsselten Anruf gilt nur, was mit seinem Schlüssel kam –
        // sonst könnte der Medienserver Zustimmungen erfinden.
        const klar = !verschluesselt
          ? daten
          : schluessel
            ? await entsiegeln(schluessel, new Uint8Array(daten))
            : null;
        if (klar && raum === r) {
          datenEmpfaenger?.(person.identity, new TextDecoder().decode(klar));
        }
      });
      eingang = eingang.catch(() => {});
    })
    .on(RoomEvent.Reconnecting, () => set({ phase: 'sucht' }))
    .on(RoomEvent.SignalReconnecting, () => set({ phase: 'sucht' }))
    .on(RoomEvent.Reconnected, () => {
      set({ phase: 'verbunden' });
      auffrischen();
    })
    .on(RoomEvent.ConnectionStateChanged, (zustand) => {
      if (zustand === ConnectionState.Connected && get().phase === 'sucht')
        set({ phase: 'verbunden' });
    })
    .on(RoomEvent.EncryptionError, () => {
      set({
        hinweis: tr(
          'Ein verschlüsseltes Bild ließ sich nicht entschlüsseln – der Schlüssel passt nicht.',
        ),
      });
    })
    .on(RoomEvent.Disconnected, (grund?: DisconnectReason) => {
      if (raum !== r) return;
      const anrufId = get().anrufId;
      abbauen();
      const name = grund === undefined ? undefined : DisconnectReason[grund];
      if (anrufId && name !== 'PARTICIPANT_REMOVED') {
        void gruppenanrufApi.verlassen(anrufId).catch(() => {});
      }
      vorbei(get().hintergrund ? null : endeGrund(name));
    });
}

function abbauen(): void {
  lauf += 1;
  if (puls !== null) window.clearInterval(puls);
  puls = null;
  const r = raum;
  raum = null;
  schluesselgeber = null;
  schluesselNachreichen = null;
  eigenerAktiv = false;
  if (r) {
    r.removeAllListeners();
    void r.disconnect();
  }
  if (tonBehaelter) {
    tonBehaelter.remove();
    tonBehaelter = null;
  }
}

/* ---------- Bedienung -------------------------------------------------------- */

export async function auflegen(): Promise<void> {
  const anrufId = get().anrufId;
  abbauen();
  vorbei(null);
  if (anrufId) await gruppenanrufApi.verlassen(anrufId).catch(() => {});
}

/** Für alle beenden (Admins, wer den Anruf begann). */
export async function fuerAlleBeenden(): Promise<void> {
  const anrufId = get().anrufId;
  if (!anrufId) return;
  try {
    await gruppenanrufApi.beenden(anrufId);
  } catch (fehler) {
    toast(fehlerText(fehler), 'error');
    return;
  }
  abbauen();
  vorbei(null);
}

export async function stummSchalten(): Promise<void> {
  const r = raum;
  if (!r) return;
  await r.localParticipant
    .setMicrophoneEnabled(!r.localParticipant.isMicrophoneEnabled)
    .catch((fehler: unknown) => set({ hinweis: fehlerText(fehler) }));
  auffrischen();
  void rauschfilterAbgleichen();
}

let gleichtAb: Promise<void> = Promise.resolve();

/**
 * Den Filter vor das eigene Mikrofon setzen oder abnehmen, wie eingestellt.
 * Nach dem Beitritt, nach dem Einschalten des Mikrofons und beim Umschalten.
 */
function rauschfilterAbgleichen(): Promise<void> {
  gleichtAb = gleichtAb.then(async () => {
    const spur = raum?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
    if (!(spur instanceof LocalAudioTrack)) return;
    const an = rauschfilterAn();
    if (an === Boolean(spur.getProcessor())) return;
    try {
      await spur.applyConstraints({ noiseSuppression: !an }).catch(() => {});
      if (an) await spur.setProcessor(rauschProzessor());
      else await spur.stopProcessor();
    } catch {
      // Ohne Filter geht das rohe Mikrofon hinaus – mit dem des Browsers.
      await spur.applyConstraints({ noiseSuppression: true }).catch(() => {});
    }
    auffrischen();
  });
  return gleichtAb;
}

export function rauschfilterSchalten(): Promise<void> {
  rauschfilterMerken(!rauschfilterAn());
  return rauschfilterAbgleichen();
}

export async function kameraSchalten(): Promise<void> {
  const r = raum;
  if (!r) return;
  await r.localParticipant
    .setCameraEnabled(!r.localParticipant.isCameraEnabled, {
      facingMode: get().frontKamera ? 'user' : 'environment',
    })
    .catch((fehler: unknown) => set({ hinweis: fehlerText(fehler) }));
  auffrischen();
}

export async function kameraWechseln(): Promise<void> {
  const spur = raum?.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
  if (!(spur instanceof LocalVideoTrack)) return;
  const front = !get().frontKamera;
  try {
    await spur.restartTrack({ facingMode: front ? 'user' : 'environment' });
    set({ frontKamera: front });
  } catch (fehler) {
    set({ hinweis: fehlerText(fehler) });
  }
}

export async function bildschirmSchalten(): Promise<void> {
  const r = raum;
  if (!r) return;
  const an = !r.localParticipant.isScreenShareEnabled;
  try {
    await r.localParticipant.setScreenShareEnabled(
      an,
      {
        audio: false,
        contentHint: 'detail',
        resolution: { width: 1920, height: 1080, frameRate: 15 },
      },
      // Text muss scharf bleiben – hier lieber weniger Bilder als Matsch.
      { degradationPreference: 'maintain-resolution', simulcast: true },
    );
  } catch (fehler) {
    if (!(fehler instanceof DOMException && fehler.name === 'NotAllowedError')) {
      set({ hinweis: fehlerText(fehler) });
    }
  }
  auffrischen();
}

/** Nach einer Geste: Ton freigeben (iOS hält ihn sonst zurück). */
export async function tonFreigeben(): Promise<void> {
  await raum?.startAudio().catch(() => {});
  set({ tonGesperrt: !(raum?.canPlaybackAudio ?? true) });
}

export function verkleinern(klein: boolean): void {
  set({ klein });
}

/** Admin: Mikrofon einer anderen Person aus. */
export async function andereStummschalten(kachel: Kachel): Promise<void> {
  const anrufId = get().anrufId;
  if (!anrufId || !kachel.mikroSid) return;
  try {
    await gruppenanrufApi.stummschalten(anrufId, kachel.userId, kachel.mikroSid);
    toast(tr('{name} ist stummgeschaltet', { name: kachel.name }), 'success');
  } catch (fehler) {
    toast(fehlerText(fehler), 'error');
  }
}

/** Admin: jemanden aus dem Anruf entfernen. */
export async function entfernen(kachel: Kachel): Promise<void> {
  const anrufId = get().anrufId;
  if (!anrufId) return;
  try {
    await gruppenanrufApi.entfernen(anrufId, kachel.userId);
    toast(tr('{name} ist nicht mehr im Anruf', { name: kachel.name }), 'success');
  } catch (fehler) {
    toast(fehlerText(fehler), 'error');
  }
}

/* ---------- Echtzeit --------------------------------------------------------- */

/** Einmal beim Start der App: Echtzeit-Ereignisse anhören. */
export function verdrahten(): () => void {
  const weg = [
    realtime.on('gruppenanruf.aktualisiert', ({ conversationId, anruf }) => {
      set((s) => ({ laufend: { ...s.laufend, [conversationId]: anruf } }));
      if (anruf) standUebernehmen(anruf);
      else if (get().conversationId === conversationId) anderswoBeendet();
    }),
    realtime.on('gruppenanruf.gast', ({ anrufId, anruf }) => {
      if (get().anrufId !== anrufId) return;
      if (anruf) standUebernehmen(anruf);
      else anderswoBeendet();
    }),
    realtime.on('gruppenanruf.antwort', ({ name, ausgang }) => {
      if (ausgang === 'angenommen') return;
      toast(
        ausgang === 'abgelehnt'
          ? tr('{name} hat abgelehnt', { name })
          : tr('{name} hat nicht abgehoben', { name }),
        'info',
      );
    }),
    // Nach einem Neuverbinden der Echtzeit-Leitung: Was lief, neu fragen.
    realtime.on('hello', () => {
      for (const [chat, anruf] of Object.entries(get().laufend)) {
        if (anruf) void standLaden(chat);
      }
    }),
  ];
  return () => weg.forEach((f) => f());
}

/** Vorbei, während ich dabei bin. */
function anderswoBeendet(): void {
  const s = get();
  // Ohne Kennung läuft das Beitreten noch – dann geht es um einen früheren.
  if (!s.anrufId || s.phase === 'ruhe' || s.phase === 'vorbei') return;
  const { hintergrund } = s;
  abbauen();
  vorbei(hintergrund ? null : tr('Der Anruf wurde beendet.'));
}

/** Telefoniere ich gerade über den Medienserver (oder ziehe dorthin um)? */
export function imGruppenanruf(): boolean {
  const { phase } = get();
  return phase === 'verbindet' || phase === 'verbunden' || phase === 'sucht';
}

/** Bin ich gerade in genau diesem Anruf? */
export function binDabei(conversationId: string): boolean {
  const s = get();
  return (
    s.conversationId === conversationId &&
    (s.phase === 'verbunden' || s.phase === 'sucht' || s.phase === 'verbindet')
  );
}

export function meineId(): string | null {
  return useSession.getState().user?.id ?? null;
}
