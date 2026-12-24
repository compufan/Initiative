/**
 * Sprachpakete für das Übersetzen auf dem Gerät – Katalog, Ablage, Weg.
 *
 * Ein **Sprachpaket** ist eine Sprache mit beiden Richtungen über Englisch
 * (`xx>en` und `en>xx`, soweit Mozilla sie anbietet). Übersetzt wird über
 * Englisch als Brücke: Irisch → Deutsch braucht kein eigenes Modell, sondern
 * die Pakete beider Sprachen. Englisch selbst braucht kein Paket.
 *
 * Die Dateien liegen im Cache Storage unter `sprachpakete-v1`. WARUM nicht
 * im Medien-Speicher und WARUM ohne `initiative-` vorne: Der Medien-Speicher
 * räumt nach Grösse auf, und der Service Worker löscht beim Update jeden
 * `initiative-*`-Speicher, den er nicht kennt. Ein Sprachpaket soll aber
 * nur gehen, wenn die Person es entfernt.
 */

import { API_BASE, validAccessToken } from '../api.js';
import { dauerhaftAnfragen } from '../dauerhaft.js';
import { tr } from '../sprache.js';

export const PAKET_SPEICHER = 'sprachpakete-v1';
const API_PREFIX = '/api/v1';

export interface ModellDatei {
  typ: 'model' | 'lex' | 'vocab' | 'srcvocab' | 'trgvocab';
  name: string;
  groesse: number;
  sha256: string;
}

export interface Paar {
  von: string;
  nach: string;
  fassung: string;
  groesse: number;
  dateien: ModellDatei[];
}

export interface Katalog {
  an: boolean;
  stand: string;
  pakete: Paar[];
}

export interface Sprachpaket {
  code: string;
  paare: Paar[];
  groesse: number;
}

export const paarSchluessel = (paar: Pick<Paar, 'von' | 'nach'>) => `${paar.von}>${paar.nach}`;

/** Je Sprache (ausser Englisch) ihr Paket aus beiden Richtungen. */
export function sprachpakete(katalog: readonly Paar[]): Sprachpaket[] {
  const karte = new Map<string, Paar[]>();
  for (const paar of katalog) {
    const code = paar.von === 'en' ? paar.nach : paar.von;
    if (code === 'en') continue;
    karte.set(code, [...(karte.get(code) ?? []), paar]);
  }
  return [...karte.entries()].map(([code, paare]) => ({
    code,
    paare,
    groesse: paare.reduce((summe, p) => summe + p.groesse, 0),
  }));
}

/**
 * Welcher Code im Angebot passt zu einem Wunsch? `pt-BR` → `pt`, `zh` →
 * `zh-Hans`, `no` → `nb`. Genau zuerst, dann über die Hauptsprache.
 */
export function passenderCode(wunsch: string, angebot: readonly string[]): string | null {
  if (angebot.includes(wunsch)) return wunsch;
  const haupt = wunsch.split('-')[0].toLowerCase();
  const gleich = haupt === 'no' ? 'nb' : haupt;
  if (angebot.includes(gleich)) return gleich;
  if (haupt === 'zh') {
    const traditionell = /-(tw|hk|mo|hant)$/i.test(wunsch);
    const wahl = traditionell ? 'zh-Hant' : 'zh-Hans';
    if (angebot.includes(wahl)) return wahl;
  }
  return angebot.find((code) => code.split('-')[0].toLowerCase() === gleich) ?? null;
}

/** Die Modelle für `von → nach` auf dem Gerät, direkt oder über Englisch. */
export function benoetigtePaare(
  von: string,
  nach: string,
  katalog: readonly Paar[],
): Paar[] | null {
  const finde = (a: string, b: string) => katalog.find((p) => p.von === a && p.nach === b);
  const direkt = finde(von, nach);
  if (direkt) return [direkt];
  if (von === 'en' || nach === 'en') return null;
  const hin = finde(von, 'en');
  const her = finde('en', nach);
  return hin && her ? [hin, her] : null;
}

export type Weg =
  | { art: 'gleich' }
  | { art: 'geraet'; paare: Paar[] }
  | { art: 'paket-fehlt'; paare: Paar[]; sprachen: string[]; groesse: number }
  | { art: 'server'; quelle: string | null; ziel: string }
  | { art: 'keiner'; grund: string };

