/**
 * Hinweise, die ein Gerät genau einmal sieht („Halten zum Aufnehmen“).
 *
 * WARUM im `localStorage` und nicht am Konto: Es geht um eine Geste auf
 * DIESEM Gerät. Wer am Telefon gelernt hat, dass man das Mikrofon hält,
 * braucht den Hinweis am Tablet trotzdem – dort ist er neu.
 *
 * Jeder Zugriff ist abgesichert: In einem privaten Fenster oder bei
 * gesperrtem Speicher wirft der Zugriff. Dann erscheint der Hinweis eben
 * jedes Mal – lästig, aber nie kaputt.
 */
export interface Ablage {
  getItem(schluessel: string): string | null;
  setItem(schluessel: string, wert: string): void;
}

const VORSILBE = 'initiative.hinweis.';

function standardAblage(): Ablage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function schonGesehen(name: string, ablage: Ablage | null = standardAblage()): boolean {
  try {
    return ablage?.getItem(VORSILBE + name) === '1';
  } catch {
    return false;
  }
}

export function alsGesehenMerken(name: string, ablage: Ablage | null = standardAblage()): void {
  try {
    ablage?.setItem(VORSILBE + name, '1');
  } catch {
    // Kein Speicher: Der Hinweis kommt beim nächsten Mal wieder. Siehe oben.
  }
}
