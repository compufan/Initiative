/**
 * Den Speicher der App als „dauerhaft“ anmelden, bevor grosse Dateien
 * (Sprachmodelle, Übersetzungspakete) hineinkommen.
 *
 * Ohne das darf der Browser den Cache bei Platzmangel still leeren – dann
 * wären hunderte Megabyte beim nächsten Mal wieder fort. Chrome und Safari
 * entscheiden selbst (bei installierten Apps meist „ja“), ohne zu fragen;
 * einmal je Sitzung reicht.
 */
let angefragt = false;

export function dauerhaftAnfragen(): void {
  if (angefragt) return;
  angefragt = true;
  try {
    void globalThis.navigator?.storage?.persist?.().catch(() => false);
  } catch {
    /* ohne Storage-API: dann eben nicht */
  }
}
