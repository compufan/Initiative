/**
 * Klartext- und blinde Suche als ZWEI Anfragen, auf dem Gerät gemischt.
 *
 * Kämen Suchbegriff und HMAC zusammen, könnte der Server über die Zeit
 * lernen, welcher HMAC zu welchem Wort gehört, und den blinden Index
 * entschlüsseln. Also: eine Anfrage mit dem Begriff (nur über Klartext,
 * abschaltbar), eine ohne ihn (nur HMAC, aufgefüllt). Hier werden die beiden
 * Seiten zu EINER Liste – gleiche Sortierung wie auf dem Server (Relevanz:
 * Punkte, dann neuer zuerst; sonst nach Kennung = Zeit), Blättern mit einem
 * gemeinsamen Cursor, der je Strom festhält, wie weit er gelesen ist.
 *
 * Rein: Die Anfragen kommen als Funktionen herein (testbar ohne Netz).
 */
import type { MessageDto } from '@initiative/shared';

export interface SuchSeite {
  items: MessageDto[];
  nextCursor?: string | null;
  /** Punkte je Treffer (gleiche Reihenfolge wie `items`). */
  punkte?: number[];
}

export type Holen = (cursor: string | undefined) => Promise<SuchSeite>;

type Stand = { art: 'anfang' } | { art: 'bei'; cursor: string } | { art: 'fertig' };

const VORSATZ = 'g1~';

function standLesen(teil: string | undefined): Stand {
  if (teil === undefined || teil === '') return { art: 'anfang' };
  if (teil === '-') return { art: 'fertig' };
  return { art: 'bei', cursor: decodeURIComponent(teil) };
}

function standSchreiben(s: Stand): string {
  if (s.art === 'anfang') return '';
  if (s.art === 'fertig') return '-';
  return encodeURIComponent(s.cursor);
}

/** Der gemeinsame Cursor: `g1~<klar>~<blind>`. */
export function cursorLesen(cursor: string | undefined): { klar: Stand; blind: Stand } {
  if (!cursor || !cursor.startsWith(VORSATZ)) {
    return { klar: { art: 'anfang' }, blind: { art: 'anfang' } };
  }
  const [klar, blind] = cursor.slice(VORSATZ.length).split('~');
  return { klar: standLesen(klar), blind: standLesen(blind) };
}

export function cursorSchreiben(klar: Stand, blind: Stand): string | null {
  if (klar.art === 'fertig' && blind.art === 'fertig') return null;
  return `${VORSATZ}${standSchreiben(klar)}~${standSchreiben(blind)}`;
}

export type Sortierung = 'relevanz' | 'neu' | 'alt';

interface Eintrag {
  nachricht: MessageDto;
  punkte: number;
  quelle: 'klar' | 'blind';
}

function vergleich(sortierung: Sortierung) {
  return (a: Eintrag, b: Eintrag): number => {
    if (sortierung === 'alt') return a.nachricht.id < b.nachricht.id ? -1 : 1;
    if (sortierung === 'relevanz' && a.punkte !== b.punkte) return b.punkte - a.punkte;
    return a.nachricht.id < b.nachricht.id ? 1 : -1;
  };
}

/** Wie der Server seinen Cursor für einen Treffer schreibt. */
function serverCursor(e: Eintrag, sortierung: Sortierung): string {
  return sortierung === 'relevanz' ? `${e.punkte}.${e.nachricht.id}` : e.nachricht.id;
}

/**
 * Eine Seite der gemischten Suche. `klar`/`blind` fehlen, wenn es die
 * Anfrage nicht gibt (Klartext-Suche aus, keine Schlüssel …).
 */
export async function getrenntSuchen(opts: {
  cursor?: string;
  limit: number;
  sortierung: Sortierung;
  klar: Holen | null;
  blind: Holen | null;
  /** Zwischen den beiden Anfragen (gegen einfaches Zuordnen über die Zeit). */
  pause?: () => Promise<void>;
}): Promise<{ items: MessageDto[]; nextCursor: string | null }> {
  const start = cursorLesen(opts.cursor);
  let klarStand: Stand = opts.klar ? start.klar : { art: 'fertig' };
  let blindStand: Stand = opts.blind ? start.blind : { art: 'fertig' };
  const holen = async (f: Holen | null, s: Stand): Promise<SuchSeite | null> =>
    f && s.art !== 'fertig' ? f(s.art === 'bei' ? s.cursor : undefined) : null;

  // Erst die blinde, dann (nach einer kleinen, zufälligen Pause) die Klartext-Anfrage.
  const blindSeite = await holen(opts.blind, blindStand);
  if (blindSeite && opts.klar && klarStand.art !== 'fertig') await opts.pause?.();
  const klarSeite = await holen(opts.klar, klarStand);

  const eintraege: Eintrag[] = [];
  const dazu = (seite: SuchSeite | null, quelle: Eintrag['quelle']) => {
    seite?.items.forEach((nachricht, i) =>
      eintraege.push({ nachricht, punkte: seite.punkte?.[i] ?? 0, quelle }),
    );
  };
  dazu(klarSeite, 'klar');
  dazu(blindSeite, 'blind');
  eintraege.sort(vergleich(opts.sortierung));

  const genommen: Eintrag[] = [];
  const gesehen = new Set<string>();
  for (const e of eintraege) {
    if (genommen.length >= opts.limit) break;
    genommen.push(e);
  }
  const items: MessageDto[] = [];
  for (const e of genommen) {
    if (gesehen.has(e.nachricht.id)) continue;
    gesehen.add(e.nachricht.id);
    items.push(e.nachricht);
  }

  const weiter = (seite: SuchSeite | null, quelle: Eintrag['quelle'], vorher: Stand): Stand => {
    if (!seite) return vorher;
    const alle = seite.items.length;
    const benutzt = genommen.filter((e) => e.quelle === quelle);
    if (benutzt.length === alle) {
      return seite.nextCursor ? { art: 'bei', cursor: seite.nextCursor } : { art: 'fertig' };
    }
    if (benutzt.length === 0) return vorher;
    return { art: 'bei', cursor: serverCursor(benutzt[benutzt.length - 1]!, opts.sortierung) };
  };
  klarStand = weiter(klarSeite, 'klar', klarStand);
  blindStand = weiter(blindSeite, 'blind', blindStand);
  return { items, nextCursor: cursorSchreiben(klarStand, blindStand) };
}
