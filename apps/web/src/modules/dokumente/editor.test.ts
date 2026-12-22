import { describe, expect, it } from 'vitest';
import { alsMarkdown, klartext, schema, sichererLink } from './editor.js';

const n = schema.nodes;
const p = (text: string) => n.paragraph.create(null, text ? schema.text(text) : null);

describe('Dokument-Editor', () => {
  it('nimmt nur sichere Links', () => {
    expect(sichererLink('example.org')).toBe('https://example.org/');
    expect(sichererLink('mailto:a@b.de')).toBe('mailto:a@b.de');
    expect(sichererLink('javascript:alert(1)')).toBeNull();
    expect(sichererLink('  ')).toBeNull();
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
