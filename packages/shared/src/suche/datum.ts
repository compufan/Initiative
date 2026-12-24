import { tr } from '../sprache.js';

/**
 * Datumsangaben in einer Suche – „Dezember 2025“, „24.12.“, „gestern“,
 * „Sommer 2024“, „seit März“ … – für die Dateisuche über alle Sammlungen
 * (`GET /dateien/suche?von=…&bis=…`).
 *
 * Erkannt wird höchstens EINE Angabe; der Rest der Eingabe bleibt Suchtext.
 * Gerechnet wird in der Ortszeit des Geräts (ein Foto vom 24.12. um 23:30
 * gehört zum 24.12., auch wenn es in UTC schon der 25. ist). `bis` ist immer
 * ausschliesslich: „Dezember 2025“ = 1.12.2025 00:00 bis 1.1.2026 00:00.
 *
 * Was erkannt wird (gross/klein egal, Umlaute auch als ae/oe/ue):
 *   * Tag: „24.12.2025“, „24.12.25“, „2025-12-24“, „24.12.“ (dieses Jahr,
 *     liegt der Tag noch vor uns: letztes), „24. Dezember 2025“, „24. Dez“,
 *   * Monat: „Dezember 2025“, „Dez 2025“, „Dez. 2025“, „12.2025“, „12/2025“,
 *     „2025-12“, „Dezember“ allein (der letzte Dezember – nur ausgeschrieben),
 *   * Jahr: „2025“ (1970 bis nächstes Jahr),
 *   * Jahreszeit: „Sommer 2024“ (Juni–August), „Winter 2024“ bzw.
 *     „Winter 2024/25“ (Dezember 2024 – Februar 2025), allein: die letzte,
 *   * relativ: „heute“, „gestern“, „vorgestern“, „diese/letzte Woche“
 *     (Montag bis Sonntag), „diesen/letzten Monat“, „dieses/letztes Jahr“,
 *     „letzte 7 Tage“, „letzten 3 Monate“,
 *   * davor: „im/am/vom/aus/in“ (ohne Wirkung), „seit/ab“ (offenes Ende),
 *     „bis“ (bis einschliesslich), „vor“ (davor), „nach“ (danach).
 */

export interface DatumAusSuche {
  /** Ab hier (einschliesslich); `null`: offen. */
  von: Date | null;
  /** Bis hier (ausschliesslich); `null`: offen. */
  bis: Date | null;
  /** Die erkannte Stelle, wie eingegeben. */
  text: string;
  /** Die Eingabe ohne die Datumsangabe. */
  rest: string;
  /** Zum Anzeigen: „Dezember 2025“, „seit 24.12.2025“, „gestern“ … */
  beschreibung: string;
}

const MONATSNAMEN = [
  tr('Januar'),
  tr('Februar'),
  tr('März'),
  tr('April'),
  tr('Mai'),
  tr('Juni'),
  tr('Juli'),
  tr('August'),
  tr('September'),
  tr('Oktober'),
  tr('November'),
  tr('Dezember'),
];

/** Monat – lang vor kurz, damit „juni“ nicht als „jun“ + „i“ endet. */
const MONAT =
  '(januar|jänner|jaenner|februar|feber|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|jan|feb|mär|maer|mrz|apr|jun|jul|aug|sept|sep|okt|nov|dez)\\.?';
/** Nur ausgeschrieben – „Mai“ allein ist ein Monat, „Jan“ allein ein Name. */
const MONAT_VOLL =
  '(januar|jänner|jaenner|februar|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember)';
const SAISON = '(frühling|fruehling|frühjahr|fruehjahr|sommer|herbst|winter)';
const DAVOR = '(?:(seit|ab|bis|vor|nach)\\s+|(?:im|am|vom|von|aus(?:\\s+dem)?|in|zum)\\s+)?';
/** Davor ein Trenner (kein `_` oder `-`: „IMG_2025“ ist kein Jahr). */
const ANFANG = '(^|[\\s,;:(„"\'])';
const ENDE = '(?=$|[\\s,;:.)!?“"\'])';

type Art = 'tag' | 'monat' | 'jahr' | 'saison' | 'relativ';

interface Kern {
  von: Date;
  bis: Date;
  beschreibung: string;
  art: Art;
}

function tag(j: number, m: number, t: number): Date {
  return new Date(j, m, t);
}

