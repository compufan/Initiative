/**
 * Wann ein Foto entstand – gelesen aus dem ORIGINAL, bevor `prepareImage`
 * es über die Leinwand neu kodiert (dabei gehen alle EXIF-Daten verloren,
 * absichtlich: Ort, Kamera, Seriennummer bleiben auf dem Gerät).
 *
 * Nur das Datum geht als `aufgenommenAt` beim Abschluss des Uploads mit (für
 * die Dateisuche, `GET /dateien/suche?von=…`). Videos und Originale („als
 * Datei“) liest der Server selbst (`services/aufnahme.rs`).
 *
 * Zeiten ohne Zeitzone (die meisten Kameras) gelten als Ortszeit DIESES
 * Geräts – meist dieselbe wie bei der Aufnahme.
 */

const KOPF = 256 * 1024;

function u16(b: DataView, i: number, le: boolean): number | null {
  return i + 2 <= b.byteLength ? b.getUint16(i, le) : null;
}

function u32(b: DataView, i: number, le: boolean): number | null {
  return i + 4 <= b.byteLength ? b.getUint32(i, le) : null;
}

function ascii(b: DataView, start: number, laenge: number): string {
  let text = '';
  for (let i = start; i < start + laenge && i < b.byteLength; i += 1) {
    const c = b.getUint8(i);
    if (c === 0) break;
    text += String.fromCharCode(c);
  }
  return text;
}

/** Die ASCII-Einträge einer IFD und der Zeiger auf die Exif-IFD. */
function ifd(
  b: DataView,
  start: number,
  le: boolean,
): { werte: Map<number, string>; exif: number | null } {
  const werte = new Map<number, string>();
  let exif: number | null = null;
  const anzahl = u16(b, start, le);
  if (anzahl == null || anzahl > 512) return { werte, exif };
  for (let n = 0; n < anzahl; n += 1) {
    const e = start + 2 + n * 12;
    const tag = u16(b, e, le);
    const typ = u16(b, e + 2, le);
    const zahl = u32(b, e + 4, le);
    const wert = u32(b, e + 8, le);
    if (tag == null || typ == null || zahl == null || wert == null) break;
    if (tag === 0x8769) exif = wert;
    else if (typ === 2 && zahl > 0 && zahl < 64) {
      werte.set(tag, zahl <= 4 ? ascii(b, e + 8, zahl) : ascii(b, wert, zahl));
    }
  }
  return { werte, exif };
}

/** „2025:12:24 18:30:00“ (+ „+01:00“) → Zeitpunkt. */
export function exifZeit(text: string, versatz?: string | null): Date | null {
  const t = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text.trim());
  if (!t) return null;
  const [j, mo, ta, h, mi, s] = t.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const v = versatz ? /^([+-])(\d{2}):(\d{2})$/.exec(versatz.trim()) : null;
  const zeit = v
    ? new Date(
        Date.UTC(j, mo - 1, ta, h, mi, s) -
          (v[1] === '-' ? -1 : 1) * (Number(v[2]) * 60 + Number(v[3])) * 60_000,
      )
    : new Date(j, mo - 1, ta, h, mi, s);
  return glaubhaft(zeit) ? zeit : null;
}

function glaubhaft(zeit: Date): boolean {
  const ms = zeit.getTime();
  return Number.isFinite(ms) && zeit.getFullYear() >= 1990 && ms <= Date.now() + 86_400_000;
}

/** Aus einem TIFF-Block (EXIF): Aufnahme, sonst Digitalisierung. */
export function ausTiff(b: DataView): Date | null {
  const marke = ascii(b, 0, 2);
  if (marke !== 'II' && marke !== 'MM') return null;
  const le = marke === 'II';
  if (u16(b, 2, le) !== 42) return null;
  const erste = u32(b, 4, le);
  if (erste == null) return null;
  const null0 = ifd(b, erste, le);
  if (null0.exif == null) return null;
  const { werte } = ifd(b, null0.exif, le);
  return (
    exifZeit(werte.get(0x9003) ?? '', werte.get(0x9011)) ??
    exifZeit(werte.get(0x9004) ?? '', werte.get(0x9012))
  );
}

function teil(b: Uint8Array, start: number, ende: number): DataView {
  return new DataView(
    b.buffer,
    b.byteOffset + start,
    Math.max(0, Math.min(ende, b.length) - start),
  );
}

/** JPEG (APP1 „Exif“), PNG (eXIf) oder WebP (EXIF) – sonst `null`. */
export function aufnahmeAusBytes(b: Uint8Array): Date | null {
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 4 <= b.length && b[i] === 0xff) {
      const art = b[i + 1]!;
      const laenge = (b[i + 2]! << 8) | b[i + 3]!;
      if (art === 0xda || laenge < 2) break;
      if (art === 0xe1 && ascii(teil(b, i + 4, i + 10), 0, 4) === 'Exif') {
        return ausTiff(teil(b, i + 10, i + 2 + laenge));
      }
      i += 2 + laenge;
    }
    return null;
  }
  if (b[0] === 0x89 && ascii(teil(b, 1, 4), 0, 3) === 'PNG') {
    let i = 8;
    while (i + 12 <= b.length) {
      const v = teil(b, i, i + 8);
      const laenge = v.getUint32(0);
      const art = ascii(v, 4, 4);
      if (art === 'eXIf') return ausTiff(teil(b, i + 8, i + 8 + laenge));
      if (art === 'IDAT' || art === 'IEND') break;
      i += 12 + laenge;
    }
    return null;
  }
  if (ascii(teil(b, 0, 4), 0, 4) === 'RIFF' && ascii(teil(b, 8, 12), 0, 4) === 'WEBP') {
    let i = 12;
    while (i + 8 <= b.length) {
      const v = teil(b, i, i + 8);
      const art = ascii(v, 0, 4);
      const laenge = v.getUint32(4, true);
      if (art === 'EXIF') {
        let start = i + 8;
        if (ascii(teil(b, start, start + 6), 0, 4) === 'Exif') start += 6;
        return ausTiff(teil(b, start, i + 8 + laenge));
      }
      i += 8 + laenge + (laenge % 2);
    }
  }
  return null;
}

/** Den Kopf eines Bildes lesen – ohne Ausnahme, schlimmstenfalls `null`. */
export async function aufnahmeLesen(datei: Blob): Promise<string | null> {
  try {
    const kopf = new Uint8Array(await datei.slice(0, KOPF).arrayBuffer());
    return aufnahmeAusBytes(kopf)?.toISOString() ?? null;
  } catch {
    return null;
  }
}

const gemerkt = new WeakMap<Blob, string>();

/** Das Datum des Originals an die neu kodierte Fassung hängen. */
export function aufnahmeMerken(fassung: Blob, aufgenommenAt: string | null): void {
  if (aufgenommenAt) gemerkt.set(fassung, aufgenommenAt);
}

/** Für `completeUpload`: das gemerkte Datum dieser Fassung (oder nichts). */
export function aufnahmeVon(fassung: Blob): string | undefined {
  return gemerkt.get(fassung);
}
