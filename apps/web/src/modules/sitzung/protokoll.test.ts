import { describe, expect, it } from 'vitest';
import { pdfAusBloecken, pdfText, umbrechen } from './pdf.js';
import {
  bloecke,
  ergebnis,
  ohneAuszeichnung,
  pdfDateiname,
  protokollPdf,
  protokollText,
  stimmenText,
} from './protokoll.js';
import type { SitzungDto } from './sitzungApi.js';

function sitzung(): SitzungDto {
  return {
    id: 's1',
    conversationId: 'c1',
    eventId: null,
    messageId: null,
    createdBy: 'u1',
    titel: 'Mitgliederversammlung',
    beginn: '2027-01-10T18:00:00Z',
    ort: 'Vereinsheim',
    leitungId: 'u1',
    protokollId: 'u2',
    protokollAmtId: null,
    mehrheit: 'einfach',
    status: 'beendet',
    aktuellerTop: null,
    gaeste: ['Frau Gast'],
    protokollText: null,
    protokollFassung: 1,
    freigegebenAt: null,
    freigegebenVon: null,
    protokollMessageId: null,
    pdfMessageId: null,
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
    tops: [
      top('t2', 1, 'Kassenbericht', 'angenommen', 'Kasse *geprüft*.'),
      top('t1', 0, 'Begrüßung', 'angenommen', ''),
      top('t3', 2, 'Abgelehnter Punkt', 'abgelehnt', ''),
    ],
    beschluesse: [
      {
        id: 'b1',
        meetingId: 's1',
        topId: 't2',
        position: 0,
        text: 'Der Vorstand wird entlastet.',
        ja: 5,
        nein: 4,
        enthaltung: 1,
        ergebnis: 'angenommen',
        pollId: null,
        geheim: true,
        createdAt: '2027-01-10T19:00:00Z',
      },
      {
        id: 'b2',
        meetingId: 's1',
        topId: null,
        position: 1,
        text: 'Nächste Sitzung im März.',
        ja: null,
        nein: null,
        enthaltung: null,
        ergebnis: 'angenommen',
        pollId: null,
        geheim: false,
        createdAt: '2027-01-10T19:10:00Z',
      },
    ],
    teilnehmer: [
      { userId: 'u1', name: 'Anna', anwesenheit: 'anwesend' },
      { userId: 'u2', name: 'Bernd', anwesenheit: 'anwesend' },
      { userId: 'u3', name: 'Cem', anwesenheit: 'entschuldigt' },
      { userId: 'u4', name: 'Dora', anwesenheit: null },
    ],
    rechte: { leiten: true, protokollieren: true, vorschlagen: false },
  };

  function top(
    id: string,
    position: number,
    titel: string,
    status: 'angenommen' | 'abgelehnt',
    notizen: string,
  ) {
    return {
      id,
      position,
      titel,
      beschreibung: null,
      vorgeschlagenVon: null,
      vorgeschlagenVonName: null,
      dauerMin: null,
      status,
      zusammengefuehrtIn: null,
      notizen,
      anhaenge: [],
    };
  }
}

/** Die Querverweistabelle prüfen: jeder Eintrag zeigt auf „n 0 obj“. */
function pruefePdf(bytes: Uint8Array): { text: string; seiten: number } {
  const text = new TextDecoder('latin1').decode(bytes);
  expect(text.startsWith('%PDF-1.4\n')).toBe(true);
  expect(text.endsWith('%%EOF\n')).toBe(true);
  // Reines ASCII: Byte- und Zeichenversatz sind gleich.
  expect([...bytes].every((b) => b < 128)).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  expect(text.slice(startxref, startxref + 5)).toBe('xref\n');
  const kopf = /^xref\n0 (\d+)\n/.exec(text.slice(startxref))!;
  const anzahl = Number(kopf[1]);
  const eintraege = text
    .slice(startxref + kopf[0].length)
    .split('\n')
    .slice(0, anzahl);
  expect(eintraege[0]).toBe('0000000000 65535 f ');
  for (let i = 1; i < anzahl; i++) {
    const versatz = Number(eintraege[i]!.slice(0, 10));
    expect(text.slice(versatz).startsWith(`${i} 0 obj\n`)).toBe(true);
  }
  expect(text).toContain(`trailer\n<< /Size ${anzahl} /Root 1 0 R`);
  // Jede Stream-Länge stimmt.
  for (const treffer of text.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = treffer.index! + treffer[0].length;
    expect(text.slice(start + Number(treffer[1]), start + Number(treffer[1]) + 10)).toBe(
      '\nendstream',
    );
  }
  const seiten = Number(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/.exec(text)![1]);
  expect(text.match(/\/Type \/Page /g)?.length).toBe(seiten);
  return { text, seiten };
}

