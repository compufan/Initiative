/**
 * Suchform und Such-Token – EINE Definition für Server, Oberfläche und einen
 * späteren blinden Index.
 *
 * Zwillinge, die Zeichen für Zeichen dasselbe liefern müssen:
 *   * diese Datei (Oberfläche: Hervorheben, später: Token für verschlüsselte
 *     Chats auf dem Gerät),
 *   * `apps/api/src/suche_token.rs` (Rust, dieselben Funktionen),
 *   * die SQL-Funktion `suchform()` aus Migration 0078 (Server-Index).
 * Alle drei prüfen sich an `testdaten/suche_token.json`. Wer hier etwas
 * ändert, ändert alle drei und erzeugt die Testdaten neu.
 *
 * ## Suchform
 *
 *  1. Je Zeichen klein schreiben (Zeichen für Zeichen, nicht kontextabhängig –
 *     so wie Postgres' `lower()`).
 *  2. Falten: ä→ae, ö→oe, ü→ue, ß→ss, æ→ae, œ→oe, þ→th; Akzente weg
 *     (é→e, ç→c, ł→l, …, Tabelle `EINFACH`). Ein zerlegtes Umlaut-Zeichen
 *     (a + U+0308, wie macOS Dateinamen schreibt) wird ebenfalls zu „ae“;
 *     sonstige verbindende Zeichen U+0300–U+036F fallen weg.
 *     Damit findet „strasse“ „Straße“, „Mueller“ „Müller“ und umgekehrt.
 *  3. Alles, was kein Buchstabe und keine Ziffer ist, trennt Wörter; mehrere
 *     Trenner werden ein Leerzeichen, Ränder fallen weg.
 *
 * ## Token (für einen blinden Index)
 *
 * Je Wort der Suchform:
 *   * `w:<wort>` – das ganze Wort,
 *   * `p:<anfang>` – jeder Wortanfang ab 2 Zeichen (höchstens 24 Zeichen),
 *   * `t:<abc>` – jedes Zeichen-Trigramm innerhalb des Wortes.
 * Ein verschlüsselter Chat würde statt der Token deren HMAC mit dem
 * Chat-Schlüssel ablegen; der Server sieht dann nur Zufallswerte, kann aber
 * dieselbe Gleichheit prüfen.
 *
 * ## Anfrage und Relevanz
 *
 * Jedes Wort der Anfrage (ab 2 Zeichen) ist ein Begriff; alle Begriffe müssen
 * treffen (UND).
 *   * 2 Zeichen: nur als Wortanfang (`p:<begriff>` muss vorkommen) – „ge“
 *     überall im Wort fände fast alles.
 *   * ab 3 Zeichen: auch mitten im Wort – alle `t:`-Trigramme des Begriffs
 *     müssen vorkommen.
 * Punkte je Begriff: ganzes Wort (`w:`) 3, Wortanfang (`p:`) 2, sonst 1.
 * Die Relevanz ist die Summe; bei Gleichstand gewinnt die neuere Nachricht.
 *
 * Der Server prüft dasselbe auf dem Klartext genau (`LIKE '% geh %'`,
 * `'% geh%'`, `'%geh%'` auf der Suchform) – Trigramme können in seltenen
 * Fällen mehr treffen („abcxbcab“ enthält alle Trigramme von „abcab“, aber
 * nicht das Wort selbst). Bei einem blinden Index räumt das Gerät
 * solche Fehltreffer nach dem Entschlüsseln mit [`bewerten`] auf dem Klartext
 * ab; die Rangfolge bleibt dieselbe.
 */

/** Längster Wortanfang, der als Token abgelegt wird. */
export const SUCHE_MAX_PRAEFIX = 24;
/** Mehr Begriffe je Anfrage wertet niemand aus. */
export const SUCHE_MAX_BEGRIFFE = 8;

/** Ein Zeichen → mehrere. */
const MEHRFACH: Record<string, string> = {
  ä: 'ae',
  ö: 'oe',
  ü: 'ue',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  þ: 'th',
};

