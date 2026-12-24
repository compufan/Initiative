import { tr } from '../../lib/sprache.js';

/**
 * Das vollständige Änderungsprotokoll – jedes Update mit Datum.
 *
 * „Was ist neu“ (`neuigkeiten.ts`) zeigt nur die größeren Neuerungen, von
 * Hand geschrieben. Die Meldung „Neue Version“ erscheint aber bei jeder
 * Änderung an der App – auch bei Fehlerbehebungen ohne eigenen Eintrag.
 * Damit beides zusammenpasst, gibt es zusätzlich das ganze Protokoll.
 *
 * Woher: Beim Bau schreibt `scripts/aenderungen.mjs` die Commits als
 * `/aenderungen.json` neben die App (nicht ins Bündel und nicht in den
 * Precache – sonst sähe jede Änderung am Protokoll wie eine neue App aus).
 * Hier werden sie aufbereitet: Interna (Tests, Doku, Aufräumarbeiten) fallen
 * weg, Bezeichnungen wie „Migration 0107“ ebenso, und was an einem Tag zum
 * selben Bereich gehört, steht zusammen.
 */

/** Ein Commit, wie ihn `scripts/aenderungen.mjs` schreibt. */
export interface RohAenderung {
  /** Kurze Kennung. */
  c: string;
  /** Zeitpunkt (ISO 8601). */
  d: string;
  /** Betreff. */
  s: string;
}

export interface AenderungsPunkt {
  text: string;
  commit: string;
}

export interface AenderungsBereich {
  name: string;
  punkte: AenderungsPunkt[];
}

export interface AenderungsTag {
  /** `YYYY-MM-DD` in der Zeitzone des Geräts. */
  datum: string;
  bereiche: AenderungsBereich[];
  /** Alle Commits dieses Tages (für „neu seit deinem letzten Blick“). */
  commits: string[];
}

/** Betreffe, die nur die Entwicklung betreffen. */
const INTERN =
  /^(browser-?tests?|tests?|doku|ci|merge|clippy|lint|format|integration|aufräumen|deploy|deployment|readme|abhängigkeiten|funktionsübersicht)\b|deployment\.md|\bclippy\b|\brustfmt\b|\bprettier\b|^browser-test|\btest(s)?:|\(test\)|^wip\b/i;

/** „Review web-kern: …“ – im Protokoll eine Fehlerbehebung. */
const REVIEW = /^review\b[^:]*:\s*/i;

/** Was nur Entwickler interessiert, aus dem Text entfernen. */
function saeubern(text: string): string {
  return (
    text
      // „(Server, Migration 0107)“, „(App)“, „(API, Migration 0103, Erinnerung)“
      .replace(/\s*\((?:[^()]*\b(?:Migration|Server|App|API|Web|Tests?)\b[^()]*)\)/g, '')
      .replace(/,?\s*Migration\s+\d+/gi, '')
      // „Server – …“ / „App – …“ am Anfang
      .replace(/^(?:Server|App|API|Web|Oberfläche)\s*[–-]\s*/i, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([,.;])/g, '$1')
      .trim()
  );
}

function grossAnfang(text: string): string {
  return text ? text[0]!.toLocaleUpperCase('de') + text.slice(1) : text;
}

/** Tag in der Zeitzone des Geräts. */
function tagVon(iso: string): string | null {
  const zeit = new Date(iso);
  if (Number.isNaN(zeit.getTime())) return null;
  const j = zeit.getFullYear();
  const m = String(zeit.getMonth() + 1).padStart(2, '0');
  const t = String(zeit.getDate()).padStart(2, '0');
  return `${j}-${m}-${t}`;
}

