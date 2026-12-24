/**
 * Welches Fenster eine angetippte Mitteilung nach vorn holt (`sw.ts`).
 *
 * Mit Instanzen kommt eine Mitteilung aus einer bestimmten Instanz. Sie soll
 * genau dort aufgehen: ein Fenster, das schon in dieser Instanz ist (das
 * sichtbare zuerst). Gibt es keins, öffnet der Service Worker ein neues mit
 * `/i/<slug>/…` – erst wenn das nicht geht, nimmt er irgendein Fenster und
 * lässt es wechseln (`ServiceWorkerBridge` in `App.tsx`).
 *
 * Ohne Instanz in der Mitteilung (Server ohne Instanzen) wie bisher: das
 * sichtbare Fenster, sonst das erste.
 */
export interface FensterLage<T> {
  fenster: T;
  /** Die Instanz, in der das Fenster gerade ist (`haupt` für die erste). */
  instanz: string | null;
  sichtbar: boolean;
}

export function fensterFuer<T>(liste: readonly FensterLage<T>[], ziel: string | null): T | null {
  const vorn = (kandidaten: readonly FensterLage<T>[]) =>
    (kandidaten.find((f) => f.sichtbar) ?? kandidaten[0])?.fenster ?? null;
  if (!ziel) return vorn(liste);
  return vorn(liste.filter((f) => (f.instanz ?? 'haupt') === ziel));
}

/** Irgendein Fenster (das sichtbare zuerst) – der letzte Ausweg. */
export function irgendeinFenster<T>(liste: readonly FensterLage<T>[]): T | null {
  return fensterFuer(liste, null);
}
