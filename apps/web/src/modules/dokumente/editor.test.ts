import { describe, expect, it } from 'vitest';
import { alsMarkdown, klartext, linkZiel, schema, sichererLink } from './editor.js';

const n = schema.nodes;
const p = (text: string) => n.paragraph.create(null, text ? schema.text(text) : null);

describe('Dokument-Editor', () => {
  it('nimmt nur sichere Links', () => {
    expect(sichererLink('example.org')).toBe('https://example.org/');
    expect(sichererLink('mailto:a@b.de')).toBe('mailto:a@b.de');
    expect(sichererLink('javascript:alert(1)')).toBeNull();
    expect(sichererLink('  ')).toBeNull();
  });

  it('zeigt fremde Linkziele und Überschriften nur in sicherer Form', () => {
    expect(linkZiel('https://example.org')).toBe('https://example.org/');
    expect(linkZiel('javascript:alert(1)')).toBeNull();
    expect(linkZiel(' JavaScript:alert(1)')).toBeNull();
    expect(linkZiel(42)).toBeNull();
    // Was über Yjs an der Werkzeugleiste vorbei kommt.
    const link = schema.marks.link.create({ href: 'javascript:alert(1)' });
    const linkDom = schema.marks.link.spec.toDOM?.(link, true) as [string, { href: string }];
    expect(linkDom[1].href).toBe('#');
    const kaputt = n.heading.create({ level: '1 onclick' });
    expect((n.heading.spec.toDOM?.(kaputt) as [string])[0]).toBe('h1');
    expect((n.heading.spec.toDOM?.(n.heading.create({ level: 2 })) as [string])[0]).toBe('h2');
  });

  it('exportiert Überschrift, Listen und Checkliste als Markdown', () => {
    const doc = n.doc.create(null, [
      n.heading.create({ level: 2 }, schema.text('Plan')),
      n.bullet_list.create(null, [n.list_item.create(null, p('Zelt'))]),
      n.checkliste.create(null, [
        n.checkpunkt.create({ erledigt: true }, p('Kocher')),
        n.checkpunkt.create({ erledigt: false }, p('Lampe')),
      ]),
      n.paragraph.create(null, [
        schema.text('ganz '),
        schema.text('wichtig', [schema.marks.strong.create()]),
      ]),
    ]);
    expect(alsMarkdown(doc, 'Packliste')).toBe(
      '# Packliste\n\n## Plan\n\n- Zelt\n\n- [x] Kocher\n- [ ] Lampe\n\nganz **wichtig**\n',
    );
    expect(klartext(doc)).toContain('Kocher');
  });
});
