/**
 * Das Protokoll einer Sitzung – als Text und als PDF.
 *
 * Der Text ist die eine Quelle: „Protokoll erstellen“ schreibt ihn aus den
 * Daten der Sitzung vor, die Protokollführung kann ihn berichtigen, und aus
 * genau diesem (berichtigten) Text entstehen die Notiz im Chat und das PDF.
 * Eine schlichte Auszeichnung reicht dafür:
 *
 *   `# Titel`, `## Überschrift`, `- Punkt`, eine Zeile nur aus Punkten
 *   (`........`) ist eine Unterschriftslinie, alles andere ein Absatz.
 *
 * `*fett*` und `_kursiv_` wie im Chat bleiben in der Notiz erhalten und
 * fallen im PDF weg.
 */
import { pdfAusBloecken, type Block } from './pdf.js';
import type { BeschlussDto, Ergebnis, Mehrheit, SitzungDto, TopDto } from './sitzungApi.js';

export const MEHRHEIT_TEXT: Record<Mehrheit, string> = {
  einfach: 'einfache Mehrheit (mehr Ja als Nein, Enthaltungen zählen nicht)',
  absolut: 'absolute Mehrheit (mehr als die Hälfte der abgegebenen Stimmen)',
  zweidrittel: 'Zweidrittelmehrheit (der Ja- und Nein-Stimmen)',
};

/** Wie im Server (`modules/meetings.rs::ergebnis`) – nur zur Vorschau. */
export function ergebnis(
  mehrheit: Mehrheit,
  ja: number,
  nein: number,
  enthaltung: number,
): Ergebnis {
  const angenommen =
    ja > 0 &&
    (mehrheit === 'absolut'
      ? ja * 2 > ja + nein + enthaltung
      : mehrheit === 'zweidrittel'
        ? ja * 3 >= (ja + nein) * 2
        : ja > nein);
  return angenommen ? 'angenommen' : 'abgelehnt';
}

