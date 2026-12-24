import { gebiet, tr } from '../../lib/sprache.js';

/** Anzeigehilfen für Verwaltung → Übersicht – rein, damit testbar. */

/** 1234567890 → „1,2 GB“ (dezimal wie `df -H` und die Hoster). */
export function groesse(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '–';
  const einheiten = ['B', 'KB', 'MB', 'GB', 'TB'];
  let wert = Math.max(0, bytes);
  let i = 0;
  while (wert >= 1000 && i < einheiten.length - 1) {
    wert /= 1000;
    i += 1;
  }
  const stellen = i === 0 || wert >= 100 ? 0 : 1;
  return `${wert.toLocaleString(gebiet(), { maximumFractionDigits: stellen, minimumFractionDigits: stellen })} ${einheiten[i]}`;
}

/** „vor 3 Minuten“, „vor 2 Stunden“, „vor 4 Tagen“ – relativ zu `jetzt`. */
export function vorZeit(iso: string | null | undefined, jetzt: Date = new Date()): string {
  if (!iso) return tr('nie');
  const ms = jetzt.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '–';
  const min = Math.round(ms / 60_000);
  if (min < 1) return tr('gerade eben');
  if (min < 60)
    return min === 1 ? tr('vor {min} Minute', { min }) : tr('vor {min} Minuten', { min });
  const std = Math.round(min / 60);
  if (std < 48)
    return std === 1 ? tr('vor {std} Stunde', { std }) : tr('vor {std} Stunden', { std });
  const tage = Math.round(std / 24);
  return tr('vor {tage} Tagen', { tage });
}

export const DIENST_NAME: Record<string, string> = {
  auslagern: tr('Auslagern (Storage Box)'),
  rueckholen: tr('Zurückholen'),
  bots: tr('Bots'),
  mail: tr('Mailversand'),
  push: tr('Push'),
  uebersetzer: tr('Übersetzer'),
  inhaltssuche: tr('Inhaltssuche'),
  turn: tr('TURN (Anrufe)'),
};

export const ZUSTAND_TEXT: Record<string, string> = {
  ok: tr('läuft'),
  gestoert: tr('gestört'),
  aus: tr('nicht eingerichtet'),
  unbekannt: tr('noch unbekannt'),
  fehlt: tr('überfällig'),
  nichtEingerichtet: tr('nicht eingerichtet'),
};

export const SICHERUNG_ART: Record<string, string> = {
  backup: tr('Stündlich (Datenbank)'),
  auswaerts: tr('Täglich ausser Haus'),
  'kalt-sicherung': tr('Zweite Kopie der Storage Box'),
};
