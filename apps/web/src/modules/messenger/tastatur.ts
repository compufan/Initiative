/** Wie viel die Bildschirmtastatur unten verdeckt – `ChatScreen`. Rein, für Tests. */
export function tastaturHoehe(lage: {
  fenster: number;
  sichtbar: number;
  oben: number;
  zoom: number;
  schreibt: boolean;
}): number {
  // Ohne Schreibfeld keine Tastatur; vergrössert ist der Ausschnitt nur kleiner.
  if (!lage.schreibt || lage.zoom > 1.01) return 0;
  const verdeckt = lage.fenster - lage.sichtbar - lage.oben;
  return verdeckt > 60 ? Math.round(verdeckt) : 0;
}

export function istSchreibfeld(element: Element | null): boolean {
  if (!element) return false;
  if (element.tagName === 'TEXTAREA' || (element as HTMLElement).isContentEditable) return true;
  return (
    element.tagName === 'INPUT' &&
    !['button', 'checkbox', 'radio', 'range', 'file', 'color', 'submit'].includes(
      (element as HTMLInputElement).type,
    )
  );
}
