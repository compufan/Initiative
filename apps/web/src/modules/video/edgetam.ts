import { useSyncExternalStore } from 'react';

import { tr } from '../../lib/sprache.js';
import { wenigSpeicher } from '../../lib/geheimIndex/zustand.js';
import { AbbruchError, modellReihe, sitzungFreigeberSetzen } from '../stickers/engines/index.js';
import { isEngineEnabled, writeEngineSetting } from '../stickers/engines/settings.js';
import type { Maskenteil } from '../bild/doc.js';
import type { Gedaechtnis } from './edgetamKern.js';
import type { AnArbeiter, VomArbeiter, Weg } from './edgetam.worker.js';
import type { Folger } from './maskenVerfolgen.js';

/**
 * Das ladbare Paket „Genauer verfolgen“ (EdgeTAM) – Seite des Hauptfadens.
 *
 * Eingerichtet wird es EINMAL, auf Wunsch: laden, auf diesem Gerät zur Probe
 * rechnen, das Ergebnis merken. Erst eine bestandene Probe schaltet es ein.
 * Danach fragt niemand mehr das Gerät aus, und ein Gerät, das daran
 * scheitert, behält einfach die Verfolgung, die es immer hatte.
 *
 * Die Datei liegt im Modellspeicher des Browsers (`sw.ts`, je Adresse der
 * Seite) – mehrere Instanzen auf einem Handy teilen sie sich also.
 */

export const PAKET_URL = '/models/edgetam-512.bin';
/** Ungepackt – für den Fortschritt; gepackt übertragen meldet der Browser keine brauchbare Länge. */
const PAKET_BYTES = 31_470_000;
const MODELLSPEICHER = 'initiative-models-v1';
const MERKER = 'initiative.edgetam';
/** Steigt, wenn sich Paket oder Ablauf ändern – dann muss neu geprobt werden. */
const FASSUNG = 1;
/** So gut muss die Probe die wandernde Scheibe treffen (richtig gerechnet: 0,998). */
const PROBE_AB = 0.9;
/** Langsamer hat es keinen Sinn: eine Minute Film dauerte über eine Stunde. */
const ZU_LANGSAM_MS = 10_000;
/** Bis hierhin wird jedes zweite Bild gerechnet statt jedes vierte. */
const SCHNELL_MS = 700;
const FRIST_MS = 60_000;

interface Befund {
  readonly fassung: number;
  readonly weg: Weg;
  readonly ms: number;
}

export interface EdgetamStand {
  readonly bereit: boolean;
  /** Schnell genug für jedes zweite Bild. */
  readonly schnell: boolean;
  /** 0 … 1 beim Laden, 1 beim Prüfen – `null`, wenn gerade nichts läuft. */
  readonly laedt: number | null;
}

function befundLesen(): Befund | null {
  try {
    const roh = JSON.parse(localStorage.getItem(MERKER) ?? 'null') as Befund | null;
    return roh?.fassung === FASSUNG ? roh : null;
  } catch {
    return null;
  }
}

let befund: Befund | null | undefined;
let laedt: number | null = null;
let stand: EdgetamStand | null = null;
const hoerer = new Set<() => void>();

function edgetamStand(): EdgetamStand {
  if (befund === undefined) befund = befundLesen();
  const bereit = befund !== null && isEngineEnabled('folgen') && !wenigSpeicher();
  const schnell = bereit && befund !== null && befund.ms <= SCHNELL_MS;
  if (!stand || stand.bereit !== bereit || stand.schnell !== schnell || stand.laedt !== laedt)
    stand = { bereit, schnell, laedt };
  return stand;
}

function melden() {
  for (const h of hoerer) h();
}

export function useEdgetam(): EdgetamStand {
  return useSyncExternalStore((h) => {
    hoerer.add(h);
    return () => hoerer.delete(h);
  }, edgetamStand);
}

/**
 * Folgt EdgeTAM diesem Teil? Nur, wo ein bestimmter Gegenstand gemeint ist:
 * „Person“ und „Gesicht“ meinen jede, das Antippen nach Farbe die Farbe,
 * und „Hohe Qualität“ lebt von einer Kante, die EdgeTAM so fein nicht hat.
 */
export function folgbar(teil: Maskenteil): boolean {
  if (teil.art === 'netz') return teil.netz === 'object';
  return teil.art === 'tipp' && teil.mitNetz;
}

const ABGELEHNT = 'initiative.edgetam.nein';

