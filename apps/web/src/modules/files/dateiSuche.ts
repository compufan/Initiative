/**
 * Dateisuche über alle Sammlungen (`/dateien/suche`, `modules/dateisuche.rs`).
 *
 * Wie die Nachrichtensuche zwei getrennte Anfragen (`lib/e2e/sucheGetrennt.ts`):
 * eine mit dem Begriff (nur Klartext, abschaltbar), eine OHNE ihn (nur
 * HMAC-Token, aufgefüllt) für verschlüsselte Dateien. Hier werden beide zu
 * EINER Liste in der Reihenfolge des Servers – Punkte, dann Datum, dann
 * Familie – mit einem gemeinsamen Cursor `d1~<klar>~<blind>`.
 *
 * Rein bis auf `dateienSuchen` (Netz): `gemischtSuchen` bekommt die Anfragen
 * als Funktionen und ist ohne Netz testbar.
 */
import type { AttachmentDto } from '@initiative/shared';
import { request } from '../../lib/api.js';
import { e2eHaken } from '../../lib/e2eHaken.js';

export interface DateiTreffer {
  attachment: AttachmentDto;
  wurzelId: string;
  titel: string | null;
  /** Nur Sammlungen, die man sieht – Name wie für einen selbst. */
  sammlungen: { id: string; name: string; art: string }[];
  personId: string | null;
  /** Aufnahme-, sonst Hochladedatum. */
  datum: string;
  datumArt: 'aufgenommen' | 'hochgeladen';
  aufgenommenAt: string | null;
  hochgeladenAt: string;
  verschluesselt: boolean;
  punkte: number;
  /** „Nach Inhalt suchen“, Aufnahmen: die passendste Stelle in Millisekunden … */
  stelleMs?: number;
  /** … und was dort gesagt wird. */
  zitat?: string;
  /** … Fotos: wo etwas passt (Anteile: links, oben, Breite, Höhe). */
  kaesten?: [number, number, number, number][];
  /** Mein „Passt“/„Passt nicht“ zu genau dieser Suche. */
  passt?: boolean;
  /** Nur in der Sammlung eines Chats: die Nachricht dazu – und ihr Strang, wenn sie nur dort steht. */
  nachrichtId?: string;
  strangId?: string;
}

export interface DateiSuchSeite {
  items: DateiTreffer[];
  nextCursor: string | null;
  /** Wem die Treffer gehören (nur erste Klartext-Seite). */
  personen?: { id: string; anzahl: number }[];
  /** Wessen Name in der Anfrage steht; `rest` ist die Anfrage ohne ihn (ebenso). */
  hochlader?: { id: string; rest: string }[];
  /** Wie viele verschlüsselte Sammlungen man sieht (nur erste Klartext-Seite). */
  verschluesselt?: number;
  /** Nur mit „Nach Inhalt suchen“: was der Server erkannt und mitgesucht hat. */
  inhalt?: InhaltErkannt;
  /** Ebenso: was dieses Gerät in verschlüsselten Dateien gesucht hat. */
  geheim?: { dateien: number; serverFrage: boolean };
}

export interface InhaltErkannt {
  /** Erkannte Art-Wörter („pdf“, „Fotos“). */
  arten: string[];
  /** Erkannte Orte (aus GPS-Daten von Fotos). */
  orte: string[];
  /** Wörter, die Personen auf Fotos oder in Videos sind. */
  personen?: string[];
  volltext: boolean;
  bedeutung: boolean;
  /** Haben die Bilder mitgesucht – und sollten sie es? */
  bilder?: boolean;
  bilderGefragt?: boolean;
  /** So viele Fotos und Videos sind noch nicht erfasst. */
  bilderOffen?: number;
  /** So viele Dateien habe ich bei diesen Wörtern mit „Passt nicht“ ausgeblendet. */
  ausgeblendet?: number;
  /** Ob der Server einen Inhaltsdienst hat. */
  dienst: boolean;
}

/** Die Arten der Chips – Werte wie `attachments.kind`. */
export type DateiArt = 'image' | 'video' | 'audio' | 'file' | 'sticker';

export type DatumWahl = 'auto' | 'aufgenommen' | 'hochgeladen' | 'beide';

export interface DateiSuchFilter {
  arten?: DateiArt[];
  /** ISO, einschliesslich. */
  von?: string | null;
  /** ISO, ausschliesslich. */
  bis?: string | null;
  /** Welches Datum bei von/bis zählt; `auto`: Aufnahme, sonst Hochladen. */
  datum?: DatumWahl;
  person?: string | null;
  /** Nur in dieser Sammlung (samt Untersammlungen). */
  sammlung?: string | null;
  limit?: number;
  /** „Nach Inhalt suchen“ – nur für die Klartext-Anfrage. */
  inhalt?: boolean;
}

export type Holen = (cursor: string | undefined) => Promise<DateiSuchSeite>;

type Stand = { art: 'anfang' } | { art: 'bei'; cursor: string } | { art: 'fertig' };

const VORSATZ = 'd1~';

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

