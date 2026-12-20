import { create } from 'zustand';
import { giphyMedienUrl, type GifAngaben, type SelfUserDto } from '@initiative/shared';
import { request } from '../../lib/api.js';

/**
 * GIF-Suche über GIPHY – Anfragen direkt vom Gerät.
 *
 * GIPHY verbietet ausdrücklich, Suche oder Medien über den eigenen Server zu
 * leiten oder zwischenzuspeichern („Do not proxy requests to GIPHY … All
 * requests should be made directly from the client side“, „Do not cache API
 * responses or media URLs“, developers.giphy.com/docs/api). Der Server reicht
 * deshalb nur Schlüssel, Altersfreigabe und Sprache weiter
 * (`GET /gifs/einstellungen`, siehe `modules/gifs.rs`); dieses Modul fragt
 * GIPHY selbst und hält nichts über die offene Auswahl hinaus fest.
 *
 * Keine Analytics-Pings: GIPHY empfiehlt sie, verlangt sie aber nicht – und
 * sie verrieten zusätzlich, wer was ansieht.
 */

export const GIPHY_API = 'https://api.giphy.com/v1/gifs';
/** Treffer je Seite. Beta-Schlüssel erlauben höchstens 50. */
export const SEITE = 24;

export interface GifEinstellungen {
  an: boolean;
  schluessel?: string;
  rating: string;
  sprache: string;
}

interface GifState {
  /** `null`: noch nicht gefragt. */
  einstellungen: GifEinstellungen | null;
}

export const useGifs = create<GifState>(() => ({ einstellungen: null }));

let laedt: Promise<void> | null = null;

/** Einmal je Sitzung fragen; ein Fehler heisst „aus“, bis zum nächsten Versuch. */
export function gifEinstellungenLaden(): Promise<void> {
  if (useGifs.getState().einstellungen) return Promise.resolve();
  laedt ??= request<GifEinstellungen>('GET', '/gifs/einstellungen')
    .then((einstellungen) => useGifs.setState({ einstellungen }))
    .catch(() => undefined)
    .finally(() => {
      laedt = null;
    });
  return laedt;
}

/** Die Einstellung der Person: „GIF-Suche anzeigen“ (Standard an). */
export function gifsGewuenscht(user: Pick<SelfUserDto, 'settings'> | null | undefined): boolean {
  const eintrag = user?.settings?.modules?.gifs as { anzeigen?: boolean } | undefined;
  return eintrag?.anzeigen !== false;
}

/** Ein Treffer im Raster – mit dem, was gesendet würde. */
export interface GifTreffer {
  gif: GifAngaben;
  /** Bewegtes Vorschaubild für das Raster (webp, sonst gif). */
  vorschau: string;
}

interface GiphyBild {
  url?: string;
  width?: string;
  height?: string;
  mp4?: string;
  webp?: string;
}

interface GiphyEintrag {
  id?: string;
  title?: string;
  images?: Record<string, GiphyBild | undefined>;
}

interface GiphyAntwort {
  data?: GiphyEintrag[];
  pagination?: { total_count?: number; count?: number; offset?: number };
}

/**
 * Ein GIPHY-Eintrag in das, was wir brauchen – oder `null`.
 *
 * `fixed_width` (200 px breit) reicht für eine Chat-Blase und ist klein; zum
 * Senden lieber `downsized_small` als Video, falls vorhanden. Die Adressen
 * bleiben unverändert (GIPHY-Bedingung), fremde Hosts fallen raus.
 */
