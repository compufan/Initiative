import { tr } from '../../../lib/sprache.js';

/**
 * Ein kleiner ZIP-Leser für den WhatsApp-Export – ohne Abhängigkeit.
 *
 * Gelesen wird nur das Verzeichnis am Ende der Datei; jeder Eintrag wird erst
 * ausgepackt, wenn er gebraucht wird, und zwar über `Blob.slice` und die
 * eingebaute `DecompressionStream('deflate-raw')`. Ein Export von zwei
 * Gigabyte liegt so nie ganz im Speicher.
 *
 * Unterstützt: „gespeichert“ (0) und „deflate“ (8), ZIP64 für große
 * Exporte. Nicht: Verschlüsselung, mehrteilige Archive – beides erzeugt
 * WhatsApp nicht.
 */

export interface ZipEintrag {
  name: string;
  /** Ausgepackte Größe in Byte. */
  groesse: number;
  komprimiert: number;
  methode: number;
  verschluesselt: boolean;
  /** Lage des lokalen Kopfes in der Datei. */
  kopf: number;
}

export class ZipFehler extends Error {
  constructor(meldung: string) {
    super(meldung);
    this.name = 'ZipFehler';
  }
}

async function bytes(datei: Blob, start: number, ende: number): Promise<DataView> {
  const puffer = await datei.slice(start, ende).arrayBuffer();
  return new DataView(puffer);
}

function zahl64(sicht: DataView, stelle: number): number {
  return Number(sicht.getBigUint64(stelle, true));
}

const ENDE = 0x06054b50;
const ENDE64 = 0x06064b50;
const ENDE64_ZEIGER = 0x07064b50;
const VERZEICHNIS = 0x02014b50;
const LOKAL = 0x04034b50;

/** Das Verzeichnis eines ZIP lesen. */
export async function zipVerzeichnis(datei: Blob): Promise<ZipEintrag[]> {
  const fenster = Math.min(datei.size, 22 + 0xffff + 20);
  const startFenster = datei.size - fenster;
  const schwanz = await bytes(datei, startFenster, datei.size);
  let ende = -1;
  for (let i = schwanz.byteLength - 22; i >= 0; i -= 1) {
    if (schwanz.getUint32(i, true) === ENDE) {
      ende = i;
      break;
    }
  }
  if (ende < 0) throw new ZipFehler(tr('Das ist keine ZIP-Datei (oder sie ist unvollständig).'));

  let anzahl = schwanz.getUint16(ende + 10, true);
  let groesse = schwanz.getUint32(ende + 12, true);
  let start = schwanz.getUint32(ende + 16, true);

  if (anzahl === 0xffff || groesse === 0xffffffff || start === 0xffffffff) {
    const zeiger = ende - 20;
    if (zeiger < 0 || schwanz.getUint32(zeiger, true) !== ENDE64_ZEIGER) {
      throw new ZipFehler(tr('ZIP64-Verzeichnis nicht gefunden.'));
    }
    const lage = zahl64(schwanz, zeiger + 8);
    const satz = await bytes(datei, lage, lage + 56);
    if (satz.getUint32(0, true) !== ENDE64)
      throw new ZipFehler(tr('ZIP64-Verzeichnis beschädigt.'));
    anzahl = zahl64(satz, 32);
    groesse = zahl64(satz, 40);
    start = zahl64(satz, 48);
  }

  const verzeichnis = await bytes(datei, start, start + groesse);
  const dekoder = new TextDecoder('utf-8');
  const eintraege: ZipEintrag[] = [];
  let p = 0;
  for (let n = 0; n < anzahl; n += 1) {
    if (p + 46 > verzeichnis.byteLength || verzeichnis.getUint32(p, true) !== VERZEICHNIS) {
      throw new ZipFehler(tr('Das Inhaltsverzeichnis der ZIP-Datei ist beschädigt.'));
    }
    const schalter = verzeichnis.getUint16(p + 8, true);
    const methode = verzeichnis.getUint16(p + 10, true);
    let komprimiert = verzeichnis.getUint32(p + 20, true);
    let ausgepackt = verzeichnis.getUint32(p + 24, true);
    const namensLaenge = verzeichnis.getUint16(p + 28, true);
    const extraLaenge = verzeichnis.getUint16(p + 30, true);
    const kommentarLaenge = verzeichnis.getUint16(p + 32, true);
    let kopf = verzeichnis.getUint32(p + 42, true);
    const name = dekoder.decode(
      new Uint8Array(verzeichnis.buffer, verzeichnis.byteOffset + p + 46, namensLaenge),
    );
    // ZIP64-Zusatz: nur die Felder, die oben auf 0xffffffff stehen, in dieser Reihenfolge.
    let e = p + 46 + namensLaenge;
    const extraEnde = e + extraLaenge;
    while (e + 4 <= extraEnde) {
      const kennung = verzeichnis.getUint16(e, true);
      const laenge = verzeichnis.getUint16(e + 2, true);
      if (kennung === 0x0001) {
        let f = e + 4;
        if (ausgepackt === 0xffffffff) {
          ausgepackt = zahl64(verzeichnis, f);
          f += 8;
        }
        if (komprimiert === 0xffffffff) {
          komprimiert = zahl64(verzeichnis, f);
          f += 8;
        }
        if (kopf === 0xffffffff) kopf = zahl64(verzeichnis, f);
      }
      e += 4 + laenge;
    }
    if (!name.endsWith('/')) {
      eintraege.push({
        name,
        groesse: ausgepackt,
        komprimiert,
        methode,
        verschluesselt: (schalter & 1) === 1,
        kopf,
      });
    }
    p += 46 + namensLaenge + extraLaenge + kommentarLaenge;
  }
  return eintraege;
}

/** Einen Eintrag auspacken – als Blob, damit große Videos nicht in den Speicher müssen. */
export async function zipAuspacken(datei: Blob, eintrag: ZipEintrag, typ = ''): Promise<Blob> {
  if (eintrag.verschluesselt)
    throw new ZipFehler(tr('„{name}“ ist verschlüsselt.', { name: eintrag.name }));
  const kopf = await bytes(datei, eintrag.kopf, eintrag.kopf + 30);
  if (kopf.getUint32(0, true) !== LOKAL)
    throw new ZipFehler(tr('„{name}“ ist beschädigt.', { name: eintrag.name }));
  const daten = eintrag.kopf + 30 + kopf.getUint16(26, true) + kopf.getUint16(28, true);
  const roh = datei.slice(daten, daten + eintrag.komprimiert);
  if (eintrag.methode === 0) return new Blob([roh], { type: typ });
  if (eintrag.methode !== 8) {
    throw new ZipFehler(
      tr('„{name}“ ist mit einem unbekannten Verfahren gepackt.', { name: eintrag.name }),
    );
  }
  const strom = roh.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const blob = await new Response(strom).blob();
  return typ ? new Blob([blob], { type: typ }) : blob;
}

/** Den Dateinamen ohne Ordner – WhatsApp verweist nur mit dem Namen. */
export function grundname(pfad: string): string {
  const teile = pfad.split(/[\\/]/);
  return teile[teile.length - 1] ?? pfad;
}
