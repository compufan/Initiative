import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Tipp-Blasen (langes Drücken) gegen Elemente, deren langes Drücken schon
 * etwas tut.
 *
 * WARUM als Quelltext-Prüfung: Ein `data-tipp` am Senden-Knopf oder am
 * Mikrofon fiele in keinem Test auf, der nur klickt – erst auf dem Telefon,
 * wo dann beim Aufnehmen eine Blase aufgeht und der nächste Tipp verschluckt
 * wird. Die Prüfung schaut deshalb direkt in den Öffnungstag.
 */
function quelle(pfad: string): string {
  // `tr('…')` gelesen, als stünde der Text direkt da.
  return readFileSync(fileURLToPath(new URL(`../${pfad}`, import.meta.url)), 'utf8')
    .replace(/=\{tr\(\s*'([^']*)',?\s*\)\}/g, '="$1"')
    .replace(/\{tr\(\s*'([^']*)',?\s*\)\}/g, '$1');
}

/** Der Öffnungstag des ersten Elements, das `merkmal` enthält. */
function tagMit(text: string, merkmal: string): string {
  const stelle = text.indexOf(merkmal);
  expect(stelle, merkmal).toBeGreaterThan(-1);
  const anfang = text.lastIndexOf('<', stelle);
  let tiefe = 0;
  for (let i = anfang; i < text.length; i += 1) {
    if (text[i] === '{') tiefe += 1;
    else if (text[i] === '}') tiefe -= 1;
    else if (text[i] === '>' && tiefe === 0) return text.slice(anfang, i);
  }
  throw new Error(`Tag zu ${merkmal} nicht geschlossen`);
}

describe('Tipps und langes Drücken', () => {
  it('lässt Elemente mit eigener Halten-Aktion ohne Tipp', () => {
    const konflikte: Array<[string, string]> = [
      ['modules/messenger/Composer.tsx', 'className="msg-send"'],
      ['modules/media/HaltenAufnahme.tsx', 'media-halten'],
      ['modules/games/boards/PressenBoard.tsx', "{...halten('hoch')}"],
      ['modules/games/boards/PressenBoard.tsx', "{...halten('neigen')}"],
      ['modules/bild/BildEditor.tsx', 'aria-label="Vorher: Original zeigen, solange gedrückt"'],
      ['modules/messenger/MessageBubble.tsx', 'className="msg-col"'],
    ];
    for (const [datei, merkmal] of konflikte) {
      expect(tagMit(quelle(datei), merkmal), `${datei}: ${merkmal}`).not.toMatch(/data-tipp=/);
    }
  });

  it('gibt Halten-Knöpfen einen Tipp nur fürs Zeigen mit der Maus', () => {
    const nurZeigen: Array<[string, string]> = [
      ['modules/messenger/Composer.tsx', 'className="msg-send"'],
      ['modules/media/HaltenAufnahme.tsx', 'media-halten'],
      ['modules/games/boards/PressenBoard.tsx', "{...halten('hoch')}"],
      ['modules/games/boards/PressenBoard.tsx', "{...halten('neigen')}"],
      ['modules/bild/BildEditor.tsx', 'aria-label="Vorher: Original zeigen, solange gedrückt"'],
    ];
    for (const [datei, merkmal] of nurZeigen) {
      const tag = tagMit(quelle(datei), merkmal);
      expect(tag, `${datei}: ${merkmal}`).toContain('data-tipp-zeigen');
      // Ein natives `title` daneben gäbe am Desktop zwei Blasen übereinander.
      expect(tag, `${datei}: ${merkmal}`).not.toMatch(/\stitle=/);
    }
  });

  it('erklärt Menüs, die langes Drücken öffnet', () => {
    expect(quelle('modules/messenger/Composer.tsx')).toMatch(/<HalteErklaerung[^>]*>\s*Ohne Ton/);
    expect(quelle('modules/messenger/ChatAktionenSheet.tsx')).toContain('<HalteErklaerung>');
    expect(quelle('modules/messenger/AuswahlLeiste.tsx')).toContain('tippe weitere Nachrichten');
    expect(quelle('modules/files/DateienScreen.tsx')).toContain('Tippe weitere Dateien');
  });

  it('erklärt reine Symbolknöpfe', () => {
    const erklaert: Array<[string, string]> = [
      ['modules/messenger/ChatScreen.tsx', 'aria-label="Chat-Menü"'],
      ['modules/messenger/AuswahlLeiste.tsx', 'aria-label="Weiterleiten"'],
      ['modules/media/CameraSheet.tsx', 'aria-label="Kamera wechseln"'],
    ];
    for (const [datei, merkmal] of erklaert) {
      expect(tagMit(quelle(datei), merkmal), `${datei}: ${merkmal}`).toContain('data-tipp');
    }
  });
});
