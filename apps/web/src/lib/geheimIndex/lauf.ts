/**
 * Verschlüsselte Dateien auf diesem Gerät erfassen.
 *
 * Der Server vergibt die Aufträge und weiss, welche Stücke schon da sind;
 * hier wird je Stück gelesen, blind gemacht, verschlüsselt und abgelegt. Geht
 * das Gerät mittendrin aus, macht es – oder ein anderes – beim nächsten
 * fehlenden Stück weiter. Eine Datei nach der anderen, die Rechenarbeit im
 * Worker; nur EIN Tab arbeitet (Web Locks).
 *
 * Zum Server gehen ausschliesslich HMAC-Token (mit dem Suchschlüssel des
 * Chats oder der Sammlung) und mit dem Dateischlüssel verschlüsselte Blobs
 * (`netz.ts`).
 */
import { ApiError, validAccessToken } from '../api.js';
import { schluesselFuer as chatSchluessel } from '../e2e/chats.js';
import { schluesselEiner } from '../e2e/dateiTausch.js';
import type { E2eDatei } from '../e2e/dateien.js';
import {
  blindTokens,
  dateiEntschluesseln,
  dateischluessel,
  unb64,
  type Epochenschluessel,
} from '../e2e/krypto.js';
import { schluesselFuer as sammlungsSchluessel } from '../e2e/sammlungen.js';
import { imSpeicher } from '../instanz.js';
import { aktivesPaket, katalogLaden, useSpracheZuText } from '../spracheZuText.js';
import { tonEntpacken, ABTASTRATE } from '../spracheZuText/audio.js';
import { sttFaehigkeit, umwandeln } from '../spracheZuText/geraet.js';
import { artVon, passagen, stufenVon } from './dokument.js';
import { geraet, SpeicherFehler, workerBeenden } from './geraet.js';
import {
  AUSSCHNITTE,
  inhaltEntschluesseln,
  inhaltVerschluesseln,
  kosinus,
  stauchen,
  type Inhalt,
  type Passage,
  type Stufe,
} from './inhalt.js';
import { BILDER_JE_STUECK, VideoBilder, zeitpunkte } from './medien.js';
import { netz, type GeraeteAuftrag, type Ort, type OrtToken } from './netz.js';
import { inhaltsToken } from './token.js';
import {
  einstellen,
  kannErfassen,
  modell,
  modellDateien,
  modelleLaden,
  useGeheimIndex,
} from './zustand.js';
import { tr } from '../sprache.js';

const MB = 1024 * 1024;
/** Grössere Dateien liest ein Handy nicht mehr ohne Not für den Arbeitsspeicher. */
const GROESSTE: Record<Stufe, number> = { text: 80 * MB, bild: 200 * MB, ton: 60 * MB };
const TON_MAX_MS = 30 * 60_000;
/** Ton: ein Stück sind zwei Minuten, eine Stelle 30 Sekunden (ein Whisper-Fenster). */
const TON_STUECK_S = 120;
const TON_STELLE_S = 30;
const TAKT_MS = 60_000;
/** Zwischen zwei Stücken Luft für die App. */
const ATEMPAUSE_MS = 80;
/** Fast gleiche Bilder eines Videos braucht es nicht zweimal. */
const GLEICHES_BILD = 0.97;

class NichtLesbar extends Error {}
/** Der Anspruch ist weg oder jemand hat pausiert – kein Fehler. */
class Aufhoeren extends Error {}

const schlafen = (ms: number) => new Promise((f) => setTimeout(f, ms));

/** Was dieses Gerät kann: Text immer, Bilder und Gesprochenes mit Modell. */
export function stufenHier(): Stufe[] {
  const stufen: Stufe[] = ['text'];
  if (modell('bild')) stufen.push('bild');
  if (sttFaehigkeit().bereit && aktivesPaket(useSpracheZuText.getState())) stufen.push('ton');
  return stufen;
}

/* ---------- Ein Auftrag ---------- */

