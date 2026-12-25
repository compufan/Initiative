/**
 * Es klingelt in der offenen App: ein beginnender Gruppenanruf, oder jemand
 * holt mich in ein Gespräch.
 *
 * Was klingelt, sagt der Server (`gruppenanruf.klingelt`, beim Start und nach
 * einem Neuverbinden `GET /gruppenanrufe/klingelt`). Hier entsteht daraus der
 * Klingelton – so lange, bis jemand abhebt, ablehnt, die Zeit um ist oder man
 * selbst telefoniert.
 */
import { create } from 'zustand';
import { annehmenAbholen, klingelnLesen, ruheMerken } from '../../lib/klingelEinstellung.js';
import { realtime } from '../../lib/realtime.js';
import { nachholen as einzelnenNachholen, useAnruf } from '../anruf/anruf.js';
import { istBelegt } from '../anruf/klingelZustand.js';
import { klingeltonAn, klingeltonAus } from '../anruf/klingelton.js';
import { gruppenanrufApi } from './api.js';
import { abheben, imGruppenanruf, useGruppenanruf } from './gruppenanruf.js';
import { klingelndAufnehmen, klingelnder, type Klingelnd } from './logik.js';

export const useKlingelt = create<{ liste: Klingelnd[]; jetzt: Klingelnd | null }>(() => ({
  liste: [],
  jetzt: null,
}));

let wecker: number | null = null;
let geplant = false;
/** Für welchen Anruf der Ton gerade läuft – nur den eigenen stellt man ab. */
let toent: string | null = null;

function belegt(): boolean {
  return istBelegt(useAnruf.getState()) || imGruppenanruf();
}

/** Klingelt es (noch)? Ton und Oberfläche danach richten. */
function auswerten(): void {
  geplant = false;
  const jetzt = Date.now();
  const { liste } = useKlingelt.getState();
  const wer = klingelnder(liste, { jetzt, belegt: belegt(), gruppen: klingelnLesen().gruppen });
  if (wer !== useKlingelt.getState().jetzt) useKlingelt.setState({ jetzt: wer });
  if (wer && toent !== wer.anrufId) {
    toent = wer.anrufId;
    klingeltonAn('eingehend');
  } else if (!wer && toent) {
    toent = null;
    // Läuft inzwischen ein Anruf zu zweit, gehört ihm der Ton (Freizeichen).
    if (!istBelegt(useAnruf.getState())) klingeltonAus();
  }
  if (wecker !== null) window.clearTimeout(wecker);
  wecker = null;
  const naechstes = Math.min(...liste.filter((k) => k.bis > jetzt).map((k) => k.bis));
  if (Number.isFinite(naechstes)) wecker = window.setTimeout(auswerten, naechstes - jetzt + 50);
}

/**
 * Nicht sofort: Der Anruf zu zweit stellt den Klingelton NACH seinem
 * Zustandswechsel ab – er nähme sonst unseren mit.
 */
function neuAuswerten(): void {
  if (geplant) return;
  geplant = true;
  window.setTimeout(auswerten, 0);
}

function entfernen(anrufId: string): void {
  useKlingelt.setState((s) => ({ liste: s.liste.filter((k) => k.anrufId !== anrufId) }));
  neuAuswerten();
}

/**
 * Fragen, was klingelt – und abheben, wenn das schon in der Mitteilung
 * getippt wurde.
 */
export async function klingelndeLaden(): Promise<void> {
  try {
    const { anrufe, einzeln } = await gruppenanrufApi.klingelt();
    useKlingelt.setState({
      liste: anrufe.reduce<Klingelnd[]>((l, k) => klingelndAufnehmen(l, k, Date.now()), []),
    });
    neuAuswerten();
    if (einzeln) void einzelnenNachholen(einzeln);
  } catch {
    return; // offline – das nächste Verbinden fragt wieder
  }
  if (useKlingelt.getState().liste.length === 0) return;
  const angenommen = await annehmenAbholen();
  const wer = useKlingelt.getState().liste.find((k) => k.anrufId === angenommen);
  if (wer) await klingelndesAnnehmen(wer);
}

export async function klingelndesAnnehmen(wer: Klingelnd): Promise<void> {
  if (belegt()) return;
  entfernen(wer.anrufId);
  await abheben(wer);
}

export async function klingelndesAblehnen(wer: Klingelnd): Promise<void> {
  entfernen(wer.anrufId);
  void ruheMerken(wer.anrufId);
  await gruppenanrufApi.ablehnen(wer.anrufId).catch(() => {});
}

/** Einmal beim Start der App. */
export function klingelnVerdrahten(): () => void {
  const weg = [
    realtime.on('gruppenanruf.klingelt', ({ anruf }) => {
      useKlingelt.setState((s) => ({ liste: klingelndAufnehmen(s.liste, anruf, Date.now()) }));
      neuAuswerten();
    }),
    realtime.on('gruppenanruf.klingelt_aus', ({ anrufId }) => entfernen(anrufId)),
    realtime.on('gruppenanruf.aktualisiert', ({ conversationId, anruf }) => {
      if (anruf) return;
      const vorbei = useKlingelt.getState().liste.find((k) => k.conversationId === conversationId);
      if (vorbei) entfernen(vorbei.anrufId);
    }),
    realtime.on('hello', () => void klingelndeLaden()),
    useAnruf.subscribe((jetzt, vorher) => {
      if (jetzt.phase !== vorher.phase) neuAuswerten();
    }),
    useGruppenanruf.subscribe((jetzt, vorher) => {
      if (jetzt.phase !== vorher.phase) neuAuswerten();
    }),
  ];
  return () => {
    weg.forEach((f) => f());
    if (wecker !== null) window.clearTimeout(wecker);
    wecker = null;
    useKlingelt.setState({ liste: [], jetzt: null });
    if (toent) klingeltonAus();
    toent = null;
  };
}
