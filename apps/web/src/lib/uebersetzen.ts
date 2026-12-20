import { create } from 'zustand';
import { api } from './api.js';

/**
 * Nachrichten übersetzen – einzeln, auf Wunsch.
 *
 * Der Server fragt ein selbst betriebenes LibreTranslate (`UEBERSETZEN_URL`);
 * kein Text geht an Dritte. Ob es das gibt und welche Sprachen, meldet
 * `GET /uebersetzen/sprachen` – ohne Dienst zeigt die App die Aktion gar
 * nicht erst an.
 *
 * Bewusst KEIN „ganzen Chat automatisch übersetzen“: Jede Nachricht wäre eine
 * Rechnung auf der CPU des eigenen Servers, auch die, die niemand lesen will.
 */

export interface Sprache {
  code: string;
  name: string;
}

export interface Uebersetzung {
  text: string;
  quelle: string | null;
  ziel: string;
  /** Der Text, der übersetzt wurde – nach einer Bearbeitung passt er nicht mehr. */
  zuText: string;
}

interface UebersetzenState {
  /** `null`: noch nicht gefragt. */
  sprachen: Sprache[] | null;
  an: boolean;
  /** Je Nachricht die letzte Übersetzung. */
  fertig: Record<string, Uebersetzung>;
  /** Nachrichten, bei denen gerade das Original gezeigt wird. */
  original: Record<string, true>;
  laeuft: Record<string, true>;
}

export const useUebersetzen = create<UebersetzenState>(() => ({
  sprachen: null,
  an: false,
  fertig: {},
  original: {},
  laeuft: {},
}));

const ZIEL_KEY = 'initiative.uebersetzen-ziel';

/** Die gewählte Zielsprache dieses Geräts, `null` = „wie die App“. */
export function leseZielEinstellung(): string | null {
  try {
    return localStorage.getItem(ZIEL_KEY);
  } catch {
    return null;
  }
}

export function schreibeZielEinstellung(code: string | null): void {
  try {
    if (code) localStorage.setItem(ZIEL_KEY, code);
    else localStorage.removeItem(ZIEL_KEY);
  } catch {
    /* privates Fenster – gilt dann nur bis zum Schliessen */
  }
  useUebersetzen.setState({});
}

/**
 * In welche Sprache übersetzt wird: die eigene Wahl, sonst die erste
 * Browsersprache, die der Server kann, sonst Deutsch (die Sprache der App).
 * `pt-BR` passt auf `pt`, wenn der Server nur das kennt – und umgekehrt
 * `zh` auf `zh-Hans`.
 */
export function zielSprache(
  einstellung: string | null,
  browser: readonly string[],
  verfuegbar: readonly Sprache[],
): string {
  const codes = verfuegbar.map((sprache) => sprache.code);
  const passend = (wunsch: string): string | null => {
    if (codes.includes(wunsch)) return wunsch;
    const haupt = wunsch.split('-')[0].toLowerCase();
    return codes.find((code) => code.split('-')[0].toLowerCase() === haupt) ?? null;
  };
  if (einstellung) {
    const gewaehlt = passend(einstellung);
    if (gewaehlt) return gewaehlt;
  }
  for (const wunsch of browser) {
    const gefunden = passend(wunsch);
    if (gefunden) return gefunden;
  }
  return passend('de') ?? codes[0] ?? 'de';
}

export function browserSprachen(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

let sprachenAnfrage: Promise<void> | null = null;

/**
 * Einmal je Sitzung. Eine leere Liste bei eingerichtetem Dienst heisst
 * „startet noch“ – dann darf der nächste Aufruf es wieder versuchen.
 */
export function sprachenLaden(): Promise<void> {
  const { sprachen, an } = useUebersetzen.getState();
  if (sprachen && (sprachen.length > 0 || !an)) return Promise.resolve();
  sprachenAnfrage ??= api.uebersetzen
    .sprachen()
    .then((antwort) => {
      useUebersetzen.setState({ an: antwort.an, sprachen: antwort.sprachen });
    })
    .catch(() => {
      /* offline – beim nächsten Öffnen */
    })
    .finally(() => {
      sprachenAnfrage = null;
    });
  return sprachenAnfrage;
}

/** Ob die Aktion „Übersetzen“ angeboten wird. */
export function uebersetzenMoeglich(state: Pick<UebersetzenState, 'an' | 'sprachen'>): boolean {
  return state.an && (state.sprachen?.length ?? 0) > 0;
}

/** Die Übersetzung, wenn sie zum aktuellen Text gehört und nicht ausgeblendet ist. */
export function sichtbareUebersetzung(
  state: Pick<UebersetzenState, 'fertig' | 'original'>,
  messageId: string,
  body: string | null | undefined,
): Uebersetzung | null {
  const fertig = state.fertig[messageId];
  if (!fertig || state.original[messageId] || fertig.zuText !== (body ?? '')) return null;
  return fertig;
}

/** Übersetzt eine Nachricht; wirft mit der Meldung des Servers. */
export async function nachrichtUebersetzen(messageId: string, body: string): Promise<void> {
  const state = useUebersetzen.getState();
  const ziel = zielSprache(leseZielEinstellung(), browserSprachen(), state.sprachen ?? []);
  const vorhanden = state.fertig[messageId];
  if (vorhanden && vorhanden.zuText === body && vorhanden.ziel === ziel) {
    originalZeigen(messageId, false);
    return;
  }
  useUebersetzen.setState((s) => ({ laeuft: { ...s.laeuft, [messageId]: true } }));
  try {
    const antwort = await api.uebersetzen.nachricht(messageId, ziel);
    useUebersetzen.setState((s) => {
      const original = { ...s.original };
      delete original[messageId];
      return {
        fertig: { ...s.fertig, [messageId]: { ...antwort, zuText: body } },
        original,
      };
    });
  } finally {
    useUebersetzen.setState((s) => {
      const laeuft = { ...s.laeuft };
      delete laeuft[messageId];
      return { laeuft };
    });
  }
}

export function originalZeigen(messageId: string, zeigen: boolean): void {
  useUebersetzen.setState((s) => {
    const original = { ...s.original };
    if (zeigen) original[messageId] = true;
    else delete original[messageId];
    return { original };
  });
}

/** Der Name einer Sprache in der Sprache der App, sonst der Code. */
export function sprachName(code: string | null, sprachen: readonly Sprache[] = []): string {
  if (!code) return '';
  try {
    const name = new Intl.DisplayNames(['de'], { type: 'language' }).of(code);
    if (name && name !== code) return name;
  } catch {
    /* alter Browser */
  }
  return sprachen.find((sprache) => sprache.code === code)?.name ?? code;
}
