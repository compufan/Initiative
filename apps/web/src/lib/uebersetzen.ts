import { create } from 'zustand';
import { ohneFormatierung } from '@initiative/shared';
import { api } from './api.js';
import { aufDemGeraetUebersetzen, geraetFaehigkeit } from './uebersetzen/geraet.js';
import {
  installiertePaare,
  paarSchluessel,
  paareEntfernen,
  paareLaden,
  sprachpakete,
  wegWaehlen,
  type Paar,
  type Weg,
} from './uebersetzen/pakete.js';
import { spracheErkennen } from './uebersetzen/spracherkennung.js';
import { gebiet, tr } from './sprache.js';

/**
 * Nachrichten übersetzen – einzeln, auf Wunsch, auf zwei Wegen.
 *
 * 1. **Auf dem Gerät** (zuerst): Mozillas Bergamot im Web Worker mit
 *    Sprachpaketen, die die Person in den Einstellungen herunterlädt. Der
 *    Text verlässt das Gerät nicht.
 * 2. **Auf dem eigenen Server**, nur für Sprachen, die das Gerät nicht kann
 *    (etwa Irisch) oder wenn das Gerät gar nicht übersetzen kann (kein
 *    WebAssembly-SIMD, zu wenig Speicher). Kein Text geht an Dritte.
 *
 * Die Entscheidung trifft `wegWaehlen` (in `uebersetzen/pakete.ts`). Vor dem
 * Übersetzen fragt ein kleines Blatt nach Ausgangs- und Zielsprache
 * (`UebersetzenWahl`); `uebersetzenPlanen` sagt ihm, welcher Weg es wird –
 * Gerät, erst Sprachpaket laden, oder der eigene Server.
 *
 * Bewusst KEIN „ganzen Chat automatisch übersetzen“: Auf dem Gerät kostet
 * jede Nachricht Akku, auf dem Server Rechenzeit – auch die, die niemand
 * lesen will.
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
  /** Wo übersetzt wurde – für den Hinweis unter der Übersetzung. */
  weg?: 'geraet' | 'server';
}

export interface FehlendesPaket {
  sprachen: string[];
  groesse: number;
  paare: Paar[];
  zuText: string;
  /** Die Wahl aus dem Blatt – nach dem Laden gilt sie weiter. */
  wahl?: UebersetzenWahl;
}

/** Was die Person im Blatt gewählt hat; `quelle: null` = automatisch erkennen. */
export interface UebersetzenWahl {
  quelle: string | null;
  ziel: string;
}

interface UebersetzenState {
  /** Server-Sprachen; `null`: noch nicht gefragt. */
  sprachen: Sprache[] | null;
  /** Ob der Server einen Übersetzungsdienst hat. */
  an: boolean;
  /** Ob der Server Sprachpakete für das Gerät ausliefert. */
  geraet: boolean;
  /** Der Modellkatalog für das Gerät; `null`: (noch) keiner. */
  katalog: Paar[] | null;
  /** `von>nach` der Paare, die vollständig auf dem Gerät liegen. */
  installiert: ReadonlySet<string>;
  /** Je Sprachcode der laufende Download in Bytes. */
  laden: Record<string, { geladen: number; gesamt: number }>;
  /** Je Nachricht die letzte Übersetzung. */
  fertig: Record<string, Uebersetzung>;
  /** Nachrichten, bei denen gerade das Original gezeigt wird. */
  original: Record<string, true>;
  laeuft: Record<string, true>;
  /** Nachrichten, für die erst ein Sprachpaket fehlt. */
  fehlt: Record<string, FehlendesPaket>;
}

