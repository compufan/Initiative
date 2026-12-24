import {
  DEFAULT_MAIL_EINSTELLUNGEN,
  type MailEinstellungen,
  type SelfUserDto,
  type TerminMail,
} from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

/** `settings.mail` mit Vorgaben aufgefüllt – ältere Konten haben noch nichts. */
export function mailEinstellungen(user: SelfUserDto | null): MailEinstellungen {
  return { ...DEFAULT_MAIL_EINSTELLUNGEN, ...(user?.settings?.mail ?? {}) };
}

/** Die Zeitzone des Browsers, damit Uhrzeiten in Mails stimmen. */
export function browserZeitzone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Was beim Umschalten an den Server geht: nur die Änderung – und die
 * Zeitzone des Browsers, falls sie noch nicht stimmt. So kommt die
 * Zusammenfassung zur eigenen Uhrzeit, ohne dass jemand eine Zeitzone wählen
 * muss.
 */
export function mailPatch(
  aktuell: MailEinstellungen,
  aenderung: Partial<MailEinstellungen>,
  zeitzone: string | null = browserZeitzone(),
): Partial<MailEinstellungen> {
  const patch: Partial<MailEinstellungen> = { ...aenderung };
  if (zeitzone && zeitzone !== aktuell.zeitzone) patch.zeitzone = zeitzone;
  return patch;
}

export const WOCHENTAGE = [
  tr('Montag'),
  tr('Dienstag'),
  tr('Mittwoch'),
  tr('Donnerstag'),
  tr('Freitag'),
  tr('Samstag'),
  tr('Sonntag'),
] as const;

export const TERMIN_WAHL: { wert: TerminMail; text: string }[] = [
  { wert: 'aus', text: tr('Nie') },
  { wert: 'immer', text: tr('Immer') },
  { wert: 'selten', text: tr('Nur wenn ich selten online bin') },
];

/** „montags um 18 Uhr“ – Zusammenfassung in einem Satz. */
export function zusammenfassungZeit(tag: number, stunde: number): string {
  const name = WOCHENTAGE[Math.min(Math.max(tag, 1), 7) - 1]!;
  return tr('{toLowerCase}s um {stunde} Uhr', { toLowerCase: name.toLowerCase(), stunde });
}
