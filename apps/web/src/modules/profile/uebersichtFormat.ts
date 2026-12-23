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
  return `${wert.toLocaleString('de-DE', { maximumFractionDigits: stellen, minimumFractionDigits: stellen })} ${einheiten[i]}`;
}

/** „vor 3 Minuten“, „vor 2 Stunden“, „vor 4 Tagen“ – relativ zu `jetzt`. */
export function vorZeit(iso: string | null | undefined, jetzt: Date = new Date()): string {
  if (!iso) return 'nie';
  const ms = jetzt.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '–';
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} ${min === 1 ? 'Minute' : 'Minuten'}`;
  const std = Math.round(min / 60);
  if (std < 48) return `vor ${std} ${std === 1 ? 'Stunde' : 'Stunden'}`;
  const tage = Math.round(std / 24);
  return `vor ${tage} Tagen`;
}

export const DIENST_NAME: Record<string, string> = {
  auslagern: 'Auslagern (Storage Box)',
  rueckholen: 'Zurückholen',
  bots: 'Bots',
  mail: 'Mailversand',
  push: 'Push',
  uebersetzer: 'Übersetzer',
  inhaltssuche: 'Inhaltssuche',
  turn: 'TURN (Anrufe)',
};

export const ZUSTAND_TEXT: Record<string, string> = {
  ok: 'läuft',
  gestoert: 'gestört',
  aus: 'nicht eingerichtet',
  unbekannt: 'noch unbekannt',
  fehlt: 'überfällig',
  nichtEingerichtet: 'nicht eingerichtet',
};

export const SICHERUNG_ART: Record<string, string> = {
  backup: 'Stündlich (Datenbank)',
  auswaerts: 'Täglich ausser Haus',
  'kalt-sicherung': 'Zweite Kopie der Storage Box',
};
