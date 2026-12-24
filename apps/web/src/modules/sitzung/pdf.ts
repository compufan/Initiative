import { tr } from '../../lib/sprache.js';

/**
 * Ein kleiner PDF-Schreiber für Text: Titel, Überschriften, Absätze,
 * Aufzählungen und Unterschriftslinien – genug für ein Protokoll.
 *
 * # Warum selbst geschrieben
 *
 * Im Projekt gab es keinen PDF-Erzeuger, und eine Bibliothek wie jsPDF wöge
 * ein Vielfaches dieser Datei, nur um Text mit Zeilenumbruch zu setzen. Für
 * Text braucht ein PDF wenig: die vierzehn Standardschriften liegen in jedem
 * Betrachter (Helvetica, keine Schrift einzubetten), WinAnsi deckt Deutsch
 * ab (ä ö ü ß „ “ – €), und die Inhaltsströme bleiben unkomprimiertes ASCII.
 * Damit ist jeder Byte-Versatz in der Querverweistabelle einfach die Länge
 * der Zeichenkette davor.
 *
 * Was nicht in WinAnsi geht (Emoji, kyrillisch …), wird zu „?“ – das PDF
 * bleibt gültig, und der vollständige Text steht ohnehin als Notiz im Chat.
 */

/** Ein Baustein des Protokolls, wie `bloecke` ihn aus dem Text liest. */
export type Block =
  | { art: 'titel'; text: string }
  | { art: 'ueberschrift'; text: string }
  | { art: 'absatz'; text: string }
  | { art: 'punkt'; text: string }
  | { art: 'linie' }
  | { art: 'leer' };

export interface PdfOptionen {
  /** Steht in den Dokumenteigenschaften. */
  titel?: string;
  /** Klein unten auf jeder Seite, links neben „Seite n von m“. */
  fusszeile?: string;
  /** Für reproduzierbare Tests. */
  erstellt?: Date;
}

const SEITE_B = 595.28;
const SEITE_H = 841.89;
const RAND = 56;
const UNTEN = 64;

/** Helvetica, Breiten in 1/1000 em für die Zeichen 32 … 126 (Adobe AFM). */
// prettier-ignore
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** Die Zeichen jenseits von Latin-1, die WinAnsi an eigener Stelle führt. */
const WIN_ANSI: Record<string, number> = {
  '€': 0x80,
  '‚': 0x82,
  '„': 0x84,
  '…': 0x85,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '™': 0x99,
};

/** Ein Zeichen als WinAnsi-Byte; `null`, wenn es dort nicht vorkommt. */
export function winAnsi(zeichen: string): number | null {
  const sonder = WIN_ANSI[zeichen];
  if (sonder !== undefined) return sonder;
  const code = zeichen.codePointAt(0) ?? 0x3f;
  if (code >= 0x20 && code < 0x7f) return code;
  if (code >= 0xa0 && code <= 0xff) return code;
  return null;
}

function breiteZeichen(zeichen: string): number {
  const code = zeichen.codePointAt(0) ?? 0;
  if (code >= 32 && code <= 126) return HELVETICA[code - 32]!;
  // Umlaute und Akzente so breit wie ihr Grundbuchstabe.
  const grund = zeichen.normalize('NFD')[0] ?? '';
  const g = grund.codePointAt(0) ?? 0;
  if (grund !== zeichen && g >= 32 && g <= 126) return HELVETICA[g - 32]!;
  if (zeichen === 'ß') return 611;
  if (zeichen === '–') return 556;
  if (zeichen === '—' || zeichen === '…') return 1000;
  if (zeichen === '•') return 350;
  return 556;
}

/** Breite eines Textes in Punkt. Fett etwas breiter gerechnet – lieber früher umbrechen. */
export function textBreite(text: string, groesse: number, fett = false): number {
  let summe = 0;
  for (const zeichen of text) summe += breiteZeichen(zeichen);
  return (summe / 1000) * groesse * (fett ? 1.08 : 1);
}

/** Bricht an Leerzeichen um; ein Wort, das allein zu lang ist, wird hart geteilt. */
export function umbrechen(text: string, breite: number, groesse: number, fett = false): string[] {
  const zeilen: string[] = [];
  let zeile = '';
  for (const wort of text.split(/\s+/).filter(Boolean)) {
    const kandidat = zeile ? `${zeile} ${wort}` : wort;
    if (textBreite(kandidat, groesse, fett) <= breite) {
      zeile = kandidat;
      continue;
    }
    if (zeile) zeilen.push(zeile);
    // Überlanges Wort (eine lange Adresse) Zeichen für Zeichen teilen.
    let rest = wort;
    while (textBreite(rest, groesse, fett) > breite && rest.length > 1) {
      let n = rest.length - 1;
      while (n > 1 && textBreite(rest.slice(0, n), groesse, fett) > breite) n -= 1;
      zeilen.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    zeile = rest;
  }
  if (zeile) zeilen.push(zeile);
  return zeilen.length > 0 ? zeilen : [''];
}

/** Eine PDF-Zeichenkette `( … )`: nur ASCII, alles andere oktal. */
export function pdfText(text: string): string {
  let aus = '(';
  for (const zeichen of text) {
    const byte = winAnsi(zeichen) ?? 0x3f;
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) aus += `\\${String.fromCharCode(byte)}`;
    else if (byte < 0x20 || byte > 0x7e) aus += `\\${byte.toString(8).padStart(3, '0')}`;
    else aus += String.fromCharCode(byte);
  }
  return `${aus})`;
}

function zahl(wert: number): string {
  return (Math.round(wert * 100) / 100).toString();
}

