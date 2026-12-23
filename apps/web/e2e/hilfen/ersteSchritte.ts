import type { BrowserContext, Page } from '@playwright/test';

/**
 * „Erste Schritte“ gilt in diesem Browser für jedes Konto als gesehen.
 *
 * Für Reihen, in denen es um etwas anderes geht. Die Liste geht für ein neues
 * Konto auf der Chatliste von allein auf – so soll es sein: Gleich nach dem
 * Registrieren ist der Moment für „App installieren“ und „Mitteilungen
 * erlauben“, und `hilfe.spec.ts` prüft genau das. Ein Test, der danach
 * „Neuer Chat“ tippt, fände das Blatt darüber.
 *
 * Gemerkt wird je Konto (`initiative.ersteSchritte.<id>`, je Instanz mit
 * `@<slug>`). Bei einer Registrierung über die Oberfläche steht die Kennung
 * vorher aber nicht fest, und das Blatt geht im selben Zug auf, in dem das
 * Konto entsteht – zum Nachtragen ist es dann zu spät. Deshalb gilt der Merker
 * hier für jede Kennung: Fehlt er, liest die App „gesehen“. Alles andere im
 * Speicher bleibt, wie es ist.
 *
 * Wirkt auf die Seiten, die schon offen sind, und auf jede weitere Seite und
 * Navigation (`goto`, `reload`) im Kontext beziehungsweise in der Seite.
 */
export async function ersteSchritteGesehen(ziel: BrowserContext | Page): Promise<void> {
  await ziel.addInitScript(merkerFuerJedeKennung);
  const offen = 'pages' in ziel ? ziel.pages() : [ziel];
  for (const seite of offen) await seite.evaluate(merkerFuerJedeKennung);
}

function merkerFuerJedeKennung(): void {
  const markiert = Storage.prototype as Storage & { __ersteSchritteGesehen?: true };
  if (markiert.__ersteSchritteGesehen) return;
  markiert.__ersteSchritteGesehen = true;
  const lesen = Storage.prototype.getItem;
  Storage.prototype.getItem = function getItem(this: Storage, schluessel: string) {
    const wert = lesen.call(this, schluessel);
    if (wert == null && schluessel.startsWith('initiative.ersteSchritte.')) return 'gesehen';
    return wert;
  };
}