/** Ein Zeichen → ein Zeichen (Akzente). Gleiche Liste in Rust und SQL. */
export const SUCHE_EINFACH: [string, string][] = [
  ['a', 'àáâãåāăą'],
  ['c', 'çćĉċč'],
  ['d', 'ďđð'],
  ['e', 'èéêëēĕėęě'],
  ['g', 'ĝğġģ'],
  ['h', 'ĥħ'],
  ['i', 'ìíîïĩīĭįı'],
  ['j', 'ĵ'],
  ['k', 'ķ'],
  ['l', 'ĺļľŀł'],
  ['n', 'ñńņň'],
  ['o', 'òóôõøōŏő'],
  ['r', 'ŕŗř'],
  ['s', 'śŝşšș'],
  ['t', 'ţťŧț'],
  ['u', 'ùúûũūŭůűų'],
  ['w', 'ŵ'],
  ['y', 'ýÿŷ'],
  ['z', 'źżž'],
];

const EINFACH = new Map<string, string>();
for (const [nach, von] of SUCHE_EINFACH) for (const zeichen of von) EINFACH.set(zeichen, nach);

const WORTZEICHEN = /^[\p{Alphabetic}\p{N}]$/u;

function istVerbindend(punkt: number): boolean {
  return punkt >= 0x300 && punkt <= 0x36f;
}

/** Suchform mit Herkunft: je Zeichen der Suchform die Stelle im Original. */
export interface Suchform {
  text: string;
  /** UTF-16-Anfang des Originalzeichens, aus dem Zeichen i stammt. */
  von: number[];
  /** UTF-16-Ende (exklusiv) desselben Originalzeichens. */
  bis: number[];
}

/** Suchform samt Rückweg ins Original (für das Hervorheben). */
export function suchformMitHerkunft(eingabe: string): Suchform {
  // Je UTF-16-Einheit ein Eintrag, damit `indexOf` und die Herkunft passen.
  const zeichen: string[] = [];
  const von: number[] = [];
  const bis: number[] = [];
  let stelle = 0;
  let vorher = '';
  const raus = (z: string, a: number, b: number) => {
    if (z === ' ') {
      // Trenner: höchstens einer, nie am Anfang.
      if (zeichen.length === 0 || zeichen[zeichen.length - 1] === ' ') return;
    }
    for (let i = 0; i < z.length; i += 1) {
      zeichen.push(z[i]);
      von.push(a);
      bis.push(b);
    }
  };
  for (const original of eingabe) {
    const anfang = stelle;
    stelle += original.length;
    for (const klein of original.toLowerCase()) {
      const punkt = klein.codePointAt(0)!;
      if (istVerbindend(punkt)) {
        if (punkt === 0x308 && (vorher === 'a' || vorher === 'o' || vorher === 'u')) {
          raus('e', anfang, stelle);
        }
        vorher = klein;
        continue;
      }
      vorher = klein;
      const mehr = MEHRFACH[klein];
      if (mehr) {
        for (const z of mehr) raus(z, anfang, stelle);
        continue;
      }
      const z = EINFACH.get(klein) ?? klein;
      raus(WORTZEICHEN.test(z) ? z : ' ', anfang, stelle);
    }
  }
  while (zeichen.length > 0 && zeichen[zeichen.length - 1] === ' ') {
    zeichen.pop();
    von.pop();
    bis.pop();
  }
  return { text: zeichen.join(''), von, bis };
}

/** Kleingeschrieben, gefaltet, Wörter durch genau ein Leerzeichen getrennt. */
export function suchform(eingabe: string): string {
  return suchformMitHerkunft(eingabe).text;
}

function zeichenVon(wort: string): string[] {
  return Array.from(wort);
}

/** Alle Token eines Textes, sortiert und ohne Doppel. */
export function suchToken(eingabe: string): string[] {
  const menge = new Set<string>();
  const text = suchform(eingabe);
  if (!text) return [];
  for (const wort of text.split(' ')) {
    const z = zeichenVon(wort);
    menge.add(`w:${wort}`);
    for (let laenge = 2; laenge <= Math.min(z.length, SUCHE_MAX_PRAEFIX); laenge += 1) {
      menge.add(`p:${z.slice(0, laenge).join('')}`);
    }
    for (let i = 0; i + 3 <= z.length; i += 1) menge.add(`t:${z.slice(i, i + 3).join('')}`);
  }
  return [...menge].sort(vergleichen);
}

