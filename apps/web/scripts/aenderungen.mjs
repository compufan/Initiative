/**
 * Schreibt das Änderungsprotokoll der App als JSON: die letzten Commits mit
 * Kennung, Zeitpunkt und Betreff. Die App bereitet sie selbst auf
 * (`src/modules/hilfe/aenderungen.ts`).
 *
 *   node apps/web/scripts/aenderungen.mjs [ziel.json]
 *
 * Läuft im Deploy vor dem Bau des Web-Abbilds (dort fehlt `.git` im
 * Bau-Kontext) und, falls es die Datei noch nicht gibt, beim Bauen mit Vite.
 * Ohne Git entsteht eine leere Liste – das Protokoll fehlt dann einfach.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function commitsLesen(anzahl = 3000) {
  try {
    const ausgabe = execFileSync(
      'git',
      ['log', '--no-merges', `-n${anzahl}`, '--format=%h%x1f%cI%x1f%s%x1e'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
    );
    return ausgabe
      .split('\x1e')
      .map((zeile) => zeile.trim())
      .filter(Boolean)
      .map((zeile) => {
        const [c, d, s] = zeile.split('\x1f');
        return { c, d, s };
      })
      .filter((e) => e.c && e.d && e.s);
  } catch {
    return [];
  }
}

// Nur als Befehl schreiben – nicht, wenn `vite.config.ts` die Datei lädt.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ziel = process.argv[2];
  if (!ziel) {
    console.error('Aufruf: node apps/web/scripts/aenderungen.mjs <ziel.json>');
    process.exit(2);
  }
  writeFileSync(ziel, JSON.stringify(commitsLesen()));
}
