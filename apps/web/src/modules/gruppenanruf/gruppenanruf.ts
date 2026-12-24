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
import type { GruppenanrufDto } from '@initiative/shared';
import {
  AudioPresets,
  ConnectionState,
  DisconnectReason,
  ExternalE2EEKeyProvider,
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
import { medienSchluessel } from './schluessel.js';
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
let tonBehaelter: HTMLDivElement | null = null;
let schliessen: number | null = null;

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

/**
 * Starten oder beitreten. `video`: mit Kamera (sonst nur Ton – die Kamera
 * lässt sich später zuschalten).
 */
export async function beitreten(conversationId: string, video: boolean): Promise<void> {
  if (get().phase !== 'ruhe' && get().phase !== 'vorbei') return;
  if (!kannAnrufen()) {
    toast(HINWEIS_KEIN_WEBRTC, 'error');
    return;
  }
  if (get().eingerichtet === false) {
    toast(get().einrichtungsHinweis ?? tr('Gruppenanrufe sind noch nicht eingerichtet.'), 'info');
    return;
  }
  if (schliessen !== null) window.clearTimeout(schliessen);
  set({ ...RUHE, phase: 'verbindet', conversationId, video, kameraAus: !video, hinweis: null });

  try {
    // 1. Verschlüsselt, aber der Browser kann es nicht: nicht telefonieren.
    const verschluesselt = await istVerschluesselt(conversationId);
    if (verschluesselt && !isE2EESupported()) throw new Error(HINWEIS_E2EE_FEHLT);
    const startEpoche = verschluesselt ? await aktuelleEpoche(conversationId) : null;

    // 2. Zugang.
    const { anruf, zugang } = await gruppenanrufApi.beitreten(conversationId, video, startEpoche);
    set((s) => ({
      anrufId: anruf.id,
      begonnenAt: anruf.begonnenAt,
      verschluesselt: anruf.e2eEpoche != null,
      laufend: { ...s.laufend, [conversationId]: anruf },
    }));

    // 3. Medienschlüssel.
    let e2ee: E2EEOptions | undefined;
    if (anruf.e2eEpoche != null) {
      if (!isE2EESupported()) throw new Error(HINWEIS_E2EE_FEHLT);
      const roh = await epochenRoh(conversationId, anruf.e2eEpoche);
      if (!roh) {
        throw new Error(
          tr(
            'Dir fehlt der Schlüssel dieses verschlüsselten Chats für diesen Anruf (vielleicht bist du erst danach beigetreten). Beim nächsten Anruf klappt es.',
          ),
        );
      }
      const keyProvider = new ExternalE2EEKeyProvider();
      await keyProvider.setKey(await medienSchluessel(roh, anruf.id));
      e2ee = {
        keyProvider,
        worker: new Worker(new URL('livekit-client/e2ee-worker', import.meta.url), {
          type: 'module',
        }),
      };
    }

    // 4. Verbinden.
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
    const neu = new Room({
      adaptiveStream: { pixelDensity: 'screen' },
      dynacast: true,
      videoCaptureDefaults: {
        resolution: { width: auf.breite, height: auf.hoehe, frameRate: auf.bildrate },
        facingMode: 'user',
      },
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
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
    if (raum !== neu) return; // inzwischen aufgelegt
    set({ phase: 'verbunden' });
    pulsStarten(anruf.id, zugang.pulsS);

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
  } catch (fehler) {
    const text = fehlerText(fehler);
    const anrufId = get().anrufId;
    abbauen();
    if (anrufId) void gruppenanrufApi.verlassen(anrufId).catch(() => {});
    vorbei(text);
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
  if (spur.kind !== Track.Kind.Audio) return;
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
      vorbei(endeGrund(name));
    });
}

function abbauen(): void {
  if (puls !== null) window.clearInterval(puls);
  puls = null;
  const r = raum;
  raum = null;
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
      const s = get();
      // Für alle beendet, während ich dabei bin.
      if (
        !anruf &&
        s.conversationId === conversationId &&
        s.phase !== 'ruhe' &&
        s.phase !== 'vorbei'
      ) {
        abbauen();
        vorbei(tr('Der Anruf wurde beendet.'));
      }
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