/** Hat jemand das Angebot im Editor weggetippt? In den Einstellungen steht es weiter. */
export function angebotAbgelehnt(): boolean {
  try {
    return localStorage.getItem(ABGELEHNT) !== null;
  } catch {
    return false;
  }
}

export function angebotAblehnen(): void {
  try {
    localStorage.setItem(ABGELEHNT, '1');
  } catch {
    /* gilt dann nur, bis der Editor schliesst */
  }
}

/** Lohnt sich das Angebot auf diesem Gerät überhaupt? */
export function edgetamMoeglich(): boolean {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined' && !wenigSpeicher();
}

/* ---------- Der Arbeiter ---------- */

type OhneId<T> = T extends unknown ? Omit<T, 'id'> : never;

class Kanal {
  private readonly arbeiter = new Worker(new URL('./edgetam.worker.js', import.meta.url), {
    type: 'module',
  });
  private naechste = 1;
  private readonly offen = new Map<
    number,
    {
      ja: (wert: unknown) => void;
      nein: (fehler: Error) => void;
      uhr: ReturnType<typeof setTimeout>;
    }
  >();

  constructor() {
    this.arbeiter.onmessage = (e: MessageEvent<VomArbeiter>) => {
      const auftrag = this.offen.get(e.data.id);
      if (!auftrag) return;
      this.offen.delete(e.data.id);
      clearTimeout(auftrag.uhr);
      if ('fehler' in e.data) auftrag.nein(new Error(e.data.fehler));
      else auftrag.ja(e.data.ergebnis);
    };
    this.arbeiter.onerror = () => this.schliessen(new Error('EdgeTAM: Arbeiter ausgefallen'));
  }

  frage<T>(auftrag: OhneId<AnArbeiter>, uebergeben: Transferable[] = []): Promise<T> {
    const id = this.naechste;
    this.naechste += 1;
    return new Promise<T>((ja, nein) => {
      const uhr = setTimeout(() => this.schliessen(new Error('edgetam-frist')), FRIST_MS);
      this.offen.set(id, { ja: ja as (wert: unknown) => void, nein, uhr });
      this.arbeiter.postMessage({ ...auftrag, id }, uebergeben);
    });
  }

  schliessen(grund: Error) {
    this.arbeiter.terminate();
    if (kanal?.kanal === this) kanal = null;
    for (const auftrag of this.offen.values()) {
      clearTimeout(auftrag.uhr);
      auftrag.nein(grund);
    }
    this.offen.clear();
  }
}

let kanal: { readonly kanal: Kanal; readonly bereit: Promise<void> } | null = null;

async function paketHolen(
  fortschritt?: (anteil: number) => void,
  abbruch?: AbortSignal,
): Promise<Uint8Array> {
  const antwort = await fetch(PAKET_URL, { signal: abbruch });
  if (antwort.status === 404)
    throw new Error(tr('Dieses Modell ist in dieser Fassung der App nicht vorhanden.'));
  if (!antwort.ok || !antwort.body)
    throw new Error(
      tr('Das Modell konnte nicht geladen werden ({status}).', { status: antwort.status }),
    );
  const leser = antwort.body.getReader();
  const stuecke: Uint8Array[] = [];
  let da = 0;
  for (;;) {
    const { done, value } = await leser.read();
    if (done) break;
    stuecke.push(value);
    da += value.length;
    fortschritt?.(Math.min(1, da / PAKET_BYTES));
  }
  const paket = new Uint8Array(da);
  let stelle = 0;
  for (const stueck of stuecke) {
    paket.set(stueck, stelle);
    stelle += stueck.length;
  }
  return paket;
}

function oeffnen(weg: Weg, paket: Promise<Uint8Array> | Uint8Array) {
  const neu = new Kanal();
  const bereit = Promise.resolve(paket).then((p) =>
    neu.frage<void>({ art: 'einrichten', weg, paket: p }),
  );
  bereit.catch(() => neu.schliessen(new Error('edgetam-einrichtung')));
  return { kanal: neu, bereit };
}

function schliessen() {
  kanal?.kanal.schliessen(new Error('EdgeTAM: geschlossen'));
  kanal = null;
}
sitzungFreigeberSetzen('folgen', schliessen);

/* ---------- Einrichten und entfernen ---------- */

