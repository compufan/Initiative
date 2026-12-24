/**
 * Such-Token für den INHALT verschlüsselter Dateien.
 *
 * Anders als bei Namen und Nachrichten (`suchToken`): keine Trigramme und
 * keine langen Wortanfänge. Ein Text von Buchlänge gäbe dem Server damit
 * genug Häufigkeiten, um einzelne HMAC zu erraten. Es bleiben je Wort der
 * Suchform
 *   * `w:<wort>` – das ganze Wort,
 *   * `s:<stamm>` – ein grober deutscher Wortstamm („Rechnungen“ findet
 *     „Rechnung“),
 *   * `p:<abc>` – die ersten drei Buchstaben.
 * Zum Server gehen nur deren HMAC, je Stück einmal und sortiert.
 */
import { suchform } from '@initiative/shared';

export const INHALT_PRAEFIX = 3;
/** Mehr Token je Stück nimmt der Server nicht an. */
const TOKEN_MAX = 6000;

/**
 * Ein grober Wortstamm: Umlaute und Endungen weg. Muss nicht schön sein,
 * nur auf beiden Seiten (Erfassen und Suchen) gleich.
 */
export function wortstamm(wort: string): string {
  if (/\d/.test(wort) || wort.length < 5) return wort;
  const w = wort
    .replace(/ae/g, 'a')
    .replace(/oe/g, 'o')
    .replace(/ue/g, 'u')
    .replace(/ungen$/, 'ung')
    .replace(/innen$/, 'in');
  const kurz = w.replace(/(ern|em|er|en|es|e|s|n)$/, '');
  return kurz.length >= 3 ? kurz : w;
}

export function inhaltsToken(text: string): string[] {
  const menge = new Set<string>();
  for (const wort of suchform(text).split(' ')) {
    const z = Array.from(wort);
    // Überlange „Wörter“ sind Kodierungen oder Lesefehler.
    if (z.length < 2 || z.length > 40) continue;
    menge.add(`w:${wort}`);
    if (z.length >= INHALT_PRAEFIX) {
      menge.add(`p:${z.slice(0, INHALT_PRAEFIX).join('')}`);
      menge.add(`s:${wortstamm(wort)}`);
    }
    if (menge.size >= TOKEN_MAX - 3) break;
  }
  return [...menge].sort();
}
