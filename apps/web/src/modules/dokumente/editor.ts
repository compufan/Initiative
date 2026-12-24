/**
 * Der Editor: ProseMirror (MIT) mit Yjs-Bindung (y-prosemirror, MIT).
 *
 * Bewusst ProseMirror direkt statt eines Baukastens darüber (Tiptap & Co.):
 * Überschriften, Listen, Checklisten, fett/kursiv/Links sind ein kleines
 * Schema und eine Handvoll Befehle – der Baukasten brächte vor allem Gewicht.
 * Diese Datei wird nur mit dem Dokument-Bildschirm nachgeladen.
 */
import { DOMSerializer, Schema, type Node as PMNode, type MarkType } from 'prosemirror-model';
import { EditorState, Plugin, type Command, type Transaction } from 'prosemirror-state';
import { EditorView, type NodeView } from 'prosemirror-view';
import {
  baseKeymap,
  setBlockType,
  toggleMark,
  wrapIn,
  lift,
  chainCommands,
} from 'prosemirror-commands';
import { keymap } from 'prosemirror-keymap';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { redo, undo, yCursorPlugin, ySyncPlugin, yUndoPlugin } from 'y-prosemirror';
import type * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { tr } from '../../lib/sprache.js';

export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      content: 'inline*',
      group: 'block',
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', 0],
    },
    heading: {
      attrs: { level: { default: 1 } },
      content: 'inline*',
      group: 'block',
      defining: true,
      parseDOM: [1, 2, 3].map((level) => ({ tag: `h${level}`, attrs: { level } })),
      // Die Stufe kommt auch von fremden Geräten (Yjs): Ein Unsinnswert liesse
      // `createElement` werfen und den Editor für alle abstürzen.
      toDOM: (node) => [
        `h${Math.min(3, Math.max(1, Math.trunc(Number(node.attrs.level)) || 1))}`,
        0,
      ],
    },
    blockquote: {
      content: 'block+',
      group: 'block',
      defining: true,
      parseDOM: [{ tag: 'blockquote' }],
      toDOM: () => ['blockquote', 0],
    },
    horizontal_rule: {
      group: 'block',
      parseDOM: [{ tag: 'hr' }],
      toDOM: () => ['hr'],
    },
    bullet_list: {
      content: 'list_item+',
      group: 'block',
      parseDOM: [{ tag: 'ul:not([data-checkliste])' }],
      toDOM: () => ['ul', 0],
    },
    ordered_list: {
      attrs: { order: { default: 1 } },
      content: 'list_item+',
      group: 'block',
      parseDOM: [{ tag: 'ol' }],
      toDOM: (node) =>
        (node.attrs.order as number) === 1 ? ['ol', 0] : ['ol', { start: node.attrs.order }, 0],
    },
    list_item: {
      content: 'paragraph block*',
      defining: true,
      parseDOM: [{ tag: 'ul:not([data-checkliste]) > li, ol > li' }],
      toDOM: () => ['li', 0],
    },
    checkliste: {
      content: 'checkpunkt+',
      group: 'block',
      parseDOM: [{ tag: 'ul[data-checkliste]' }],
      toDOM: () => ['ul', { 'data-checkliste': '', class: 'dok-checkliste' }, 0],
    },
    checkpunkt: {
      attrs: { erledigt: { default: false } },
      content: 'paragraph block*',
      defining: true,
      parseDOM: [
        {
          tag: 'ul[data-checkliste] > li',
          getAttrs: (dom) => ({ erledigt: (dom as HTMLElement).dataset.erledigt === 'ja' }),
        },
      ],
      toDOM: (node) => [
        'li',
        { 'data-erledigt': node.attrs.erledigt ? 'ja' : 'nein', class: 'dok-checkpunkt' },
        0,
      ],
    },
    text: { group: 'inline' },
    hard_break: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
    },
  },
  marks: {
    strong: {
      parseDOM: [{ tag: 'strong' }, { tag: 'b' }],
      toDOM: () => ['strong', 0],
    },
    em: {
      parseDOM: [{ tag: 'em' }, { tag: 'i' }],
      toDOM: () => ['em', 0],
    },
    strike: {
      parseDOM: [{ tag: 's' }, { tag: 'del' }],
      toDOM: () => ['s', 0],
    },
    code: {
      parseDOM: [{ tag: 'code' }],
      toDOM: () => ['code', 0],
    },
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          // Eingefügtes HTML: `javascript:` & Co. werden gar nicht erst ein Link.
          getAttrs: (dom) => {
            const href = linkZiel((dom as HTMLElement).getAttribute('href'));
            return href ? { href } : false;
          },
        },
      ],
      // Auch beim Anzeigen prüfen: Über Yjs kann jedes Gerät mit Schreibrecht
      // beliebige Attribute schicken, an der Werkzeugleiste vorbei.
      toDOM: (mark) => [
        'a',
        {
          href: linkZiel(mark.attrs.href) ?? '#',
          rel: 'noopener noreferrer nofollow',
          target: '_blank',
        },
        0,
      ],
    },
  },
});

