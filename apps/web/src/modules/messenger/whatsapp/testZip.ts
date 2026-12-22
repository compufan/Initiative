/**
 * Ein ZIP bauen – nur für Tests (Vitest und Playwright), damit die Vorlagen
 * als Text im Test stehen statt als undurchsichtige Binärdatei im Repo.
 */

const CRC_TABELLE = (() => {
  const tabelle = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabelle[n] = c >>> 0;
  }
  return tabelle;
})();

function crc32(daten: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of daten) c = CRC_TABELLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(daten: Uint8Array): Promise<Uint8Array> {
  const strom = new Blob([daten as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(strom).arrayBuffer());
}

export interface TestDatei {
  name: string;
  inhalt: Uint8Array | string;
  /** Gepackt (deflate) statt gespeichert. */
  packen?: boolean;
}

export async function zipBauen(dateien: TestDatei[]): Promise<Uint8Array> {
  const teile: Uint8Array[] = [];
  const verzeichnis: Uint8Array[] = [];
  let lage = 0;
  const kodierer = new TextEncoder();
  for (const datei of dateien) {
    const roh = typeof datei.inhalt === 'string' ? kodierer.encode(datei.inhalt) : datei.inhalt;
    const daten = datei.packen ? await deflateRaw(roh) : roh;
    const name = kodierer.encode(datei.name);
    const crc = crc32(roh);
    const methode = datei.packen ? 8 : 0;

    const kopf = new DataView(new ArrayBuffer(30));
    kopf.setUint32(0, 0x04034b50, true);
    kopf.setUint16(4, 20, true);
    kopf.setUint16(6, 0x0800, true);
    kopf.setUint16(8, methode, true);
    kopf.setUint32(14, crc, true);
    kopf.setUint32(18, daten.length, true);
    kopf.setUint32(22, roh.length, true);
    kopf.setUint16(26, name.length, true);
    teile.push(new Uint8Array(kopf.buffer), name, daten);

    const eintrag = new DataView(new ArrayBuffer(46));
    eintrag.setUint32(0, 0x02014b50, true);
    eintrag.setUint16(4, 20, true);
    eintrag.setUint16(6, 20, true);
    eintrag.setUint16(8, 0x0800, true);
    eintrag.setUint16(10, methode, true);
    eintrag.setUint32(16, crc, true);
    eintrag.setUint32(20, daten.length, true);
    eintrag.setUint32(24, roh.length, true);
    eintrag.setUint16(28, name.length, true);
    eintrag.setUint32(42, lage, true);
    verzeichnis.push(new Uint8Array(eintrag.buffer), name);
    lage += 30 + name.length + daten.length;
  }
  const verzeichnisGroesse = verzeichnis.reduce((summe, teil) => summe + teil.length, 0);
  const ende = new DataView(new ArrayBuffer(22));
  ende.setUint32(0, 0x06054b50, true);
  ende.setUint16(8, dateien.length, true);
  ende.setUint16(10, dateien.length, true);
  ende.setUint32(12, verzeichnisGroesse, true);
  ende.setUint32(16, lage, true);
  const alle = [...teile, ...verzeichnis, new Uint8Array(ende.buffer)];
  const gesamt = new Uint8Array(alle.reduce((summe, teil) => summe + teil.length, 0));
  let p = 0;
  for (const teil of alle) {
    gesamt.set(teil, p);
    p += teil.length;
  }
  return gesamt;
}
