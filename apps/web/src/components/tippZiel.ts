/**
 * Welches Element bekommt bei diesem Zeiger einen Tipp – und welchen Text?
 *
 * Zwei Merkmale:
 *
 * - `data-tipp="…"`: Finger (langes Drücken) UND Maus (Zeigen).
 * - `data-tipp-zeigen="…"`: NUR Maus. Für Elemente, deren langes Drücken
 *   schon etwas tut – der Senden-Knopf (Menü), das Mikrofon (Aufnahme), eine
 *   Nachricht (Auswahl). Ein Tipp per Finger-Halten würde dort mit der
 *   eigentlichen Geste kollidieren; am Desktop gibt es diesen Konflikt nicht,
 *   Zeigen ist dort frei.
 *
 * WARUM als eigene, reine Funktion: Die Regel „ein Zeigen-Element verschluckt
 * auch den Finger-Tipp eines äusseren Elements“ ist leicht falsch zu machen
 * und ohne Browser prüfbar.
 */
export type Zeigerart = 'finger' | 'maus';

export interface TippZiel {
  element: HTMLElement;
  text: string;
}

/** Das schmale Stück DOM, das hier gebraucht wird – für Tests ohne jsdom. */
interface Knoten {
  closest?: (selektor: string) => Element | null;
}

const BEIDE = '[data-tipp], [data-tipp-zeigen]';

export function tippFuer(start: unknown, art: Zeigerart): TippZiel | null {
  const knoten = start as Knoten | null;
  const element = (knoten?.closest?.(BEIDE) ?? null) as HTMLElement | null;
  if (!element) return null;
  const nurZeigen = !element.hasAttribute('data-tipp');
  /*
   * Finger auf einem Zeigen-Element: KEIN Tipp, auch nicht der eines
   * äusseren Elements. Das Element besitzt die Halten-Geste selbst; eine
   * Blase des Behälters ginge mitten in der Aufnahme auf.
   */
  if (art === 'finger' && nurZeigen) return null;
  const text = nurZeigen
    ? element.getAttribute('data-tipp-zeigen')
    : element.getAttribute('data-tipp');
  return text ? { element, text } : null;
}
