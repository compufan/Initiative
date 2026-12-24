import { LIMITS } from '@initiative/shared';
import type { ApiError } from './api.js';
import { tr } from './sprache.js';

const NAME_ERLAUBT = /^[a-z0-9._]+$/;

/** „Tinö“ → „tinoe“: ein erlaubter Benutzername, möglichst nah am getippten. */
export function nameVorschlag(eingabe: string): string {
  return eingabe
    .trim()
    .toLowerCase()
    .normalize('NFC')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9._]/g, '')
    .slice(0, LIMITS.usernameMax);
}

/** Warum der Benutzername nicht geht – oder null, wenn er passt. */
export function nameProblem(eingabe: string): string | null {
  const name = eingabe.trim().toLowerCase();
  if (!NAME_ERLAUBT.test(name)) {
    const vorschlag = nameVorschlag(eingabe);
    return vorschlag.length >= LIMITS.usernameMin
      ? tr(
          'Der Benutzername darf nur Buchstaben ohne Umlaute, Ziffern, Punkt und Unterstrich enthalten. Vorschlag: {vorschlag}. Der Anzeigename darf Umlaute haben.',
          { vorschlag },
        )
      : tr(
          'Der Benutzername darf nur Buchstaben ohne Umlaute, Ziffern, Punkt und Unterstrich enthalten. Der Anzeigename darf Umlaute haben.',
        );
  }
  if (name.length < LIMITS.usernameMin || name.length > LIMITS.usernameMax) {
    return tr('Der Benutzername braucht {min} bis {max} Zeichen.', {
      min: LIMITS.usernameMin,
      max: LIMITS.usernameMax,
    });
  }
  return null;
}

/**
 * Die Meldung zu einer abgelehnten Eingabe. Der Server nennt das Feld in
 * `details`; gezeigt wurde bisher nur „Eingabe konnte nicht verarbeitet
 * werden“ – und niemand wusste, was zu ändern ist.
 */
export function eingabeFehler(fehler: ApiError, benutzername: string): string {
  if (fehler.code !== 'validation_failed' || !Array.isArray(fehler.details)) return fehler.message;
  const [erster] = fehler.details as { path?: string; message?: string }[];
  switch (erster?.path) {
    case 'username':
      return nameProblem(benutzername) ?? fehler.message;
    case 'password':
    case 'newPassword':
      return tr('Das Passwort braucht 8 bis 200 Zeichen.');
    case 'displayName':
      return tr('Anzeigename: {grund}', { grund: erster.message ?? '' });
    case 'email':
      return tr('E-Mail-Adresse: {grund}', { grund: erster.message ?? '' });
    default:
      return erster?.message ? `${fehler.message}: ${erster.message}` : fehler.message;
  }
}
