import { describe, expect, it } from 'vitest';
import { kennungen, lautschrift, wav, type StimmConfig } from './kennungen.js';
import { saetze, sprechbar, teilsaetze } from './text.js';

describe('Text zum Vorlesen', () => {
  it('lässt weg, was man nicht hören will', () => {
    expect(sprechbar('**Hallo** 😀👍🏽 [Plan](https://a.de/x)', 'de')).toBe('Hallo Plan');
    expect(sprechbar('Siehe https://www.beispiel.de/a/b?c=1 dazu', 'de')).toBe(
      'Siehe beispiel.de dazu',
    );
    expect(sprechbar('# Titel\n- eins\n- zwei', 'de')).toBe('Titel\neins\nzwei');
  });

  it('liest deutsche Daten, Uhrzeiten und Abkürzungen aus', () => {
    expect(sprechbar('am 3. Mai um 18:30 Uhr, z. B. hier', 'de')).toBe(
      'am dritten Mai um 18 Uhr 30, zum Beispiel hier',
    );
    expect(sprechbar('am 24.12.2026 um 9:00', 'de')).toBe(
      'am vierundzwanzigsten Dezember 2026 um 9 Uhr',
    );
    expect(sprechbar('Fassung 1.2.3 und 45.99.1', 'de')).toContain('45.99.1');
    expect(sprechbar('at 18:30', 'en')).toBe('at 18:30');
  });

  it('teilt in Sätze, aber nicht hinter Ordnungszahlen', () => {
    expect(saetze('Hallo! Wie geht es? Die 3. Klasse kommt.\nNeue Zeile', 'de')).toEqual([
      'Hallo!',
      'Wie geht es?',
      'Die 3. Klasse kommt.',
      'Neue Zeile',
    ]);
    expect(saetze('Beginn um 18:30 Uhr. Kommst du?', 'de')).toEqual([
      'Beginn um 18 Uhr 30.',
      'Kommst du?',
    ]);
    expect(saetze('We need 3. Bring them.', 'en')).toHaveLength(2);
    expect(saetze('😀 … !', 'de')).toEqual([]);
  });

  it('zerlegt überlange Sätze, ohne etwas zu verlieren', () => {
    const lang = Array.from({ length: 90 }, (_, i) => `wort${i}`).join(' ');
    const teile = saetze(lang, 'de');
    expect(teile.length).toBeGreaterThan(2);
    expect(teile.join(' ')).toBe(lang);
    expect(saetze('x'.repeat(900), 'de').join('')).toBe('x'.repeat(900));
  });

  it('gibt Teilsätzen ihr Zeichen mit', () => {
    expect(teilsaetze('Hallo Anna, wie geht es „dir“?')).toEqual([
      { text: 'Hallo Anna', zeichen: ',' },
      { text: 'wie geht es dir', zeichen: '?' },
    ]);
    // Was wie ein Schalter für espeak aussähe, darf nicht vorn stehen.
    expect(teilsaetze('--help mir')[0]!.text).toBe('help mir');
  });
});

describe('Laute', () => {
  const config: StimmConfig = {
    audio: { sample_rate: 22050 },
    espeak: { voice: 'de' },
    inference: { noise_scale: 0.5, length_scale: 1, noise_w: 0.3 },
    phoneme_id_map: { _: [0], '^': [1], $: [2], a: [14], ɪ: [74], aɪ: [161], c: [16], '̧': [140] },
    vowel_clusters: [['a', 'ɪ']],
  };
  it('werden zu Kennungen mit Lücken; Doppellaute sind einer', () => {
    expect(kennungen('aɪa', config)).toEqual([1, 0, 161, 0, 14, 0, 2]);
    expect(kennungen('ç?', config)).toEqual([1, 0, 16, 0, 140, 0, 2]);
    expect(lautschrift('(en)hˈaɪ(de)\n ˈa\n')).toBe('hˈaɪ ˈa');
  });
  it('werden zu einer WAV-Datei mit Pause', () => {
    const d = new DataView(wav(new Float32Array([0, 1, -2]), 10, 0.5));
    expect(d.byteLength).toBe(44 + 2 * 8);
    expect(d.getInt16(46, true)).toBe(32767);
    expect(d.getInt16(48, true)).toBe(-32767);
  });
});
