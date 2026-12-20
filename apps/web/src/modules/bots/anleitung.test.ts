import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AKTION_AUSWAHL, AUSLOESER_AUSWAHL, BOT_VORLAGEN } from '@initiative/shared';
import { ANLEITUNG, anleitungAlsMarkdown, type AnleitungsBlock } from './anleitung.js';

const DATEI = resolve(__dirname, '../../../../../docs/BOTS.md');

function text(bloecke: AnleitungsBlock[]): string {
  return bloecke
    .map((b) => {
      switch (b.art) {
        case 'absatz':
        case 'hinweis':
        case 'code':
          return b.text;
        case 'liste':
          return b.punkte.join('\n');
        case 'tabelle':
          return [b.kopf, ...b.zeilen].flat().join('\n');
        case 'unter':
          return `${b.titel}\n${text(b.bloecke)}`;
      }
    })
    .join('\n');
}

describe('Bots-Anleitung', () => {
  it('docs/BOTS.md entsteht aus anleitung.ts', () => {
    const md = anleitungAlsMarkdown();
    // Neu schreiben: BOTS_MD_SCHREIBEN=1 pnpm --filter @initiative/web exec vitest run anleitung
    if (process.env.BOTS_MD_SCHREIBEN) writeFileSync(DATEI, md);
    expect(readFileSync(DATEI, 'utf8')).toBe(md);
  });

  it('nennt jeden Auslöser, jede Aktion und jede Vorlage', () => {
    const alles = text(ANLEITUNG.flatMap((a) => a.bloecke));
    for (const a of AUSLOESER_AUSWAHL) {
      // „Befehl wie /würfeln“ usw. – so heissen sie im Auswahlfeld.
      expect(alles, a.label).toContain(a.label.replace(' (von außen)', ''));
    }
    for (const a of AKTION_AUSWAHL) expect(alles, a.label).toContain(a.label);
    for (const v of BOT_VORLAGEN) expect(alles, v.titel).toContain(v.titel);
  });

  it('hat eindeutige Abschnitts-Kennungen', () => {
    const ids = ANLEITUNG.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