async function ortSchluessel(ort: Ort): Promise<Epochenschluessel | null> {
  return (ort.art === 'chat' ? chatSchluessel : sammlungsSchluessel)(ort.ortId, ort.epoche).catch(
    () => null,
  );
}

async function blindMachen(orte: [Ort, Epochenschluessel][], text: string): Promise<OrtToken[]> {
  const token = inhaltsToken(text);
  const raus: OrtToken[] = [];
  for (const [ort, s] of orte) {
    raus.push({
      ortId: ort.ortId,
      epoche: ort.epoche,
      // Sortiert nach dem HMAC: Die Reihenfolge der Wörter verrät sonst etwas.
      token: (await blindTokens(s.suche, token)).sort(),
    });
  }
  return raus;
}

let zuletzt: { wurzel: string; datei: Blob } | null = null;

/** Die Datei entschlüsselt holen (die letzte bleibt für die nächste Stufe). */
async function dateiLaden(a: GeraeteAuftrag, meta: E2eDatei, signal: AbortSignal): Promise<Blob> {
  if (zuletzt?.wurzel === a.wurzelId) return zuletzt.datei;
  zuletzt = null;
  const k = await dateischluessel(unb64(meta.k));
  // Wurde erst nachträglich verschlüsselt, kann im Cache noch der Klartext
  // liegen – darum ohne ihn (und nichts Neues hinein).
  const holen = (headers?: Record<string, string>) =>
    fetch(a.url, { credentials: 'include', cache: 'no-store', signal, headers });
  let antwort = await holen();
  if (antwort.status === 401) {
    // Der Medien-Keks ist abgelaufen: mit dem Anmelde-Token.
    const token = await validAccessToken();
    if (token) antwort = await holen({ authorization: `Bearer ${token}` });
  }
  if (!antwort.ok) throw new Error(tr('Datei nicht ladbar ({status})', { status: antwort.status }));
  const datei = await dateiEntschluesseln(k, await antwort.blob(), meta.mime);
  zuletzt = { wurzel: a.wurzelId, datei };
  return datei;
}

type Leser = {
  gesamt: number;
  stueck: (nr: number) => Promise<Inhalt>;
  schliessen?: () => void;
};

async function mitVektoren(p: Passage[]): Promise<Inhalt> {
  const m = modell('text');
  if (!m || p.length === 0) return { passagen: p };
  const v = await geraet.texte(
    modellDateien(m),
    p.map((x) => x.text ?? ''),
  );
  return { modell: m.name, passagen: p.map((x, i) => ({ ...x, vektor: stauchen(v[i]!) })) };
}

