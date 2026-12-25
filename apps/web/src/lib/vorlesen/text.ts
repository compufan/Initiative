/**
 * Geschriebenes für die Stimme vorbereiten: Links, Emojis und Formatzeichen
 * weg, in Sätze zerlegt. Kurze Sätze beginnen schneller zu klingen und lassen
 * sich im Voraus rechnen.
 */

const SATZ_HOECHSTENS = 220;

const MONATE =
  'Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember'.split('|');
const ORDNUNG = (
  'ersten zweiten dritten vierten fünften sechsten siebten achten neunten zehnten elften ' +
  'zwölften dreizehnten vierzehnten fünfzehnten sechzehnten siebzehnten achtzehnten ' +
  'neunzehnten zwanzigsten einundzwanzigsten zweiundzwanzigsten dreiundzwanzigsten ' +
  'vierundzwanzigsten fünfundzwanzigsten sechsundzwanzigsten siebenundzwanzigsten ' +
  'achtundzwanzigsten neunundzwanzigsten dreißigsten einunddreißigsten'
).split(' ');
const ABKUERZUNGEN: [RegExp, string][] = [
  [/\bz\.\s?B\./g, 'zum Beispiel'],
  [/\bd\.\s?h\./g, 'das heißt'],
  [/\bu\.\s?a\./g, 'unter anderem'],
  [/\busw\./g, 'und so weiter'],
  [/\bbzw\./g, 'beziehungsweise'],
  [/\bca\./g, 'circa'],
  [/\bggf\./g, 'gegebenenfalls'],
  [/\bNr\./g, 'Nummer'],
  [/\bStr\./g, 'Straße'],
  [/\bDr\./g, 'Doktor'],
];

/** Was eine deutsche Stimme sonst falsch läse: Daten, Uhrzeiten, Abkürzungen. */
function deutsch(text: string): string {
  let t = text;
  for (const [muster, statt] of ABKUERZUNGEN) t = t.replace(muster, statt);
  const tag = (z: string) => ORDNUNG[Number(z) - 1];
  t = t.replace(
    /\b(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})?(?!\d)/g,
    (ganz, d: string, m: string, j?: string) => {
      const monat = MONATE[Number(m) - 1];
      return tag(d) && monat ? `${tag(d)} ${monat}${j ? ` ${j}` : ''}` : ganz;
    },
  );
  t = t.replace(new RegExp(`\\b(\\d{1,2})\\.\\s?(?=(?:${MONATE.join('|')})\\b)`, 'g'), (g, d) =>
    tag(d) ? `${tag(d)} ` : g,
  );
  return t.replace(/\b(\d{1,2}):(\d{2})(?:\s?Uhr)?\b/g, (_, h: string, m: string) =>
    m === '00' ? `${Number(h)} Uhr` : `${Number(h)} Uhr ${Number(m)}`,
  );
}