export interface WegLage {
  /** Erkannte Ausgangssprache (Katalog-Code) oder `null`. */
  quelle: string | null;
  /** Gewünschte Zielsprache. */
  ziel: string;
  /** Kann dieses Gerät überhaupt (WebAssembly, SIMD, Speicher, Katalog)? */
  geraetBereit: boolean;
  katalog: readonly Paar[];
  /** `von>nach` der vollständig abgelegten Paare. */
  installiert: ReadonlySet<string>;
  /** Codes, die der Server-Dienst anbietet (leer: kein Server-Weg). */
  serverSprachen: readonly string[];
}

/**
 * Gerät zuerst. Der Server nur, wenn das Gerät die Sprache nicht kann (oder
 * gar nicht übersetzen kann) und der Server sie anbietet. Kann das Gerät,
 * fehlt aber ein Paket, entscheidet die Person: herunterladen – der Text
 * geht dafür nicht an den Server.
 */
export function wegWaehlen(lage: WegLage): Weg {
  const geraetCodes = [...new Set(lage.katalog.flatMap((p) => [p.von, p.nach]))];
  const serverZiel = passenderCode(lage.ziel, lage.serverSprachen);
  const server = (): Weg | null => {
    if (!serverZiel) return null;
    if (lage.quelle === null) return { art: 'server', quelle: null, ziel: serverZiel };
    const quelle = passenderCode(lage.quelle, lage.serverSprachen);
    return quelle ? { art: 'server', quelle, ziel: serverZiel } : null;
  };

  if (lage.quelle !== null) {
    const zielGeraet = passenderCode(lage.ziel, geraetCodes) ?? lage.ziel;
    const quelleGeraet = passenderCode(lage.quelle, geraetCodes) ?? lage.quelle;
    if (quelleGeraet === zielGeraet) return { art: 'gleich' };
    const paare = lage.geraetBereit
      ? benoetigtePaare(quelleGeraet, zielGeraet, lage.katalog)
      : null;
    if (paare) {
      const fehlen = paare.filter((p) => !lage.installiert.has(paarSchluessel(p)));
      if (fehlen.length === 0) return { art: 'geraet', paare };
      const sprachen = [
        ...new Set(fehlen.map((p) => (p.von === 'en' ? p.nach : p.von)).filter((c) => c !== 'en')),
      ];
      return {
        art: 'paket-fehlt',
        paare,
        sprachen,
        groesse: fehlen.reduce((summe, p) => summe + p.groesse, 0),
      };
    }
  }
  const ueberServer = server();
  if (ueberServer) return ueberServer;
  if (lage.quelle === null) {
    return {
      art: 'keiner',
      grund: tr('Die Sprache dieser Nachricht ist nicht erkannt. Wähle sie bitte aus.'),
    };
  }
  if (lage.serverSprachen.length === 0) {
    return {
      art: 'keiner',
      grund: tr(
        'Für diese Sprachen gibt es kein Sprachpaket für das Gerät, und auf dem Server ist kein Übersetzungsdienst eingerichtet.',
      ),
    };
  }
  return {
    art: 'keiner',
    grund: tr('Diese Sprachen kann weder dieses Gerät noch der Server übersetzen.'),
  };
}

/* ---------- Ablage im Cache Storage ---------- */

const ablageAdresse = (sha256: string) => `https://sprachpakete.invalid/${sha256}`;

async function speicher(): Promise<Cache | null> {
  try {
    if (typeof caches === 'undefined') return null;
    dauerhaftAnfragen();
    return await caches.open(PAKET_SPEICHER);
  } catch {
    return null;
  }
}

/** Welche Paare vollständig auf dem Gerät liegen. */
export async function installiertePaare(katalog: readonly Paar[]): Promise<Set<string>> {
  const ablage = await speicher();
  const fertig = new Set<string>();
  if (!ablage) return fertig;
  const vorhanden = new Set((await ablage.keys()).map((anfrage) => anfrage.url));
  for (const paar of katalog) {
    if (paar.dateien.every((d) => vorhanden.has(ablageAdresse(d.sha256)))) {
      fertig.add(paarSchluessel(paar));
    }
  }
  return fertig;
}

/** Die Bytes einer abgelegten Datei – oder `null`. */
export async function dateiLesen(datei: ModellDatei): Promise<ArrayBuffer | null> {
  const ablage = await speicher();
  const antwort = await ablage?.match(ablageAdresse(datei.sha256));
  return antwort ? antwort.arrayBuffer() : null;
}

