/**
 * Abwesenheit („Im Urlaub bis 3.1.“) – die reine Logik für Anzeige und
 * Formular. Der Server liefert `abwesenheit` am Profil nur, solange sie
 * läuft; `bis` ist ausschliesslich (Mitternacht nach dem letzten Tag).
 */
import type { AbwesenheitDto } from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

/** `bis` (ausschliesslich) als letzter Tag: „3.1.“ */
export function letzterTag(bis: string | Date): string {
  const ende = new Date(new Date(bis).getTime() - 60_000);
  return `${ende.getDate()}.${ende.getMonth() + 1}.`;
}

/** Läuft sie (noch)? Der Server räumt nur jede Minute auf. */
export function laeuft(a: AbwesenheitDto | null | undefined, jetzt = new Date()): boolean {
  return !!a && new Date(a.bis).getTime() > jetzt.getTime();
}

/** Der Text am Profil: eigener Text oder „Abwesend bis 3.1.“ */
export function abwesenheitText(a: AbwesenheitDto): string {
  return a.text?.trim() || tr('Abwesend bis {letzterTag}', { letzterTag: letzterTag(a.bis) });
}

/** `JJJJ-MM-TT` (Datumsfeld) des lokalen Tages. */
export function datumsfeld(d: Date): string {
  const zwei = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
}

/** Lokale Mitternacht eines Datumsfelds (`JJJJ-MM-TT`). */
function mitternacht(feld: string): Date {
  const [j, m, t] = feld.split('-').map(Number);
  return new Date(j!, (m ?? 1) - 1, t ?? 1);
}

/**
 * Aus den Datumsfeldern „von“ und „bis einschliesslich“ die Zeitpunkte für
 * den Server: `von` fehlt bei heute (ab sofort), `bis` ist Mitternacht nach
 * dem letzten Tag.
 */
export function zeitraum(
  vonFeld: string,
  bisFeld: string,
  jetzt = new Date(),
): { von?: string; bis: string } | { fehler: string } {
  if (!bisFeld) return { fehler: tr('Bitte ein Ende wählen') };
  const von = vonFeld ? mitternacht(vonFeld) : jetzt;
  const bisTag = mitternacht(bisFeld);
  const bis = new Date(bisTag.getFullYear(), bisTag.getMonth(), bisTag.getDate() + 1);
  if (bis.getTime() <= jetzt.getTime())
    return { fehler: tr('Das Ende liegt in der Vergangenheit') };
  if (bis.getTime() <= von.getTime()) return { fehler: tr('„Bis“ liegt vor „von“') };
  const abSofort = !vonFeld || von.getTime() <= jetzt.getTime();
  return abSofort ? { bis: bis.toISOString() } : { von: von.toISOString(), bis: bis.toISOString() };
}

/** Vorschlag für den Text, solange keiner eingegeben ist. */
export function textVorschlag(bisFeld: string): string {
  if (!bisFeld) return tr('Im Urlaub bis …');
  const tag = mitternacht(bisFeld);
  return tr('Im Urlaub bis {getDate}.{getMonth}.', {
    getDate: tag.getDate(),
    getMonth: tag.getMonth() + 1,
  });
}
