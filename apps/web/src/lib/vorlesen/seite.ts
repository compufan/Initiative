/**
 * Den Text der sichtbaren Seite (oder des obersten Blattes) zum Vorlesen
 * einsammeln – ohne Knöpfe, Kopf- und Fussleiste. Ist etwas markiert, nur das.
 */
import { suchBereich } from '../seitensuche.js';

export interface Absatz {
  text: string;
  bereich: Range;
}

const WEG =
  'script,style,textarea,select,option,svg,nav,header,.app-header,.sheet-header,.icon-btn,.btn,' +
  '.chip,.tab,[role="tab"],[role="status"],[aria-hidden="true"],.visually-hidden,' +
  '[data-suche-aus],[data-vorlesen-aus]';

export function absaetze(wurzel: HTMLElement | null = suchBereich()): Absatz[] {
  const auswahl = window.getSelection();
  if (auswahl && !auswahl.isCollapsed && auswahl.toString().trim().length > 1) {
    return [{ text: auswahl.toString(), bereich: auswahl.getRangeAt(0).cloneRange() }];
  }
  if (!wurzel) return [];
  const aus: Absatz[] = [];
  const gang = document.createTreeWalker(wurzel, NodeFilter.SHOW_TEXT);
  const erlaubt = new Map<Element, boolean>();
  let kasten: Element | null = null;
  for (let k = gang.nextNode() as Text | null; k; k = gang.nextNode() as Text | null) {
    const el = k.parentElement;
    if (!el || !k.data.trim()) continue;
    let ja = erlaubt.get(el);
    if (ja === undefined) {
      ja =
        !el.closest(WEG) &&
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== 'hidden';
      erlaubt.set(el, ja);
    }
    if (!ja) continue;
    let b: Element = el;
    while (b.parentElement && getComputedStyle(b).display.startsWith('inline')) b = b.parentElement;
    const letzter = aus[aus.length - 1];
    if (letzter && b === kasten) {
      letzter.bereich.setEnd(k, k.data.length);
      letzter.text += k.data;
    } else {
      const bereich = document.createRange();
      bereich.selectNodeContents(k);
      aus.push({ text: k.data, bereich });
      kasten = b;
    }
  }
  // Ab dem, was gerade zu sehen ist: Ein Chat steht unten, eine Seite oben.
  const oben = wurzel.getBoundingClientRect().top + 60;
  const ab = aus.findIndex((a) => a.bereich.getBoundingClientRect().bottom > oben);
  return ab > 0 ? aus.slice(ab) : aus;
}
