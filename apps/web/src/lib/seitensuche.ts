/**
 * Text auf der gerade sichtbaren Seite finden – auch in eingeklappten Bereichen.
 *
 * Gesucht wird im DOM: Was dasteht, ist durchsuchbar, ohne dass eine Seite
 * dafür etwas tun muss. Eingeklapptes, das sonst gar nicht gezeichnet würde,
 * zeichnet `Klappbar` für die Dauer der Suche unsichtbar mit.
 */
import { create } from 'zustand';

interface SuchStand {
  /** Die Leiste ist offen. */
  offen: boolean;
  /** Es steht etwas darin: Eingeklapptes muss durchsuchbar sein. */
  sucht: boolean;
}

export const useSeitensuche = create<SuchStand>(() => ({ offen: false, sucht: false }));

export const sucheOeffnen = () => useSeitensuche.setState({ offen: true });
export const sucheSchliessen = () => useSeitensuche.setState({ offen: false, sucht: false });

/** Ein Treffer liegt in diesem Bereich: aufklappen, bitte. */
export const KLAPP_AUF = 'initiative:klapp-auf';
/** Steht am unsichtbar mitgezeichneten Inhalt. */
export const KLAPP_ZU = 'data-klapp-zu';

export const MINDESTENS = 2;
const HOECHSTENS = 1000;

/** Je Zeichen genau eines – sonst passten die Stellen nicht mehr zum Text. */
export function vereinfachen(text: string): string {
  let aus = '';
  for (let i = 0; i < text.length; i += 1) {
    const z = text[i]!;
    const grund = z.normalize('NFD')[0]!.toLowerCase();
    aus += /\s/.test(z) ? ' ' : grund.length === 1 ? grund : z;
  }
  return aus;
}

/** Alle Stellen von `gesucht` in `text`, ohne Überlappung. */
export function stellen(text: string, gesucht: string): number[] {
  const wort = vereinfachen(gesucht.trim());
  if (wort.length < MINDESTENS) return [];
  const heu = vereinfachen(text);
  const aus: number[] = [];
  for (let i = heu.indexOf(wort); i >= 0; i = heu.indexOf(wort, i + wort.length)) aus.push(i);
  return aus;
}

/** Der Bereich, um den es geht: das oberste offene Blatt, sonst die Seite. */
export function suchBereich(): HTMLElement | null {
  const blaetter = [
    ...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'),
  ].filter((b) => !b.classList.contains('is-beiseite'));
  return blaetter[blaetter.length - 1] ?? document.getElementById('inhalt');
}

const UEBERSPRINGEN = 'script,style,textarea,select,option,svg,.visually-hidden,[data-suche-aus]';
const ZU = `[${KLAPP_ZU}],details:not([open])`;

/** Sichtbar – oder nur deshalb nicht, weil ein Bereich eingeklappt ist? */
function zaehlt(el: Element): boolean {
  if (el.closest(UEBERSPRINGEN)) return false;
  if (el.getClientRects().length > 0) return getComputedStyle(el).visibility !== 'hidden';
  if (!el.closest(ZU)) return false;
  // Im eingeklappten Bereich selbst noch einmal versteckt: zählt nicht.
  const versteckt = el.closest('[hidden]');
  return !versteckt || versteckt.hasAttribute(KLAPP_ZU);
}

/** Text, der nebeneinander steht, gehört zusammen („<b>Neu</b>: …“). */
function block(el: Element, gemerkt: Map<Element, Element>): Element {
  const da = gemerkt.get(el);
  if (da) return da;
  let b: Element = el;
  while (b.parentElement && getComputedStyle(b).display.startsWith('inline')) b = b.parentElement;
  gemerkt.set(el, b);
  return b;
}

export function treffer(wurzel: HTMLElement, gesucht: string): Range[] {
  const gang = document.createTreeWalker(wurzel, NodeFilter.SHOW_TEXT);
  const bloecke = new Map<Element, Element>();
  const erlaubt = new Map<Element, boolean>();
  const aus: Range[] = [];
  let teile: { knoten: Text; ab: number }[] = [];
  let text = '';
  let jetzt: Element | null = null;

  const auswerten = () => {
    const laenge = gesucht.trim().length;
    for (const ab of stellen(text, gesucht)) {
      const an = (stelle: number) => {
        let i = teile.length - 1;
        while (i > 0 && teile[i]!.ab > stelle) i -= 1;
        return { knoten: teile[i]!.knoten, versatz: stelle - teile[i]!.ab };
      };
      const anfang = an(ab);
      const ende = an(ab + laenge - 1);
      const bereich = document.createRange();
      bereich.setStart(anfang.knoten, anfang.versatz);
      bereich.setEnd(ende.knoten, ende.versatz + 1);
      aus.push(bereich);
    }
    teile = [];
    text = '';
  };

  for (let k = gang.nextNode() as Text | null; k; k = gang.nextNode() as Text | null) {
    const el = k.parentElement;
    if (!el || !k.data) continue;
    let ja = erlaubt.get(el);
    if (ja === undefined) erlaubt.set(el, (ja = zaehlt(el)));
    if (!ja) continue;
    const b = block(el, bloecke);
    if (b !== jetzt) {
      auswerten();
      jetzt = b;
      if (aus.length >= HOECHSTENS) return aus.slice(0, HOECHSTENS);
    }
    teile.push({ knoten: k, ab: text.length });
    text += k.data;
  }
  auswerten();
  return aus.slice(0, HOECHSTENS);
}

/** Klappt alles auf, worin der Treffer steckt. */
export function aufklappen(bereich: Range): void {
  let el: Element | null = bereich.startContainer.parentElement;
  for (; el; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement) el.open = true;
    if (el.hasAttribute(KLAPP_ZU)) el.dispatchEvent(new Event(KLAPP_AUF));
    if (el.classList.contains('langtext-zu')) {
      el.parentElement?.querySelector<HTMLElement>('.langtext-knopf')?.click();
    }
  }
}