const n = schema.nodes;

/** Ein gespeichertes Linkziel – nur absolute http(s)- und Mail-Adressen. */
export function linkZiel(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  try {
    const url = new URL(href.trim());
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Nur http(s) und mailto – kein `javascript:` in einem geteilten Dokument. */
export function sichererLink(eingabe: string): string | null {
  const text = eingabe.trim();
  if (!text) return null;
  const mitSchema = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(mitSchema);
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Checkpunkt mit anklickbarem Kästchen. */
class CheckpunktAnsicht implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private kaestchen: HTMLInputElement;

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('li');
    this.dom.className = 'dok-checkpunkt';
    this.kaestchen = document.createElement('input');
    this.kaestchen.type = 'checkbox';
    this.kaestchen.contentEditable = 'false';
    this.kaestchen.setAttribute('aria-label', tr('Erledigt'));
    this.kaestchen.addEventListener('mousedown', (e) => e.preventDefault());
    this.kaestchen.addEventListener('click', (e) => {
      e.preventDefault();
      if (!this.view.editable) return;
      const pos = this.getPos();
      if (pos == null) return;
      this.view.dispatch(
        this.view.state.tr.setNodeMarkup(pos, undefined, {
          ...this.node.attrs,
          erledigt: !this.node.attrs.erledigt,
        }),
      );
    });
    this.contentDOM = document.createElement('div');
    this.dom.append(this.kaestchen, this.contentDOM);
    this.setzen();
  }

  private setzen(): void {
    const erledigt = Boolean(this.node.attrs.erledigt);
    this.kaestchen.checked = erledigt;
    this.dom.dataset.erledigt = erledigt ? 'ja' : 'nein';
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.setzen();
    return true;
  }

  stopEvent(e: Event): boolean {
    return e.target === this.kaestchen;
  }

  ignoreMutation(): boolean {
    return false;
  }
}

function regeln(): Plugin {
  return inputRules({
    rules: [
      wrappingInputRule(/^\s*\[([ xX]?)\]\s$/, n.checkliste),
      wrappingInputRule(/^\s*([-+*])\s$/, n.bullet_list),
      wrappingInputRule(
        /^(\d+)\.\s$/,
        n.ordered_list,
        (m) => ({ order: Number(m[1]) }),
        (m, node) => node.childCount + (node.attrs.order as number) === Number(m[1]),
      ),
      wrappingInputRule(/^\s*>\s$/, n.blockquote),
      textblockTypeInputRule(/^(#{1,3})\s$/, n.heading, (m) => ({ level: m[1].length })),
    ],
  });
}

const tasten = keymap({
  'Mod-z': undo,
  'Mod-y': redo,
  'Shift-Mod-z': redo,
  'Mod-b': toggleMark(schema.marks.strong),
  'Mod-i': toggleMark(schema.marks.em),
  'Mod-`': toggleMark(schema.marks.code),
  'Shift-Enter': (state, dispatch) => {
    dispatch?.(state.tr.replaceSelectionWith(n.hard_break.create()).scrollIntoView());
    return true;
  },
  Enter: chainCommands(
    splitListItem(n.list_item),
    splitListItem(n.checkpunkt, { erledigt: false }),
  ),
  Tab: chainCommands(sinkListItem(n.list_item), sinkListItem(n.checkpunkt)),
  'Shift-Tab': chainCommands(liftListItem(n.list_item), liftListItem(n.checkpunkt)),
});

export interface EditorOptionen {
  fragment: Y.XmlFragment;
  awareness: Awareness;
  editierbar: () => boolean;
  onAenderung?: (view: EditorView) => void;
}

export function editorErstellen(ziel: HTMLElement, optionen: EditorOptionen): EditorView {
  const state = EditorState.create({
    schema,
    plugins: [
      ySyncPlugin(optionen.fragment),
      yCursorPlugin(optionen.awareness),
      yUndoPlugin(),
      regeln(),
      tasten,
      keymap(baseKeymap),
    ],
  });
  const view: EditorView = new EditorView(ziel, {
    state,
    editable: optionen.editierbar,
    nodeViews: {
      checkpunkt: (node, v, getPos) => new CheckpunktAnsicht(node, v, getPos),
    },
    attributes: {
      class: 'dok-inhalt',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': tr('Dokumentinhalt'),
    },
    // `this` statt `view`: Die Yjs-Bindung schickt schon im Konstruktor
    // eine Transaktion, bevor `view` zugewiesen ist.
    dispatchTransaction(this: EditorView, tr: Transaction) {
      this.updateState(this.state.apply(tr));
      if (tr.docChanged) optionen.onAenderung?.(this);
    },
  });
  return view;
}

/* ---------- Befehle für die Werkzeugleiste ---------- */

export function markeAktiv(state: EditorState, typ: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return Boolean(typ.isInSet(state.storedMarks ?? $from.marks()));
  return state.doc.rangeHasMark(from, to, typ);
}

export function blockAktiv(
  state: EditorState,
  name: string,
  attrs?: Record<string, unknown>,
): boolean {
  const { $from } = state.selection;
  for (let tiefe = $from.depth; tiefe > 0; tiefe -= 1) {
    const knoten = $from.node(tiefe);
    if (knoten.type.name === name) {
      return !attrs || Object.entries(attrs).every(([k, v]) => knoten.attrs[k] === v);
    }
  }
  return false;
}

export const befehle = {
  fett: toggleMark(schema.marks.strong),
  kursiv: toggleMark(schema.marks.em),
  durchgestrichen: toggleMark(schema.marks.strike),
  ueberschrift:
    (level: number): Command =>
    (state, dispatch) =>
      blockAktiv(state, 'heading', { level })
        ? setBlockType(n.paragraph)(state, dispatch)
        : setBlockType(n.heading, { level })(state, dispatch),
  liste:
    (art: 'bullet_list' | 'ordered_list' | 'checkliste'): Command =>
    (state, dispatch) => {
      if (blockAktiv(state, art)) {
        const punkt = art === 'checkliste' ? n.checkpunkt : n.list_item;
        return liftListItem(punkt)(state, dispatch);
      }
      return wrapInList(n[art])(state, dispatch);
    },
  zitat: ((state, dispatch) =>
    blockAktiv(state, 'blockquote')
      ? lift(state, dispatch)
      : wrapIn(n.blockquote)(state, dispatch)) as Command,
  link:
    (href: string | null): Command =>
    (state, dispatch) => {
      const typ = schema.marks.link;
      const { from, to, empty } = state.selection;
      if (!dispatch) return true;
      if (!href) {
        dispatch(state.tr.removeMark(from, to, typ));
        return true;
      }
      if (empty) {
        const text = schema.text(href, [typ.create({ href })]);
        dispatch(state.tr.replaceSelectionWith(text, false));
      } else {
        dispatch(state.tr.addMark(from, to, typ.create({ href })));
      }
      return true;
    },
  trennlinie: ((state, dispatch) => {
    dispatch?.(state.tr.replaceSelectionWith(n.horizontal_rule.create()));
    return true;
  }) as Command,
  rueckgaengig: undo as Command,
  wiederholen: redo as Command,
};

/* ---------- Text und Export ---------- */

export function klartext(doc: PMNode): string {
  return doc.textBetween(0, doc.content.size, '\n', ' ').trim();
}

export function alsHtml(doc: PMNode, titel: string): string {
  const huelle = document.createElement('div');
  huelle.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(doc.content));
  // Checkpunkte als lesbare Kästchen.
  huelle.querySelectorAll('li.dok-checkpunkt').forEach((li) => {
    const erledigt = (li as HTMLElement).dataset.erledigt === 'ja';
    li.insertBefore(document.createTextNode(erledigt ? '☑ ' : '☐ '), li.firstChild);
  });
  const sicher = (t: string) =>
    t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${sicher(titel)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;line-height:1.5}
ul[data-checkliste]{list-style:none;padding-left:1rem}blockquote{border-left:3px solid #ccc;margin-left:0;padding-left:1rem;color:#555}</style>
</head><body><h1>${sicher(titel)}</h1>
${huelle.innerHTML}
</body></html>`;
}

function inlineMarkdown(knoten: PMNode): string {
  let aus = '';
  knoten.forEach((kind) => {
    if (kind.type === n.hard_break) {
      aus += '  \n';
      return;
    }
    let text = (kind.text ?? '').replace(/([\\*_`[\]])/g, '\\$1');
    for (const marke of kind.marks) {
      if (marke.type.name === 'strong') text = `**${text}**`;
      else if (marke.type.name === 'em') text = `*${text}*`;
      else if (marke.type.name === 'strike') text = `~~${text}~~`;
      else if (marke.type.name === 'code') text = `\`${kind.text ?? ''}\``;
      else if (marke.type.name === 'link') text = `[${text}](${marke.attrs.href as string})`;
    }
    aus += text;
  });
  return aus;
}

