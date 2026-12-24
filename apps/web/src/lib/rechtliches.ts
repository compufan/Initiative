import { API_BASE } from './api.js';
import { mitInstanz } from './instanz.js';
import { sprache } from './sprache.js';

/** Datenschutz und Impressum liefert der Server – hier in der Sprache der App. */
export function rechtsSeite(seite: 'datenschutz' | 'impressum'): string {
  return mitInstanz(`${API_BASE}/${seite}${sprache() === 'de' ? '' : `?sprache=${sprache()}`}`);
}