export function cursorLesen(cursor: string | undefined | null): { klar: Stand; blind: Stand } {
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

/** Reihenfolge des Servers: Punkte, Datum, Familie – jeweils absteigend. */
export function vergleichen(a: DateiTreffer, b: DateiTreffer): number {
  if (a.punkte !== b.punkte) return b.punkte - a.punkte;
  const da = Date.parse(a.datum);
  const db = Date.parse(b.datum);
  if (da !== db) return db - da;
  if (a.datum !== b.datum) return a.datum < b.datum ? 1 : -1;
  return a.wurzelId < b.wurzelId ? 1 : a.wurzelId > b.wurzelId ? -1 : 0;
}

/** Wie der Server seinen Zeiger für einen Treffer schreibt. */
export function serverZeiger(t: DateiTreffer): string {
  return `${t.punkte}_${t.datum}_${t.wurzelId}`;
}

/**
 * Verschlüsselte Dateien kennt der Server nur als „Datei“ – er lässt sie
 * durch jeden Artfilter. Nach dem Entschlüsseln steht die echte Art fest.
 */
export function artPasst(t: DateiTreffer, arten: DateiArt[] | undefined): boolean {
  if (!arten || arten.length === 0 || !t.verschluesselt) return true;
  return arten.includes(t.attachment.kind as DateiArt);
}

/** Eine Seite aus beiden Strömen, ohne doppelte Dateien. */
export async function gemischtSuchen(opts: {
  cursor?: string | null;
  limit: number;
  klar: Holen | null;
  blind: Holen | null;
  pause?: () => Promise<void>;
  /** Familien früherer Seiten – kommt eine im anderen Strom später, nicht noch einmal. */
  gesehen?: ReadonlySet<string>;
}): Promise<DateiSuchSeite> {
  const start = cursorLesen(opts.cursor);
  const klarStand: Stand = opts.klar ? start.klar : { art: 'fertig' };
  const blindStand: Stand = opts.blind ? start.blind : { art: 'fertig' };
  const holen = async (f: Holen | null, s: Stand): Promise<DateiSuchSeite | null> =>
    f && s.art !== 'fertig' ? f(s.art === 'bei' ? s.cursor : undefined) : null;

  // Erst blind, dann – nach einer kleinen, zufälligen Pause – Klartext.
  const blindSeite = await holen(opts.blind, blindStand);
  if (blindSeite && opts.klar && klarStand.art !== 'fertig') await opts.pause?.();
  const klarSeite = await holen(opts.klar, klarStand);

  type Eintrag = { t: DateiTreffer; quelle: 'klar' | 'blind' };
  const alle: Eintrag[] = [
    ...(klarSeite?.items ?? []).map((t) => ({ t, quelle: 'klar' as const })),
    ...(blindSeite?.items ?? []).map((t) => ({ t, quelle: 'blind' as const })),
  ];
  alle.sort((a, b) => vergleichen(a.t, b.t));

  // Bis `limit` verschiedene Familien – Doppelte (in beiden Strömen) zählen
  // als gelesen, erscheinen aber nur einmal (mit den höheren Punkten).
  const items: DateiTreffer[] = [];
  const gesehen = new Set<string>(opts.gesehen ?? []);
  let gelesen = 0;
  for (const e of alle) {
    if (!gesehen.has(e.t.wurzelId)) {
      if (items.length >= opts.limit) break;
      gesehen.add(e.t.wurzelId);
      items.push(e.t);
    }
    gelesen += 1;
  }
  const verbraucht = alle.slice(0, gelesen);

  const weiter = (
    seite: DateiSuchSeite | null,
    quelle: Eintrag['quelle'],
    vorher: Stand,
  ): Stand => {
    if (!seite) return vorher.art === 'fertig' ? vorher : { art: 'fertig' };
    const eigene = verbraucht.filter((e) => e.quelle === quelle);
    if (eigene.length === seite.items.length) {
      return seite.nextCursor ? { art: 'bei', cursor: seite.nextCursor } : { art: 'fertig' };
    }
    if (eigene.length === 0) return vorher;
    return { art: 'bei', cursor: serverZeiger(eigene[eigene.length - 1]!.t) };
  };

  return {
    items,
    nextCursor: cursorSchreiben(
      weiter(klarSeite, 'klar', klarStand),
      weiter(blindSeite, 'blind', blindStand),
    ),
    ...(klarSeite?.personen ? { personen: klarSeite.personen } : {}),
    ...(klarSeite?.hochlader ? { hochlader: klarSeite.hochlader } : {}),
    ...(klarSeite?.inhalt ? { inhalt: klarSeite.inhalt } : {}),
    ...(klarSeite?.verschluesselt !== undefined
      ? { verschluesselt: klarSeite.verschluesselt }
      : {}),
  };
}

function filterAnfrage(filter: DateiSuchFilter) {
  return {
    arten: filter.arten && filter.arten.length > 0 ? filter.arten.join(',') : undefined,
    von: filter.von ?? undefined,
    bis: filter.bis ?? undefined,
    datum: filter.datum && filter.datum !== 'auto' ? filter.datum : undefined,
    person: filter.person ?? undefined,
    sammlung: filter.sammlung ?? undefined,
    limit: filter.limit,
  };
}

/** Eine Seite der Dateisuche – Klartext und (wo Schlüssel da sind) blind. */
export async function dateienSuchen(
  q: string,
  filter: DateiSuchFilter,
  cursor?: string | null,
  gesehen?: ReadonlySet<string>,
): Promise<DateiSuchSeite & { blindAktiv: boolean }> {
  const mitBegriff = q.trim().length > 0;
  // Mit Inhalt zählt die blinde Anfrage auch Wörter AUS verschlüsselten Dateien.
  const blind =
    mitBegriff && e2eHaken.suche
      ? await e2eHaken.suche(q, undefined, filter.inhalt).catch(() => null)
      : null;
  // Und was Geräte aus ihnen gelesen haben, durchsucht dieses Gerät selbst.
  const geheim =
    filter.inhalt && blind && !cursor ? await geheimeTreffer(q, filter).catch(() => null) : null;
  const klarErlaubt = !mitBegriff || (e2eHaken.klarSucheErlaubt?.() ?? true);
  const anfrage = filterAnfrage(filter);
  const seite = await gemischtSuchen({
    cursor,
    gesehen,
    limit: filter.limit ?? 40,
    klar: klarErlaubt
      ? (c) =>
          request<DateiSuchSeite>('GET', '/dateien/suche', {
            query: { q, ...anfrage, cursor: c, inhalt: filter.inhalt ? 'true' : undefined },
          })
      : null,
    blind: blind
      ? (c) =>
          request<DateiSuchSeite>('POST', '/dateien/suche', {
            body: { ...anfrage, ...(c ? { cursor: c } : {}), ...blind },
          })
      : null,
    pause: () => new Promise((fertig) => setTimeout(fertig, 40 + Math.random() * 260)),
  });
  return {
    ...seite,
    items: geheimMischen(seite.items, geheim?.treffer ?? []).filter((t) =>
      artPasst(t, filter.arten),
    ),
    ...(geheim ? { geheim: { dateien: geheim.dateien, serverFrage: geheim.serverFrage } } : {}),
    blindAktiv: blind != null,
  };
}

async function geheimeTreffer(q: string, filter: DateiSuchFilter) {
  const { geheimSuchen } = await import('../../lib/geheimIndex/suche.js');
  const ergebnis = await geheimSuchen(q, filter);
  // Öffnen: Name, Vorschau und Adresse – nur für das, was gezeigt wird.
  if (e2eHaken.antwort) await e2eHaken.antwort({ items: ergebnis.treffer });
  return ergebnis;
}

/**
 * Treffer dieses Geräts in die Seite des Servers. Kennen beide eine Datei,
 * bleibt sie einmal – mit den höheren Punkten und der gefundenen Stelle.
 */
export function geheimMischen(seite: DateiTreffer[], geheim: DateiTreffer[]): DateiTreffer[] {
  if (geheim.length === 0) return seite;
  const eigene = new Map(geheim.map((t) => [t.wurzelId, t]));
  const raus = seite.map((t) => {
    const g = eigene.get(t.wurzelId);
    if (!g) return t;
    eigene.delete(t.wurzelId);
    return {
      ...t,
      punkte: Math.max(t.punkte, g.punkte),
      ...(g.zitat ? { zitat: g.zitat } : {}),
      ...(g.stelleMs !== undefined ? { stelleMs: g.stelleMs } : {}),
    };
  });
  return [...raus, ...eigene.values()].sort(vergleichen);
}

/* ---------- Von der Suche ausnehmen ---------- */

export interface AusStand {
  /** Von der normalen Suche ausgenommen (ausdrücklich). */
  ausgenommen: string[];
  /** Von der Kontextsuche ausgenommen (ausdrücklich). */
  kontextAus: string[];
  ueberSammlung: string[];
  kontextUeberSammlung: string[];
  eigene: string[];
}

export interface SammlungAus {
  /** Normale Suche. */
  aus: boolean;
  kontext: boolean;
  darf: boolean;
}

export const sucheAus = {
  stand: (ids: string[]) =>
    request<AusStand>('GET', '/dateien/suche/aus', { query: { ids: ids.join(',') } }),
  /** `normal`/`kontext` weglassen: bleibt, wie es ist. */
  setzen: (ids: string[], schalter: { normal?: boolean; kontext?: boolean }) =>
    request<{ geaendert: number; fremd: number }>('PUT', '/dateien/suche/aus', {
      body: { ids, ...schalter },
    }),
  sammlung: (id: string) => request<SammlungAus>('GET', `/collections/${id}/suche-aus`),
  sammlungSetzen: (id: string, schalter: { aus?: boolean; kontext?: boolean }) =>
    request<SammlungAus>('PUT', `/collections/${id}/suche-aus`, { body: schalter }),
};