function gueltig(j: number, m: number, t: number): boolean {
  const d = tag(j, m, t);
  return d.getFullYear() === j && d.getMonth() === m && d.getDate() === t && m >= 0 && m < 12;
}

function zweistellig(n: number): string {
  return String(n).padStart(2, '0');
}

function tagText(d: Date): string {
  return `${zweistellig(d.getDate())}.${zweistellig(d.getMonth() + 1)}.${d.getFullYear()}`;
}

function monatNummer(wort: string): number | null {
  const w = wort.toLowerCase().replace(/\.$/, '').replace('ä', 'ae');
  const kurz = w.slice(0, 3);
  const tabelle: Record<string, number> = {
    jan: 0,
    jae: 0,
    feb: 1,
    mae: 2,
    mar: 2,
    mrz: 2,
    apr: 3,
    mai: 4,
    jun: 5,
    jul: 6,
    aug: 7,
    sep: 8,
    okt: 9,
    nov: 10,
    dez: 11,
  };
  return kurz in tabelle ? tabelle[kurz] : null;
}

function jahr(text: string): number {
  const n = Number(text);
  return text.length === 2 ? 2000 + n : n;
}

function tagKern(d: Date): Kern {
  return {
    von: d,
    bis: tag(d.getFullYear(), d.getMonth(), d.getDate() + 1),
    beschreibung: tagText(d),
    art: 'tag',
  };
}

function monatKern(j: number, m: number): Kern {
  // `m` darf überlaufen (-1 = Dezember davor) – Date rechnet das um.
  const von = tag(j, m, 1);
  return {
    von,
    bis: tag(von.getFullYear(), von.getMonth() + 1, 1),
    beschreibung: `${MONATSNAMEN[von.getMonth()]} ${von.getFullYear()}`,
    art: 'monat',
  };
}

function saisonKern(wort: string, j: number): Kern {
  const w = wort.toLowerCase();
  if (w === 'winter') {
    return {
      von: tag(j, 11, 1),
      bis: tag(j + 1, 2, 1),
      beschreibung: tr('Winter {j}/{zweistellig}', { j, zweistellig: zweistellig((j + 1) % 100) }),
      art: 'saison',
    };
  }
  const [anfang, name] = w.startsWith('fr')
    ? [2, tr('Frühling')]
    : w === 'sommer'
      ? [5, tr('Sommer')]
      : [8, tr('Herbst')];
  return {
    von: tag(j, anfang, 1),
    bis: tag(j, anfang + 3, 1),
    beschreibung: `${name} ${j}`,
    art: 'saison',
  };
}

function wocheAb(d: Date): Date {
  // Montag als erster Tag der Woche.
  const versatz = (d.getDay() + 6) % 7;
  return tag(d.getFullYear(), d.getMonth(), d.getDate() - versatz);
}

/** Ein Muster und wie aus seinen Gruppen ein Zeitraum wird. */
interface Muster {
  kern: string;
  bauen: (g: string[], jetzt: Date) => Kern | null;
}