/** Sortierung nach Codepunkten – wie Rusts `str::cmp`. */
function vergleichen(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

export interface Suchbegriff {
  /** Das Wort in Suchform. */
  wort: string;
  /** `praefix`: nur als Wortanfang (2 Zeichen); `infix`: überall im Wort. */
  art: 'praefix' | 'infix';
  /** Diese Token müssen alle vorkommen. */
  pflicht: string[];
}

/** Die Begriffe einer Anfrage: Wörter ab 2 Zeichen, ohne Doppel, höchstens 8. */
export function suchAnfrage(eingabe: string): Suchbegriff[] {
  const gesehen = new Set<string>();
  const begriffe: Suchbegriff[] = [];
  const text = suchform(eingabe);
  if (!text) return begriffe;
  for (const wort of text.split(' ')) {
    const z = zeichenVon(wort);
    if (z.length < 2 || gesehen.has(wort)) continue;
    gesehen.add(wort);
    if (z.length === 2) {
      begriffe.push({ wort, art: 'praefix', pflicht: [`p:${wort}`] });
    } else {
      const pflicht = new Set<string>();
      for (let i = 0; i + 3 <= z.length; i += 1) pflicht.add(`t:${z.slice(i, i + 3).join('')}`);
      begriffe.push({ wort, art: 'infix', pflicht: [...pflicht].sort(vergleichen) });
    }
    if (begriffe.length >= SUCHE_MAX_BEGRIFFE) break;
  }
  return begriffe;
}

/**
 * Relevanz aus Token (blinder Index): Summe der Punkte, `null` ohne Treffer.
 * Ein Wortanfang über 24 Zeichen wird auf 24 gekürzt geprüft.
 */
export function relevanzAusToken(token: Iterable<string>, anfrage: Suchbegriff[]): number | null {
  if (anfrage.length === 0) return null;
  const menge = token instanceof Set ? (token as Set<string>) : new Set(token);
  let summe = 0;
  for (const begriff of anfrage) {
    if (!begriff.pflicht.every((t) => menge.has(t))) return null;
    const anfang = zeichenVon(begriff.wort).slice(0, SUCHE_MAX_PRAEFIX).join('');
    if (menge.has(`w:${begriff.wort}`)) summe += 3;
    else if (menge.has(`p:${anfang}`)) summe += 2;
    else summe += 1;
  }
  return summe;
}

/**
 * Relevanz auf dem Klartext – genau wie der Server sie berechnet (und wie das
 * Gerät Fehltreffer eines blinden Index aussortiert). `null`: kein Treffer.
 */
export function bewerten(eingabe: string, anfrage: Suchbegriff[]): number | null {
  if (anfrage.length === 0) return null;
  const s = ` ${suchform(eingabe)} `;
  let summe = 0;
  for (const begriff of anfrage) {
    if (s.includes(` ${begriff.wort} `)) summe += 3;
    else if (s.includes(` ${begriff.wort}`)) summe += 2;
    else if (begriff.art === 'infix' && s.includes(begriff.wort)) summe += 1;
    else return null;
  }
  return summe;
}

/**
 * Wo im ORIGINALTEXT die Begriffe stehen – als [anfang, ende) in UTF-16,
 * sortiert und zusammengefasst. Für `<mark>`: „geh“ markiert in „Ausgehen“
 * genau „geh“, in „Straße“ für „strasse“ das ganze Wort.
 */
export function trefferStellen(eingabe: string, anfrage: Suchbegriff[]): [number, number][] {
  if (anfrage.length === 0 || !eingabe) return [];
  const form = suchformMitHerkunft(eingabe);
  const stellen: [number, number][] = [];
  for (const begriff of anfrage) {
    let ab = 0;
    for (;;) {
      const i = form.text.indexOf(begriff.wort, ab);
      if (i < 0) break;
      ab = i + 1;
      if (begriff.art === 'praefix' && i > 0 && form.text[i - 1] !== ' ') continue;
      stellen.push([form.von[i], form.bis[i + begriff.wort.length - 1]]);
    }
  }
  stellen.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const zusammen: [number, number][] = [];
  for (const [a, b] of stellen) {
    const letzte = zusammen[zusammen.length - 1];
    if (letzte && a <= letzte[1]) letzte[1] = Math.max(letzte[1], b);
    else zusammen.push([a, b]);
  }
  return zusammen;
}