async function leserFuer(stufe: Stufe, meta: E2eDatei, datei: Blob): Promise<Leser> {
  const art = artVon(meta);
  if (stufe === 'text') {
    const gesamt = await geraet.oeffnen(datei, art);
    return { gesamt, stueck: async (nr) => mitVektoren(await geraet.stueck(nr)) };
  }
  if (stufe === 'bild') {
    const m = modell('bild');
    if (!m) throw new Aufhoeren();
    const { modell: sha } = modellDateien(m);
    if (art === 'bild') {
      return {
        gesamt: 1,
        // Das ganze Foto und neun Ausschnitte: Kleine Dinge sieht das Modell
        // nur dort.
        stueck: async () => {
          const bild = await createImageBitmap(datei);
          try {
            const raus: Passage[] = [{ vektor: stauchen(await geraet.bild(sha, datei)) }];
            for (const [teil, [x, y, b, h]] of AUSSCHNITTE.entries()) {
              const stueck = await createImageBitmap(
                bild,
                Math.floor(x * bild.width),
                Math.floor(y * bild.height),
                Math.max(1, Math.floor(b * bild.width)),
                Math.max(1, Math.floor(h * bild.height)),
              );
              raus.push({ teil, vektor: stauchen(await geraet.bild(sha, stueck)) });
              await schlafen(ATEMPAUSE_MS);
            }
            return { modell: m.name, passagen: raus };
          } finally {
            bild.close();
          }
        },
      };
    }
    const video = await VideoBilder.oeffnen(datei);
    const stellen = zeitpunkte(video.dauerMs);
    return {
      gesamt: Math.ceil(stellen.length / BILDER_JE_STUECK),
      schliessen: () => video.schliessen(),
      stueck: async (nr) => {
        const raus: Passage[] = [];
        let vorher: Int8Array | null = null;
        for (const ms of stellen.slice(nr * BILDER_JE_STUECK, (nr + 1) * BILDER_JE_STUECK)) {
          const vektor = stauchen(await geraet.bild(sha, await video.bild(ms)));
          if (!vorher || kosinus(vorher, vektor) < GLEICHES_BILD) {
            raus.push({ von: ms, bis: ms, vektor });
            vorher = vektor;
          }
          await schlafen(ATEMPAUSE_MS);
        }
        return { modell: m.name, passagen: raus };
      },
    };
  }
  const paket = aktivesPaket(useSpracheZuText.getState());
  if (!paket) throw new Aufhoeren();
  const ton = await tonEntpacken(await datei.arrayBuffer());
  const jeStueck = TON_STUECK_S * ABTASTRATE;
  const jeStelle = TON_STELLE_S * ABTASTRATE;
  return {
    gesamt: Math.ceil(ton.length / jeStueck),
    stueck: async (nr) => {
      const raus: Passage[] = [];
      const ende = Math.min(ton.length, (nr + 1) * jeStueck);
      for (let pos = nr * jeStueck; pos < ende; pos += jeStelle) {
        const teil = ton.slice(pos, Math.min(ende, pos + jeStelle)) as Float32Array<ArrayBuffer>;
        if (teil.length < ABTASTRATE / 2) continue;
        const { text } = await umwandeln(teil, paket, { sprache: 'auto' });
        const von = Math.round((pos / ABTASTRATE) * 1000);
        const bis = Math.round(((pos + teil.length) / ABTASTRATE) * 1000);
        for (const t of passagen(text)) raus.push({ von, bis, text: t });
        await schlafen(ATEMPAUSE_MS);
      }
      return mitVektoren(raus);
    },
  };
}

