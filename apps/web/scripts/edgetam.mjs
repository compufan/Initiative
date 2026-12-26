/**
 * Das Paket „EdgeTAM“ (Masken im Video verfolgen) aus dem Originalmodell bauen.
 *
 * Im Git liegen nur die Rechengraphen (`scripts/edgetam/*.onnx`, ohne
 * Gewichte) und der Plan, welches Gewicht wohin gehört. Die Gewichte kommen
 * beim Bauen aus dem Original, werden auf halbe Genauigkeit gebracht (halber
 * Download; die Laufzeit rechnet trotzdem in voller) und mit den Graphen in
 * EINE Datei gelegt. Wie die Graphen entstehen: `scripts/edgetam/export.py`.
 *
 * Aufbau: 4 Byte Länge (LE) · JSON { teile: { name: [von, bis] } } · Daten.
 * Die Stellen zählen ab dem Ende des JSON; jeder Teil beginnt durch 8 teilbar.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const TEILE = ['bild', 'erinnern', 'kopf', 'merken'];

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** Eine Zahl in halber Genauigkeit, zur nächsten geraden gerundet (wie NumPy). */
export function halb(wert) {
  f32[0] = wert;
  const x = u32[0];
  const vz = (x >>> 16) & 0x8000;
  const e = (x >>> 23) & 0xff;
  let m = x & 0x7fffff;
  if (e === 0xff) return vz | 0x7c00 | (m ? 0x200 : 0);
  const exp = e - 112;
  if (exp >= 31) return vz | 0x7c00;
  let weg = 13;
  let raus = 0;
  if (exp > 0) raus = exp << 10;
  else {
    if (exp < -10) return vz;
    m |= 0x800000;
    weg = 14 - exp;
  }
  raus += m >>> weg;
  const rest = m & ((1 << weg) - 1);
  const mitte = 1 << (weg - 1);
  if (rest > mitte || (rest === mitte && (raus & 1) === 1)) raus += 1;
  return vz | raus;
}

export async function edgetamPacken(safetensors) {
  const ordner = new URL('./edgetam/', import.meta.url);
  const plan = JSON.parse(await readFile(fileURLToPath(new URL('plan.json', ordner)), 'utf8'));
  const sicht = new DataView(safetensors.buffer, safetensors.byteOffset, safetensors.byteLength);
  const kopfLaenge = Number(sicht.getBigUint64(0, true));
  const kopf = JSON.parse(Buffer.from(safetensors.subarray(8, 8 + kopfLaenge)).toString('utf8'));
  const gesamt = plan.reduce((summe, [, , zahl]) => summe + zahl, 0);
  const gewichte = new Uint16Array(gesamt);
  let ziel = 0;
  for (const [name, gedreht, zahl] of plan) {
    const eintrag = kopf[name];
    if (!eintrag || eintrag.dtype !== 'F32') throw new Error(`EdgeTAM: ${name} fehlt im Original`);
    const [von, bis] = eintrag.data_offsets;
    if (bis - von !== zahl * 4) throw new Error(`EdgeTAM: ${name} hat eine andere Grösse`);
    const start = 8 + kopfLaenge + von;
    const [z, s] = gedreht ? eintrag.shape : [1, zahl];
    for (let i = 0; i < z; i += 1)
      for (let j = 0; j < s; j += 1)
        gewichte[ziel + (gedreht ? j * z + i : j)] = halb(
          sicht.getFloat32(start + (i * s + j) * 4, true),
        );
    ziel += zahl;
  }
  const stuecke = [['gewichte', Buffer.from(gewichte.buffer)]];
  for (const teil of TEILE)
    stuecke.push([teil, await readFile(fileURLToPath(new URL(`${teil}.onnx`, ordner)))]);
  const teile = {};
  const daten = [];
  let stelle = 0;
  for (const [name, inhalt] of stuecke) {
    teile[name] = [stelle, stelle + inhalt.length];
    const luecke = (8 - (inhalt.length % 8)) % 8;
    daten.push(inhalt, Buffer.alloc(luecke));
    stelle += inhalt.length + luecke;
  }
  let json = JSON.stringify({ teile });
  json += ' '.repeat((8 - ((4 + json.length) % 8)) % 8);
  const laenge = Buffer.alloc(4);
  laenge.writeUInt32LE(json.length);
  return Buffer.concat([laenge, Buffer.from(json, 'utf8'), ...daten]);
}
