/**
 * Suchen in dem, was Geräte aus verschlüsselten Dateien gelesen haben.
 *
 * Das Gerät gleicht vorab ALLE undurchsichtigen Stücke der Dateien ab, die
 * es öffnen darf (`/inhalt/geheim`), und sucht dann selbst. Der Server sieht
 * daran nicht, wonach gesucht wird und was passt – würde es erst nach der
 * Suche die passenden holen, sähe er genau das. Bei jedem Abgleich fällt weg,
 * was der Server nicht mehr nennt (Zugriff verloren, gelöscht, ausgenommen).
 *
 * In IndexedDB liegen nur die verschlüsselten Blobs, je Instanz eine
 * Datenbank, je Konto eigene Einträge; Abmelden löscht sie
 * (`lib/db.ts::clearOfflineData`). Entschlüsseltes bleibt im Arbeitsspeicher.
 */
import { bewerten, suchAnfrage } from '@initiative/shared';
import type { DateiTreffer } from '../../modules/files/dateiSuche.js';
import type { E2eDatei } from '../e2e/dateien.js';
import { schluesselHolen } from '../e2e/dateiTausch.js';
import { geheimLesen } from '../e2e/schluesselbund.js';
import { klarSucheErlaubt } from '../e2e/sucheEinstellung.js';
import { imSpeicher } from '../instanz.js';
import { geraet } from './geraet.js';
import type { Fundstellen, Stelle } from '../../modules/files/fundstellen.js';
import { AUSSCHNITTE, inhaltEntschluesseln, naehe, type Inhalt, type Stufe } from './inhalt.js';
import { netz, type GeheimeDatei, type GeheimerBlob } from './netz.js';
import { GEHEIM_DB } from './schalter.js';
import { modell, modellDateien, modelleLaden, useGeheimIndex } from './zustand.js';

/** So lange gilt ein Abgleich. */
const FRISCH_MS = 60_000;
/** Mehr hält dieses Gerät nicht bereit (Zeichen der Blobs; neueste zuerst). */
const HOECHSTENS = 60_000_000;
/** Schwellen wie auf dem Server (`services/inhalt/vektoren.rs`). */
const SCHWELLE_TEXT = 0.42;
const SCHWELLE_BILD = 0.045;
const SCHWELLE_VIDEOBILD = 0.055;

interface Abgelegt {
  schluessel: string;
  stand: string;
  stuecke: GeheimerBlob[];
}

interface Geladen {
  stand: string;
  teile: { stufe: Stufe; inhalt: Inhalt }[];
}

let konto: string | null = useGeheimIndex.getState().konto;
let dateien: GeheimeDatei[] = [];
let am = 0;
let lauf: Promise<void> | null = null;
const klar = new Map<string, Geladen>();

function vergessen(neu: string | null): void {
  konto = neu;
  dateien = [];
  am = 0;
  lauf = null;
  klar.clear();
}
useGeheimIndex.subscribe((s) => {
  if (s.konto !== konto) vergessen(s.konto);
});

/* ---------- Ablage ---------- */