const MUSTER: Muster[] = [
  {
    // 2025-12-24
    kern: '(\\d{4})-(\\d{1,2})-(\\d{1,2})',
    bauen: ([j, m, t]) => (gueltig(+j, +m - 1, +t) ? tagKern(tag(+j, +m - 1, +t)) : null),
  },
  {
    // 24.12.2025, 24.12.25
    kern: '(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}|\\d{2})',
    bauen: ([t, m, j]) => (gueltig(jahr(j), +m - 1, +t) ? tagKern(tag(jahr(j), +m - 1, +t)) : null),
  },
  {
    // 24. Dezember 2025, 24. Dez, 24 Dez 2025
    kern: `(\\d{1,2})\\.?\\s*${MONAT}(?:\\s+(\\d{4}))?`,
    bauen: ([t, monat, j], jetzt) => {
      const m = monatNummer(monat);
      if (m == null) return null;
      return tagOhneJahr(+t, m, j ? +j : null, jetzt);
    },
  },
  {
    // 24.12. (ohne Jahr; der Punkt am Ende gehört dazu – „1.5“ ist keins)
    kern: '(\\d{1,2})\\.(\\d{1,2})\\.',
    bauen: ([t, m], jetzt) => tagOhneJahr(+t, +m - 1, null, jetzt),
  },
  {
    // 12.2025, 12/2025
    kern: '(\\d{1,2})[./](\\d{4})',
    bauen: ([m, j]) => (+m >= 1 && +m <= 12 ? monatKern(+j, +m - 1) : null),
  },
  {
    // 2025-12
    kern: '(\\d{4})-(\\d{1,2})',
    bauen: ([j, m]) => (+m >= 1 && +m <= 12 ? monatKern(+j, +m - 1) : null),
  },
  {
    // Dezember 2025, Dez 2025, Dez. 2025
    kern: `${MONAT}\\s+(\\d{4})`,
    bauen: ([monat, j]) => {
      const m = monatNummer(monat);
      return m == null ? null : monatKern(+j, m);
    },
  },
  {
    // Sommer 2024, Winter 2024/25
    kern: `${SAISON}\\s+(\\d{4})(?:\\s*/\\s*(?:\\d{4}|\\d{2}))?`,
    bauen: ([wort, j]) => saisonKern(wort, +j),
  },
  {
    kern: '(heute|gestern|vorgestern)',
    bauen: ([wort], jetzt) => {
      const zurueck = { heute: 0, gestern: 1, vorgestern: 2 }[wort.toLowerCase()] ?? 0;
      const d = tag(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate() - zurueck);
      return { ...tagKern(d), beschreibung: wort.toLowerCase(), art: 'relativ' };
    },
  },
  {
    // letzte 7 Tage, letzten 3 Monate, vergangene 2 Wochen
    kern: '(?:letzte|letzten|vergangene|vergangenen)\\s+(\\d{1,3})\\s+(tage|tagen|woche|wochen|monat|monate|monaten|jahr|jahre|jahren)',
    bauen: ([n, einheit], jetzt) => {
      const anzahl = +n;
      if (anzahl < 1) return null;
      const e = einheit.toLowerCase();
      const morgen = tag(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate() + 1);
      const j = jetzt.getFullYear();
      const m = jetzt.getMonth();
      const t = jetzt.getDate();
      const von = e.startsWith('tag')
        ? tag(j, m, t - anzahl + 1)
        : e.startsWith('woche')
          ? tag(j, m, t - 7 * anzahl + 1)
          : e.startsWith('monat')
            ? tag(j, m - anzahl, t + 1)
            : tag(j - anzahl, m, t + 1);
      return {
        von,
        bis: morgen,
        beschreibung: tr('letzte {anzahl} {einheit}', { anzahl, einheit }),
        art: 'relativ',
      };
    },
  },
  {
    // diese/letzte Woche, diesen/letzten Monat, dieses/letztes Jahr
    kern: '(diese|dieser|diesen|dieses|letzte|letzten|letzter|letztes|vergangene|vergangenen|vergangener|vergangenes|vorige|vorigen|voriger|voriges)\\s+(woche|monat|jahr)',
    bauen: ([wer, was], jetzt) => {
      const zurueck = wer.toLowerCase().startsWith('dies') ? 0 : 1;
      const w = was.toLowerCase();
      const beschreibung = `${zurueck ? 'letzte' : 'diese'}${w === 'woche' ? '' : w === 'monat' ? 'n' : 's'} ${was[0].toUpperCase()}${was.slice(1).toLowerCase()}`;
      if (w === 'woche') {
        const ab = wocheAb(jetzt);
        const von = tag(ab.getFullYear(), ab.getMonth(), ab.getDate() - 7 * zurueck);
        return {
          von,
          bis: tag(von.getFullYear(), von.getMonth(), von.getDate() + 7),
          beschreibung,
          art: 'relativ',
        };
      }
      if (w === 'monat') {
        return {
          ...monatKern(jetzt.getFullYear(), jetzt.getMonth() - zurueck),
          beschreibung,
          art: 'relativ',
        };
      }
      const j = jetzt.getFullYear() - zurueck;
      return { von: tag(j, 0, 1), bis: tag(j + 1, 0, 1), beschreibung, art: 'relativ' };
    },
  },
  {
    // Dezember (der letzte, der schon begonnen hat)
    kern: MONAT_VOLL,
    bauen: ([monat], jetzt) => {
      const m = monatNummer(monat);
      if (m == null) return null;
      const j = m <= jetzt.getMonth() ? jetzt.getFullYear() : jetzt.getFullYear() - 1;
      return monatKern(j, m);
    },
  },
  {
    // Sommer (der letzte, der schon begonnen hat)
    kern: SAISON,
    bauen: ([wort], jetzt) => {
      const diesjaehrig = saisonKern(wort, jetzt.getFullYear());
      if (diesjaehrig.von <= jetzt) return diesjaehrig;
      return saisonKern(wort, jetzt.getFullYear() - 1);
    },
  },
  {
    // 2025
    kern: '(\\d{4})',
    bauen: ([j], jetzt) => {
      const n = +j;
      if (n < 1970 || n > jetzt.getFullYear() + 1) return null;
      return { von: tag(n, 0, 1), bis: tag(n + 1, 0, 1), beschreibung: j, art: 'jahr' };
    },
  },
];

