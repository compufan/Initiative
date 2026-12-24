/**
 * Text aus Dokumenten (ausser PDF) – rein, ohne DOM: läuft im Worker und in
 * Tests. Word, Excel, PowerPoint und OpenDocument sind ZIP-Dateien mit XML.
 */

export const PASSAGE_ZEICHEN = 1200;
/** Aus einem Dokument wird höchstens so viel Text gelesen. */
const TEXT_MAX = 2_000_000;
/** Ausgepackt höchstens so gross je Datei im ZIP (gegen ZIP-Bomben). */
const EINTRAG_MAX = 50 * 1024 * 1024;

/** In Stücke bis {@link PASSAGE_ZEICHEN} Zeichen, an Wortgrenzen. */
export function passagen(text: string): string[] {
  const sauber = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u00ad]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const raus: string[] = [];
  let pos = 0;
  while (pos < sauber.length) {
    let ende = Math.min(sauber.length, pos + PASSAGE_ZEICHEN);
    if (ende < sauber.length) {
      const luecke = sauber.lastIndexOf(' ', ende);
      if (luecke > pos + PASSAGE_ZEICHEN / 2) ende = luecke;
    }
    const teil = sauber.slice(pos, ende).trim();
    if (teil) raus.push(teil);
    pos = ende;
  }
  return raus;
}

interface Eintrag {
  name: string;
  methode: number;
  gepackt: number;
  stelle: number;
}

function verzeichnis(bytes: Uint8Array): Eintrag[] {
  const sicht = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let ende = -1;
  for (let i = bytes.length - 22; i >= 0 && i > bytes.length - 66_000; i -= 1) {
    if (sicht.getUint32(i, true) === 0x06054b50) {
      ende = i;
      break;
    }
  }
  if (ende < 0) throw new Error('kein ZIP');
  const anzahl = sicht.getUint16(ende + 10, true);
  let pos = sicht.getUint32(ende + 16, true);
  const raus: Eintrag[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < anzahl && pos + 46 <= bytes.length; i += 1) {
    if (sicht.getUint32(pos, true) !== 0x02014b50) break;
    const name = sicht.getUint16(pos + 28, true);
    raus.push({
      name: dec.decode(bytes.subarray(pos + 46, pos + 46 + name)),
      methode: sicht.getUint16(pos + 10, true),
      gepackt: sicht.getUint32(pos + 20, true),
      stelle: sicht.getUint32(pos + 42, true),
    });
    pos += 46 + name + sicht.getUint16(pos + 30, true) + sicht.getUint16(pos + 32, true);
  }
  return raus;
}

async function auspacken(bytes: Uint8Array, e: Eintrag): Promise<string> {
  const sicht = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start =
    e.stelle + 30 + sicht.getUint16(e.stelle + 26, true) + sicht.getUint16(e.stelle + 28, true);
  const roh = bytes.slice(start, start + e.gepackt);
  if (e.methode === 0) return new TextDecoder().decode(roh);
  if (e.methode !== 8) return '';
  const leser = new Blob([roh])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const dec = new TextDecoder();
  let text = '';
  let gesamt = 0;
  for (;;) {
    const { done, value } = await leser.read();
    if (done) return text + dec.decode();
    gesamt += value.byteLength;
    if (gesamt > EINTRAG_MAX) {
      await leser.cancel();
      return text;
    }
    text += dec.decode(value, { stream: true });
  }
}

const ZEICHEN: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Nur der Text eines XML: Absätze, Zellen und Umbrüche trennen Wörter. */
export function xmlText(xml: string): string {
  return xml
    .replace(/<\/(?:w:p|a:p|text:p|text:h|si|row|c|w:tc|table:table-cell)>/g, ' ')
    .replace(/<(?:w:tab|w:br|a:br|text:s|text:tab|text:line-break)\b[^>]*>/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (ganz, k: string) => {
      if (k[0] !== '#') return ZEICHEN[k] ?? ganz;
      const n = k[1]?.toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    });
}

const TEILE =
  /^(?:word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml|xl\/sharedStrings\.xml|ppt\/(?:slides|notesSlides)\/[a-zA-Z]+\d+\.xml|content\.xml)$/;

export async function bueroText(bytes: Uint8Array): Promise<string> {
  const teile = verzeichnis(bytes)
    .filter((e) => TEILE.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  let text = '';
  for (const e of teile) {
    text += ` ${xmlText(await auspacken(bytes, e))}`;
    if (text.length > TEXT_MAX) break;
  }
  return text.slice(0, TEXT_MAX);
}

export type DateiArt = 'pdf' | 'buero' | 'text' | 'bild' | 'video' | 'ton' | 'sticker' | 'andere';

/** Was für eine Datei das ist – nach Art, Typ und Endung. */
export function artVon(d: { kind: string; mime: string; name: string | null }): DateiArt {
  const mime = d.mime.toLowerCase();
  const endung = /\.([a-z0-9]+)$/i.exec(d.name ?? '')?.[1]?.toLowerCase() ?? '';
  if (d.kind === 'sticker') return 'sticker';
  if (mime.startsWith('image/') && mime !== 'image/svg+xml') return 'bild';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/') || d.kind === 'voice') return 'ton';
  if (mime === 'application/pdf' || endung === 'pdf') return 'pdf';
  if (/^(docx|xlsx|pptx|odt|ods|odp)$/.test(endung) || /openxmlformats|opendocument/.test(mime)) {
    return 'buero';
  }
  if (
    /^text\/|\/(json|xml|csv)$/.test(mime) ||
    /^(txt|md|csv|json|log|ics|vcf|srt)$/.test(endung)
  ) {
    return 'text';
  }
  return 'andere';
}

/** Welche Stufen es für eine Art gibt. */
export function stufenVon(art: DateiArt): ('text' | 'bild' | 'ton')[] {
  switch (art) {
    case 'pdf':
    case 'buero':
    case 'text':
      return ['text'];
    case 'bild':
      return ['text', 'bild'];
    case 'video':
      return ['bild', 'ton'];
    case 'ton':
      return ['ton'];
    default:
      return [];
  }
}

export async function klartext(bytes: Uint8Array): Promise<string> {
  // Umlaute alter Windows-Dateien: kein gültiges UTF-8 → Windows-1252.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).slice(0, TEXT_MAX);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes).slice(0, TEXT_MAX);
  }
}
