import { describe, expect, it } from 'vitest';
import { b64, unb64, zufall } from '../e2e/krypto.js';
import { artVon, bueroText, passagen, stufenVon, xmlText } from './dokument.js';
import { inhaltEntschluesseln, inhaltVerschluesseln, kosinus, stauchen } from './inhalt.js';
import { inhaltsToken, wortstamm } from './token.js';

describe('Token aus Inhalten', () => {
  it('findet gebeugte Wörter über den Stamm', () => {
    for (const [a, b] of [
      ['rechnung', 'rechnungen'],
      ['vertrag', 'vertraege'],
      ['huette', 'huetten'],
      ['garten', 'gaerten'],
      ['mitglied', 'mitglieder'],
    ] as const) {
      expect(wortstamm(a), `${a}/${b}`).toBe(wortstamm(b));
    }
  });
  it('kennt nur ganze Wörter, Stämme und drei Buchstaben – keine Trigramme', () => {
    const t = inhaltsToken('Die Rechnung Nr. 4711 für Müller, die Rechnung!');
    expect(t).toContain('w:rechnung');
    expect(t).toContain('w:4711');
    expect(t).toContain('w:mueller');
    expect(t).toContain('p:rec');
    expect(t.some((x) => x.startsWith('t:'))).toBe(false);
    expect(new Set(t).size).toBe(t.length);
    expect([...t].sort()).toEqual(t);
  });
});

describe('Der verschlüsselte Inhalt', () => {
  const k = b64(zufall(32));
  const inhalt = {
    modell: 'm',
    passagen: [{ von: 1, bis: 1, text: 'streng geheim', vektor: stauchen([0.5, -0.25, 1]) }],
  };
  it('geht nur mit dem Dateischlüssel und an seiner Stelle auf', async () => {
    const blob = await inhaltVerschluesseln(k, 'w1', 'text', 0, inhalt);
    const zurueck = await inhaltEntschluesseln(k, 'w1', 'text', 0, blob);
    expect(zurueck.passagen[0]!.text).toBe('streng geheim');
    expect([...zurueck.passagen[0]!.vektor!]).toEqual([64, -32, 127]);
    await expect(inhaltEntschluesseln(k, 'w1', 'text', 1, blob)).rejects.toThrow();
    await expect(inhaltEntschluesseln(k, 'w2', 'text', 0, blob)).rejects.toThrow();
    await expect(inhaltEntschluesseln(b64(zufall(32)), 'w1', 'text', 0, blob)).rejects.toThrow();
  });
  it('verrät die Länge nur auf ein KiB genau', async () => {
    const kurz = await inhaltVerschluesseln(k, 'w', 'text', 0, { passagen: [] });
    const lang = await inhaltVerschluesseln(k, 'w', 'text', 0, inhalt);
    expect(unb64(kurz).length).toBe(1024 + 28);
    expect(unb64(lang).length).toBe(1024 + 28);
  });
  it('behält beim Stauchen den Kosinus', () => {
    const a = Array.from({ length: 384 }, (_, i) => Math.sin(i));
    const b = Array.from({ length: 384 }, (_, i) => Math.sin(i * 1.1) + 0.3 * Math.sin(i));
    expect(kosinus(stauchen(a), b)).toBeCloseTo(kosinus(a, b), 2);
  });
});

/** Ein kleines ZIP ohne Verdichtung oder mit. */
async function zip(dateien: [string, string][], packen: boolean): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const teile: Uint8Array[] = [];
  const liste: Uint8Array[] = [];
  let pos = 0;
  for (const [name, text] of dateien) {
    let roh: Uint8Array = enc.encode(text);
    if (packen) {
      const s = new Blob([roh as BlobPart])
        .stream()
        .pipeThrough(new CompressionStream('deflate-raw'));
      roh = new Uint8Array(await new Response(s).arrayBuffer());
    }
    const n = enc.encode(name);
    const kopf = new Uint8Array(30 + n.length);
    const k = new DataView(kopf.buffer);
    k.setUint32(0, 0x04034b50, true);
    k.setUint16(26, n.length, true);
    kopf.set(n, 30);
    const eintrag = new Uint8Array(46 + n.length);
    const e = new DataView(eintrag.buffer);
    e.setUint32(0, 0x02014b50, true);
    e.setUint16(10, packen ? 8 : 0, true);
    e.setUint32(20, roh.length, true);
    e.setUint16(28, n.length, true);
    e.setUint32(42, pos, true);
    eintrag.set(n, 46);
    teile.push(kopf, roh);
    liste.push(eintrag);
    pos += kopf.length + roh.length;
  }
  const ende = new Uint8Array(22);
  const d = new DataView(ende.buffer);
  d.setUint32(0, 0x06054b50, true);
  d.setUint16(10, dateien.length, true);
  d.setUint32(16, pos, true);
  return new Uint8Array(await new Blob([...teile, ...liste, ende] as BlobPart[]).arrayBuffer());
}

describe('Text aus Dokumenten', () => {
  it('liest Word und OpenDocument', async () => {
    for (const packen of [false, true]) {
      const docx = await zip(
        [
          ['[Content_Types].xml', '<x>nicht das</x>'],
          [
            'word/document.xml',
            '<w:p><w:t>Kosten</w:t><w:t>voranschlag</w:t></w:p><w:p><w:t>für M&#252;ller &amp; Co</w:t></w:p>',
          ],
        ],
        packen,
      );
      expect(passagen(await bueroText(docx))).toEqual(['Kostenvoranschlag für Müller & Co']);
    }
    expect(xmlText('<text:p>a</text:p><text:p>b</text:p>').trim()).toBe('a b');
  });
  it('teilt lange Texte an Wortgrenzen', () => {
    const p = passagen('wort '.repeat(1000));
    expect(p.length).toBeGreaterThan(3);
    expect(p.every((x) => x.length <= 1200 && !x.startsWith('ort'))).toBe(true);
  });
  it('kennt Arten und ihre Stufen', () => {
    expect(artVon({ kind: 'file', mime: 'application/pdf', name: null })).toBe('pdf');
    expect(artVon({ kind: 'file', mime: 'application/octet-stream', name: 'a.DOCX' })).toBe(
      'buero',
    );
    expect(artVon({ kind: 'voice', mime: 'audio/webm', name: null })).toBe('ton');
    expect(stufenVon(artVon({ kind: 'file', mime: 'application/zip', name: 'x.zip' }))).toEqual([]);
  });
});
