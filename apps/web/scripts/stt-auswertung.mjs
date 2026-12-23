#!/usr/bin/env node
/**
 * Holt eine kleine Prüfsammlung für „Sprachnachrichten als Text“.
 *
 *   node scripts/stt-auswertung.mjs <ordner> [anzahl je Sprache]
 *
 * Danach rechnet `src/lib/spracheZuText/auswertung.test.ts` die Wortfehlerrate
 * (WER) je Modell aus (Anleitung dort). Nichts davon liegt im Repo, und die App
 * braucht es nie – es ist nur das Messband für die Modellwahl im Katalog.
 *
 * # Woher die Aufnahmen kommen, und warum gerade diese
 *
 * - Deutsch: Multilingual LibriSpeech (MLS, Meta), Teil „german/test“.
 * - Englisch: LibriSpeech (OpenSLR), Teil „clean/test“.
 *
 * Beide bestehen aus LibriVox-Hörbüchern. LibriVox-Aufnahmen sind gemeinfrei
 * (Public Domain), die vorgelesenen Bücher ebenfalls (Projekt Gutenberg). Die
 * Zusammenstellung der Datensätze selbst steht unter CC BY 4.0 – deshalb die
 * Quellenangabe in `QUELLEN.txt` neben den Dateien.
 *
 * Abgerufen wird über die Zeilen-Schnittstelle des Hugging-Face-Datensatz-
 * Betrachters: Sie liefert je Zeile Text und eine kurzlebige Adresse für den
 * Ton, so dass nicht ein ganzer Datensatz (Gigabytes) geladen werden muss.
 * `ffmpeg` macht daraus 16 kHz mono als rohe 32-bit-Floats.
 *
 * Zusätzlich je Sprache ein langes Stück (> 30 s) aus mehreren Aufnahmen
 * hintereinander: Dort zeigt sich, ob an den Grenzen der 30-s-Fenster Wörter
 * verloren gehen oder doppelt auftauchen.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ziel = process.argv[2];
const anzahl = Number(process.argv[3] ?? 8);
if (!ziel) {
  console.error('Aufruf: node scripts/stt-auswertung.mjs <ordner> [anzahl je Sprache]');
  process.exit(2);
}

const QUELLEN = [
  {
    sprache: 'de',
    dataset: 'facebook/multilingual_librispeech',
    config: 'german',
    split: 'test',
    textFeld: 'transcript',
    quelle: 'Multilingual LibriSpeech (Pratap et al. 2020), CC BY 4.0; Ton: LibriVox, gemeinfrei',
  },
  {
    sprache: 'en',
    dataset: 'openslr/librispeech_asr',
    config: 'clean',
    split: 'test',
    textFeld: 'text',
    quelle: 'LibriSpeech (Panayotov et al. 2015), CC BY 4.0; Ton: LibriVox, gemeinfrei',
  },
];

/** Weit auseinander liegende Zeilen – so kommen verschiedene Sprecher dran. */
const ABSTAND = 97;

async function zeile(q, offset) {
  const url =
    'https://datasets-server.huggingface.co/rows?' +
    new URLSearchParams({
      dataset: q.dataset,
      config: q.config,
      split: q.split,
      offset: String(offset),
      length: '1',
    });
  for (let versuch = 0; versuch < 5; versuch++) {
    const antwort = await fetch(url);
    if (antwort.ok) {
      const { rows } = await antwort.json();
      const r = rows[0].row;
      return { ton: r.audio[0].src, text: String(r[q.textFeld]).trim(), id: r.id ?? r.file };
    }
    await new Promise((fertig) => setTimeout(fertig, 5000 * (versuch + 1)));
  }
  throw new Error(`Zeile ${offset} von ${q.dataset} nicht abrufbar`);
}

function zuF32(eingabe, ausgabe) {
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-i',
    eingabe,
    '-ar',
    '16000',
    '-ac',
    '1',
    '-f',
    'f32le',
    ausgabe,
  ]);
}

const ordner = join(ziel, 'clips');
mkdirSync(ordner, { recursive: true });
const quellen = [];
for (const q of QUELLEN) {
  const lang = [];
  for (let i = 0; i < anzahl; i++) {
    const name = `${q.sprache}-${String(i + 1).padStart(2, '0')}`;
    const f32 = join(ordner, `${name}.f32`);
    if (!existsSync(f32)) {
      const z = await zeile(q, i * ABSTAND);
      const roh = join(ordner, `${name}.roh`);
      const antwort = await fetch(z.ton);
      if (!antwort.ok) throw new Error(`Ton ${name}: ${antwort.status}`);
      writeFileSync(roh, Buffer.from(await antwort.arrayBuffer()));
      zuF32(roh, f32);
      execFileSync('rm', ['-f', roh]);
      writeFileSync(join(ordner, `${name}.txt`), z.text + '\n');
      writeFileSync(join(ordner, `${name}.sprache`), q.sprache);
      quellen.push(`${name}: ${q.dataset} (${q.config}/${q.split}) ${z.id} – ${q.quelle}`);
    }
    lang.push(name);
  }
  // Das lange Stück: so viele hintereinander, bis es über 45 s sind.
  const name = `${q.sprache}-lang`;
  const teile = [];
  let samples = 0;
  for (const n of [...lang]) {
    if (samples > 45 * 16_000) {
      lang.splice(lang.indexOf(n));
      break;
    }
    const roh = readFileSync(join(ordner, `${n}.f32`));
    teile.push(roh);
    samples += roh.byteLength / 4;
  }
  writeFileSync(join(ordner, `${name}.f32`), Buffer.concat(teile));
  writeFileSync(
    join(ordner, `${name}.txt`),
    lang.map((n) => readFileSync(join(ordner, `${n}.txt`), 'utf8').trim()).join(' ') + '\n',
  );
  writeFileSync(join(ordner, `${name}.sprache`), q.sprache);
}
if (quellen.length) {
  const alt = existsSync(join(ziel, 'QUELLEN.txt'))
    ? readFileSync(join(ziel, 'QUELLEN.txt'), 'utf8')
    : '';
  writeFileSync(join(ziel, 'QUELLEN.txt'), alt + quellen.join('\n') + '\n');
}
console.log(`Fertig: ${ordner}`);