function blockMarkdown(knoten: PMNode, einzug: string): string[] {
  const zeilen: string[] = [];
  switch (knoten.type.name) {
    case 'paragraph':
      zeilen.push(einzug + inlineMarkdown(knoten), '');
      break;
    case 'heading':
      zeilen.push(`${'#'.repeat(knoten.attrs.level as number)} ${inlineMarkdown(knoten)}`, '');
      break;
    case 'horizontal_rule':
      zeilen.push('---', '');
      break;
    case 'blockquote':
      knoten.forEach((kind) => {
        for (const z of blockMarkdown(kind, '')) zeilen.push(z ? `> ${z}` : '>');
      });
      zeilen.push('');
      break;
    case 'bullet_list':
    case 'ordered_list':
    case 'checkliste': {
      let nummer = (knoten.attrs.order as number | undefined) ?? 1;
      knoten.forEach((punkt) => {
        const marke =
          knoten.type.name === 'ordered_list'
            ? `${nummer++}. `
            : knoten.type.name === 'checkliste'
              ? punkt.attrs.erledigt
                ? '- [x] '
                : '- [ ] '
              : '- ';
        let erste = true;
        punkt.forEach((kind) => {
          const innen = blockMarkdown(kind, '').filter((z) => z !== '');
          for (const z of innen) {
            zeilen.push(einzug + (erste ? marke : ' '.repeat(marke.length)) + z);
            erste = false;
          }
        });
      });
      zeilen.push('');
      break;
    }
    default:
      zeilen.push(knoten.textContent, '');
  }
  return zeilen;
}

export function alsMarkdown(doc: PMNode, titel: string): string {
  const zeilen = [`# ${titel}`, ''];
  doc.forEach((kind) => zeilen.push(...blockMarkdown(kind, '')));
  return `${zeilen
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}