async function grafikDa(): Promise<boolean> {
  try {
    const gpu = (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return Boolean(await gpu?.requestAdapter());
  } catch {
    return false;
  }
}

let einrichtung: AbortController | null = null;

export function edgetamAbbrechen() {
  einrichtung?.abort();
}

/** Laden, zur Probe rechnen, einschalten. Wirft mit einem zeigbaren Satz. */
export async function edgetamEinrichten(): Promise<void> {
  if (einrichtung) return;
  const steuer = new AbortController();
  einrichtung = steuer;
  laedt = 0;
  melden();
  try {
    const paket = await paketHolen((anteil) => {
      laedt = anteil;
      melden();
    }, steuer.signal);
    laedt = 1;
    melden();
    let neu: Befund | null = null;
    for (const weg of (await grafikDa())
      ? (['grafik', 'prozessor'] as const)
      : (['prozessor'] as const)) {
      if (steuer.signal.aborted) throw new AbbruchError();
      schliessen();
      const versuch = oeffnen(weg, paket);
      const weg0 = () => versuch.kanal.schliessen(new AbbruchError());
      steuer.signal.addEventListener('abort', weg0, { once: true });
      try {
        await versuch.bereit;
        const { deckung, ms } = await versuch.kanal.frage<{ deckung: number; ms: number }>({
          art: 'probe',
        });
        // Ein nur nachgebildeter Grafikweg kann langsamer sein als der Prozessor – der Schnellere gilt.
        if (deckung >= PROBE_AB && (!neu || ms < neu.ms)) neu = { fassung: FASSUNG, weg, ms };
      } catch {
        if (steuer.signal.aborted) throw new AbbruchError();
        // Dieser Weg geht auf diesem Gerät nicht – der nächste vielleicht.
      } finally {
        steuer.signal.removeEventListener('abort', weg0);
        versuch.kanal.schliessen(new Error('EdgeTAM: Probe beendet'));
      }
      if (neu && neu.ms <= SCHNELL_MS) break;
    }
    if (!neu || neu.ms > ZU_LANGSAM_MS) {
      await paketLoeschen();
      throw new Error(
        neu
          ? tr('Dieses Gerät ist dafür zu langsam. Masken werden weiter wie bisher verfolgt.')
          : tr(
              'Das Modell rechnet auf diesem Gerät nicht richtig. Masken werden weiter wie bisher verfolgt.',
            ),
      );
    }
    try {
      localStorage.setItem(MERKER, JSON.stringify(neu));
    } catch {
      /* nicht speicherbar – gilt dann nur für diese Sitzung */
    }
    befund = neu;
    ausfaelle = 0;
    writeEngineSetting('folgen', true);
  } catch (fehler) {
    if (steuer.signal.aborted) throw new AbbruchError();
    throw fehler;
  } finally {
    einrichtung = null;
    laedt = null;
    melden();
  }
}

async function paketLoeschen() {
  try {
    await (await caches.open(MODELLSPEICHER)).delete(PAKET_URL, { ignoreVary: true });
  } catch {
    /* kein Speicher, nichts zu löschen */
  }
}

export async function edgetamEntfernen(): Promise<void> {
  schliessen();
  writeEngineSetting('folgen', false);
  befund = null;
  try {
    localStorage.removeItem(MERKER);
  } catch {
    /* war dann auch nicht gespeichert */
  }
  melden();
  await paketLoeschen();
}

/* ---------- Rechnen ---------- */

/** Nach so vielen Ausfällen in Folge ist für diese Sitzung Schluss – die Verfolgung wartet nicht jedes Mal. */
const AUFGEBEN_NACH = 2;
let ausfaelle = 0;

async function rechnen<T>(auftrag: OhneId<AnArbeiter>, abbruch?: AbortSignal): Promise<T> {
  if (ausfaelle >= AUFGEBEN_NACH || !befund) throw new Error('EdgeTAM: ausgefallen');
  const { weg } = befund;
  return modellReihe(
    'hinten',
    async () => {
      try {
        kanal ??= oeffnen(weg, paketHolen());
        const { kanal: offen, bereit } = kanal;
        await bereit;
        const wert = await offen.frage<T>(auftrag);
        ausfaelle = 0;
        return wert;
      } catch (fehler) {
        ausfaelle += 1;
        schliessen();
        throw fehler;
      }
    },
    { verfahren: 'folgen', abbruch },
  );
}

const punkte = (bild: ImageData) => ({ width: bild.width, height: bild.height, data: bild.data });

export const edgetamFolger: Folger = {
  anfangen: (bild, maske, abbruch) =>
    rechnen<Gedaechtnis>({ art: 'anfangen', bild: punkte(bild), maske }, abbruch),
  folgen: (bild, gedaechtnis, abbruch) =>
    rechnen({ art: 'folgen', bild: punkte(bild), gedaechtnis }, abbruch),
};