export const useUebersetzen = create<UebersetzenState>(() => ({
  sprachen: null,
  an: false,
  geraet: false,
  katalog: null,
  installiert: new Set<string>(),
  laden: {},
  fertig: {},
  original: {},
  laeuft: {},
  fehlt: {},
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
 * Browsersprache, die verfügbar ist, sonst Deutsch (die Sprache der App).
 * `pt-BR` passt auf `pt`, wenn nur das da ist – und umgekehrt `zh` auf
 * `zh-Hans`.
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

/** Ob das Gerät selbst übersetzen kann (Fähigkeit + Katalog vom Server). */
export function geraetMoeglich(state: Pick<UebersetzenState, 'geraet' | 'katalog'>): boolean {
  return state.geraet && (state.katalog?.length ?? 0) > 0 && geraetFaehigkeit().bereit;
}

/**
 * Alle Zielsprachen: was das Gerät kann (Englisch und jede Sprache mit
 * `en>xx`) und was der Server anbietet, ohne Doppel.
 */
export function zielSprachen(
  state: Pick<UebersetzenState, 'geraet' | 'katalog' | 'sprachen' | 'an'>,
): Sprache[] {
  const codes = new Set<string>();
  if (geraetMoeglich(state)) {
    codes.add('en');
    for (const paar of state.katalog ?? []) if (paar.von === 'en') codes.add(paar.nach);
  }
  if (state.an) for (const sprache of state.sprachen ?? []) codes.add(sprache.code);
  return [...codes]
    .map((code) => ({ code, name: sprachName(code, state.sprachen ?? []) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/**
 * Alle Ausgangssprachen: was das Gerät in irgendeiner Richtung kann und was
 * der Server anbietet, ohne Doppel.
 */
export function quellSprachen(
  state: Pick<UebersetzenState, 'geraet' | 'katalog' | 'sprachen' | 'an'>,
): Sprache[] {
  const codes = new Set<string>();
  if (geraetMoeglich(state)) {
    codes.add('en');
    for (const paar of state.katalog ?? []) {
      codes.add(paar.von);
      codes.add(paar.nach);
    }
  }
  if (state.an) for (const sprache of state.sprachen ?? []) codes.add(sprache.code);
  return [...codes]
    .map((code) => ({ code, name: sprachName(code, state.sprachen ?? []) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export interface UebersetzenPlan {
  /** Der Text ohne Formatierungsmarken, so wie er übersetzt wird. */
  text: string;
  /** Die erkannte Sprache, falls automatisch gewählt. */
  erkannt: string | null;
  quelle: string | null;
  ziel: string;
  weg: Weg;
}

/**
 * Welcher Weg es mit dieser Wahl wird – ohne etwas zu tun. Das Blatt zeigt
 * daran, was gleich passiert (Gerät, Paket laden, eigener Server).
 */
export function uebersetzenPlanen(
  body: string,
  wahl: UebersetzenWahl,
  state: Pick<
    UebersetzenState,
    'geraet' | 'katalog' | 'sprachen' | 'an' | 'installiert'
  > = useUebersetzen.getState(),
): UebersetzenPlan {
  // Ohne Formatierungsmarken – wie auf dem Server: Spoiler bleiben verdeckt.
  const text = ohneFormatierung(body.trim()).trim();
  const erkannt = wahl.quelle === null && text ? (spracheErkennen(text)?.code ?? null) : null;
  const quelle = wahl.quelle ?? erkannt;
  const weg: Weg = !text
    ? { art: 'keiner', grund: tr('Hier gibt es keinen Text zu übersetzen.') }
    : wegWaehlen({
        quelle,
        ziel: wahl.ziel,
        geraetBereit: geraetMoeglich(state),
        katalog: state.katalog ?? [],
        installiert: state.installiert,
        serverSprachen: state.an ? (state.sprachen ?? []).map((s) => s.code) : [],
      });
  return { text, erkannt, quelle, ziel: wahl.ziel, weg };
}

/** Die Wahl, mit der das Blatt aufgeht: automatisch → zuletzt gewählte Zielsprache. */
export function startWahl(
  state: Pick<
    UebersetzenState,
    'geraet' | 'katalog' | 'sprachen' | 'an'
  > = useUebersetzen.getState(),
): UebersetzenWahl {
  return {
    quelle: null,
    ziel: zielSprache(leseZielEinstellung(), browserSprachen(), zielSprachen(state)),
  };
}

let sprachenAnfrage: Promise<void> | null = null;

/**
 * Einmal je Sitzung. Eine leere Server-Liste bei eingerichtetem Dienst heisst
 * „startet noch“ – dann darf der nächste Aufruf es wieder versuchen.
 */
export function sprachenLaden(): Promise<void> {
  const { sprachen, an, geraet, katalog } = useUebersetzen.getState();
  const serverFertig = sprachen !== null && (sprachen.length > 0 || !an);
  const geraetFertig = !geraet || katalog !== null;
  if (serverFertig && geraetFertig) return Promise.resolve();
  sprachenAnfrage ??= api.uebersetzen
    .sprachen()
    .then(async (antwort) => {
      useUebersetzen.setState({
        an: antwort.an,
        sprachen: antwort.sprachen,
        geraet: Boolean(antwort.geraet),
      });
      if (antwort.geraet && geraetFaehigkeit().bereit) await katalogLaden();
    })
    .catch(() => {
      /* offline – beim nächsten Öffnen */
    })
    .finally(() => {
      sprachenAnfrage = null;
    });
  return sprachenAnfrage;
}

async function katalogLaden(): Promise<void> {
  const katalog = await api.uebersetzen.katalog();
  const pakete = katalog.an ? katalog.pakete : [];
  useUebersetzen.setState({ katalog: pakete, installiert: await installiertePaare(pakete) });
}

/** Ob die Aktion „Übersetzen“ angeboten wird. */
export function uebersetzenMoeglich(
  state: Pick<UebersetzenState, 'an' | 'sprachen' | 'geraet' | 'katalog'>,
): boolean {
  return (state.an && (state.sprachen?.length ?? 0) > 0) || geraetMoeglich(state);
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

function mitLauf<T>(messageId: string, arbeit: () => Promise<T>): Promise<T> {
  useUebersetzen.setState((s) => ({ laeuft: { ...s.laeuft, [messageId]: true } }));
  return arbeit().finally(() => {
    useUebersetzen.setState((s) => {
      const laeuft = { ...s.laeuft };
      delete laeuft[messageId];
      return { laeuft };
    });
  });
}

function ablegen(messageId: string, uebersetzung: Uebersetzung): void {
  useUebersetzen.setState((s) => {
    const original = { ...s.original };
    delete original[messageId];
    const fehlt = { ...s.fehlt };
    delete fehlt[messageId];
    return { fertig: { ...s.fertig, [messageId]: uebersetzung }, original, fehlt };
  });
}

/**
 * Übersetzt eine Nachricht; wirft mit einer lesbaren Meldung. Fehlt auf dem
 * Gerät nur ein Sprachpaket, merkt sie sich das (`fehlt`) – mit
 * `paketLaden` (die Person hat im Blatt zugestimmt) wird es gleich geladen,
 * sonst bietet die Zeile unter der Nachricht das Herunterladen an.
 */
export async function nachrichtUebersetzen(
  messageId: string,
  body: string,
  wahl: UebersetzenWahl = startWahl(),
  paketLaden = false,
): Promise<void> {
  const state = useUebersetzen.getState();
  const ziel = wahl.ziel;
  const vorhanden = state.fertig[messageId];
  if (
    vorhanden &&
    vorhanden.zuText === body &&
    vorhanden.ziel === ziel &&
    (wahl.quelle === null || vorhanden.quelle === wahl.quelle)
  ) {
    originalZeigen(messageId, false);
    return;
  }
  const { text, quelle, weg } = uebersetzenPlanen(body, wahl, state);

  switch (weg.art) {
    case 'gleich':
      throw new Error(
        tr('Die Nachricht ist schon auf {sprachName}.', {
          sprachName: sprachName(ziel, state.sprachen ?? []),
        }),
      );
    case 'keiner':
      throw new Error(weg.grund);
    case 'paket-fehlt':
      useUebersetzen.setState((s) => ({
        fehlt: {
          ...s.fehlt,
          [messageId]: {
            sprachen: weg.sprachen,
            groesse: weg.groesse,
            paare: weg.paare,
            zuText: body,
            wahl,
          },
        },
      }));
      if (paketLaden) await paketLadenUndUebersetzen(messageId, body);
      return;
    case 'geraet':
      await mitLauf(messageId, async () => {
        const fertig = await aufDemGeraetUebersetzen(text, weg.paare);
        ablegen(messageId, {
          text: fertig,
          quelle,
          ziel,
          zuText: body,
          weg: 'geraet',
        });
      });
      return;
    case 'server':
      await mitLauf(messageId, async () => {
        const antwort = await api.uebersetzen.nachricht(messageId, weg.ziel, weg.quelle);
        ablegen(messageId, { ...antwort, zuText: body, weg: 'server' });
      });
  }
}

/** „Herunterladen und übersetzen“ aus der Zeile unter der Nachricht. */
export async function paketLadenUndUebersetzen(messageId: string, body: string): Promise<void> {
  const fehlt = useUebersetzen.getState().fehlt[messageId];
  if (!fehlt) return nachrichtUebersetzen(messageId, body);
  await mitLauf(messageId, () => paareMitFortschritt(fehlt.sprachen.join(','), fehlt.paare));
  await nachrichtUebersetzen(messageId, body, fehlt.wahl);
}

/** Paare laden, mit Fortschritt unter `laden[schluessel]`. */
export async function paareMitFortschritt(
  schluessel: string,
  paare: readonly Paar[],
): Promise<void> {
  try {
    await paareLaden(paare, (geladen, gesamt) =>
      useUebersetzen.setState((s) => ({
        laden: { ...s.laden, [schluessel]: { geladen, gesamt } },
      })),
    );
  } finally {
    const katalog = useUebersetzen.getState().katalog ?? [];
    const installiert = await installiertePaare(katalog);
    useUebersetzen.setState((s) => {
      const laden = { ...s.laden };
      delete laden[schluessel];
      return { laden, installiert };
    });
  }
}

/** Ein Sprachpaket (beide Richtungen über Englisch) herunterladen. */
export async function sprachpaketLaden(code: string): Promise<void> {
  const paket = sprachpakete(useUebersetzen.getState().katalog ?? []).find((p) => p.code === code);
  if (!paket) throw new Error(tr('Dieses Sprachpaket gibt es nicht.'));
  await paareMitFortschritt(code, paket.paare);
}

/** Ein Sprachpaket vom Gerät entfernen. */
export async function sprachpaketEntfernen(code: string): Promise<void> {
  const { katalog, installiert } = useUebersetzen.getState();
  const alle = sprachpakete(katalog ?? []);
  const paket = alle.find((p) => p.code === code);
  if (!paket) return;
  const behalten = alle
    .filter((p) => p.code !== code)
    .flatMap((p) => p.paare)
    .filter((p) => installiert.has(paarSchluessel(p)));
  await paareEntfernen(paket.paare, behalten);
  useUebersetzen.setState({ installiert: await installiertePaare(katalog ?? []) });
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
    const name = new Intl.DisplayNames([gebiet()], { type: 'language' }).of(code);
    if (name && name !== code) return name;
  } catch {
    /* alter Browser */
  }
  return sprachen.find((sprache) => sprache.code === code)?.name ?? code;
}