/** `true`: erledigt; `false`: dieses Gerät kann gerade nicht (Schlüssel fehlt). */
async function erledigen(a: GeraeteAuftrag, weiter: () => boolean): Promise<boolean> {
  const meta = await schluesselEiner(a.attachmentId).catch(() => null);
  if (!meta) {
    await netz.freigeben(a, true).catch(() => undefined);
    return false;
  }
  const stufen = stufenVon(artVon(meta));
  const ohne = (['text', 'bild', 'ton'] as Stufe[]).filter((s) => !stufen.includes(s));
  if (!stufen.includes(a.stufe)) {
    await netz.fertig(a, 0, ohne, stufen.length === 0);
    return true;
  }

  const abbruch = new AbortController();
  let verloren = false;
  const verlaengern = setInterval(() => {
    netz.verlaengern(a).catch((fehler) => {
      if (fehler instanceof ApiError && fehler.status === 409) {
        verloren = true;
        abbruch.abort();
      }
    });
  }, TAKT_MS);
  const pruefen = () => {
    if (verloren || !weiter()) throw new Aufhoeren();
  };
  let leser: Leser | null = null;
  try {
    if (
      meta.size > GROESSTE[a.stufe] ||
      (a.stufe === 'ton' && (meta.durationMs ?? 0) > TON_MAX_MS)
    ) {
      throw new NichtLesbar();
    }
    const orte: [Ort, Epochenschluessel][] = [];
    for (const ort of a.orte) {
      const s = await ortSchluessel(ort);
      if (s) orte.push([ort, s]);
    }
    const datei = await dateiLaden(a, meta, abbruch.signal);
    pruefen();
    try {
      leser = await leserFuer(a.stufe, meta, datei);
    } catch (fehler) {
      if (fehler instanceof SpeicherFehler || fehler instanceof Aufhoeren) throw fehler;
      // Kaputt, mit Kennwort geschützt oder ein Format, das der Browser nicht kennt.
      throw new NichtLesbar();
    }
    const da = new Set(a.stuecke);
    let fehlend = Array.from({ length: leser.gesamt }, (_, i) => i).filter((i) => !da.has(i));
    for (let runde = 0; runde < 3; runde += 1) {
      for (const nr of fehlend) {
        pruefen();
        const inhalt = await leser.stueck(nr);
        pruefen();
        const text = inhalt.passagen.map((p) => p.text ?? '').join(' ');
        await netz.stueck(
          a,
          nr,
          await inhaltVerschluesseln(meta.k, a.wurzelId, a.stufe, nr, inhalt),
          text.trim() ? await blindMachen(orte, text) : [],
        );
        await schlafen(ATEMPAUSE_MS);
      }
      ({ fehlend } = await netz.fertig(a, leser.gesamt, ohne, false));
      if (fehlend.length === 0) break;
    }
    return true;
  } catch (fehler) {
    if (fehler instanceof NichtLesbar) {
      await netz.fertig(a, 0, ohne, true);
      return true;
    }
    // Pause, Netz weg, Speicher knapp: Was da ist, bleibt; der Anspruch geht
    // zurück. Ist etwas an dieser Datei, kommt sie erst in einer Stunde wieder.
    // (TypeError: `fetch` ohne Netz.)
    const spaeter = !(
      fehler instanceof Aufhoeren ||
      fehler instanceof SpeicherFehler ||
      fehler instanceof TypeError ||
      fehler instanceof ApiError
    );
    if (!verloren) await netz.freigeben(a, spaeter).catch(() => undefined);
    throw fehler;
  } finally {
    clearInterval(verlaengern);
    leser?.schliessen?.();
    if (a.stufe === 'text') await geraet.schliessen().catch(() => undefined);
  }
}

/**
 * Token für neue Orte: Liegt eine schon erfasste Datei jetzt auch in einer
 * anderen verschlüsselten Sammlung oder einem anderen Chat, rechnet das Gerät
 * sie aus dem eigenen (entschlüsselten) Blob – ohne die Datei neu zu lesen.
 */
async function nachreichen(weiter: () => boolean): Promise<void> {
  for (let runde = 0; runde < 20 && weiter(); runde += 1) {
    const liste = await netz.nachtraege();
    const fertig: Parameters<typeof netz.nachtragen>[0] = [];
    for (const n of liste) {
      const meta = await schluesselEiner(n.attachmentId).catch(() => null);
      const s = meta && (await ortSchluessel(n.ort));
      if (!meta || !s) continue;
      const inhalt = await inhaltEntschluesseln(
        meta.k,
        n.wurzelId,
        n.stufe,
        n.stueck,
        n.blob,
      ).catch(() => null);
      if (!inhalt) continue;
      const text = inhalt.passagen.map((p) => p.text ?? '').join(' ');
      const [token] = await blindMachen([[n.ort, s]], text);
      fertig.push({ ...pick(n), token: token! });
    }
    if (fertig.length === 0) return;
    await netz.nachtragen(fertig);
  }
}
const pick = (n: { wurzelId: string; stufe: Stufe; stueck: number; nr: number }) => ({
  wurzelId: n.wurzelId,
  stufe: n.stufe,
  stueck: n.stueck,
  nr: n.nr,
});

/* ---------- Der Lauf ---------- */

const MERKER = () => imSpeicher('initiative.geheimindex.lauf');

/**
 * Stirbt der Tab mitten in der Arbeit (iOS beendet Seiten ohne Meldung, wenn
 * der Speicher knapp wird), steht der Merker noch da. Beim zweiten Mal
 * hintereinander hört das Gerät von selbst auf, statt wieder abzustürzen.
 */
