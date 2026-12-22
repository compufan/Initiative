import { useEffect, type RefObject } from 'react';

/**
 * Der Tastaturfokus in einem Dialog: hinein beim Öffnen, gefangen solange er
 * offen ist, zurück an den Auslöser beim Schliessen (WCAG 2.4.3, 2.1.2).
 *
 * Esc und die Zurück-Taste stehen NICHT hier, sondern in `dialogVerlauf.ts`
 * – dort wird Buch geführt, welcher Dialog oben liegt. Hier geht es nur
 * darum, wo der Fokus steht:
 *
 * - Öffnen: Wer mit der Tastatur auf „Chat-Info“ drückt, landete bisher
 *   weiter HINTER dem Blatt; die nächste Tab-Taste lief durch die Seite
 *   darunter, die der Schleier verdeckt. Jetzt steht der Fokus im Dialog –
 *   auf einem Feld mit `autoFocus`, falls es eins gibt, sonst auf dem Dialog
 *   selbst, damit die Vorlesehilfe dessen Titel ansagt.
 * - Tab am Ende springt an den Anfang und umgekehrt.
 * - Schliessen: Der Fokus kehrt an den Knopf zurück, der den Dialog geöffnet
 *   hat. Sonst fiele er auf den Rumpf, und die Tastatur finge ganz oben an.
 */

const FOKUSSIERBAR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
  'audio[controls]',
  'video[controls]',
].join(',');

/** Was im Container per Tab erreichbar und sichtbar ist, in Dokumentreihenfolge. */
export function fokussierbare(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOKUSSIERBAR)].filter(
    (element) =>
      !element.closest('[inert],[hidden]') &&
      // Nicht dargestellte Elemente (display: none, eingeklappt) haben keine Boxen.
      element.getClientRects().length > 0,
  );
}

/**
 * Wohin Tab springt, wenn er die Grenze des Dialogs erreicht – oder `null`,
 * wenn der Browser es selbst richtig macht (mitten in der Liste).
 *
 * Rein, damit es ohne DOM prüfbar ist.
 */
export function tabZiel<T>(liste: readonly T[], aktuell: T | null, rueckwaerts: boolean): T | null {
  if (liste.length === 0) return null;
  const erstes = liste[0]!;
  const letztes = liste[liste.length - 1]!;
  const index = aktuell == null ? -1 : liste.indexOf(aktuell);
  // Fokus ausserhalb der Liste (auf dem Dialog selbst oder ganz woanders).
  if (index === -1) return rueckwaerts ? letztes : erstes;
  if (rueckwaerts && index === 0) return letztes;
  if (!rueckwaerts && index === liste.length - 1) return erstes;
  return null;
}

export function useDialogFokus(ref: RefObject<HTMLElement | null>, offen = true): void {
  useEffect(() => {
    if (!offen) return undefined;
    const container = ref.current;
    if (!container) return undefined;
    const vorher = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Ein Bild später: Kinder mit `autoFocus` haben sich dann schon gesetzt.
    const bild = requestAnimationFrame(() => {
      if (container.contains(document.activeElement)) return;
      if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
      container.focus({ preventScroll: true });
    });

    const tasten = (ereignis: KeyboardEvent) => {
      if (ereignis.key !== 'Tab') return;
      const aktiv = document.activeElement as HTMLElement | null;
      // Liegt ein weiterer Dialog darüber (eigener Portalzweig), ist das seine Sache.
      if (aktiv && !container.contains(aktiv) && aktiv !== document.body) return;
      const ziel = tabZiel(fokussierbare(container), aktiv, ereignis.shiftKey);
      if (ziel) {
        ereignis.preventDefault();
        ziel.focus();
      }
    };
    container.addEventListener('keydown', tasten);

    return () => {
      cancelAnimationFrame(bild);
      container.removeEventListener('keydown', tasten);
      // Nur zurückgeben, wenn der Fokus noch bei uns war oder ins Leere fiel –
      // hat inzwischen etwas anderes ihn genommen, bleibt er dort.
      const aktiv = document.activeElement;
      const verloren = !aktiv || aktiv === document.body || container.contains(aktiv);
      if (verloren && vorher && vorher.isConnected) vorher.focus({ preventScroll: true });
    };
  }, [offen, ref]);
}