export function datumText(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString('de-DE', {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
}

export function kurzDatum(iso: string): string {
  return new Date(iso).toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** „Ja 5 · Nein 4 · Enthaltung 1 – angenommen“ bzw. nur das Ergebnis. */
export function stimmenText(
  b: Pick<BeschlussDto, 'ja' | 'nein' | 'enthaltung' | 'ergebnis' | 'geheim'>,
): string {
  const teile: string[] = [];
  if (b.ja != null || b.nein != null || b.enthaltung != null) {
    teile.push(`Ja ${b.ja ?? 0} · Nein ${b.nein ?? 0} · Enthaltung ${b.enthaltung ?? 0}`);
    if (b.geheim) teile.push('(geheim)');
  }
  const zahlen = teile.join(' ');
  if (!b.ergebnis) return zahlen || 'ohne Ergebnis';
  return zahlen ? `${zahlen} – ${b.ergebnis}` : b.ergebnis;
}

/** Die TOPs in Reihenfolge, die auf der Tagesordnung stehen. */
export function tagesordnung(s: Pick<SitzungDto, 'tops'>): TopDto[] {
  return s.tops.filter((t) => t.status === 'angenommen').sort((a, b) => a.position - b.position);
}

function name(s: SitzungDto, id: string | null): string {
  if (!id) return '–';
  return s.teilnehmer.find((t) => t.userId === id)?.name ?? 'unbekannt';
}

function beschlussZeilen(beschluesse: BeschlussDto[]): string[] {
  const zeilen: string[] = [];
  for (const b of beschluesse) {
    zeilen.push(`Beschluss: ${b.text.replace(/\n+/g, ' ')}`);
    zeilen.push(`- Ergebnis: ${stimmenText(b)}`);
  }
  return zeilen;
}

/** Den Entwurf aus den Daten der Sitzung schreiben. */
export function protokollText(s: SitzungDto): string {
  const z: string[] = [];
  z.push(`# Protokoll: ${s.titel}`);
  z.push(`Datum: ${datumText(s.beginn)}`);
  if (s.ort) z.push(`Ort: ${s.ort}`);
  z.push(`Sitzungsleitung: ${name(s, s.leitungId)}`);
  z.push(`Protokollführung: ${name(s, s.protokollId)}`);
  z.push(`Beschlüsse mit ${MEHRHEIT_TEXT[s.mehrheit]}`);
  z.push('');

  z.push('## Anwesenheit');
  const mit = (status: string) =>
    s.teilnehmer.filter((t) => t.anwesenheit === status).map((t) => t.name);
  const anwesend = mit('anwesend');
  z.push(`Anwesend (${anwesend.length}): ${anwesend.join(', ') || '–'}`);
  const entschuldigt = mit('entschuldigt');
  if (entschuldigt.length) z.push(`Entschuldigt: ${entschuldigt.join(', ')}`);
  const abwesend = mit('abwesend');
  if (abwesend.length) z.push(`Abwesend: ${abwesend.join(', ')}`);
  if (s.gaeste.length) z.push(`Gäste: ${s.gaeste.join(', ')}`);
  z.push('');

  const tops = tagesordnung(s);
  z.push('## Tagesordnung');
  if (tops.length === 0) z.push('Keine Tagesordnungspunkte.');
  tops.forEach((t, i) => z.push(`- TOP ${i + 1}: ${t.titel}`));
  z.push('');

  tops.forEach((t, i) => {
    z.push(`## TOP ${i + 1}: ${t.titel}`);
    if (t.beschreibung) z.push(t.beschreibung.trim());
    if (t.notizen.trim()) z.push(t.notizen.trim());
    z.push(...beschlussZeilen(s.beschluesse.filter((b) => b.topId === t.id)));
    z.push('');
  });
  const ohneTop = s.beschluesse.filter((b) => !b.topId || !tops.some((t) => t.id === b.topId));
  if (ohneTop.length) {
    z.push('## Weitere Beschlüsse');
    z.push(...beschlussZeilen(ohneTop));
    z.push('');
  }

  z.push('## Unterschriften');
  z.push('................................................');
  z.push(`Sitzungsleitung: ${name(s, s.leitungId)}`);
  z.push('................................................');
  z.push(`Protokollführung: ${name(s, s.protokollId)}`);
  return z.join('\n');
}

/** Chat-Auszeichnung entfernen: `*fett*` → `fett`, `_kursiv_` → `kursiv`. */
export function ohneAuszeichnung(text: string): string {
  return text
    .replace(/(^|[\s(„“"'])([*_~]{1,2})(?=\S)/g, '$1')
    .replace(/(\S)[*_~]{1,2}(?=$|[\s).,;:!?“"'])/g, '$1');
}

/** Den Text in Bausteine für das PDF zerlegen. */
export function bloecke(text: string): Block[] {
  const aus: Block[] = [];
  for (const roh of text.replace(/\r\n?/g, '\n').split('\n')) {
    const zeile = roh.trimEnd();
    if (!zeile.trim()) {
      if (aus.length && aus[aus.length - 1]!.art !== 'leer') aus.push({ art: 'leer' });
      continue;
    }
    if (/^\s*\.{8,}\s*$/.test(zeile)) aus.push({ art: 'linie' });
    else if (zeile.startsWith('## '))
      aus.push({ art: 'ueberschrift', text: ohneAuszeichnung(zeile.slice(3).trim()) });
    else if (zeile.startsWith('# '))
      aus.push({ art: 'titel', text: ohneAuszeichnung(zeile.slice(2).trim()) });
    else if (/^\s*[-•]\s+/.test(zeile))
      aus.push({ art: 'punkt', text: ohneAuszeichnung(zeile.replace(/^\s*[-•]\s+/, '')) });
    else aus.push({ art: 'absatz', text: ohneAuszeichnung(zeile.trim()) });
  }
  while (aus.length && aus[aus.length - 1]!.art === 'leer') aus.pop();
  return aus;
}

/** Das PDF zum (berichtigten) Protokolltext. */
export function protokollPdf(
  s: Pick<SitzungDto, 'titel' | 'protokollFassung'>,
  text: string,
  erstellt = new Date(),
): Uint8Array {
  return pdfAusBloecken(bloecke(text), {
    titel: `Protokoll: ${s.titel}`,
    fusszeile: `${s.titel} – Fassung ${s.protokollFassung}, erstellt am ${kurzDatum(erstellt.toISOString())}`,
    erstellt,
  });
}

export function pdfDateiname(s: Pick<SitzungDto, 'titel' | 'beginn'>): string {
  const d = new Date(s.beginn);
  const tag = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const titel = s.titel
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return `Protokoll-${titel || 'Sitzung'}-${tag}.pdf`;
}