async function sha256Hex(daten: ArrayBuffer): Promise<string | null> {
  try {
    const summe = await crypto.subtle.digest('SHA-256', daten);
    return [...new Uint8Array(summe)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    // Ohne sicheren Kontext kein `crypto.subtle` – dann prüft eben nur der
    // Server (er liefert ohnehin nur Dateien mit passender Summe).
    return null;
  }
}

/**
 * Lädt die Dateien der Paare herunter, die noch fehlen. `fortschritt`
 * bekommt geladene und gesamte Bytes. Jede Datei wird gegen ihre sha256
 * geprüft, bevor sie abgelegt wird.
 */
export async function paareLaden(
  paare: readonly Paar[],
  fortschritt?: (geladen: number, gesamt: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const ablage = await speicher();
  if (!ablage) throw new Error(tr('Dieser Browser kann keine Sprachpakete speichern.'));
  const dateien = new Map<string, ModellDatei>();
  for (const paar of paare) for (const d of paar.dateien) dateien.set(d.sha256, d);
  const offen: ModellDatei[] = [];
  for (const d of dateien.values()) {
    if (!(await ablage.match(ablageAdresse(d.sha256)))) offen.push(d);
  }
  const gesamt = offen.reduce((summe, d) => summe + d.groesse, 0);
  let geladen = 0;
  fortschritt?.(0, gesamt);
  for (const datei of offen) {
    const token = await validAccessToken();
    const antwort = await fetch(
      `${API_BASE}${API_PREFIX}/uebersetzen/geraet/datei/${datei.sha256}`,
      {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal,
      },
    );
    if (!antwort.ok || !antwort.body) {
      let meldung = tr('Das Sprachpaket ließ sich nicht laden.');
      try {
        const rumpf = (await antwort.json()) as { error?: { message?: string } };
        meldung = rumpf.error?.message ?? meldung;
      } catch {
        /* keine Meldung im Rumpf */
      }
      throw new Error(meldung);
    }
    const leser = antwort.body.getReader();
    const teile: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await leser.read();
      if (done) break;
      teile.push(value);
      geladen += value.byteLength;
      fortschritt?.(geladen, gesamt);
    }
    const daten = await new Blob(teile as BlobPart[]).arrayBuffer();
    const summe = await sha256Hex(daten);
    if (daten.byteLength !== datei.groesse || (summe !== null && summe !== datei.sha256)) {
      throw new Error(tr('Das Sprachpaket kam beschädigt an. Bitte noch einmal versuchen.'));
    }
    await ablage.put(
      ablageAdresse(datei.sha256),
      new Response(daten, { headers: { 'content-length': String(daten.byteLength) } }),
    );
  }
}

/**
 * Entfernt die Dateien der Paare – aber keine, die ein anderes behaltenes
 * Paar noch braucht (Wortschätze teilen sich manche Richtungen).
 */
export async function paareEntfernen(
  paare: readonly Paar[],
  behalten: readonly Paar[],
): Promise<void> {
  const ablage = await speicher();
  if (!ablage) return;
  const gebraucht = new Set(behalten.flatMap((p) => p.dateien.map((d) => d.sha256)));
  for (const paar of paare) {
    for (const d of paar.dateien) {
      if (!gebraucht.has(d.sha256)) await ablage.delete(ablageAdresse(d.sha256));
    }
  }
}

/** Belegter Platz der Sprachpakete (Summe der Katalog-Grössen) und frei laut Browser. */
export async function speicherStand(
  katalog: readonly Paar[],
  installiert: ReadonlySet<string>,
): Promise<{ belegt: number; frei: number | null }> {
  const gezaehlt = new Set<string>();
  let belegt = 0;
  for (const paar of katalog) {
    if (!installiert.has(paarSchluessel(paar))) continue;
    for (const d of paar.dateien) {
      if (gezaehlt.has(d.sha256)) continue;
      gezaehlt.add(d.sha256);
      belegt += d.groesse;
    }
  }
  let frei: number | null = null;
  try {
    const schaetzung = await navigator.storage?.estimate?.();
    if (schaetzung?.quota !== undefined && schaetzung.usage !== undefined) {
      frei = Math.max(0, schaetzung.quota - schaetzung.usage);
    }
  } catch {
    /* nicht verfügbar */
  }
  return { belegt, frei };
}