describe('Ergebnis', () => {
  it('einfache Mehrheit: Gleichstand abgelehnt, Enthaltungen zählen nicht', () => {
    expect(ergebnis('einfach', 4, 4, 0)).toBe('abgelehnt');
    expect(ergebnis('einfach', 5, 4, 10)).toBe('angenommen');
    expect(ergebnis('einfach', 0, 0, 3)).toBe('abgelehnt');
  });
  it('absolute und Zweidrittelmehrheit', () => {
    expect(ergebnis('absolut', 5, 4, 10)).toBe('abgelehnt');
    expect(ergebnis('absolut', 6, 2, 3)).toBe('angenommen');
    expect(ergebnis('zweidrittel', 6, 3, 9)).toBe('angenommen');
    expect(ergebnis('zweidrittel', 5, 3, 0)).toBe('abgelehnt');
  });
  it('Stimmen als Text', () => {
    expect(
      stimmenText({ ja: 5, nein: 4, enthaltung: 1, ergebnis: 'angenommen', geheim: true }),
    ).toBe('Ja 5 · Nein 4 · Enthaltung 1 (geheim) – angenommen');
    expect(
      stimmenText({ ja: null, nein: null, enthaltung: null, ergebnis: null, geheim: false }),
    ).toBe('ohne Ergebnis');
  });
});

describe('Protokolltext', () => {
  const text = protokollText(sitzung());

  it('hat Kopf, Anwesenheit, Tagesordnung in Reihenfolge und Unterschriften', () => {
    expect(text.startsWith('# Protokoll: Mitgliederversammlung\n')).toBe(true);
    expect(text).toContain('Ort: Vereinsheim');
    expect(text).toContain('Sitzungsleitung: Anna');
    expect(text).toContain('Protokollführung: Bernd');
    expect(text).toContain('Anwesend (2): Anna, Bernd');
    expect(text).toContain('Entschuldigt: Cem');
    expect(text).toContain('Gäste: Frau Gast');
    expect(text.indexOf('- TOP 1: Begrüßung')).toBeLessThan(text.indexOf('- TOP 2: Kassenbericht'));
    expect(text).not.toContain('Abgelehnter Punkt');
    expect(text).toContain(
      '## TOP 2: Kassenbericht\nKasse *geprüft*.\nBeschluss: Der Vorstand wird entlastet.',
    );
    expect(text).toContain('- Ergebnis: Ja 5 · Nein 4 · Enthaltung 1 (geheim) – angenommen');
    expect(text).toContain('## Weitere Beschlüsse\nBeschluss: Nächste Sitzung im März.');
    expect(text.trimEnd().endsWith('Protokollführung: Bernd')).toBe(true);
  });

  it('zerlegt sich in Bausteine', () => {
    const b = bloecke(text);
    expect(b[0]).toEqual({ art: 'titel', text: 'Protokoll: Mitgliederversammlung' });
    expect(b).toContainEqual({ art: 'ueberschrift', text: 'Anwesenheit' });
    expect(b).toContainEqual({ art: 'punkt', text: 'TOP 1: Begrüßung' });
    expect(b).toContainEqual({ art: 'absatz', text: 'Kasse geprüft.' });
    expect(b.filter((x) => x.art === 'linie')).toHaveLength(2);
    expect(b.at(-1)!.art).not.toBe('leer');
  });

  it('nimmt Chat-Auszeichnung heraus, lässt Wörter mit Unterstrich stehen', () => {
    expect(ohneAuszeichnung('Das ist *fett* und _kursiv_.')).toBe('Das ist fett und kursiv.');
    expect(ohneAuszeichnung('datei_name bleibt')).toBe('datei_name bleibt');
  });
});

describe('PDF', () => {
  it('ist gültig aufgebaut, mit Umlauten in WinAnsi', () => {
    const { text, seiten } = pruefePdf(
      protokollPdf(sitzung(), protokollText(sitzung()), new Date('2027-01-11T10:00:00Z')),
    );
    expect(seiten).toBe(1);
    expect(text).toContain('/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding');
    // „Begrüßung“: ü = \374, ß = \337.
    expect(text).toContain('(TOP 1: Begr\\374\\337ung)');
    expect(text).toContain('/Title (Protokoll: Mitgliederversammlung)');
    expect(text).toContain('/CreationDate (D:20270111100000Z)');
    expect(text).toContain('Seite 1 von 1');
  });

  it('bricht lange Texte auf mehrere Seiten um', () => {
    const lang = Array.from(
      { length: 300 },
      (_, i) => `Absatz ${i} mit etwas Text, der umbricht.`,
    ).join('\n');
    const { seiten, text } = pruefePdf(pdfAusBloecken(bloecke(`# Lang\n${lang}`)));
    expect(seiten).toBeGreaterThan(3);
    expect(text).toContain(`Seite ${seiten} von ${seiten}`);
  });

  it('maskiert Klammern und Rückstriche, ersetzt Unbekanntes', () => {
    expect(pdfText('a(b)c\\')).toBe('(a\\(b\\)c\\\\)');
    expect(pdfText('„5 €“ – ok')).toBe('(\\2045 \\200\\223 \\226 ok)');
    expect(pdfText('Hi 👋')).toBe('(Hi ?)');
  });

  it('bricht Zeilen innerhalb der Breite um', () => {
    const zeilen = umbrechen('ein zwei drei vier fünf sechs sieben acht neun zehn', 80, 10);
    expect(zeilen.length).toBeGreaterThan(1);
    expect(zeilen.join(' ')).toBe('ein zwei drei vier fünf sechs sieben acht neun zehn');
    expect(umbrechen('x'.repeat(200), 50, 10).length).toBeGreaterThan(1);
  });

  it('Dateiname ohne Sonderzeichen', () => {
    expect(
      pdfDateiname({ titel: 'Mitglieder/Versammlung „2027“', beginn: '2027-01-10T12:00:00Z' }),
    ).toBe('Protokoll-MitgliederVersammlung-2027-2027-01-10.pdf');
  });
});