interface Satz {
  groesse: number;
  fett: boolean;
  vorher: number;
  einzug: number;
}

const SATZ: Record<'titel' | 'ueberschrift' | 'absatz' | 'punkt', Satz> = {
  titel: { groesse: 17, fett: true, vorher: 0, einzug: 0 },
  ueberschrift: { groesse: 12.5, fett: true, vorher: 10, einzug: 0 },
  absatz: { groesse: 10.5, fett: false, vorher: 2, einzug: 0 },
  punkt: { groesse: 10.5, fett: false, vorher: 1, einzug: 14 },
};

/** Setzt die Bausteine auf Seiten und liefert die fertige Datei. */
export function pdfAusBloecken(bloecke: Block[], optionen: PdfOptionen = {}): Uint8Array {
  const breite = SEITE_B - 2 * RAND;
  const seiten: string[][] = [[]];
  let y = SEITE_H - RAND;
  const seite = () => seiten[seiten.length - 1]!;
  const platz = (hoehe: number) => {
    if (y - hoehe < UNTEN) {
      seiten.push([]);
      y = SEITE_H - RAND;
    }
  };

  for (const block of bloecke) {
    if (block.art === 'leer') {
      y -= 6;
      continue;
    }
    if (block.art === 'linie') {
      // Unterschriftslinie: Platz zum Unterschreiben darüber.
      platz(34);
      y -= 28;
      seite().push(`0.4 w ${zahl(RAND)} ${zahl(y)} m ${zahl(RAND + 220)} ${zahl(y)} l S`);
      y -= 4;
      continue;
    }
    const satz = SATZ[block.art];
    const zeilenHoehe = satz.groesse * 1.35;
    const zeilen = umbrechen(block.text, breite - satz.einzug, satz.groesse, satz.fett);
    // Überschrift nie allein unten auf der Seite.
    platz(satz.vorher + zeilenHoehe * (block.art === 'ueberschrift' ? 3 : 1));
    y -= satz.vorher;
    zeilen.forEach((zeile, index) => {
      platz(zeilenHoehe);
      y -= zeilenHoehe;
      const font = satz.fett ? 'F2' : 'F1';
      if (block.art === 'punkt' && index === 0) {
        seite().push(
          `BT /F1 ${satz.groesse} Tf ${zahl(RAND + 3)} ${zahl(y)} Td ${pdfText('•')} Tj ET`,
        );
      }
      seite().push(
        `BT /${font} ${satz.groesse} Tf ${zahl(RAND + satz.einzug)} ${zahl(y)} Td ${pdfText(zeile)} Tj ET`,
      );
    });
    if (block.art === 'titel') {
      y -= 6;
      seite().push(`0.8 w ${zahl(RAND)} ${zahl(y)} m ${zahl(SEITE_B - RAND)} ${zahl(y)} l S`);
      y -= 6;
    }
  }

  // Fusszeilen, jetzt da die Seitenzahl feststeht.
  seiten.forEach((inhalt, index) => {
    const rechts = tr('Seite {index} von {anzahl}', { index: index + 1, anzahl: seiten.length });
    inhalt.push(
      `0.4 g BT /F1 8 Tf ${zahl(SEITE_B - RAND - textBreite(rechts, 8))} 36 Td ${pdfText(rechts)} Tj ET`,
    );
    if (optionen.fusszeile) {
      const links = umbrechen(optionen.fusszeile, breite - 90, 8)[0] ?? '';
      inhalt.push(`BT /F1 8 Tf ${zahl(RAND)} 36 Td ${pdfText(links)} Tj ET`);
    }
  });

  // Objekte: 1 Katalog, 2 Seitenbaum, 3/4 Schriften, 5 Info, dann je Seite
  // Seite und Inhalt.
  const objekte: string[] = [];
  const seitenIds = seiten.map((_, i) => 6 + i * 2);
  objekte.push('<< /Type /Catalog /Pages 2 0 R >>');
  objekte.push(
    `<< /Type /Pages /Kids [${seitenIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${seiten.length} >>`,
  );
  objekte.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objekte.push(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  );
  const d = optionen.erstellt ?? new Date();
  const zwei = (n: number) => String(n).padStart(2, '0');
  const datum = `D:${d.getUTCFullYear()}${zwei(d.getUTCMonth() + 1)}${zwei(d.getUTCDate())}${zwei(d.getUTCHours())}${zwei(d.getUTCMinutes())}${zwei(d.getUTCSeconds())}Z`;
  objekte.push(
    `<< /Title ${pdfText(optionen.titel ?? tr('Protokoll'))} /Producer (Initiative) /CreationDate (${datum}) >>`,
  );
  seiten.forEach((inhalt, i) => {
    const strom = inhalt.join('\n');
    objekte.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${SEITE_B} ${SEITE_H}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${seitenIds[i]! + 1} 0 R >>`,
    );
    objekte.push(`<< /Length ${strom.length} >>\nstream\n${strom}\nendstream`);
  });

  let datei = '%PDF-1.4\n';
  const versatz: number[] = [];
  objekte.forEach((objekt, i) => {
    versatz.push(datei.length);
    datei += `${i + 1} 0 obj\n${objekt}\nendobj\n`;
  });
  const xref = datei.length;
  datei += `xref\n0 ${objekte.length + 1}\n0000000000 65535 f \n`;
  for (const v of versatz) datei += `${String(v).padStart(10, '0')} 00000 n \n`;
  datei += `trailer\n<< /Size ${objekte.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Alles ist ASCII (siehe `pdfText`) – Zeichen und Bytes zählen gleich.
  return new TextEncoder().encode(datei);
}