export function zuTreffer(eintrag: GiphyEintrag): GifTreffer | null {
  const bilder = eintrag.images ?? {};
  const fest = bilder.fixed_width;
  const breite = Number(fest?.width);
  const hoehe = Number(fest?.height);
  const mp4 = bilder.downsized_small?.mp4 || fest?.mp4;
  const vorschau = fest?.webp || fest?.url;
  if (!eintrag.id || !/^[A-Za-z0-9]{1,64}$/.test(eintrag.id)) return null;
  if (!mp4 || !vorschau || !giphyMedienUrl(mp4) || !giphyMedienUrl(vorschau)) return null;
  if (!(breite >= 1 && breite <= 4096 && hoehe >= 1 && hoehe <= 4096)) return null;
  const standbild = bilder.fixed_width_still?.url;
  const webp = fest?.webp;
  return {
    vorschau,
    gif: {
      id: eintrag.id,
      titel: eintrag.title?.trim().slice(0, 200) || null,
      breite: Math.round(breite),
      hoehe: Math.round(hoehe),
      quelle: 'giphy',
      mp4,
      webp: webp && giphyMedienUrl(webp) ? webp : null,
      standbild: standbild && giphyMedienUrl(standbild) ? standbild : null,
    },
  };
}

export interface Seite {
  treffer: GifTreffer[];
  /** Wo die nächste Seite beginnt – `null`: es gibt keine mehr. */
  weiter: number | null;
}

/** Eine Seite Trends (`q` leer) oder Suchtreffer. */
export async function giphySeite(
  einstellungen: GifEinstellungen,
  q: string,
  offset: number,
  signal?: AbortSignal,
): Promise<Seite> {
  const begriff = q.trim();
  const parameter = new URLSearchParams({
    api_key: einstellungen.schluessel ?? '',
    limit: String(SEITE),
    offset: String(offset),
    rating: einstellungen.rating,
    // Nur die Formate für Nachrichten – deutlich kleinere Antworten.
    bundle: 'messaging_non_clips',
  });
  if (begriff) {
    parameter.set('q', begriff.slice(0, 50));
    parameter.set('lang', einstellungen.sprache);
  }
  const antwort = await fetch(`${GIPHY_API}/${begriff ? 'search' : 'trending'}?${parameter}`, {
    signal,
    // Keine Kekse, kein Referrer: GIPHY erfährt nicht, aus welchem Chat.
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!antwort.ok) throw new Error(antwort.status === 429 ? 'zu-viele' : 'fehler');
  return seiteLesen((await antwort.json()) as GiphyAntwort, offset);
}

export function seiteLesen(antwort: GiphyAntwort, offset: number): Seite {
  const daten = antwort.data ?? [];
  const treffer = daten.map(zuTreffer).filter((t): t is GifTreffer => t !== null);
  const anzahl = antwort.pagination?.count ?? daten.length;
  const gesamt = antwort.pagination?.total_count;
  const naechste = offset + anzahl;
  const mehr = anzahl > 0 && (gesamt === undefined || naechste < gesamt);
  return { treffer, weiter: mehr ? naechste : null };
}

/** Neue Treffer anhängen – ohne Doppelte (Trends verschieben sich beim Blättern). */
export function anhaengen(bisher: GifTreffer[], neu: GifTreffer[]): GifTreffer[] {
  const gesehen = new Set(bisher.map((t) => t.gif.id));
  return [...bisher, ...neu.filter((t) => !gesehen.has(t.gif.id) && gesehen.add(t.gif.id))];
}

/**
 * Auf Spalten verteilen (Mauerwerk): jedes GIF in die bisher kürzeste.
 *
 * Die Reihenfolge bleibt in jeder Spalte erhalten; so springt beim Nachladen
 * nichts, was schon zu sehen war.
 */
export function spaltenVerteilen(treffer: GifTreffer[], spalten: number): GifTreffer[][] {
  const ergebnis: GifTreffer[][] = Array.from({ length: Math.max(1, spalten) }, () => []);
  const hoehen = ergebnis.map(() => 0);
  for (const t of treffer) {
    let ziel = 0;
    for (let i = 1; i < hoehen.length; i++) if (hoehen[i] < hoehen[ziel]) ziel = i;
    ergebnis[ziel].push(t);
    hoehen[ziel] += t.gif.hoehe / t.gif.breite;
  }
  return ergebnis;
}