/** Ein Tag ohne Jahr: dieses Jahr – liegt er noch vor uns, letztes. */
function tagOhneJahr(t: number, m: number, j: number | null, jetzt: Date): Kern | null {
  if (j != null) return gueltig(j, m, t) ? tagKern(tag(j, m, t)) : null;
  let kandidat = jetzt.getFullYear();
  if (!gueltig(kandidat, m, t) || tag(kandidat, m, t) > jetzt) kandidat -= 1;
  // 29.2. in einem Jahr ohne Schalttag: das letzte mit.
  for (let n = 0; n < 8 && !gueltig(kandidat, m, t); n += 1) kandidat -= 1;
  return gueltig(kandidat, m, t) ? tagKern(tag(kandidat, m, t)) : null;
}

const ERKENNER = MUSTER.map((muster) => ({
  muster,
  regex: new RegExp(`${ANFANG}${DAVOR}${muster.kern}${ENDE}`, 'iu'),
}));

/**
 * Die erste Datumsangabe in `q` – oder `null`, wenn keine drin steht.
 *
 * `jetzt` für Tests und damit „gestern“ beim Blättern nicht wandert.
 */
export function datumAusSuche(q: string, jetzt: Date = new Date()): DatumAusSuche | null {
  const erste = eineAngabe(q, jetzt);
  if (!erste) return null;
  // „2023 bis 2025“, „1.12.2025 – 24.12.2025“: ein Zeitraum aus zweien.
  const danach = q.slice(erste.ende);
  const verbinder = /^\s*(?:bis|–)\s+/i.exec(danach);
  if (verbinder && erste.wirkung == null) {
    const zweitText = danach.slice(verbinder[0].length);
    const zweite = eineAngabe(zweitText, jetzt);
    if (
      zweite &&
      zweite.start === 0 &&
      zweite.wirkung == null &&
      zweite.kern.bis > erste.kern.von
    ) {
      const text = q.slice(erste.start, erste.ende + verbinder[0].length + zweite.ende);
      return {
        von: erste.kern.von,
        bis: zweite.kern.bis,
        text,
        rest: zusammen(q, erste.start, erste.ende + verbinder[0].length + zweite.ende),
        beschreibung: tr('{beschreibung} bis {beschreibung2}', {
          beschreibung: erste.kern.beschreibung,
          beschreibung2: zweite.kern.beschreibung,
        }),
      };
    }
  }
  const w = erste.wirkung;
  let von: Date | null = erste.kern.von;
  let bis: Date | null = erste.kern.bis;
  if (w === 'seit' || w === 'ab') bis = null;
  else if (w === 'bis') von = null;
  else if (w === 'vor') [von, bis] = [null, erste.kern.von];
  else if (w === 'nach') [von, bis] = [erste.kern.bis, null];
  return {
    von,
    bis,
    text: q.slice(erste.start, erste.ende),
    rest: zusammen(q, erste.start, erste.ende),
    beschreibung: w ? `${w} ${erste.kern.beschreibung}` : erste.kern.beschreibung,
  };
}

function zusammen(q: string, start: number, ende: number): string {
  return `${q.slice(0, start)} ${q.slice(ende)}`.replace(/\s+/g, ' ').trim();
}

interface Angabe {
  kern: Kern;
  wirkung: string | null;
  start: number;
  ende: number;
}

function eineAngabe(q: string, jetzt: Date): Angabe | null {
  for (const { muster, regex } of ERKENNER) {
    const treffer = regex.exec(q);
    if (!treffer) continue;
    const [ganz, trenner, wirkung, ...gruppen] = treffer;
    const kern = muster.bauen(
      gruppen.map((g) => g ?? ''),
      jetzt,
    );
    if (!kern) continue;
    return {
      kern,
      wirkung: wirkung ? wirkung.toLowerCase() : null,
      start: treffer.index + trenner.length,
      ende: treffer.index + ganz.length,
    };
  }
  return null;
}