export function sprechbar(text: string, sprache: string): string {
  let t = text
    .normalize('NFC')
    // Verweise: nur, wohin sie führen.
    .replace(/\[([^\]]+)\]\((?:https?:)?[^)]*\)/g, '$1')
    .replace(/https?:\/\/(?:www\.)?([^\s/]+)\S*/g, '$1')
    // Formatzeichen, wie im Chat und in Dokumenten.
    .replace(/(^|\s)(?:#{1,6}|[-*•–]|>)\s+/gm, '$1')
    .replace(/[*_~`|]+/g, ' ')
    .replace(
      /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1f1e6}-\u{1f1ff}\ufe0f\u200d\u20e3]/gu,
      ' ',
    );
  if (sprache === 'de') t = deutsch(t);
  return t
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n\s*/g, '\n')
    .trim();
}

const sagtEtwas = (t: string) => /[\p{L}\p{N}]/u.test(t);

/** Hier heisst „3.“ nicht „dritte“, der Punkt endet also den Satz. */
const OHNE_ORDNUNGSPUNKT = new Set('en fr it es pt nl ru uk ro bg el fa'.split(' '));

/** Zerlegt in Sätze; zu lange an Komma oder Leerzeichen. */
export function saetze(text: string, sprache: string): string[] {
  const aus: string[] = [];
  for (const zeile of sprechbar(text, sprache).split('\n')) {
    // Ein Punkt endet einen Satz nur vor einem Leerraum und nicht hinter einer
    // Zahl oder einem einzelnen Buchstaben („3. Klasse“, „J. Bach“).
    let ab = 0;
    const satz = (bis: number) => {
      const s = zeile.slice(ab, bis).trim();
      ab = bis;
      if (sagtEtwas(s)) aus.push(...kuerzen(s));
    };
    for (const m of zeile.matchAll(/[.!?…。！？؟]+["“”»«')\]]*(?=\s)/gu)) {
      const davor = zeile.slice(ab, m.index);
      if (m[0] === '.' && /(?:^|[\s(])\p{L}$/u.test(davor)) continue;
      // „18 Uhr 30.“ ist dagegen zu Ende.
      if (
        m[0] === '.' &&
        !OHNE_ORDNUNGSPUNKT.has(sprache) &&
        /(?:^|[\s(])\d{1,3}$/.test(davor) &&
        !/\bUhr \d{1,2}$/.test(davor)
      )
        continue;
      satz(m.index + m[0].length);
    }
    satz(zeile.length);
  }
  return aus;
}

function kuerzen(satz: string): string[] {
  const aus: string[] = [];
  let rest = satz;
  while (rest.length > SATZ_HOECHSTENS) {
    const stueck = rest.slice(0, SATZ_HOECHSTENS);
    const komma = Math.max(...[', ', '; ', ': ', ' – '].map((z) => stueck.lastIndexOf(z)));
    const wort = stueck.lastIndexOf(' ');
    const bei = komma > 60 ? komma + 1 : wort > 0 ? wort : SATZ_HOECHSTENS;
    aus.push(rest.slice(0, bei).trim());
    rest = rest.slice(bei).trim();
  }
  if (sagtEtwas(rest)) aus.push(rest);
  return aus;
}

/** Teilsätze mit dem Zeichen dahinter – daraus macht die Stimme ihre Pausen. */
export function teilsaetze(satz: string): { text: string; zeichen: string }[] {
  const aus: { text: string; zeichen: string }[] = [];
  let ab = 0;
  const nimm = (text: string, zeichen: string) => {
    const t = text
      .replace(/["“”„»«()[\]{}]/g, ' ')
      .replace(/^[\s-]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (sagtEtwas(t)) aus.push({ text: t, zeichen });
    else if (zeichen && aus.length > 0) aus[aus.length - 1]!.zeichen = zeichen;
  };
  for (const m of satz.matchAll(/([,;:.!?…。！？؟،]+)["“”»«')\]]*(?=\s|$)|\s[–—-]\s/gu)) {
    const z = m[1]?.replace(/[。…]/g, '.').replace('！', '!').replace(/[？؟]/g, '?');
    const davor = satz.slice(ab, m.index);
    if (
      z === '.' &&
      m.index + m[0].length < satz.length &&
      /(?:^|\s)(?:\d{1,3}|\p{L})$/u.test(davor)
    )
      continue;
    nimm(davor, z ? (z.replace('،', ',').at(-1) ?? '.') : ',');
    ab = m.index + m[0].length;
  }
  if (sagtEtwas(satz.slice(ab))) nimm(satz.slice(ab), '.');
  return aus;
}

/** Zum Probehören, je Sprache ein Satz in ihr. */
export const PROBE: Record<string, string> = {
  de: 'Guten Tag! So klingt diese Stimme, wenn sie dir etwas vorliest.',
  en: 'Hello there! This is what this voice sounds like when it reads to you.',
  fr: 'Bonjour ! Voici comment cette voix vous lit un texte.',
  it: 'Buongiorno! Ecco come questa voce ti legge un testo.',
  es: '¡Buenos días! Así suena esta voz cuando te lee un texto.',
  nl: 'Goedendag! Zo klinkt deze stem als ze je iets voorleest.',
  pl: 'Dzień dobry! Tak brzmi ten głos, kiedy czyta ci tekst.',
  pt: 'Bom dia! É assim que esta voz lê um texto para você.',
  ru: 'Добрый день! Так звучит этот голос, когда он читает вам текст.',
  is: 'Góðan daginn! Svona hljómar þessi rödd þegar hún les fyrir þig.',
  uk: 'Добрий день! Так звучить цей голос, коли він читає вам текст.',
};