function db(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((fertig) => {
    try {
      const r = indexedDB.open(imSpeicher(GEHEIM_DB), 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs', { keyPath: 'schluessel' });
      r.onsuccess = () => {
        // Abmelden löscht die Datenbank – offen gehalten bliebe sie stehen.
        r.result.onversionchange = () => r.result.close();
        fertig(r.result);
      };
      r.onerror = () => fertig(null);
      r.onblocked = () => fertig(null);
    } catch {
      fertig(null);
    }
  });
}

async function mitAblage<T>(
  art: IDBTransactionMode,
  f: (s: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const d = await db();
  if (!d) return undefined;
  try {
    return await new Promise<T | undefined>((fertig, nein) => {
      const tx = d.transaction('blobs', art);
      const r = f(tx.objectStore('blobs'));
      tx.oncomplete = () => fertig(r ? r.result : undefined);
      tx.onerror = () => nein(tx.error);
      tx.onabort = () => nein(tx.error);
    });
  } catch {
    return undefined;
  } finally {
    d.close();
  }
}

/* ---------- Abgleich ---------- */

/** Holt Neues, wirft Weggefallenes weg. Höchstens einmal je Minute. */
export function abgleichen(): Promise<void> {
  if (!konto || Date.now() - am < FRISCH_MS) return Promise.resolve();
  const wer = konto;
  lauf ??= abgleich(wer).finally(() => {
    if (konto === wer) lauf = null;
  });
  return lauf;
}

async function abgleich(wer: string): Promise<void> {
  const liste: GeheimeDatei[] = [];
  let cursor: string | undefined;
  do {
    const seite = await netz.geheim(cursor);
    liste.push(...seite.items);
    cursor = seite.nextCursor ?? undefined;
  } while (cursor && liste.length < 20_000);
  if (konto !== wer) return;

  const vorne = `${wer}|`;
  const alt = new Map(
    ((await mitAblage<Abgelegt[]>('readonly', (s) => s.getAll())) ?? []).map((a) => [
      a.schluessel,
      a,
    ]),
  );
  const soll = new Map(liste.map((d) => [vorne + d.wurzelId, d.stand]));
  const weg = [...alt.values()].filter((a) => soll.get(a.schluessel) !== a.stand);
  const fehlt = liste.filter((d) => alt.get(vorne + d.wurzelId)?.stand !== d.stand);
  await mitAblage('readwrite', (s) => {
    for (const a of weg) s.delete(a.schluessel);
  });
  for (const a of weg) alt.delete(a.schluessel);
  for (let i = 0; i < fehlt.length; i += 50) {
    const teil = fehlt.slice(i, i + 50);
    const blobs = await netz.blobs(teil.map((d) => d.wurzelId));
    if (konto !== wer) return;
    const neu = teil.map((d) => ({
      schluessel: vorne + d.wurzelId,
      stand: d.stand,
      stuecke: blobs.filter((b) => b.wurzelId === d.wurzelId),
    }));
    await mitAblage('readwrite', (s) => {
      for (const n of neu) s.put(n);
    });
    for (const n of neu) alt.set(n.schluessel, n);
  }
  if (konto !== wer) return;

  // Entschlüsseln, was neu ist. Schlüssel gibt es nur für Dateien, die man öffnen darf.
  const da = new Set(liste.map((d) => d.wurzelId));
  for (const w of klar.keys()) if (!da.has(w)) klar.delete(w);
  const offen = liste.filter((d) => klar.get(d.wurzelId)?.stand !== d.stand);
  const schluessel = await schluesselHolenAlle(offen.map((d) => d.attachment.id));
  let zeichen = 0;
  for (const d of offen) {
    const a = alt.get(vorne + d.wurzelId);
    const meta = schluessel.get(d.attachment.id);
    if (!a || !meta) continue;
    zeichen += a.stuecke.reduce((s, b) => s + b.blob.length, 0);
    if (zeichen > HOECHSTENS) break;
    const teile: Geladen['teile'] = [];
    for (const b of a.stuecke) {
      const inhalt = await inhaltEntschluesseln(
        meta.k,
        d.wurzelId,
        b.stufe,
        b.stueck,
        b.blob,
      ).catch(() => null);
      if (inhalt) teile.push({ stufe: b.stufe, inhalt });
    }
    if (konto !== wer) return;
    klar.set(d.wurzelId, { stand: d.stand, teile });
  }
  dateien = liste;
  am = Date.now();
}

/** Schlüssel: erst die Ablage des Geräts (Chat-Dateien), dann der Server. */
async function schluesselHolenAlle(ids: string[]): Promise<Map<string, E2eDatei>> {
  const raus = new Map<string, E2eDatei>();
  const fehlt: string[] = [];
  for (const id of ids) {
    const lokal = await geheimLesen(`dateimeta:${id}`).catch(() => undefined);
    if (lokal) raus.set(id, JSON.parse(new TextDecoder().decode(lokal)) as E2eDatei);
    else fehlt.push(id);
  }
  if (fehlt.length > 0) for (const [id, m] of await schluesselHolen(fehlt)) raus.set(id, m);
  return raus;
}

/* ---------- Suchen ---------- */

export interface GeheimFilter {
  von?: string | null;
  bis?: string | null;
  person?: string | null;
  sammlung?: string | null;
}

export interface GeheimErgebnis {
  treffer: DateiTreffer[];
  /** Wie viele verschlüsselte Dateien mit erfasstem Inhalt es gibt. */
  dateien: number;
  /** Der Suchtext ging zum Einbetten an den Server. */
  serverFrage: boolean;
}

interface Fragen {
  text?: { modell: string; werte: ArrayLike<number> };
  bild?: { modell: string; werte: ArrayLike<number> };
  server: boolean;
}

/** Die Frage als Vektor: auf dem Gerät, sonst – nur der Suchtext – vom Server. */
async function frageVektoren(q: string): Promise<Fragen> {
  const raus: Fragen = { server: false };
  const vorhanden = new Set(
    [...klar.values()].flatMap((g) =>
      g.teile.filter((t) => t.inhalt.modell).map((t) => (t.stufe === 'bild' ? 'bild' : 'text')),
    ),
  );
  const m = modell('text');
  if (vorhanden.has('text') && m) {
    const [v] = await geraet.texte(modellDateien(m), [q]).catch(() => []);
    if (v) raus.text = { modell: m.name, werte: v };
  }
  // Das Textmodell zu den Bildern ist 443 MB gross – das rechnet nur der Server.
  const fehlt = (['text', 'bild'] as const).filter((s) => vorhanden.has(s) && !raus[s]);
  if (fehlt.length > 0 && klarSucheErlaubt()) {
    const v = await netz.anfrageVektor(q, fehlt).catch(() => null);
    if (v?.text) raus.text = v.text;
    if (v?.bild) raus.bild = v.bild;
    raus.server = v != null;
  }
  return raus;
}

const klammern = (x: number, von: number, bis: number) => Math.min(bis, Math.max(von, x));

/** Wie gut ein Foto passt (Ganzes und bester Teil gemittelt), und welcher Teil. */
function fotoWerte(passagen: Inhalt['passagen'], frage: ArrayLike<number>) {
  const ganzes = passagen.find((p) => p.vektor && p.von === undefined && p.teil === undefined);
  if (!ganzes) return null;
  const ganz = naehe(ganzes.vektor!, frage);
  let teil: number | undefined;
  let bester = -1;
  for (const p of passagen) {
    if (!p.vektor || p.teil === undefined) continue;
    const c = naehe(p.vektor, frage);
    if (c > bester) {
      bester = c;
      teil = p.teil;
    }
  }
  return { wert: (ganz + Math.max(ganz, bester)) / 2, ganz, bester, teil };
}

/** Punkte und Stelle einer Datei – dieselbe Rechnung wie auf dem Server. */
export function punkteFuer(
  teile: Geladen['teile'],
  q: string,
  fragen: Pick<Fragen, 'text' | 'bild'>,
): Pick<DateiTreffer, 'punkte' | 'zitat' | 'stelleMs'> | null {
  const anfrage = suchAnfrage(q);
  let punkte = 0;
  let zitat: string | undefined;
  let stelle: number | undefined;
  // Wortlaut: über den ganzen Text; die Stelle ist die Passage mit den meisten Wörtern.
  const texte = teile.flatMap((t) =>
    t.stufe === 'bild' ? [] : t.inhalt.passagen.map((p) => ({ p, ton: t.stufe === 'ton' })),
  );
  const ganz = bewerten(texte.map((t) => t.p.text ?? '').join(' '), anfrage);
  if (ganz !== null && ganz > 0) {
    punkte += klammern(20 + Math.round((10 * ganz) / anfrage.length), 30, 60);
    let beste = 0;
    for (const { p, ton } of texte) {
      const n = anfrage.filter((b) => bewerten(p.text ?? '', [b]) !== null).length;
      if (n > beste) {
        beste = n;
        zitat = ausschnitt(p.text ?? '', anfrage);
        stelle = ton ? p.von : undefined;
      }
    }
  }
  // Bedeutung – nur mit demselben Modell vergleichbar.
  let naechste = 0;
  /** Über der jeweiligen Schwelle. */
  let naechstesBild = -1;
  for (const t of teile) {
    const f = t.stufe === 'bild' ? fragen.bild : fragen.text;
    if (!f || t.inhalt.modell !== f.modell) continue;
    if (t.stufe === 'bild') {
      const foto = fotoWerte(t.inhalt.passagen, f.werte);
      if (foto) naechstesBild = Math.max(naechstesBild, foto.wert - SCHWELLE_BILD);
      for (const p of t.inhalt.passagen) {
        if (!p.vektor || p.von === undefined) continue;
        const c = naehe(p.vektor, f.werte) - SCHWELLE_VIDEOBILD;
        if (c > naechstesBild) {
          naechstesBild = c;
          if (c > 0 && !zitat) stelle = p.von;
        }
      }
      continue;
    }
    for (const p of t.inhalt.passagen) {
      if (!p.vektor) continue;
      const c = naehe(p.vektor, f.werte);
      if (c > naechste) {
        naechste = c;
        if (c > SCHWELLE_TEXT && (ganz === null || ganz === 0)) {
          zitat = (p.text ?? '').slice(0, 160);
          if (t.stufe === 'ton') stelle = p.von;
        }
      }
    }
  }
  if (naechste > SCHWELLE_TEXT) punkte += klammern(Math.round((naechste - 0.35) * 100), 10, 50);
  if (naechstesBild >= 0) punkte += 10 + klammern(Math.trunc(naechstesBild * 800), 0, 40);
  if (punkte === 0) return null;
  return {
    punkte,
    ...(zitat ? { zitat } : {}),
    ...(stelle !== undefined ? { stelleMs: stelle } : {}),
  };
}

/** 160 Zeichen um die erste Fundstelle. */
function ausschnitt(text: string, anfrage: ReturnType<typeof suchAnfrage>): string {
  const worte = text.split(' ');
  const i = Math.max(
    0,
    worte.findIndex((w) => anfrage.some((b) => bewerten(w, [b]) !== null)),
  );
  let von = i;
  let laenge = 0;
  while (von > 0 && laenge < 60) {
    von -= 1;
    laenge += worte[von]!.length + 1;
  }
  return worte.slice(von).join(' ').slice(0, 160);
}

export async function geheimSuchen(q: string, filter: GeheimFilter): Promise<GeheimErgebnis> {
  if (!useGeheimIndex.getState().modelle) await modelleLaden();
  await abgleichen();
  if (dateien.length === 0) return { treffer: [], dateien: 0, serverFrage: false };
  const fragen = await frageVektoren(q);
  const treffer: DateiTreffer[] = [];
  for (const d of dateien) {
    const g = klar.get(d.wurzelId);
    if (!g) continue;
    if (filter.von && d.datum < filter.von) continue;
    if (filter.bis && d.datum >= filter.bis) continue;
    if (filter.person && d.personId !== filter.person) continue;
    if (filter.sammlung && !d.sammlungen.some((s) => s.id === filter.sammlung)) continue;
    const p = punkteFuer(g.teile, q, fragen);
    if (!p) continue;
    const { stand: _stand, ...rest } = d;
    void _stand;
    // Eine Kopie: Das Öffnen schreibt Name und Adresse in den Anhang.
    treffer.push({ ...rest, attachment: { ...rest.attachment }, ...p });
  }
  treffer.sort((a, b) => b.punkte - a.punkte || (a.datum < b.datum ? 1 : -1));
  return {
    treffer: treffer.slice(0, 40),
    dateien: dateien.length,
    serverFrage: fragen.server,
  };
}

/* ---------- Wo steckt der Treffer? ---------- */

/** Mehr Augenblicke zeigt die Liste nicht; näher beieinander ist es einer. */
const HOECHSTENS_STELLEN = 12;
const ABSTAND_MS = 10_000;

/** Treffer in U+0002 … U+0003, wie `ts_headline` auf dem Server. */
function hervorheben(text: string, anfrage: ReturnType<typeof suchAnfrage>): string {
  return text
    .split(' ')
    .map((w) => (anfrage.some((b) => bewerten(w, [b]) !== null) ? `\u0002${w}\u0003` : w))
    .join(' ');
}

export function stellenFuer(
  teile: Geladen['teile'],
  q: string,
  fragen: Pick<Fragen, 'text' | 'bild'>,
): Fundstellen {
  const anfrage = suchAnfrage(q);
  const raus: Fundstellen = { kasten: null, ganz: false, genauer: false, rahmen: [], stellen: [] };
  const wort: Stelle[] = [];
  const sinn: { c: number; s: Stelle }[] = [];
  const film: { c: number; ms: number }[] = [];
  for (const { stufe, inhalt } of teile) {
    const f = stufe === 'bild' ? fragen.bild : fragen.text;
    const passt = f && inhalt.modell === f.modell ? f : undefined;
    if (stufe === 'bild') {
      if (!passt) continue;
      const foto = fotoWerte(inhalt.passagen, passt.werte);
      if (foto && foto.wert >= SCHWELLE_BILD && foto.teil !== undefined) {
        if (foto.ganz < foto.bester - 0.01) raus.kasten = AUSSCHNITTE[foto.teil]!;
        else raus.ganz = true;
      }
      for (const p of inhalt.passagen) {
        if (!p.vektor || p.von === undefined) continue;
        const c = naehe(p.vektor, passt.werte);
        if (c >= SCHWELLE_VIDEOBILD) film.push({ c, ms: p.von });
      }
      continue;
    }
    for (const p of inhalt.passagen) {
      const basis = {
        art: stufe === 'ton' ? ('ton' as const) : ('seite' as const),
        von: p.von ?? 1,
        bis: p.bis ?? p.von ?? 1,
      };
      if (anfrage.some((b) => bewerten(p.text ?? '', [b]) !== null)) {
        const zitat = hervorheben(ausschnitt(p.text ?? '', anfrage), anfrage);
        wort.push({ ...basis, zitat, sinngemaess: false });
      } else if (passt && p.vektor) {
        const c = naehe(p.vektor, passt.werte);
        const zitat = (p.text ?? '').slice(0, 240);
        if (c >= SCHWELLE_TEXT) sinn.push({ c, s: { ...basis, zitat, sinngemaess: true } });
      }
    }
  }
  const nah = sinn.sort((a, b) => b.c - a.c).slice(0, 5);
  raus.stellen = wort.length > 0 ? wort.slice(0, 40) : nah.map((n) => n.s);
  const gewaehlt: number[] = [];
  for (const { ms } of film.sort((a, b) => b.c - a.c)) {
    if (gewaehlt.length >= HOECHSTENS_STELLEN) break;
    if (gewaehlt.every((g) => Math.abs(g - ms) >= ABSTAND_MS)) gewaehlt.push(ms);
  }
  for (const ms of gewaehlt) {
    raus.stellen.push({ art: 'bild', von: ms, bis: ms, zitat: null, sinngemaess: false });
  }
  raus.stellen.sort((a, b) => a.von - b.von);
  return raus;
}

/** Die Fundstellen einer verschlüsselten Datei – aus dem, was hier schon offen liegt. */
export async function geheimStellen(wurzelId: string, q: string): Promise<Fundstellen> {
  await abgleichen();
  const teile = klar.get(wurzelId)?.teile ?? [];
  return stellenFuer(teile, q, teile.length > 0 ? await frageVektoren(q) : {});
}