/** Ein Betreff → Bereich und Text, oder `null`, wenn er intern ist. */
export function einordnen(betreff: string): { bereich: string; text: string } | null {
  const roh = betreff.trim();
  if (!roh || INTERN.test(roh)) return null;
  if (REVIEW.test(roh)) {
    const text = grossAnfang(saeubern(roh.replace(REVIEW, '')));
    return text ? { bereich: tr('Fehler behoben'), text } : null;
  }
  const doppelpunkt = roh.indexOf(':');
  // „Bereich: Text“ – der Bereich ist kurz und hat keinen eigenen Satzbau.
  if (doppelpunkt > 0 && doppelpunkt <= 40) {
    const bereich = saeubern(roh.slice(0, doppelpunkt));
    const text = grossAnfang(saeubern(roh.slice(doppelpunkt + 1).trim()));
    if (bereich && text && !INTERN.test(text)) return { bereich, text };
    if (bereich && !text) return null;
  }
  const text = grossAnfang(saeubern(roh));
  return text ? { bereich: tr('Sonstiges'), text } : null;
}

/** Commits (neueste zuerst) → Tage mit Bereichen, neueste zuerst. */
export function aufbereiten(roh: RohAenderung[]): AenderungsTag[] {
  const tage = new Map<string, AenderungsTag>();
  const sortiert = [...roh].sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  for (const eintrag of sortiert) {
    const datum = tagVon(eintrag.d);
    const eingeordnet = einordnen(eintrag.s);
    if (!datum || !eingeordnet) continue;
    let tag = tage.get(datum);
    if (!tag) {
      tag = { datum, bereiche: [], commits: [] };
      tage.set(datum, tag);
    }
    tag.commits.push(eintrag.c);
    let bereich = tag.bereiche.find((b) => b.name === eingeordnet.bereich);
    if (!bereich) {
      bereich = { name: eingeordnet.bereich, punkte: [] };
      tag.bereiche.push(bereich);
    }
    // Derselbe Text zweimal an einem Tag (Nachbesserung) – einmal reicht.
    if (!bereich.punkte.some((p) => p.text === eingeordnet.text)) {
      bereich.punkte.push({ text: eingeordnet.text, commit: eintrag.c });
    }
  }
  // „Fehler behoben“ und „Sonstiges“ ans Ende des Tages.
  const rang = (name: string) => (name === 'Fehler behoben' ? 1 : name === 'Sonstiges' ? 2 : 0);
  for (const tag of tage.values()) {
    tag.bereiche.sort((a, b) => rang(a.name) - rang(b.name));
  }
  return [...tage.values()].sort((a, b) => (a.datum < b.datum ? 1 : -1));
}

const GESEHEN_KEY = 'initiative.aenderungen.gesehen';

function ablage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Die Commits, die seit dem letzten Blick ins Protokoll dazugekommen sind. */
export function neueCommits(tage: AenderungsTag[], speicher = ablage()): Set<string> {
  const zuletzt = speicher?.getItem(GESEHEN_KEY) ?? null;
  const neu = new Set<string>();
  // Noch nie hineingesehen: nichts als neu markieren, sonst wäre alles „neu“.
  if (!zuletzt) return neu;
  for (const tag of tage) {
    for (const commit of tag.commits) {
      if (commit === zuletzt) return neu;
      neu.add(commit);
    }
  }
  // Der gemerkte Commit ist nicht mehr in der Liste (zu alt) – dann ist
  // nichts sicher neu.
  return new Set();
}

/** Das Protokoll ist gelesen: den neuesten Commit merken. */
export function alsGesehenMerken(tage: AenderungsTag[], speicher = ablage()): void {
  const neuester = tage[0]?.commits[0];
  if (neuester) speicher?.setItem(GESEHEN_KEY, neuester);
}

let geladen: Promise<AenderungsTag[]> | null = null;

/** `/aenderungen.json` holen (immer frisch – es ändert sich mit jedem Deploy). */
export function aenderungenLaden(holen: typeof fetch = fetch): Promise<AenderungsTag[]> {
  geladen ??= holen('/aenderungen.json', { cache: 'no-store' })
    .then((antwort) => (antwort.ok ? (antwort.json() as Promise<unknown>) : []))
    .then((daten) => (Array.isArray(daten) ? aufbereiten(daten as RohAenderung[]) : []))
    .catch(() => {
      geladen = null;
      return [];
    });
  return geladen;
}

/** Nur für Tests. */
export function _vergessenFuerTests(): void {
  geladen = null;
}