function abgestuerzt(): boolean {
  try {
    const n = Number(localStorage.getItem(MERKER()) ?? 0);
    return n >= 2;
  } catch {
    return false;
  }
}
function merken(an: boolean): void {
  try {
    if (an) localStorage.setItem(MERKER(), String(Number(localStorage.getItem(MERKER()) ?? 0) + 1));
    else localStorage.removeItem(MERKER());
  } catch {
    /* privates Fenster */
  }
}

let laeuft = false;
let takt: ReturnType<typeof setInterval> | null = null;
/** Familien, für die hier gerade der Schlüssel fehlt. */
let ausser: string[] = [];

async function standHolen(): Promise<void> {
  const stand = await netz.stand(stufenHier()).catch(() => null);
  if (stand) useGeheimIndex.setState({ stand });
}

async function arbeiten(): Promise<void> {
  const konto = useGeheimIndex.getState().konto;
  const weiter = () => {
    const s = useGeheimIndex.getState();
    return s.an && !s.pause && s.konto === konto && konto !== null;
  };
  await modelleLaden();
  if (!useSpracheZuText.getState().katalog) await katalogLaden().catch(() => undefined);
  await standHolen();
  if (abgestuerzt()) {
    merken(false);
    einstellen({
      pause: true,
      grund: tr(
        'Beim Erfassen ist die App zweimal beendet worden, vermutlich reicht der Arbeitsspeicher nicht. Entferne ein Suchmodell oder nimm ein anderes Gerät, dann „Weiter“.',
      ),
    });
    return;
  }
  merken(true);
  useGeheimIndex.setState({ laeuft: true });
  try {
    while (weiter()) {
      const a = await netz.anspruch(stufenHier(), ausser);
      if (!a) break;
      if (!(await erledigen(a, weiter))) ausser.push(a.wurzelId);
      await standHolen();
      await schlafen(ATEMPAUSE_MS);
    }
    if (weiter()) await nachreichen(weiter);
  } catch (fehler) {
    if (fehler instanceof SpeicherFehler) {
      workerBeenden();
      einstellen({
        pause: true,
        grund: tr(
          'Der Arbeitsspeicher reicht gerade nicht. Schliesse andere Apps oder entferne ein Suchmodell, dann „Weiter“.',
        ),
      });
    } else if (
      !(fehler instanceof Aufhoeren) &&
      !(fehler instanceof DOMException && fehler.name === 'AbortError') &&
      !(fehler instanceof ApiError)
    ) {
      // Netz weg und dergleichen: beim nächsten Takt wieder.
      console.warn('Erfassen unterbrochen', fehler);
    }
  } finally {
    zuletzt = null;
    merken(false);
    useGeheimIndex.setState({ laeuft: false });
  }
}

/** Eine Runde, wenn eingeschaltet, nicht pausiert und kein anderer Tab dran ist. */
export async function anstossen(): Promise<void> {
  const s = useGeheimIndex.getState();
  if (laeuft || !s.an || s.pause || !s.konto || kannErfassen()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  laeuft = true;
  try {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      await navigator.locks.request(
        imSpeicher('initiative-geheimindex'),
        { ifAvailable: true },
        async (sperre) => {
          if (sperre) await arbeiten();
          else await standHolen();
        },
      );
    } else await arbeiten();
  } finally {
    laeuft = false;
  }
}

export function starten(): void {
  if (takt) return;
  takt = setInterval(() => void anstossen().catch(() => undefined), TAKT_MS);
  // Nach einer Stunde sind fehlende Schlüssel vielleicht da.
  setInterval(() => (ausser = []), 60 * TAKT_MS);
  window.addEventListener('online', () => void anstossen().catch(() => undefined));
  // Sauber verlassen ist kein Absturz.
  window.addEventListener('pagehide', () => merken(false));
  useGeheimIndex.subscribe((neu, alt) => {
    if (neu.konto !== alt.konto || (alt.an && !neu.an) || (!alt.pause && neu.pause)) {
      ausser = [];
      zuletzt = null;
      if (!neu.an || neu.konto !== alt.konto) workerBeenden();
    }
  });
  void anstossen().catch(() => undefined);
}
