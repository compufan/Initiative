/**
 * Erzeugt den festen Katalog der Sprachmodelle für das Übersetzen auf dem
 * Gerät (`apps/api/src/modules/uebersetzen/geraet_katalog.json`).
 *
 * WARUM ein eingefrorener Katalog statt jedes Mal Mozillas Liste: Der Server
 * lädt die Modelle bei Bedarf von Mozillas CDN und prüft jede Datei gegen
 * die sha256 aus diesem Katalog. Was nicht im Katalog steht, liefert er
 * nicht aus – ein ausgetauschtes oder neues Modell kommt erst mit einem
 * bewussten neuen Lauf dieses Skripts (und einem Commit) in die App.
 *
 * Quelle: Mozillas Remote Settings, Sammlung `translations-models` – genau
 * das, was Firefox Translations verteilt. Lizenz der Modelle: MPL-2.0
 * (github.com/mozilla/translations, README: „The model files are
 * distributed under the MPL 2.0 license.“).
 *
 * Aufgenommen wird je Sprachpaar nur die höchste Fassung OHNE
 * `filter_expression`: Die gefilterten Einträge sind Vorabversionen für
 * Nightly/Beta oder nur für Android und in Firefox selbst nicht freigegeben.
 *
 * Aufruf: `node apps/web/scripts/bergamot-katalog.mjs`
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const QUELLE =
  'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records';
const ZIEL = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../api/src/modules/uebersetzen/geraet_katalog.json',
);

/** `2.10` > `2.9`: Fassungen als Zahlenfolge vergleichen, nicht als Text. */
export function fassungVergleichen(a, b) {
  const teile = (s) => s.split('.').map((t) => Number.parseInt(t, 10) || 0);
  const [x, y] = [teile(a), teile(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Aus den Rohdatensätzen den Katalog: je Paar die höchste freigegebene Fassung. */
export function katalogAus(datensaetze, stand) {
  const paare = new Map();
  for (const r of datensaetze) {
    if (r.filter_expression) continue;
    const schluessel = `${r.fromLang}>${r.toLang}`;
    const paar = paare.get(schluessel) ?? new Map();
    const dateien = paar.get(r.version) ?? [];
    dateien.push(r);
    paar.set(r.version, dateien);
    paare.set(schluessel, paar);
  }
  const liste = [];
  for (const [schluessel, fassungen] of paare) {
    const fassung = [...fassungen.keys()].sort(fassungVergleichen).at(-1);
    const dateien = fassungen.get(fassung);
    const typen = new Set(dateien.map((d) => d.fileType));
    // Ohne Modell und Wortschatz übersetzt nichts – unvollständige Paare weg.
    if (
      !typen.has('model') ||
      !(typen.has('vocab') || (typen.has('srcvocab') && typen.has('trgvocab')))
    )
      continue;
    const [von, nach] = schluessel.split('>');
    liste.push({
      von,
      nach,
      fassung,
      dateien: dateien
        .map((d) => ({
          typ: d.fileType,
          name: d.name,
          groesse: d.attachment.size,
          sha256: d.attachment.hash,
          pfad: d.attachment.location,
        }))
        .sort((a, b) => a.typ.localeCompare(b.typ)),
    });
  }
  liste.sort((a, b) => `${a.von}>${a.nach}`.localeCompare(`${b.von}>${b.nach}`));
  return {
    quelle: 'Mozilla Remote Settings, main/translations-models',
    stand,
    lizenz: 'MPL-2.0',
    basis: 'https://firefox-settings-attachments.cdn.mozilla.net/',
    paare: liste,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const antwort = await fetch(QUELLE);
  if (!antwort.ok) throw new Error(`HTTP ${antwort.status}`);
  const { data } = await antwort.json();
  const katalog = katalogAus(data, new Date().toISOString().slice(0, 10));
  await writeFile(ZIEL, `${JSON.stringify(katalog)}\n`);
  console.log(`${katalog.paare.length} Sprachpaare nach ${ZIEL}`);
}
